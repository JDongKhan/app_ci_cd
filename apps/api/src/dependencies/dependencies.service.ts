import { BadRequestException, Injectable } from "@nestjs/common";
import { pipelineStatusLabel } from "../common/pipeline-status";
import { PrismaService } from "../prisma/prisma.service";

export const DEPENDENCY_STAGES = ["qa", "uat", "release"] as const;
export type DependencyStage = (typeof DEPENDENCY_STAGES)[number];

const STAGE_STATUS: Record<DependencyStage, readonly string[]> = {
  qa: [
    "dev_merged",
    "dev_built",
    "dev_passed",
    "testing",
    "release_check",
    "release_verified",
    "done"
  ],
  uat: ["testing", "release_check", "release_verified", "done"],
  release: ["release_check", "release_verified", "done"]
};

const STAGE_LABELS: Record<DependencyStage, string> = {
  qa: "QA",
  uat: "UAT",
  release: "Release"
};

const STAGE_REQUIREMENTS: Record<DependencyStage, string> = {
  qa: "完成 QA 合并且不处于自测退回状态",
  uat: "完成 UAT 合并",
  release: "完成 Release 打包"
};

type ComponentRow = {
  appId: string;
  componentAppId: string;
  version: string | null;
  componentApp: {
    id: string;
    name: string;
    code: string;
    repo: string;
    platform: string;
  };
};

type ResolvedPipeline = {
  id: string;
  status: string;
  taskId: string;
  title: string;
};

type ResolveResult = {
  pipeline: ResolvedPipeline | null;
  scope: "task" | "other" | null;
  satisfied: boolean;
};

export interface DependencyItem {
  appId: string;
  name: string;
  code: string;
  repo: string;
  platform: string;
  version: string | null;
  depth: number;
  transitive: boolean;
  satisfied: boolean;
  reason: string | null;
  pipeline: {
    id: string;
    status: string;
    statusLabel: string;
    taskId: string;
    taskTitle: string;
    scope: "task" | "other";
  } | null;
}

export interface DependencyCheck {
  stage: DependencyStage;
  appId: string;
  taskId: string;
  satisfied: boolean;
  checked: DependencyItem[];
  skipped: DependencyItem[];
  missing: DependencyItem[];
}

@Injectable()
export class DependenciesService {
  constructor(private readonly prisma: PrismaService) {}

  normalizeStage(stage?: string): DependencyStage {
    if (stage && (DEPENDENCY_STAGES as readonly string[]).includes(stage)) {
      return stage as DependencyStage;
    }
    throw new BadRequestException("依赖检查阶段不合法");
  }

  isSatisfied(
    status: string,
    reworkFrom: string | null,
    stage: DependencyStage
  ): boolean {
    if (!STAGE_STATUS[stage].includes(status)) return false;
    // 自测退回后需要重新合并 QA，暂不视为可用依赖
    if (stage === "qa" && status === "dev_merged" && reworkFrom === "qa") {
      return false;
    }
    return true;
  }

  async check(
    appId: string,
    taskId: string,
    stage: DependencyStage
  ): Promise<DependencyCheck> {
    const rows = (await this.prisma.appComponent.findMany({
      include: { componentApp: true },
      orderBy: { createdAt: "asc" }
    })) as ComponentRow[];

    const componentMap = new Map<string, ComponentRow[]>();
    for (const row of rows) {
      const list = componentMap.get(row.appId) ?? [];
      list.push(row);
      componentMap.set(row.appId, list);
    }

    const checked: DependencyItem[] = [];
    const skipped: DependencyItem[] = [];
    const visited = new Set<string>([appId]);
    const queue: { row: ComponentRow; depth: number }[] = (
      componentMap.get(appId) ?? []
    ).map((row) => ({ row, depth: 1 }));

    while (queue.length) {
      const { row, depth } = queue.shift()!;
      const componentId = row.componentAppId;

      if (visited.has(componentId)) continue;
      visited.add(componentId);

      const resolved = await this.resolve(componentId, taskId, stage);
      const base = {
        appId: componentId,
        name: row.componentApp.name,
        code: row.componentApp.code,
        repo: row.componentApp.repo,
        platform: row.componentApp.platform,
        version: row.version,
        depth,
        transitive: depth > 1
      };

      if (resolved.pipeline) {
        checked.push({
          ...base,
          satisfied: resolved.satisfied,
          reason: resolved.satisfied
            ? null
            : this.missingReason(row.componentApp.name, stage, resolved),
          pipeline: {
            id: resolved.pipeline.id,
            status: resolved.pipeline.status,
            statusLabel: pipelineStatusLabel(resolved.pipeline.status),
            taskId: resolved.pipeline.taskId,
            taskTitle: resolved.pipeline.title,
            scope: resolved.scope ?? "other"
          }
        });
      } else {
        // 没创建流水的组件不参与校验
        skipped.push({
          ...base,
          satisfied: false,
          reason: "还没有创建流水，已跳过校验",
          pipeline: null
        });
      }

      for (const child of componentMap.get(componentId) ?? []) {
        queue.push({ row: child, depth: depth + 1 });
      }
    }

    return {
      stage,
      appId,
      taskId,
      satisfied: checked.every((item) => item.satisfied),
      checked,
      skipped,
      missing: checked.filter((item) => !item.satisfied)
    };
  }

  private async resolve(
    appId: string,
    taskId: string,
    stage: DependencyStage
  ): Promise<ResolveResult> {
    // 同任务下该组件的流水优先
    const sameTask = await this.prisma.pipeline.findMany({
      where: { taskId, appId },
      include: { task: { select: { id: true, title: true } } },
      orderBy: { updatedAt: "desc" }
    });

    const sameSatisfied = sameTask.find((pipeline) =>
      this.isSatisfied(pipeline.status, pipeline.reworkFrom, stage)
    );
    if (sameSatisfied) return this.pick(sameSatisfied, "task", true);
    if (sameTask.length) return this.pick(sameTask[0], "task", false);

    // 否则取该组件最近更新且满足当前阶段的流水
    const others = await this.prisma.pipeline.findMany({
      where: { appId, taskId: { not: taskId }, task: { deletedAt: null } },
      include: { task: { select: { id: true, title: true } } },
      orderBy: { updatedAt: "desc" }
    });

    const otherSatisfied = others.find((pipeline) =>
      this.isSatisfied(pipeline.status, pipeline.reworkFrom, stage)
    );
    if (otherSatisfied) return this.pick(otherSatisfied, "other", true);
    if (others.length) return this.pick(others[0], "other", false);

    return { pipeline: null, scope: null, satisfied: false };
  }

  private pick(
    pipeline: {
      id: string;
      status: string;
      taskId: string;
      task: { title: string };
    },
    scope: "task" | "other",
    satisfied: boolean
  ): ResolveResult {
    return {
      pipeline: {
        id: pipeline.id,
        status: pipeline.status,
        taskId: pipeline.taskId,
        title: pipeline.task.title
      },
      scope,
      satisfied
    };
  }

  private missingReason(
    name: string,
    stage: DependencyStage,
    resolved: ResolveResult
  ): string {
    if (!resolved.pipeline) {
      return `组件「${name}」还没有创建流水`;
    }

    return `组件「${name}」的流水状态为「${pipelineStatusLabel(
      resolved.pipeline.status
    )}」，未达到 ${STAGE_LABELS[stage]} 打包要求（需先${STAGE_REQUIREMENTS[stage]}）`;
  }
}
