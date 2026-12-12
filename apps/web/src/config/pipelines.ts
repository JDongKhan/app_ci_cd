import type { Pipeline } from "@/types";

export const PIPELINE_STATUS_CLASS: Record<string, string> = {
  none: "ps-none",
  dev_merging: "ps-busy",
  dev_merged: "ps-merged",
  dev_built: "ps-built",
  dev_passed: "ps-passed",
  test_merging: "ps-busy",
  testing: "ps-testing",
  release_merging: "ps-busy",
  release_check: "ps-check",
  release_verified: "ps-verified",
  accept_merging: "ps-busy",
  done: "ps-done"
};

export const CONFLICT_STATUS_CLASS = "ps-conflict";

export const PIPELINE_STAGES = [
  { key: "qa", label: "QA" },
  { key: "uat", label: "UAT" },
  { key: "release", label: "Release" },
  { key: "master", label: "master" }
] as const;

export function isConflictStatus(status: string): boolean {
  return status.endsWith("_conflict");
}

export function pipelineStatusClass(status: string): string {
  if (isConflictStatus(status)) return CONFLICT_STATUS_CLASS;
  return PIPELINE_STATUS_CLASS[status] ?? "ps-none";
}

// 最近一次 QA 打包失败且仍对应当前 QA 合并；失败后重新合并过即视为过期，可以再打包
export function failedQaBuild(pipeline: Pipeline): boolean {
  const latest = pipeline.latestBuild;
  if (!latest || latest.stage !== "qa" || latest.status !== "failed") return false;

  const qaMerges = pipeline.merges.filter(
    (merge) => merge.stage === "qa" && !merge.invalidatedAt
  );
  if (!qaMerges.length) return true;

  const latestMerge = qaMerges[qaMerges.length - 1];
  if (new Date(latestMerge.mergedAt).getTime() > new Date(latest.createdAt).getTime()) {
    return false;
  }

  return !(
    latestMerge.sha &&
    latest.mergeSha &&
    latest.mergeSha !== latestMerge.sha
  );
}

// 当前流水在任务状态下可以打包的阶段；null 表示暂不可打包
export function pipelineBuildStage(
  pipeline: Pipeline,
  taskStatus: string
): "qa" | "uat" | "release" | null {
  if (
    pipeline.status === "dev_merged" &&
    !pipeline.rework &&
    !failedQaBuild(pipeline)
  ) {
    return "qa";
  }
  if (pipeline.status === "testing" && taskStatus === "testing") return "uat";
  if (pipeline.status === "release_check") return "release";
  return null;
}
