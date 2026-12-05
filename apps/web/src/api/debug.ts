import { http } from "./http";
import type { AppOperation } from "@/types";

export type DebugOperationType = "merge" | "resolve" | "build";

export interface DebugOperationResult {
  waiting: true;
  operation: AppOperation;
  app: { id: string; name: string };
}

export async function triggerDebugOperation(
  appId: string,
  type: DebugOperationType
): Promise<DebugOperationResult> {
  const { data } = await http.post<DebugOperationResult>(
    `/debug/apps/${appId}/operations`,
    { type }
  );
  return data;
}

export async function getDebugOperation(id: string): Promise<AppOperation> {
  const { data } = await http.get<AppOperation>(`/debug/operations/${id}`);
  return data;
}
