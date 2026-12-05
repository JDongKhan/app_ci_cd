import type { User } from "@/types";

export interface OrgNode {
  user: User;
  children: OrgNode[];
}
