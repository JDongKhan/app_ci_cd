import type { BuildWithPipeline } from "../build.types";

export interface BuildStrategyContext {
  build: BuildWithPipeline;
  buildId: string;
  logPath: string;
  appendLog(message: string, stream?: string): Promise<void>;
  complete(
    success: boolean,
    exitCode: number,
    failReason: string | null,
    status?: "success" | "failed" | "canceled"
  ): Promise<void>;
  collectArtifacts(workspace: string): Promise<number>;
  setProgress(progress: number): Promise<void>;
  updateVersion(versionName: string, versionCode: number): Promise<void>;
  isCanceled(): boolean;
  registerCancel(handler: () => void): void;
  buildEnv(input: {
    cwd: string;
    targetBranch: string;
    versionName: string;
    versionCode: number;
    triggeredByName: string;
  }): NodeJS.ProcessEnv;
  targetBranch(): string;
  readVersion(
    cwd: string
  ): Promise<{ versionName: string | null; versionCode: number | null }>;
  triggerName(): Promise<string>;
}

export interface BuildStrategy {
  readonly provider: "local" | "jenkins";
  execute(context: BuildStrategyContext): Promise<void>;
}
