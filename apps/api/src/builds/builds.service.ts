import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleInit
} from "@nestjs/common";
import { promises as fs, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import * as path from "node:path";
import fg from "fast-glob";
import { Prisma } from "@prisma/client";
import { AuthUser } from "../common/auth-user.interface";
import { GitService } from "../common/git.service";
import { DependenciesService } from "../dependencies/dependencies.service";
import { AppOperationQueueService } from "../operations/app-operation-queue.service";
import { pipelineBuildStage } from "../common/pipeline-status";
import { projectRoot, storageRoot } from "../common/storage";
import { PrismaService } from "../prisma/prisma.service";
import { BuildWithPipeline } from "./build.types";
import { TriggerBuildDto } from "./dto/build.dto";
import { BuildStrategyFactory } from "./strategies/build-strategy.factory";

type BuildStage = "qa" | "uat" | "release";

const STAGE_LABELS: Record<string, string> = {
  qa: "QA",
  uat: "UAT",
  release: "Release"
};

const BUILD_STATUS_LABELS: Record<string, string> = {
  running: "打包中",
  success: "成功",
  failed: "失败",
  canceled: "已取消"
};

const MIME_TYPES: Record<string, string> = {
  apk: "application/vnd.android.package-archive",
  ipa: "application/octet-stream",
  jar: "application/java-archive",
  war: "application/java-archive",
  zip: "application/zip"
};

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function nowStamp(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(
    now.getHours()
  )}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

type BuildFilter = {
  status?: string;
  appId?: string;
  triggeredBy?: string;
  start?: Date;
  end?: Date;
};

@Injectable()
export class BuildsService implements OnModuleInit {
  private readonly buildCompletions = new Map<
    string,
    { promise: Promise<void>; resolve: () => void }
  >();
  private readonly cancelHandlers = new Map<string, () => void>();
  private readonly canceledBuilds = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly gitService: GitService,
    private readonly dependenciesService: DependenciesService,
    private readonly operationQueue: AppOperationQueueService,
    private readonly buildStrategyFactory: BuildStrategyFactory
  ) {}

  async onModuleInit() {
    await this.prisma.build.updateMany({
      where: { status: "running" },
      data: {
        status: "failed",
        failReason: "服务重启，构建中断",
        finishedAt: new Date()
      }
    });
  }

  async trigger(pipelineId: string, user: AuthUser, dto: TriggerBuildDto = {}) {
    const target = await this.prisma.pipeline.findUnique({
      where: { id: pipelineId },
      select: { appId: true }
    });

    if (!target) {
      throw new NotFoundException("流水不存在");
    }

    const meta = { pipelineId, type: "build" as const };
    const lease = this.operationQueue.acquire(target.appId, meta);

    // 应用空闲：保持现有流程，创建构建后异步执行
    if (lease) {
      try {
        const build = await this.createBuild(pipelineId, user, dto);
        void this.startBuildExecution(build.id).then(() => {
          lease.succeed();
          lease.release();
        });
        return this.serialize(build, user.name);
      } catch (error) {
        lease.fail(error);
        lease.release();
        throw error;
      }
    }

    // 应用有其他操作：入队并直接返回等待标识
    const operation = this.operationQueue.enqueue(
      target.appId,
      meta,
      async (queued) => {
        try {
          const build = await this.createBuild(pipelineId, user, dto);
          await this.startBuildExecution(build.id);
          queued.succeed();
        } catch (error) {
          queued.fail(error);
        }
      }
    );

    return { waiting: true as const, operation };
  }

  private async createBuild(pipelineId: string, user: AuthUser, dto: TriggerBuildDto) {
    const pipeline = await this.prisma.pipeline.findUnique({
      where: { id: pipelineId },
      include: { app: true }
    });

    if (!pipeline) {
      throw new NotFoundException("流水不存在");
    }

    const stage = pipelineBuildStage(pipeline.status);
    if (!stage) {
      throw new BadRequestException("当前流水状态不能打包");
    }

    if (stage === "qa" && pipeline.reworkFrom) {
      throw new BadRequestException("自测/测试退回后请先重新合并 QA 再打包");
    }

    const stageRole = stage === "qa" ? "dev" : "qa";
    if (user.role !== "admin" && user.role !== stageRole) {
      throw new ForbiddenException(
        stage === "qa" ? "QA 打包只能由开发执行" : "UAT / Release 打包只能由测试执行"
      );
    }

    const running = await this.prisma.build.findFirst({
      where: { pipelineId, status: "running" }
    });

    if (running) {
      throw new BadRequestException("该流水正在打包，请等待完成");
    }

    const dependencies = await this.dependenciesService.check(
      pipeline.appId,
      pipeline.taskId,
      stage
    );

    if (!dependencies.satisfied) {
      throw new BadRequestException(
        `依赖组件未就绪：${dependencies.missing
          .map((item) => item.reason)
          .filter(Boolean)
          .join("；")}`
      );
    }

    const latestMerge = await this.prisma.pipelineMerge.findFirst({
      where: { pipelineId, stage, invalidatedAt: null },
      orderBy: { mergedAt: "desc" }
    });

    const autoBuildNumber =
      (await this.prisma.build.count({
        where: { pipeline: { appId: pipeline.appId } }
      })) + 1;

    const versionName = dto.versionName?.trim() || null;
    const buildNumber = dto.buildNumber ?? autoBuildNumber;
    const channel = dto.channel?.trim() || null;
    const allowedChannels = (pipeline.app.channels ?? "")
      .split(/[,，]/)
      .map((item) => item.trim())
      .filter(Boolean);

    if (!Number.isInteger(buildNumber) || buildNumber < 1) {
      throw new BadRequestException("Build 号必须是大于 0 的整数");
    }

    if (allowedChannels.length) {
      if (!channel) {
        throw new BadRequestException("请选择渠道");
      }
      if (!allowedChannels.includes(channel)) {
        throw new BadRequestException("渠道不在应用配置的渠道列表中");
      }
    }

    return this.prisma.build.create({
      data: {
        pipelineId,
        stage,
        buildNumber,
        versionName,
        versionCode: dto.buildNumber ? buildNumber : null,
        channel,
        mergeSha: latestMerge?.sha ?? null,
        status: "running",
        progress: 0,
        triggeredBy: user.id
      },
      include: this.buildInclude()
    });
  }

  async listByTask(taskId: string) {
    const builds = await this.prisma.build.findMany({
      where: { pipeline: { taskId } },
      include: this.buildInclude(),
      orderBy: { createdAt: "desc" }
    });

    const names = await this.triggerNames(builds);
    return builds.map((build) => this.serialize(build, this.nameOf(names, build.triggeredBy)));
  }

  async listAll(filter: BuildFilter) {
    const where = this.buildWhere(filter);

    const builds = await this.prisma.build.findMany({
      where,
      include: this.buildInclude(),
      orderBy: { createdAt: "desc" }
    });

    const names = await this.triggerNames(builds);
    return builds.map((build) => this.serialize(build, this.nameOf(names, build.triggeredBy)));
  }

  async listAllPage(filter: BuildFilter, page: number, pageSize: number) {
    const where = this.buildWhere(filter);

    const [total, builds, success, running, failed] = await this.prisma.$transaction([
      this.prisma.build.count({ where }),
      this.prisma.build.findMany({
        where,
        include: this.buildInclude(),
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize
      }),
      this.prisma.build.count({ where: { ...where, status: "success" } }),
      this.prisma.build.count({ where: { ...where, status: "running" } }),
      this.prisma.build.count({ where: { ...where, status: "failed" } })
    ]);

    const names = await this.triggerNames(builds);

    return {
      items: builds.map((build) =>
        this.serialize(build, this.nameOf(names, build.triggeredBy))
      ),
      total,
      page,
      pageSize,
      stats: { success, running, failed }
    };
  }

  private buildWhere(filter: BuildFilter): Prisma.BuildWhereInput {
    const where: Prisma.BuildWhereInput = {};

    if (filter.status) {
      where.status = filter.status;
    }

    if (filter.appId) {
      where.pipeline = { appId: filter.appId };
    }

    if (filter.triggeredBy) {
      where.triggeredBy = filter.triggeredBy;
    }

    if (filter.start || filter.end) {
      where.createdAt = {
        ...(filter.start ? { gte: filter.start } : {}),
        ...(filter.end ? { lte: filter.end } : {})
      };
    }

    return where;
  }

  async triggerers() {
    const rows = await this.prisma.build.findMany({
      where: { triggeredBy: { not: null } },
      select: { triggeredBy: true },
      distinct: ["triggeredBy"]
    });

    const ids = rows
      .map((row) => row.triggeredBy)
      .filter((id): id is string => Boolean(id));

    if (!ids.length) return [];

    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
      orderBy: { name: "asc" }
    });

    return users;
  }

  async detail(id: string) {
    const build = await this.prisma.build.findUnique({
      where: { id },
      include: this.buildInclude()
    });

    if (!build) {
      throw new NotFoundException("构建不存在");
    }

    const names = await this.triggerNames([build]);
    return this.serialize(build, this.nameOf(names, build.triggeredBy));
  }

  async log(id: string, offset: number) {
    const build = await this.prisma.build.findUnique({ where: { id } });

    if (!build) {
      throw new NotFoundException("构建不存在");
    }

    if (!build.logPath) {
      return { content: "", nextOffset: 0, size: 0, status: build.status };
    }

    let size = 0;
    try {
      const stat = await fs.stat(build.logPath);
      size = stat.size;
    } catch {
      return { content: "", nextOffset: offset, size: 0, status: build.status };
    }

    const start = Math.min(Math.max(offset, 0), size);
    const length = Math.min(size - start, 64 * 1024);

    if (length <= 0) {
      return { content: "", nextOffset: size, size, status: build.status };
    }

    const handle = await fs.open(build.logPath, "r");
    try {
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, start);
      return {
        content: buffer.toString("utf8"),
        nextOffset: start + length,
        size,
        status: build.status
      };
    } finally {
      await handle.close();
    }
  }

  private startBuildExecution(buildId: string): Promise<void> {
    const completion = this.trackBuildCompletion(buildId);

    void this.execute(buildId).catch((error) => {
      const message =
        error instanceof Error ? error.message : "构建执行异常";
      void this.failBuild(buildId, message).finally(() =>
        this.resolveBuild(buildId)
      );
    });

    return completion;
  }

  private trackBuildCompletion(buildId: string): Promise<void> {
    let resolveFn: () => void = () => {};
    const promise = new Promise<void>((resolve) => {
      resolveFn = resolve;
    });
    this.buildCompletions.set(buildId, { promise, resolve: resolveFn });
    return promise;
  }

  private resolveBuild(buildId: string) {
    const entry = this.buildCompletions.get(buildId);
    this.cancelHandlers.delete(buildId);
    this.canceledBuilds.delete(buildId);
    if (!entry) return;
    this.buildCompletions.delete(buildId);
    entry.resolve();
  }

  private async execute(buildId: string) {
    const build = await this.prisma.build.findUnique({
      where: { id: buildId },
      include: this.buildInclude()
    });

    if (!build) {
      this.resolveBuild(buildId);
      return;
    }

    const startedAt = new Date();
    const logPath = path.join(
      storageRoot(),
      "logs",
      build.pipeline.appId,
      `${build.id}.log`
    );

    await fs.mkdir(path.dirname(logPath), { recursive: true });
    await fs.writeFile(logPath, "", "utf8");

    await this.prisma.build.update({
      where: { id: buildId },
      data: { startedAt, logPath }
    });

    const strategy = this.buildStrategyFactory.resolve();

    await strategy.execute({
      build,
      buildId,
      logPath,
      appendLog: (message, stream = "stdout") =>
        this.appendLog(logPath, message, stream),
      complete: (success, exitCode, failReason, status) =>
        this.finishBuild(buildId, logPath, success, exitCode, failReason, status),
      collectArtifacts: (workspace) =>
        this.collectArtifacts(build, buildId, workspace),
      isCanceled: () => this.canceledBuilds.has(buildId),
      registerCancel: (handler) => {
        this.cancelHandlers.set(buildId, handler);
      },
      setProgress: (progress) =>
        this.prisma.build
          .update({ where: { id: buildId }, data: { progress } })
          .then(() => undefined)
          .catch(() => undefined),
      updateVersion: (versionName, versionCode) =>
        this.prisma.build
          .update({ where: { id: buildId }, data: { versionName, versionCode } })
          .then(() => undefined),
      buildEnv: ({
        cwd,
        targetBranch,
        versionName,
        versionCode,
        triggeredByName
      }) =>
        this.buildEnv(
          build,
          cwd,
          targetBranch,
          versionName,
          versionCode,
          triggeredByName
        ),
      targetBranch: () =>
        this.targetBranch(build.pipeline.app.branchesJson, build.stage),
      readVersion: (cwd) => this.readVersion(cwd),
      triggerName: () => this.triggerName(build.triggeredBy)
    });
  }

  async completeFromJenkins(
    buildId: string,
    payload: {
      success: boolean;
      exitCode?: number;
      failReason?: string;
      logTail?: string;
    }
  ) {
    const build = await this.prisma.build.findUnique({
      where: { id: buildId },
      select: {
        logPath: true,
        status: true,
        pipeline: { select: { appId: true } }
      }
    });

    if (!build) {
      throw new NotFoundException("构建不存在");
    }

    if (build.status !== "running") {
      return { ok: true };
    }

    const logPath =
      build.logPath ??
      path.join(storageRoot(), "logs", build.pipeline.appId, `${buildId}.log`);

    await fs.mkdir(path.dirname(logPath), { recursive: true });
    await fs.appendFile(logPath, "", "utf8").catch(() => {});

    if (payload.logTail) {
      await this.appendLog(logPath, "Jenkins 日志：");
      await this.appendLog(logPath, payload.logTail);
    }

    await this.finishBuild(
      buildId,
      logPath,
      payload.success,
      payload.exitCode ?? (payload.success ? 0 : 1),
      payload.success ? null : payload.failReason ?? "Jenkins 构建失败"
    );

    return { ok: true };
  }

  private async triggerName(userId: string | null): Promise<string> {
    if (!userId) return "";
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { name: true }
    });
    return user?.name ?? userId;
  }

  private targetBranch(branchesJson: string, stage: string): string {
    try {
      const branches = JSON.parse(branchesJson) as Record<string, string>;
      return branches[stage] || stage;
    } catch {
      return stage;
    }
  }

  private async readVersion(
    cwd: string
  ): Promise<{ versionName: string | null; versionCode: number | null }> {
    // Flutter 项目优先读取 pubspec.yaml 的 version: x.y.z+build
    try {
      const pubspec = await fs.readFile(path.join(cwd, "pubspec.yaml"), "utf8");
      const match = pubspec.match(/^version:\s*([^\s#]+)/m);
      if (match) {
        const [name, code] = match[1].split("+");
        return {
          versionName: name || null,
          versionCode: code && Number.isFinite(Number(code)) ? Number(code) : null
        };
      }
    } catch {
      // 忽略，继续尝试 package.json
    }

    try {
      const pkg = JSON.parse(
        await fs.readFile(path.join(cwd, "package.json"), "utf8")
      ) as { version?: string };
      if (pkg.version) {
        return { versionName: pkg.version, versionCode: null };
      }
    } catch {
      // 忽略
    }

    return { versionName: null, versionCode: null };
  }

  private buildEnv(
    build: BuildWithPipeline,
    cwd: string,
    targetBranch: string,
    versionName: string,
    versionCode: number,
    triggeredByName: string
  ): NodeJS.ProcessEnv {
    const app = build.pipeline.app;
    const task = build.pipeline.task;
    const requirement = task.requirement;

    const values: Record<string, string> = {
      APP_ID: app.id,
      APP_NAME: app.name,
      APP_CODE: app.code,
      PLATFORM: app.platform,
      PIPELINE_ID: build.pipeline.id,
      PIPELINE_NAME: build.pipeline.name,
      TASK_ID: task.id,
      TASK_TITLE: task.title,
      REQUIREMENT_CODE: requirement?.code ?? "",
      REQUIREMENT_TITLE: requirement?.title ?? "",
      STAGE: build.stage,
      STAGE_LABEL: STAGE_LABELS[build.stage] ?? build.stage,
      FEATURE_BRANCH: build.pipeline.branch,
      TARGET_BRANCH: targetBranch,
      MERGE_SHA: build.mergeSha ?? "",
      BUILD_ID: build.id,
      BUILD_NUMBER: String(build.buildNumber),
      VERSION_NAME: versionName,
      VERSION_CODE: String(versionCode),
      CHANNEL: build.channel ?? "",
      TRIGGERED_BY: triggeredByName,
      WORKSPACE: cwd,
      PROJECT_ROOT: projectRoot()
    };

    const env: NodeJS.ProcessEnv = { ...process.env };

    for (const [key, value] of Object.entries(values)) {
      env[key] = value;
      env[`SHIPFLOW_${key}`] = value;
    }

    return env;
  }

  private async collectArtifacts(
    build: BuildWithPipeline,
    buildId: string,
    workspace: string
  ): Promise<number> {
    const app = build.pipeline.app;
    const patterns = (app.artifactPattern ?? "")
      .split(/[\n,]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    const activePatterns = patterns.length ? patterns : [this.defaultPattern(app.artifactType)];
    const cwd = path.join(workspace, app.id);

    let matches: string[] = [];
    try {
      matches = await fg(activePatterns, {
        cwd,
        onlyFiles: true,
        dot: false,
        followSymbolicLinks: false,
        ignore: ["**/.git/**", "**/node_modules/**"]
      });
    } catch {
      matches = [];
    }

    // 多个扫描规则可能命中同一产物（如 download 与 copy 后的 build），按文件名去重
    const seen = new Set<string>();
    const limited = matches
      .filter((relative) => {
        const name = path.basename(relative);
        if (seen.has(name)) return false;
        seen.add(name);
        return true;
      })
      .slice(0, 20);
    let saved = 0;

    for (const relative of limited) {
      try {
        await this.saveRealArtifact(build, buildId, cwd, relative);
        saved += 1;
      } catch {
        continue;
      }
    }

    return saved;
  }

  private async saveRealArtifact(
    build: BuildWithPipeline,
    buildId: string,
    cwd: string,
    relative: string
  ) {
    const app = build.pipeline.app;
    const source = path.join(cwd, relative);
    const originalName = path.basename(relative);
    const ext = path.extname(originalName).replace(".", "") || app.artifactType;

    const dir = path.join(storageRoot(), "artifacts", app.id, buildId);
    await fs.mkdir(dir, { recursive: true });

    const displayName = this.displayName(
      app.code,
      build.stage,
      build.mergeSha,
      ext,
      dir
    );
    const target = path.join(dir, displayName);

    await fs.copyFile(source, target);

    const stat = await fs.stat(target);
    const sha256 = await this.hashFile(target);

    await this.prisma.artifact.create({
      data: {
        buildId,
        originalName,
        displayName,
        type: ext,
        mimeType: MIME_TYPES[ext] ?? "application/octet-stream",
        sizeBytes: stat.size,
        sha256,
        relativePath: path.posix.join(app.id, buildId, displayName)
      }
    });
  }

  private async hashFile(filePath: string): Promise<string> {
    const hash = createHash("sha256");
    const data = await fs.readFile(filePath);
    hash.update(data);
    return hash.digest("hex");
  }

  private defaultPattern(artifactType: string): string {
    return `**/*.${artifactType}`;
  }

  private displayName(
    appCode: string,
    stage: string,
    mergeSha: string | null,
    ext: string,
    dir: string
  ): string {
    const now = new Date();
    const pad2 = (value: number) => String(value).padStart(2, "0");
    const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(
      now.getDate()
    )}_${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
    const shortSha = (mergeSha ?? "unknown").slice(0, 7);
    const code = appCode.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 40) || "app";

    let name = `${code}_${stage}_${stamp}_${shortSha}.${ext}`;
    let index = 2;

    // 同名追加序号，避免同一构建内重名覆盖
    while (existsSync(path.join(dir, name))) {
      name = `${code}_${stage}_${stamp}_${shortSha}_${index}.${ext}`;
      index += 1;
    }

    return name;
  }

  async cancel(buildId: string) {
    const build = await this.prisma.build.findUnique({ where: { id: buildId } });

    if (!build) {
      throw new NotFoundException("构建不存在");
    }
    if (build.status !== "running") {
      throw new BadRequestException("只有打包中的构建可以取消");
    }

    await this.cancelRunningBuild(build);
    return { ok: true, canceled: "running" as const };
  }

  async cancelByPipeline(pipelineId: string) {
    const build = await this.prisma.build.findFirst({
      where: { pipelineId, status: "running" },
      orderBy: { createdAt: "desc" }
    });

    if (build) {
      await this.cancelRunningBuild(build);
      return { ok: true, canceled: "running" as const };
    }

    const queued = this.operationQueue.cancelQueued(pipelineId, "build");
    if (queued) {
      return { ok: true, canceled: "queued" as const, operation: queued };
    }

    throw new BadRequestException("该流水没有可取消的打包任务");
  }

  private async cancelRunningBuild(build: {
    id: string;
    startedAt: Date | null;
    logPath: string | null;
  }) {
    this.canceledBuilds.add(build.id);

    // 本地构建已启动：通知策略终止子进程，由策略回调完成取消落库
    const handler = this.cancelHandlers.get(build.id);
    if (handler) {
      handler();
      return;
    }

    // 尚未启动子进程或 Jenkins 模式：直接落库并释放队列
    const finishedAt = new Date();
    await this.prisma.build
      .update({
        where: { id: build.id },
        data: {
          status: "canceled",
          finishedAt,
          durationMs: build.startedAt
            ? finishedAt.getTime() - build.startedAt.getTime()
            : null,
          exitCode: 130,
          failReason: "构建已取消"
        }
      })
      .catch(() => undefined);

    if (build.logPath) {
      await this.appendLog(build.logPath, "构建已取消", "stderr").catch(
        () => undefined
      );
    }

    this.resolveBuild(build.id);
  }

  private async finishBuild(
    buildId: string,
    logPath: string,
    success: boolean,
    exitCode: number,
    failReason: string | null,
    status: "success" | "failed" | "canceled" = success ? "success" : "failed"
  ) {
    const build = await this.prisma.build.findUnique({
      where: { id: buildId },
      include: this.buildInclude()
    });

    if (!build) {
      this.resolveBuild(buildId);
      return;
    }

    // 已取消或已结束时不再被后续回调覆盖
    if (build.status !== "running") {
      this.resolveBuild(buildId);
      return;
    }

    const finishedAt = new Date();
    const startedAt = build.startedAt ?? finishedAt;
    const durationMs = finishedAt.getTime() - startedAt.getTime();
    const finalStatus = status ?? (success ? "success" : "failed");

    const finalMessage =
      finalStatus === "canceled"
        ? "构建已取消"
        : success
          ? "构建成功"
          : `构建失败：${failReason ?? "未知原因"}`;

    await this.appendLog(logPath, finalMessage, success ? "stdout" : "stderr");
    await this.appendLog(
      logPath,
      `退出码 ${exitCode} · 耗时 ${durationMs}ms`
    );

    const finalContent = await fs.readFile(logPath, "utf8").catch(() => "");
    const finalSize = Buffer.byteLength(finalContent, "utf8");
    const finalLines = finalContent.split("\n");
    const tail = finalLines.slice(-200).join("\n");

    await this.prisma.build.update({
      where: { id: buildId },
      data: {
        status: finalStatus,
        progress: success ? 100 : build.progress,
        finishedAt,
        durationMs,
        exitCode,
        failReason,
        logSizeBytes: finalSize,
        logTail: tail,
        logTruncated: finalLines.length > 200
      }
    });

    const pipeline = build.pipeline;

    if (success && build.stage === "qa") {
      await this.prisma.pipeline.update({
        where: { id: pipeline.id },
        data: { status: "dev_built" }
      });
    }

    await this.prisma.pipelineEvent.create({
      data: {
        pipelineId: pipeline.id,
        type:
          finalStatus === "canceled"
            ? "build_canceled"
            : success
              ? "build_succeeded"
              : "build_failed",
        toStatus: success && build.stage === "qa" ? "dev_built" : undefined,
        payloadJson: JSON.stringify({
          stage: build.stage,
          buildId,
          exitCode,
          failReason,
          status: finalStatus
        }),
        actorId: build.triggeredBy
      }
    });

    this.resolveBuild(buildId);
  }

  private async failBuild(buildId: string, reason: string) {
    const build = await this.prisma.build.findUnique({ where: { id: buildId } });
    if (!build || build.status !== "running") return;

    await this.prisma.build.update({
      where: { id: buildId },
      data: {
        status: "failed",
        failReason: reason,
        finishedAt: new Date(),
        exitCode: 1,
        durationMs: build.startedAt
          ? Date.now() - build.startedAt.getTime()
          : null
      }
    });
  }

  private async appendLog(logPath: string, message: string, stream = "stdout") {
    const line = `[${nowStamp()}] [${stream}] ${message}\n`;
    await fs.appendFile(logPath, line, "utf8");
  }

  private buildInclude() {
    return {
      pipeline: {
        include: {
          task: {
            select: {
              id: true,
              title: true,
              requirement: { select: { id: true, code: true, title: true } }
            }
          },
          app: {
            select: {
              id: true,
              name: true,
              code: true,
              platform: true,
              repo: true,
              defaultBranch: true,
              artifactType: true,
              artifactPattern: true,
              branchesJson: true,
              buildScript: true
            }
          }
        }
      },
      artifacts: { orderBy: { createdAt: "asc" } }
    } as const;
  }

  private serialize(build: BuildWithPipeline, triggeredByName: string | null = null) {
    return {
      id: build.id,
      pipelineId: build.pipelineId,
      stage: build.stage,
      stageLabel: STAGE_LABELS[build.stage] ?? build.stage,
      buildNumber: build.buildNumber,
      versionName: build.versionName,
      versionCode: build.versionCode,
      channel: build.channel,
      mergeSha: build.mergeSha,
      status: build.status,
      statusLabel: BUILD_STATUS_LABELS[build.status] ?? build.status,
      progress: build.progress,
      startedAt: build.startedAt,
      finishedAt: build.finishedAt,
      durationMs: build.durationMs,
      exitCode: build.exitCode,
      failReason: build.failReason,
      logSizeBytes: build.logSizeBytes,
      triggeredBy: build.triggeredBy,
      triggeredByName,
      createdAt: build.createdAt,
      pipeline: {
        id: build.pipeline.id,
        name: build.pipeline.name,
        branch: build.pipeline.branch,
        app: build.pipeline.app
      },
      artifacts: build.artifacts.map((artifact) => ({
        id: artifact.id,
        displayName: artifact.displayName,
        originalName: artifact.originalName,
        type: artifact.type,
        mimeType: artifact.mimeType,
        sizeBytes: artifact.sizeBytes,
        status: artifact.status,
        downloadCount: artifact.downloadCount,
        createdAt: artifact.createdAt
      }))
    };
  }

  private async triggerNames(
    builds: { triggeredBy: string | null }[]
  ): Promise<Map<string, string>> {
    const ids = Array.from(
      new Set(
        builds
          .map((build) => build.triggeredBy)
          .filter((value): value is string => Boolean(value))
      )
    );

    if (ids.length === 0) return new Map();

    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true }
    });

    return new Map(users.map((user) => [user.id, user.name]));
  }

  private nameOf(names: Map<string, string>, userId: string | null): string | null {
    if (!userId) return null;
    return names.get(userId) ?? null;
  }
}
