import { Injectable, BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { AuthUser } from "../common/auth-user.interface";
import {
  CONFLICT_FILES,
  MERGE_PLAN,
  MergeStage,
  pipelineBuildStage,
  pipelineProgress,
  pipelineStatusLabel
} from "../common/pipeline-status";
import { PrismaService } from "../prisma/prisma.service";
import { DependenciesService } from "../dependencies/dependencies.service";
import { ACTION_ROLES } from "../common/action-permissions";
import { GitService } from "../common/git.service";
import { AppOperationQueueService } from "../operations/app-operation-queue.service";
import { CreatePipelineDto } from "./dto/pipeline.dto";

const PIPELINE_INCLUDE = {
  app: true,
  merges: { orderBy: { mergedAt: "asc" } },
  conflicts: {
    orderBy: { createdAt: "asc" },
    include: { files: true }
  },
  events: { orderBy: { createdAt: "asc" } }
} as const;

type PipelineWithRelations = {
  id: string;
  taskId: string;
  appId: string;
  name: string;
  branch: string;
  status: string;
  reworkFrom: string | null;
  reworkReason: string | null;
  reworkBy: string | null;
  reworkAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  app: {
    id: string;
    name: string;
    platform: string;
    artifactType: string;
    repo: string;
    channels: string | null;
    isComponent: boolean;
    branchesJson: string;
  };
  merges: {
    id: string;
    stage: string;
    fromBranch: string;
    toBranch: string;
    sha: string;
    commits: number;
    operatorId: string | null;
    mergedAt: Date;
    invalidatedAt: Date | null;
    invalidatedReason: string | null;
  }[];
  conflicts: {
    id: string;
    stage: string;
    tempBranch: string;
    createdAt: Date;
    resolvedAt: Date | null;
    resolvedBy: string | null;
    files: { id: string; path: string }[];
  }[];
  events: {
    id: string;
    type: string;
    fromStatus: string | null;
    toStatus: string | null;
    payloadJson: string | null;
    actorId: string | null;
    createdAt: Date;
  }[];
};

type PipelineLatestBuild = {
  id: string;
  stage: string;
  status: string;
  statusLabel: string;
  progress: number;
  buildNumber: number;
  versionName: string | null;
  versionCode: number | null;
  channel: string | null;
  mergeSha: string | null;
  failReason: string | null;
  createdAt: Date;
};

type PipelineView = Awaited<ReturnType<PipelinesService["listByTask"]>>[number];

@Injectable()
export class PipelinesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dependenciesService: DependenciesService,
    private readonly gitService: GitService,
    private readonly operationQueue: AppOperationQueueService
  ) {}

  async listByTask(taskId: string) {
    const pipelines = await this.prisma.pipeline.findMany({
      where: { taskId },
      include: PIPELINE_INCLUDE,
      orderBy: { createdAt: "asc" }
    });

    const latest = await this.latestBuildsFor(
      pipelines.map((pipeline) => ({ id: pipeline.id, status: pipeline.status }))
    );

    return pipelines.map((pipeline) =>
      this.serialize(pipeline, latest.get(pipeline.id) ?? null)
    );
  }

  // 批量查询多个任务的流水，供首页「我的需求」一次取回完整流水状态
  async listByTasks(taskIds: string[]): Promise<Map<string, PipelineView[]>> {
    const grouped = new Map<string, PipelineView[]>();
    if (!taskIds.length) return grouped;

    const pipelines = await this.prisma.pipeline.findMany({
      where: { taskId: { in: taskIds } },
      include: PIPELINE_INCLUDE,
      orderBy: { createdAt: "asc" }
    });

    const latest = await this.latestBuildsFor(
      pipelines.map((pipeline) => ({ id: pipeline.id, status: pipeline.status }))
    );

    for (const pipeline of pipelines) {
      const list = grouped.get(pipeline.taskId) ?? [];
      list.push(this.serialize(pipeline, latest.get(pipeline.id) ?? null));
      grouped.set(pipeline.taskId, list);
    }

    return grouped;
  }

  async create(taskId: string, dto: CreatePipelineDto) {
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, deletedAt: null }
    });

    if (!task) {
      throw new NotFoundException("任务不存在");
    }

    if (task.status === "done") {
      throw new BadRequestException("已结束的任务不能再新建流水");
    }

    const app = await this.prisma.app.findUnique({ where: { id: dto.appId } });
    if (!app) {
      throw new BadRequestException("应用不存在");
    }

    const branch = dto.branch.trim();

    const duplicated = await this.prisma.pipeline.findUnique({
      where: { taskId_appId_branch: { taskId, appId: dto.appId, branch } }
    });

    if (duplicated) {
      throw new ConflictException("该任务下已存在同应用、同分支的流水");
    }

    try {
      await this.gitService.ensureFeatureBranch(app.id, app.repo, app.defaultBranch, branch);
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : "Feature 分支创建失败"
      );
    }

    const pipeline = await this.prisma.pipeline.create({
      data: {
        taskId,
        appId: app.id,
        name: dto.name?.trim() || this.defaultPipelineName(app.name),
        branch
      },
      include: PIPELINE_INCLUDE
    });

    return this.serialize(pipeline);
  }

  async remove(id: string) {
    const pipeline = await this.prisma.pipeline.findUnique({ where: { id } });
    if (!pipeline) {
      throw new NotFoundException("流水不存在");
    }

    const runningBuild = await this.prisma.build.findFirst({
      where: { pipelineId: id, status: "running" }
    });

    if (runningBuild) {
      throw new BadRequestException("流水正在打包，打包完成后再删除");
    }

    await this.prisma.pipeline.delete({ where: { id } });

    return { ok: true };
  }

  async merge(id: string, stage: MergeStage, user: AuthUser) {
    const plan = MERGE_PLAN[stage];
    if (!plan) {
      throw new BadRequestException("合并阶段不合法");
    }

    await this.assertPermission(user, plan.permission);

    const target = await this.prisma.pipeline.findUnique({
      where: { id },
      select: { appId: true }
    });

    if (!target) {
      throw new NotFoundException("流水不存在");
    }

    const meta = { pipelineId: id, type: "merge" as const, stage };
    const lease = this.operationQueue.acquire(target.appId, meta);

    // 应用空闲：保持现有同步流程
    if (lease) {
      try {
        await this.performMerge(id, stage, user);
        lease.succeed();
        return this.detail(id);
      } catch (error) {
        lease.fail(error);
        throw error;
      } finally {
        lease.release();
      }
    }

    // 应用有其他操作：入队并直接返回等待标识
    const operation = this.operationQueue.enqueue(
      target.appId,
      meta,
      async (queued) => {
        try {
          await this.performMerge(id, stage, user);
          queued.succeed();
        } catch (error) {
          queued.fail(error);
        }
      }
    );

    return { waiting: true as const, operation };
  }

  private async performMerge(id: string, stage: MergeStage, user: AuthUser) {
    const plan = MERGE_PLAN[stage];

    const pipeline = await this.prisma.pipeline.findUnique({
      where: { id },
      include: { app: true, task: true }
    });

    if (!pipeline) {
      throw new NotFoundException("流水不存在");
    }

    if (pipeline.task.deletedAt) {
      throw new BadRequestException("任务已删除");
    }

    if (pipeline.task.status !== plan.taskStatus) {
      throw new BadRequestException(
        `当前任务状态为「${pipeline.task.status}」，${plan.label}要求任务处于指定的前置状态`
      );
    }

    if (stage === "release") {
      const uatBuild = await this.prisma.build.findFirst({
        where: { pipelineId: id, stage: "uat" },
        orderBy: { createdAt: "desc" }
      });
      const uatMerge = await this.prisma.pipelineMerge.findFirst({
        where: { pipelineId: id, stage: "uat", invalidatedAt: null },
        orderBy: { mergedAt: "desc" }
      });

      if (!uatBuild || uatBuild.status !== "success") {
        throw new BadRequestException("需要先完成一次成功的 UAT 打包");
      }
      if (uatMerge && uatBuild.mergeSha !== uatMerge.sha) {
        throw new BadRequestException("UAT 包已过期，请重新打包后再合并 Release");
      }
    }

    if (!plan.allowedFrom.includes(pipeline.status)) {
      throw new BadRequestException(`当前流水状态不能执行「${plan.label}」`);
    }

    const toBranch = this.targetBranch(pipeline.app.branchesJson, stage);
    const tempBranch = this.tempBranchName(toBranch, pipeline.branch);

    try {
      await this.gitService.ensureWorkspace(
        pipeline.appId,
        pipeline.app.repo,
        pipeline.app.defaultBranch
      );
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : "克隆仓库失败"
      );
    }

    await this.prisma.pipelineEvent.create({
      data: {
        pipelineId: id,
        type: "merge_started",
        fromStatus: pipeline.status,
        toStatus: plan.busy,
        payloadJson: JSON.stringify({ stage, toBranch }),
        actorId: user.id
      }
    });

    const outcome = await this.gitService.merge(
      pipeline.appId,
      pipeline.branch,
      toBranch,
      tempBranch,
      pipeline.app.defaultBranch
    );

    if (outcome.mode === "error") {
      throw new BadRequestException(outcome.message);
    }

    if (outcome.conflict) {
      const conflictFiles = outcome.files.length
        ? outcome.files
        : CONFLICT_FILES[stage];
      const conflictTemp = outcome.tempBranch;

      await this.prisma.pipeline.update({
        where: { id },
        data: { status: plan.conflict }
      });

      await this.prisma.pipelineConflict.create({
        data: {
          pipelineId: id,
          stage,
          tempBranch: conflictTemp,
          files: {
            create: conflictFiles.map((path: string) => ({ path }))
          }
        }
      });

      await this.prisma.pipelineEvent.create({
        data: {
          pipelineId: id,
          type: "merge_conflict",
          fromStatus: plan.busy,
          toStatus: plan.conflict,
          payloadJson: JSON.stringify({
            stage,
            tempBranch: conflictTemp,
            files: conflictFiles,
            mode: outcome.mode
          }),
          actorId: user.id
        }
      });
    } else {
      const sha = outcome.sha;
      const commits = outcome.commits;

      await this.prisma.pipeline.update({
        where: { id },
        data: {
          status: plan.success,
          reworkFrom: null,
          reworkReason: null,
          reworkBy: null,
          reworkAt: null
        }
      });

      await this.prisma.pipelineMerge.create({
        data: {
          pipelineId: id,
          stage,
          fromBranch: pipeline.branch,
          toBranch,
          sha,
          commits,
          operatorId: user.id
        }
      });

      await this.prisma.pipelineEvent.create({
        data: {
          pipelineId: id,
          type: "merge_succeeded",
          fromStatus: plan.busy,
          toStatus: plan.success,
          payloadJson: JSON.stringify({ stage, toBranch, mode: outcome.mode }),
          actorId: user.id
        }
      });
    }

    return this.detail(id);
  }

  async resolve(id: string, user: AuthUser) {
    const target = await this.prisma.pipeline.findUnique({
      where: { id },
      select: { appId: true }
    });

    if (!target) {
      throw new NotFoundException("流水不存在");
    }

    const meta = { pipelineId: id, type: "resolve" as const };
    const lease = this.operationQueue.acquire(target.appId, meta);

    if (lease) {
      try {
        await this.performResolve(id, user);
        lease.succeed();
        return this.detail(id);
      } catch (error) {
        lease.fail(error);
        throw error;
      } finally {
        lease.release();
      }
    }

    const operation = this.operationQueue.enqueue(
      target.appId,
      meta,
      async (queued) => {
        try {
          await this.performResolve(id, user);
          queued.succeed();
        } catch (error) {
          queued.fail(error);
        }
      }
    );

    return { waiting: true as const, operation };
  }

  private async performResolve(id: string, user: AuthUser) {
    const pipeline = await this.prisma.pipeline.findUnique({
      where: { id },
      include: { app: true, conflicts: { where: { resolvedAt: null }, orderBy: { createdAt: "desc" } } }
    });

    if (!pipeline) {
      throw new NotFoundException("流水不存在");
    }

    const stage = this.stageFromStatus(pipeline.status);
    if (!stage) {
      throw new BadRequestException("当前流水没有待解决的冲突");
    }

    const plan = MERGE_PLAN[stage];
    await this.assertPermission(user, plan.permission);

    const conflict = pipeline.conflicts[0];
    if (!conflict) {
      throw new BadRequestException("当前流水没有待解决的冲突");
    }

    const toBranch = this.targetBranch(pipeline.app.branchesJson, stage);

    try {
      await this.gitService.ensureWorkspace(
        pipeline.appId,
        pipeline.app.repo,
        pipeline.app.defaultBranch
      );
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : "克隆仓库失败"
      );
    }

    const outcome = await this.gitService.mergeTemp(
      pipeline.appId,
      conflict.tempBranch,
      toBranch,
      pipeline.app.defaultBranch
    );

    if (outcome.mode === "error") {
      throw new BadRequestException(outcome.message);
    }

    if (outcome.conflict) {
      throw new BadRequestException("临时分支合并再次冲突，请检查临时分支");
    }

    const sha = outcome.sha;
    const commits = outcome.commits;

    await this.prisma.$transaction([
      this.prisma.pipelineConflict.update({
        where: { id: conflict.id },
        data: { resolvedAt: new Date(), resolvedBy: user.id }
      }),
      this.prisma.pipeline.update({
        where: { id },
        data: { status: plan.success }
      }),
      this.prisma.pipelineMerge.create({
        data: {
          pipelineId: id,
          stage,
          fromBranch: conflict.tempBranch,
          toBranch,
          sha,
          commits,
          operatorId: user.id
        }
      }),
      this.prisma.pipelineEvent.create({
        data: {
          pipelineId: id,
          type: "conflict_resolved",
          fromStatus: pipeline.status,
          toStatus: plan.success,
          payloadJson: JSON.stringify({ stage, tempBranch: conflict.tempBranch }),
          actorId: user.id
        }
      })
    ]);

    return this.detail(id);
  }

  async qaVerdict(id: string, pass: boolean, reason: string | undefined, user: AuthUser) {
    await this.assertPermission(user, "build_run");

    if (user.role !== "admin" && user.role !== "dev") {
      throw new ForbiddenException("自测判定只能由开发执行");
    }

    const pipeline = await this.prisma.pipeline.findUnique({ where: { id } });
    if (!pipeline) {
      throw new NotFoundException("流水不存在");
    }

    if (pipeline.status !== "dev_built") {
      throw new BadRequestException("只有 QA 包就绪的流水才能做自测判定");
    }

    const latestBuild = await this.prisma.build.findFirst({
      where: { pipelineId: id, stage: "qa" },
      orderBy: { createdAt: "desc" }
    });
    const qaMerge = await this.prisma.pipelineMerge.findFirst({
      where: { pipelineId: id, stage: "qa", invalidatedAt: null },
      orderBy: { mergedAt: "desc" }
    });

    if (!latestBuild || latestBuild.status !== "success") {
      throw new BadRequestException("需要先完成一次成功的 QA 打包才能自测");
    }
    if (qaMerge && latestBuild.mergeSha !== qaMerge.sha) {
      throw new BadRequestException("QA 包已过期，请重新打包后再自测");
    }

    if (pass) {
      await this.prisma.pipeline.update({
        where: { id },
        data: {
          status: "dev_passed",
          reworkFrom: null,
          reworkReason: null,
          reworkBy: null,
          reworkAt: null
        }
      });
      await this.prisma.pipelineEvent.create({
        data: {
          pipelineId: id,
          type: "qa_passed",
          fromStatus: "dev_built",
          toStatus: "dev_passed",
          actorId: user.id
        }
      });
    } else {
      const merge = qaMerge;

      if (merge) {
        await this.prisma.pipelineMerge.update({
          where: { id: merge.id },
          data: {
            invalidatedAt: new Date(),
            invalidatedReason: reason?.trim() || "自测拒绝"
          }
        });
      }

      await this.prisma.pipeline.update({
        where: { id },
        data: {
          status: "dev_merged",
          reworkFrom: "qa",
          reworkReason: reason?.trim() || "自测拒绝",
          reworkBy: user.id,
          reworkAt: new Date()
        }
      });

      await this.prisma.pipelineEvent.create({
        data: {
          pipelineId: id,
          type: "qa_rejected",
          fromStatus: "dev_built",
          toStatus: "dev_merged",
          payloadJson: JSON.stringify({ reason: reason?.trim() || "自测拒绝" }),
          actorId: user.id
        }
      });
    }

    return this.detail(id);
  }

  async testReject(id: string, reason: string | undefined, user: AuthUser) {
    await this.assertPermission(user, "test_run");

    const pipeline = await this.prisma.pipeline.findUnique({
      where: { id },
      include: { task: true }
    });

    if (!pipeline) {
      throw new NotFoundException("流水不存在");
    }

    if (pipeline.status !== "testing" || pipeline.task.status !== "testing") {
      throw new BadRequestException("只有测试中的流水才能执行测试不通过");
    }

    const now = new Date();
    const text = reason?.trim() || "测试不通过";

    await this.prisma.pipelineMerge.updateMany({
      where: {
        pipelineId: id,
        stage: { in: ["uat", "release"] },
        invalidatedAt: null
      },
      data: { invalidatedAt: now, invalidatedReason: text }
    });

    await this.prisma.$transaction([
      this.prisma.pipeline.update({
        where: { id },
        data: {
          status: "dev_merged",
          reworkFrom: "testing",
          reworkReason: text,
          reworkBy: user.id,
          reworkAt: now
        }
      }),
      this.prisma.task.update({
        where: { id: pipeline.taskId },
        data: { status: "dev", statusAt: now, statusBy: user.id }
      }),
      this.prisma.pipelineEvent.create({
        data: {
          pipelineId: id,
          type: "test_rejected",
          fromStatus: "testing",
          toStatus: "dev_merged",
          payloadJson: JSON.stringify({ reason: text }),
          actorId: user.id
        }
      })
    ]);

    return this.detail(id);
  }

  async verify(id: string, pass: boolean, reason: string | undefined, user: AuthUser) {
    await this.assertPermission(user, "verify");

    const pipeline = await this.prisma.pipeline.findUnique({
      where: { id },
      include: { task: true }
    });

    if (!pipeline) {
      throw new NotFoundException("流水不存在");
    }

    if (pipeline.status !== "release_check" || pipeline.task.status !== "release") {
      throw new BadRequestException("只有 Release 验证中的流水才能做发布验证");
    }

    const latestBuild = await this.prisma.build.findFirst({
      where: { pipelineId: id, stage: "release" },
      orderBy: { createdAt: "desc" }
    });
    const releaseMerge = await this.prisma.pipelineMerge.findFirst({
      where: { pipelineId: id, stage: "release", invalidatedAt: null },
      orderBy: { mergedAt: "desc" }
    });

    if (!latestBuild || latestBuild.status !== "success") {
      throw new BadRequestException("需要先完成一次成功的 Release 打包才能验证");
    }
    if (releaseMerge && latestBuild.mergeSha !== releaseMerge.sha) {
      throw new BadRequestException("Release 包已过期，请重新打包后再验证");
    }

    const now = new Date();
    const text = reason?.trim();

    if (pass) {
      await this.prisma.$transaction([
        this.prisma.pipeline.update({
          where: { id },
          data: { status: "release_verified" }
        }),
        this.prisma.pipelineEvent.create({
          data: {
            pipelineId: id,
            type: "release_verified",
            fromStatus: "release_check",
            toStatus: "release_verified",
            actorId: user.id
          }
        })
      ]);
    } else {
      await this.prisma.pipelineMerge.updateMany({
        where: { pipelineId: id, stage: "release", invalidatedAt: null },
        data: { invalidatedAt: now, invalidatedReason: text || "Release 验证不通过" }
      });

      await this.prisma.$transaction([
        this.prisma.pipeline.update({
          where: { id },
          data: {
            status: "testing",
            reworkFrom: "release",
            reworkReason: text || "Release 验证不通过",
            reworkBy: user.id,
            reworkAt: now
          }
        }),
        this.prisma.task.update({
          where: { id: pipeline.taskId },
          data: { status: "testing", statusAt: now, statusBy: user.id }
        }),
        this.prisma.pipelineEvent.create({
          data: {
            pipelineId: id,
            type: "release_rejected",
            fromStatus: "release_check",
            toStatus: "testing",
            payloadJson: JSON.stringify({ reason: text || "Release 验证不通过" }),
            actorId: user.id
          }
        })
      ]);
    }

    return this.detail(id);
  }

  async detail(id: string) {
    const pipeline = await this.prisma.pipeline.findUnique({
      where: { id },
      include: PIPELINE_INCLUDE
    });

    if (!pipeline) {
      throw new NotFoundException("流水不存在");
    }

    const latest = await this.latestBuildsFor([
      { id: pipeline.id, status: pipeline.status }
    ]);

    return this.serialize(pipeline, latest.get(pipeline.id) ?? null);
  }

  async dependencies(id: string, stage?: string) {
    const pipeline = await this.prisma.pipeline.findUnique({ where: { id } });
    if (!pipeline) {
      throw new NotFoundException("流水不存在");
    }

    const target = stage?.trim() || pipelineBuildStage(pipeline.status);
    if (!target) {
      throw new BadRequestException("当前流水状态不能打包");
    }

    return this.dependenciesService.check(
      pipeline.appId,
      pipeline.taskId,
      this.dependenciesService.normalizeStage(target)
    );
  }

  private async latestBuildsFor(
    pipelines: { id: string; status: string }[]
  ): Promise<Map<string, PipelineLatestBuild>> {
    const result = new Map<string, PipelineLatestBuild>();
    if (pipelines.length === 0) return result;

    const builds = await this.prisma.build.findMany({
      where: { pipelineId: { in: pipelines.map((pipeline) => pipeline.id) } },
      orderBy: { createdAt: "desc" }
    });

    for (const pipeline of pipelines) {
      const stage = pipelineBuildStage(pipeline.status);
      if (!stage) continue;

      const build = builds.find(
        (item) => item.pipelineId === pipeline.id && item.stage === stage
      );

      if (build) result.set(pipeline.id, this.serializeBuild(build));
    }

    return result;
  }

  private serializeBuild(build: {
    id: string;
    stage: string;
    status: string;
    progress: number;
    buildNumber: number;
    versionName: string | null;
    versionCode: number | null;
    channel: string | null;
    mergeSha: string | null;
    failReason: string | null;
    createdAt: Date;
  }): PipelineLatestBuild {
    const labels: Record<string, string> = {
      running: "打包中",
      success: "成功",
      failed: "失败",
      canceled: "已取消"
    };

    return {
      id: build.id,
      stage: build.stage,
      status: build.status,
      statusLabel: labels[build.status] ?? build.status,
      progress: build.progress,
      buildNumber: build.buildNumber,
      versionName: build.versionName,
      versionCode: build.versionCode,
      channel: build.channel,
      mergeSha: build.mergeSha,
      failReason: build.failReason,
      createdAt: build.createdAt
    };
  }

  private defaultPipelineName(appName: string): string {
    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, "0");

    return `${appName} · ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
      now.getDate()
    )} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  }

  private serialize(
    pipeline: PipelineWithRelations,
    latestBuild: PipelineLatestBuild | null = null
  ) {
    return {
      id: pipeline.id,
      taskId: pipeline.taskId,
      appId: pipeline.appId,
      name: pipeline.name,
      branch: pipeline.branch,
      status: pipeline.status,
      statusLabel: pipelineStatusLabel(pipeline.status),
      progress: pipelineProgress(pipeline.merges),
      operation: this.operationQueue.getForPipeline(pipeline.id),
      latestBuild,
      app: {
        id: pipeline.app.id,
        name: pipeline.app.name,
        platform: pipeline.app.platform,
        artifactType: pipeline.app.artifactType,
        repo: pipeline.app.repo,
        channels: pipeline.app.channels,
        isComponent: pipeline.app.isComponent,
        branches: this.parseBranches(pipeline.app.branchesJson)
      },
      rework: pipeline.reworkFrom
        ? {
            from: pipeline.reworkFrom,
            reason: pipeline.reworkReason,
            by: pipeline.reworkBy,
            at: pipeline.reworkAt
          }
        : null,
      merges: pipeline.merges.map((merge) => ({
        id: merge.id,
        stage: merge.stage,
        fromBranch: merge.fromBranch,
        toBranch: merge.toBranch,
        sha: merge.sha,
        commits: merge.commits,
        operatorId: merge.operatorId,
        mergedAt: merge.mergedAt,
        invalidatedAt: merge.invalidatedAt,
        invalidatedReason: merge.invalidatedReason
      })),
      conflicts: pipeline.conflicts.map((conflict) => ({
        id: conflict.id,
        stage: conflict.stage,
        tempBranch: conflict.tempBranch,
        createdAt: conflict.createdAt,
        resolvedAt: conflict.resolvedAt,
        resolvedBy: conflict.resolvedBy,
        files: conflict.files.map((file) => file.path)
      })),
      events: pipeline.events.map((event) => ({
        id: event.id,
        type: event.type,
        fromStatus: event.fromStatus,
        toStatus: event.toStatus,
        payload: event.payloadJson ? JSON.parse(event.payloadJson) : null,
        actorId: event.actorId,
        createdAt: event.createdAt
      })),
      createdAt: pipeline.createdAt,
      updatedAt: pipeline.updatedAt
    };
  }

  private async assertPermission(user: AuthUser, permissionKey: string) {
    if (user.role === "admin") return;

    const roleBased = ACTION_ROLES[permissionKey];
    if (roleBased) {
      if (!(roleBased as readonly string[]).includes(user.role)) {
        throw new ForbiddenException("没有该操作权限");
      }
      return;
    }

    if (!user.level) {
      throw new ForbiddenException("没有该操作权限");
    }

    const row = await this.prisma.rolePermission.findFirst({
      where: { role: user.role, level: user.level, permissionKey }
    });

    if (!row) {
      throw new ForbiddenException("没有该操作权限");
    }
  }

  private stageFromStatus(status: string): MergeStage | null {
    for (const stage of Object.keys(MERGE_PLAN) as MergeStage[]) {
      if (MERGE_PLAN[stage].conflict === status) return stage;
    }
    return null;
  }

  private parseBranches(value: string): Record<string, string> {
    try {
      return JSON.parse(value) as Record<string, string>;
    } catch {
      return { qa: "qa", uat: "uat", release: "release", master: "master" };
    }
  }

  private targetBranch(branchesJson: string, stage: MergeStage): string {
    const branches = this.parseBranches(branchesJson);
    return branches[stage] || stage;
  }

  private tempBranchName(toBranch: string, feature: string): string {
    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, "0");
    const stamp = `${String(now.getFullYear()).slice(2)}.${pad(now.getMonth() + 1)}${pad(
      now.getDate()
    )}.${pad(now.getHours())}${pad(now.getMinutes())}.${pad(now.getSeconds())}`;
    const slug = feature.replace(/^feature\//, "").replace(/[^a-zA-Z0-9_-]+/g, "-") || "feature";
    return `temp/Conflict_${toBranch}_feature/${slug}_${stamp}`;
  }
}
