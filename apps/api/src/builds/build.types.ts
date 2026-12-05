export type BuildWithPipeline = {
  id: string;
  pipelineId: string;
  stage: string;
  buildNumber: number;
  versionName: string | null;
  versionCode: number | null;
  channel: string | null;
  mergeSha: string | null;
  status: string;
  progress: number;
  startedAt: Date | null;
  finishedAt: Date | null;
  durationMs: number | null;
  exitCode: number | null;
  failReason: string | null;
  logPath: string | null;
  logSizeBytes: number;
  triggeredBy: string | null;
  createdAt: Date;
  pipeline: {
    id: string;
    name: string;
    branch: string;
    appId: string;
    task: {
      id: string;
      title: string;
      requirement: { id: string; code: string; title: string } | null;
    };
    app: {
      id: string;
      name: string;
      code: string;
      platform: string;
      repo: string;
      defaultBranch: string;
      artifactType: string;
      artifactPattern: string | null;
      branchesJson: string;
      buildScript: string;
    };
  };
  artifacts: {
    id: string;
    displayName: string;
    originalName: string;
    type: string;
    mimeType: string;
    sizeBytes: number;
    status: string;
    downloadCount: number;
    createdAt: Date;
  }[];
};
