import { http } from "./http";
import type { AppPayload, AppRecord, AppStatus, Paginated } from "@/types";

export async function listApps(): Promise<AppRecord[]> {
  const { data } = await http.get<AppRecord[]>("/apps");
  return data;
}

export async function listAppsPage(
  page: number,
  pageSize: number
): Promise<Paginated<AppRecord>> {
  const { data } = await http.get<Paginated<AppRecord>>("/apps/page", {
    params: { page, pageSize }
  });
  return data;
}

export async function listAppChildren(appId: string): Promise<AppRecord[]> {
  const { data } = await http.get<AppRecord[]>(`/apps/${appId}/children`);
  return data;
}

export async function listAppBranches(appId: string): Promise<string[]> {
  const { data } = await http.get<string[]>(`/apps/${appId}/branches`);
  return data;
}

export async function createApp(payload: AppPayload): Promise<AppRecord> {
  const { data } = await http.post<AppRecord>("/apps", payload);
  return data;
}

export async function updateApp(id: string, payload: AppPayload): Promise<AppRecord> {
  const { data } = await http.put<AppRecord>(`/apps/${id}`, payload);
  return data;
}

export async function updateAppStatus(
  id: string,
  status: AppStatus
): Promise<AppRecord> {
  const { data } = await http.put<AppRecord>(`/apps/${id}/status`, { status });
  return data;
}

export async function deleteApp(id: string): Promise<void> {
  await http.delete(`/apps/${id}`);
}
