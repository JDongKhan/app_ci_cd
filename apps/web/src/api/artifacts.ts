import { http } from "./http";
import type { BuildRecord, Paginated, Person } from "@/types";

export interface ArtifactQuery {
  status?: string;
  appId?: string;
  triggeredBy?: string;
  start?: string;
  end?: string;
}

export interface ArtifactPageQuery extends ArtifactQuery {
  page: number;
  pageSize: number;
}

export interface ArtifactPage extends Paginated<BuildRecord> {
  stats: { success: number; running: number; failed: number };
}

export interface MarketOption {
  key: string;
  name: string;
}

export interface PublishOptions {
  artifactId: string;
  appId: string;
  appName: string;
  publishable: boolean;
  reason: string | null;
  markets: MarketOption[];
}

export interface PublishResultItem {
  marketKey: string;
  marketName: string;
  status: "success" | "failed";
  message: string;
}

export async function listArtifactTriggerers(): Promise<Pick<Person, "id" | "name">[]> {
  const { data } = await http.get<Pick<Person, "id" | "name">[]>("/artifacts/triggerers");
  return data;
}

export async function cleanupArtifacts(): Promise<{
  deleted: number;
  retentionDays: number;
}> {
  const { data } = await http.post<{ deleted: number; retentionDays: number }>(
    "/artifacts/cleanup"
  );
  return data;
}

export async function getPublishOptions(artifactId: string): Promise<PublishOptions> {
  const { data } = await http.get<PublishOptions>(
    `/artifacts/${artifactId}/publish-options`
  );
  return data;
}

export async function publishArtifact(
  artifactId: string,
  markets: string[]
): Promise<{ items: PublishResultItem[] }> {
  const { data } = await http.post<{ items: PublishResultItem[] }>(
    `/artifacts/${artifactId}/publish`,
    { markets }
  );
  return data;
}

export async function listArtifactsPage(
  query: ArtifactPageQuery
): Promise<ArtifactPage> {
  const { data } = await http.get<ArtifactPage>("/artifacts/page", { params: query });
  return data;
}

export function artifactDownloadUrl(id: string): string {
  return `${__API_BASE_URL__}/artifacts/${id}/download`;
}
