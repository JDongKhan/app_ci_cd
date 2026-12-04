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

export async function listArtifactsPage(
  query: ArtifactPageQuery
): Promise<ArtifactPage> {
  const { data } = await http.get<ArtifactPage>("/artifacts/page", { params: query });
  return data;
}

export async function listArtifactTriggerers(): Promise<Pick<Person, "id" | "name">[]> {
  const { data } = await http.get<Pick<Person, "id" | "name">[]>("/artifacts/triggerers");
  return data;
}

export function artifactDownloadUrl(id: string): string {
  return `${__API_BASE_URL__}/artifacts/${id}/download`;
}
