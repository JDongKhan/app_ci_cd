import { http } from "./http";
import type {
  Paginated,
  Requirement,
  RequirementComment,
  RequirementOwnerOptions,
  RequirementPayload
} from "@/types";

export interface RequirementQuery {
  keyword?: string;
  priority?: string;
  devOwnerId?: string;
  ownerId?: string;
  dueStart?: string;
  dueEnd?: string;
  status?: string;
}

export async function listRequirements(query: RequirementQuery = {}): Promise<Requirement[]> {
  const { data } = await http.get<Requirement[]>("/requirements", { params: query });
  return data;
}

export interface RequirementPageQuery extends RequirementQuery {
  page: number;
  pageSize: number;
}

export async function listRequirementsPage(
  query: RequirementPageQuery
): Promise<Paginated<Requirement>> {
  const { data } = await http.get<Paginated<Requirement>>("/requirements/page", {
    params: query
  });
  return data;
}

export async function getRequirement(id: string): Promise<Requirement> {
  const { data } = await http.get<Requirement>(`/requirements/${id}`);
  return data;
}

export async function getOwnerOptions(): Promise<RequirementOwnerOptions> {
  const { data } = await http.get<RequirementOwnerOptions>("/requirements/owner-options");
  return data;
}

export async function createRequirement(payload: RequirementPayload): Promise<Requirement> {
  const { data } = await http.post<Requirement>("/requirements", payload);
  return data;
}

export async function updateRequirement(
  id: string,
  payload: RequirementPayload
): Promise<Requirement> {
  const { data } = await http.put<Requirement>(`/requirements/${id}`, payload);
  return data;
}

export interface RequirementSchedulePayload {
  devStartAt?: string | null;
  devEndAt?: string | null;
  devHours?: number | null;
  qaStartAt?: string | null;
  qaEndAt?: string | null;
  qaHours?: number | null;
}

export async function updateRequirementSchedule(
  id: string,
  payload: RequirementSchedulePayload
): Promise<Requirement> {
  const { data } = await http.put<Requirement>(`/requirements/${id}/schedule`, payload);
  return data;
}

export async function updateRequirementDelegates(
  id: string,
  payload: { devUserIds?: string[]; qaUserIds?: string[] }
): Promise<Requirement> {
  const { data } = await http.put<Requirement>(`/requirements/${id}/delegates`, payload);
  return data;
}

export async function updateRequirementQaMembers(
  id: string,
  userIds: string[]
): Promise<Requirement> {
  const { data } = await http.put<Requirement>(`/requirements/${id}/qa-members`, {
    userIds
  });
  return data;
}

export async function listMyRequirements(): Promise<Requirement[]> {
  const { data } = await http.get<Requirement[]>("/my-requirements");
  return data;
}

export async function listRequirementComments(
  requirementId: string
): Promise<RequirementComment[]> {
  const { data } = await http.get<RequirementComment[]>(
    `/requirements/${requirementId}/comments`
  );
  return data;
}

export async function createRequirementComment(
  requirementId: string,
  content: string
): Promise<RequirementComment> {
  const { data } = await http.post<RequirementComment>(
    `/requirements/${requirementId}/comments`,
    { content }
  );
  return data;
}
