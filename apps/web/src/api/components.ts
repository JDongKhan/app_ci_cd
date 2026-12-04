import { http } from "./http";
import type {
  AppComponentRecord,
  ComponentAppOption,
  ComponentGraph,
  ComponentVersionResponse
} from "@/types";

// appId 有值时查询该应用的私有组件 + 公共组件；无值时查询全部组件
export async function listComponentApps(
  appId?: string
): Promise<ComponentAppOption[]> {
  const { data } = await http.get<ComponentAppOption[]>("/components/apps", {
    params: appId ? { appId } : undefined
  });
  return data;
}

export async function listAppComponents(
  appId: string,
  directOnly = false
): Promise<AppComponentRecord[]> {
  const { data } = await http.get<AppComponentRecord[]>(
    `/apps/${appId}/components`,
    { params: directOnly ? { direct: "true" } : undefined }
  );
  return data;
}

export async function fetchComponentGraph(
  appId: string
): Promise<ComponentGraph> {
  const { data } = await http.get<ComponentGraph>(
    `/apps/${appId}/components/graph`
  );
  return data;
}

export interface ComponentGraphEdgePayload {
  source: string;
  target: string;
}

export interface SaveComponentGraphPayload {
  addEdges: ComponentGraphEdgePayload[];
  removeEdges: ComponentGraphEdgePayload[];
}

export async function saveComponentGraph(
  appId: string,
  payload: SaveComponentGraphPayload
): Promise<ComponentGraph> {
  const { data } = await http.put<ComponentGraph>(
    `/apps/${appId}/components/graph`,
    payload
  );
  return data;
}

export async function addAppComponents(
  appId: string,
  componentAppIds: string[]
): Promise<AppComponentRecord[]> {
  const { data } = await http.post<AppComponentRecord[]>(
    `/apps/${appId}/components`,
    { componentAppIds }
  );
  return data;
}

export async function addAppComponentWithDependencies(
  appId: string,
  componentAppId: string,
  dependencyAppIds: string[]
): Promise<AppComponentRecord[]> {
  const { data } = await http.post<AppComponentRecord[]>(
    `/apps/${appId}/components/with-dependencies`,
    { componentAppId, dependencyAppIds }
  );
  return data;
}

export async function updateComponentDependencies(
  appId: string,
  componentAppId: string,
  dependencyAppIds: string[]
): Promise<AppComponentRecord[]> {
  const { data } = await http.put<AppComponentRecord[]>(
    `/apps/${appId}/components/${componentAppId}/dependencies`,
    { dependencyAppIds }
  );
  return data;
}

export async function removeAppComponent(
  appId: string,
  componentAppId: string
): Promise<AppComponentRecord[]> {
  const { data } = await http.delete<AppComponentRecord[]>(
    `/apps/${appId}/components/${componentAppId}`
  );
  return data;
}

export async function fetchComponentVersions(
  appCode: string
): Promise<ComponentVersionResponse> {
  const { data } = await http.get<ComponentVersionResponse>("/components", {
    params: { appCode }
  });
  return data;
}
