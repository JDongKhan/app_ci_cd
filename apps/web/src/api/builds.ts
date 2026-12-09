import { http } from "./http";
import type { AppOperationWaiting, BuildLogChunk, BuildRecord, Pipeline } from "@/types";

export interface TriggerBuildPayload {
  versionName: string;
  buildNumber: number;
  channel: string;
}

export async function triggerBuild(
  pipelineId: string,
  payload: TriggerBuildPayload
): Promise<BuildRecord | AppOperationWaiting> {
  const { data } = await http.post<BuildRecord | AppOperationWaiting>(
    `/pipelines/${pipelineId}/build`,
    payload
  );
  return data;
}

export async function listTaskBuilds(taskId: string): Promise<BuildRecord[]> {
  const { data } = await http.get<BuildRecord[]>(`/tasks/${taskId}/builds`);
  return data;
}

export async function cancelBuild(buildId: string): Promise<void> {
  await http.post(`/builds/${buildId}/cancel`);
}

export async function cancelPipelineBuild(pipelineId: string): Promise<void> {
  await http.post(`/pipelines/${pipelineId}/build/cancel`);
}

export async function fetchBuildLog(
  buildId: string,
  offset = 0
): Promise<BuildLogChunk> {
  const { data } = await http.get<BuildLogChunk>(`/builds/${buildId}/log`, {
    params: { offset }
  });
  return data;
}

export async function qaVerdict(
  pipelineId: string,
  pass: boolean,
  reason?: string
): Promise<Pipeline> {
  const { data } = await http.post<Pipeline>(`/pipelines/${pipelineId}/qa-verdict`, {
    pass,
    reason
  });
  return data;
}
