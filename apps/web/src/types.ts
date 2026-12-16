export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export type Role = "dev" | "qa" | "admin" | "pm";
export type EditableRole = Exclude<Role, "admin">;
export type Level = "l1" | "l2" | "l3";

export interface User {
  id: string;
  account: string;
  name: string;
  role: Role;
  level: Level | null;
  team: string | null;
  reportsToId: string | null;
  reportsToName: string | null;
  directReportCount: number;
  active: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface LoginResponse {
  token: string;
  user: User;
  isAdmin: boolean;
  permissions: string[];
}

export interface LoginAccount {
  account: string;
  name: string;
  role: Role;
  level: Level | null;
  team: string | null;
}

export interface MeResponse {
  user: User;
  isAdmin: boolean;
  permissions: string[];
}

export interface RolePermissionItem {
  role: EditableRole;
  level: Level;
  permissions: string[];
}

export interface RolePermissionResponse {
  items: RolePermissionItem[];
}

export interface CreateStaffPayload {
  account: string;
  password: string;
  name: string;
  role: Role;
  level?: Level | null;
  team?: string | null;
  reportsToId?: string | null;
}

export interface UpdateStaffPayload {
  name: string;
  role: Role;
  level?: Level | null;
  team?: string | null;
  reportsToId?: string | null;
  active: boolean;
}

export type AppPlatform = "android" | "ios" | "server" | "web" | "flutter";
export type ArtifactType = "apk" | "ipa" | "jar" | "war";
export type AppStatus = "online" | "offline";
export type BranchStage = "qa" | "uat" | "release" | "master";

export type AppBranches = Record<BranchStage, string>;

export interface AppRecord {
  id: string;
  name: string;
  platform: AppPlatform;
  code: string;
  repo: string;
  defaultBranch: string;
  buildScript: string;
  artifactType: ArtifactType;
  artifactPattern: string | null;
  channels: string | null;
  isComponent: boolean;
  status: AppStatus;
  branches: AppBranches;
  marketConfig: string;
  machine: string;
  parentAppId: string | null;
  componentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AppPayload {
  name: string;
  platform: AppPlatform;
  code: string;
  repo: string;
  defaultBranch?: string;
  buildScript?: string;
  artifactType: ArtifactType;
  artifactPattern?: string | null;
  channels?: string | null;
  marketConfig?: string | null;
  isComponent?: boolean;
  branches?: Partial<AppBranches>;
  machine?: string;
  parentAppId?: string | null;
}

export interface ComponentAppOption {
  id: string;
  name: string;
  code: string;
  repo: string;
  platform: AppPlatform;
  isComponent: boolean;
  parentAppId: string | null;
}

export interface AppComponentRecord {
  id: string;
  version: string | null;
  createdAt: string;
  direct?: boolean;
  via?: string[];
  component: {
    id: string;
    name: string;
    code: string;
    repo: string;
    platform: AppPlatform;
    isComponent: boolean;
  };
}

export interface ComponentVersionResponse {
  appId: string;
  appCode: string;
  appName: string;
  components: {
    name: string;
    code: string;
    repo: string;
    version: string;
    depth?: number;
    transitive?: boolean;
  }[];
}

export interface ComponentGraphNode {
  id: string;
  name: string;
  code: string;
  repo: string;
  platform: AppPlatform;
  isComponent: boolean;
  depth: number;
  version: string | null;
}

export interface ComponentGraphEdge {
  source: string;
  target: string;
  version: string | null;
}

export interface ComponentGraph {
  app: { id: string; name: string; code: string };
  nodes: ComponentGraphNode[];
  edges: ComponentGraphEdge[];
}

export type AuditAction = "create" | "update" | "delete";

export interface AuditLogRecord {
  id: string;
  actorId: string | null;
  actorName: string;
  actorAccount: string | null;
  actorRole: Role | null;
  action: AuditAction;
  module: string;
  summary: string;
  method: string;
  path: string;
  statusCode: number;
  payload: string | null;
  createdAt: string;
}

export interface AuditLogPage {
  items: AuditLogRecord[];
  total: number;
  page: number;
  pageSize: number;
}

export type RequirementPriority = "P0" | "P1" | "P2";

export interface Person {
  id: string;
  account: string;
  name: string;
  role: Role;
  level: Level | null;
  team?: string | null;
}

export interface RequirementDelegate {
  id: string;
  scope: "dev" | "qa";
  user: Person;
}

export interface RelatedRequirement {
  id: string;
  code: string;
  title: string;
  priority: RequirementPriority;
  startAt: string;
  dueAt: string;
  devStartAt: string | null;
  devEndAt: string | null;
  qaStartAt: string | null;
  qaEndAt: string | null;
  devHours: number | null;
  qaHours: number | null;
  devOwner: Person;
  qaOwner: Person;
  qaMembers: Person[];
  delegates: RequirementDelegate[];
  taskOwners: Person[];
  status: string;
  statusLabel: string;
}

export interface Requirement {
  id: string;
  code: string;
  title: string;
  description: string;
  devOwner: Person;
  qaOwner: Person;
  pmOwner: Person;
  qaMembers: Person[];
  delegates: RequirementDelegate[];
  priority: RequirementPriority;
  startAt: string;
  dueAt: string;
  devStartAt: string | null;
  devEndAt: string | null;
  qaStartAt: string | null;
  qaEndAt: string | null;
  devHours: number | null;
  qaHours: number | null;
  createdAt: string;
  updatedAt: string;
  taskCount: number;
  status: string;
  statusLabel: string;
  tasks: TaskSummary[];
  relatedRequirements: RelatedRequirement[];
}

export interface RequirementComment {
  id: string;
  content: string;
  createdAt: string;
  author: Person;
}

export type TaskStatus = "none" | "dev" | "ready" | "testing" | "release" | "done";
export type OverdueType = "dev" | "test" | null;

export interface TaskSummary {
  id: string;
  reqId: string;
  title: string;
  owner: Person;
  requirement?: { id: string; code: string; title: string };
  priority: RequirementPriority;
  status: TaskStatus;
  statusLabel: string;
  startAt: string;
  dueAt: string;
  estimatedHours: number | null;
  overdueType: OverdueType;
  pipelineCount: number;
  progress: number;
  pipelines?: Pipeline[];
}

export interface TaskCommit {
  sha: string;
  author: string;
  date: string;
  message: string;
  mergedStages?: string[];
}

export interface TaskCommitFile {
  path: string;
  additions: number | null;
  deletions: number | null;
}

export interface TaskCommitDiff extends TaskCommit {
  shortSha: string;
  email: string;
  files: TaskCommitFile[];
  diff: string;
}

export interface TeamMember {
  id: string;
  account: string;
  name: string;
  role: Role;
  level: Level | null;
  team: string | null;
}

export interface TeamScheduleItem {
  id: string;
  title: string;
  ownerId: string;
  ownerName: string;
  startAt: string;
  dueAt: string;
  status: TaskStatus;
  statusLabel: string;
  overdue: boolean;
}

export interface TeamStat {
  memberId: string;
  name: string;
  activeTasks: number;
  runningTasks: number;
  overdueTasks: number;
  completedThisMonth: number;
  estimatedHours: number;
  availableHours: number;
  idleRate: number | null;
  qaPassRate: number | null;
}

export interface TeamOverview {
  weekStart: string;
  weekEnd: string;
  statsRange: {
    type: "month" | "quarter";
    start: string;
    end: string;
    workdays: number;
    availableHours: number;
  };
  members: TeamMember[];
  summary: {
    memberCount: number;
    runningTasks: number;
    dueThisWeek: number;
    overdueTasks: number;
    estimatedHours: number;
    availableHours: number;
    idleRate: number | null;
  };
  schedule: TeamScheduleItem[];
  stats: TeamStat[];
}

export interface TaskDetail extends TaskSummary {
  description: string;
  requirement: { id: string; code: string; title: string };
  statusAt: string | null;
  statusBy: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  pipelines: Pipeline[];
  componentPipelineCount: number;
}

export interface PipelineMerge {
  id: string;
  stage: string;
  fromBranch: string;
  toBranch: string;
  sha: string;
  commits: number;
  operatorId: string | null;
  mergedAt: string;
  invalidatedAt: string | null;
  invalidatedReason: string | null;
}

export interface PipelineConflict {
  id: string;
  stage: string;
  tempBranch: string;
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  files: string[];
}

export interface PipelineEvent {
  id: string;
  type: string;
  fromStatus: string | null;
  toStatus: string | null;
  payload: Record<string, unknown> | null;
  actorId: string | null;
  createdAt: string;
}

export type AppOperationStatus = "queued" | "running" | "success" | "failed" | "canceled";

export interface AppOperation {
  id: string;
  appId: string;
  pipelineId: string;
  type: "merge" | "resolve" | "build";
  stage?: string;
  status: AppOperationStatus;
  message?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface AppOperationWaiting {
  waiting: true;
  operation: AppOperation;
}

export interface Pipeline {
  id: string;
  taskId: string;
  appId: string;
  name: string;
  branch: string;
  status: string;
  statusLabel: string;
  progress: number;
  operation: AppOperation | null;
  latestBuild: {
    id: string;
    stage: string;
    status: string;
    statusLabel: string;
    progress: number;
    buildNumber: number;
    versionName: string | null;
    versionCode: number | null;
    channel: string | null;
    mergeSha: string | null;
    failReason: string | null;
    createdAt: string;
  } | null;
  app: {
    id: string;
    name: string;
    platform: AppPlatform;
    artifactType: ArtifactType;
    repo: string;
    channels: string | null;
    isComponent: boolean;
    branches: AppBranches;
  };
  rework: { from: string; reason: string | null; by: string | null; at: string | null } | null;
  merges: PipelineMerge[];
  conflicts: PipelineConflict[];
  events: PipelineEvent[];
  createdAt: string;
  updatedAt: string;
}

export interface PipelinePayload {
  appId: string;
  name?: string;
  branch: string;
}

export type DependencyStage = "qa" | "uat" | "release";

export interface PipelineDependencyItem {
  appId: string;
  name: string;
  code: string;
  repo: string;
  platform: AppPlatform;
  version: string | null;
  depth: number;
  transitive: boolean;
  satisfied: boolean;
  reason: string | null;
  pipeline: {
    id: string;
    status: string;
    statusLabel: string;
    taskId: string;
    taskTitle: string;
    scope: "task" | "other";
  } | null;
}

export interface PipelineDependencyCheck {
  stage: DependencyStage;
  appId: string;
  taskId: string;
  satisfied: boolean;
  checked: PipelineDependencyItem[];
  skipped: PipelineDependencyItem[];
  missing: PipelineDependencyItem[];
}

export interface ArtifactInfo {
  id: string;
  displayName: string;
  originalName: string;
  type: string;
  mimeType: string;
  sizeBytes: number;
  status: string;
  downloadCount: number;
  createdAt: string;
}

export interface BuildRecord {
  id: string;
  pipelineId: string;
  stage: string;
  stageLabel: string;
  buildNumber: number;
  versionName: string | null;
  versionCode: number | null;
  channel: string | null;
  mergeSha: string | null;
  status: string;
  statusLabel: string;
  progress: number;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  exitCode: number | null;
  failReason: string | null;
  logSizeBytes: number;
  triggeredBy: string | null;
  triggeredByName: string | null;
  createdAt: string;
  pipeline: {
    id: string;
    name: string;
    branch: string;
    app: {
      id: string;
      name: string;
      platform: AppPlatform;
      artifactType: ArtifactType;
      buildScript: string;
    };
  };
  artifacts: ArtifactInfo[];
}

export interface BuildLogChunk {
  content: string;
  nextOffset: number;
  size: number;
  status: string;
}

export interface TaskPayload {
  reqId?: string;
  title: string;
  description?: string | null;
  ownerId?: string;
  priority: RequirementPriority;
  startAt: string;
  dueAt: string;
  estimatedHours?: number | null;
}

export interface RequirementPayload {
  code?: string;
  title: string;
  description?: string | null;
  devOwnerId: string;
  qaOwnerId: string;
  pmOwnerId: string;
  priority: RequirementPriority;
  startAt?: string;
  dueAt: string;
  relatedRequirementIds?: string[];
}

export interface RequirementOwnerOptions {
  dev: Person[];
  qa: Person[];
  pm: Person[];
}
