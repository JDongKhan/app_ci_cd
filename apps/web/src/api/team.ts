import { http } from "./http";
import type { TeamOverview } from "@/types";

export async function getTeamOverview(
  weekStart?: string,
  statsRange?: "month" | "quarter"
): Promise<TeamOverview> {
  const { data } = await http.get<TeamOverview>("/team/overview", {
    params: {
      ...(weekStart ? { weekStart } : {}),
      ...(statsRange ? { statsRange } : {})
    }
  });
  return data;
}
