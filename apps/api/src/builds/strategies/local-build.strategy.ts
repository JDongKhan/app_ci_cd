import { Injectable } from "@nestjs/common";
import { spawn } from "node:child_process";
import { GitService } from "../../common/git.service";
import { workspaceRoot } from "../../common/storage";
import type { BuildStrategy, BuildStrategyContext } from "./build-strategy.interface";

/**
 * 本地构建策略：在 API 所在机器的 workspace 中执行 buildScript，扫描产物并完成构建。
 */
@Injectable()
export class LocalBuildStrategy implements BuildStrategy {
  readonly provider = "local" as const;

  constructor(private readonly gitService: GitService) {}

  async execute(context: BuildStrategyContext): Promise<void> {
    const { build, buildId, logPath } = context;
    const script = build.pipeline.app.buildScript || "./build_app";

    await context.appendLog(
      `构建开始 · 流水 ${build.pipeline.name} · 阶段 ${build.stage}`
    );
    await context.appendLog(`执行方式：本地构建`);
    await context.appendLog(`Feature 分支 ${build.pipeline.branch}`);
    await context.appendLog(`合并提交 ${build.mergeSha ?? "—"}`);
    await context.appendLog(`构建脚本 ${script}`);
    await context.appendLog("检查工作区，必要时克隆仓库");

    try {
      await this.gitService.ensureWorkspace(
        build.pipeline.appId,
        build.pipeline.app.repo,
        build.pipeline.app.defaultBranch
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "克隆仓库失败";
      await context.appendLog(message, "stderr");
      await context.complete(false, 1, message);
      return;
    }

    const cwd = this.gitService.workspacePath(build.pipeline.appId);
    const workspace = workspaceRoot();

    await context.appendLog(`工作区 ${cwd}`);

    const targetBranch = context.targetBranch();
    const version = await context.readVersion(cwd);
    const versionName = build.versionName ?? version.versionName ?? "0.0.0";
    const versionCode =
      build.versionCode ?? version.versionCode ?? build.buildNumber;

    if (versionName !== build.versionName || versionCode !== build.versionCode) {
      await context.updateVersion(versionName, versionCode);
      await context.appendLog(`版本信息回填：${versionName} (${versionCode})`);
    }

    const env = context.buildEnv({
      cwd,
      targetBranch,
      versionName,
      versionCode,
      triggeredByName: await context.triggerName()
    });

    await context.appendLog(
      `构建参数：VERSION_NAME=${versionName} VERSION_CODE=${versionCode} BUILD_NUMBER=${build.buildNumber} CHANNEL=${build.channel ?? "—"}`
    );
    await context.appendLog(
      `分支参数：STAGE=${build.stage} FEATURE_BRANCH=${build.pipeline.branch} TARGET_BRANCH=${targetBranch}`
    );
    await context.appendLog(
      `需求/任务：${build.pipeline.task.requirement?.code ?? "—"} / ${build.pipeline.task.title}`
    );

    const result = await new Promise<{ code: number; timedOut: boolean }>(
      (resolve) => {
        if (context.isCanceled()) {
          resolve({ code: 130, timedOut: false });
          return;
        }

        const child = spawn("bash", ["-lc", script], { cwd, env });

        let lineCount = 0;
        let lastProgress = 5;
        const timeLimit = 30 * 60 * 1000;
        let killTimer: NodeJS.Timeout | null = null;

        const timeout = setTimeout(() => {
          child.kill("SIGKILL");
        }, timeLimit);

        context.registerCancel(() => {
          child.kill("SIGTERM");
          killTimer = setTimeout(() => {
            if (child.exitCode === null) {
              child.kill("SIGKILL");
            }
          }, 5000);
        });

        if (context.isCanceled()) {
          child.kill("SIGTERM");
        }

        const handleChunk = (stream: string) => (chunk: Buffer) => {
          const text = chunk
            .toString("utf8")
            .split("\n")
            .filter((line) => line.length > 0);
          for (const line of text) {
            lineCount += 1;
            void context.appendLog(line, stream);
          }

          const progress = Math.min(90, 10 + lineCount);
          if (progress >= lastProgress + 5) {
            lastProgress = progress;
            void context.setProgress(progress);
          }
        };

        child.stdout?.on("data", handleChunk("stdout"));
        child.stderr?.on("data", handleChunk("stderr"));

        child.on("close", (code) => {
          clearTimeout(timeout);
          if (killTimer) clearTimeout(killTimer);
          resolve({ code: code ?? 1, timedOut: code === null });
        });

        child.on("error", (error) => {
          clearTimeout(timeout);
          void context.appendLog(
            `启动构建脚本失败：${error.message}`,
            "stderr"
          );
          resolve({ code: 1, timedOut: false });
        });
      }
    );

    if (context.isCanceled()) {
      await context.complete(false, result.code ?? 130, "构建已取消", "canceled");
      return;
    }

    if (result.code !== 0) {
      await context.complete(
        false,
        result.code,
        result.timedOut ? "构建超时（30 分钟）" : `构建脚本退出码 ${result.code}`
      );
      return;
    }

    await context.appendLog("构建脚本执行成功，开始扫描产物");
    const artifacts = await context.collectArtifacts(workspace);
    await context.appendLog(`产物扫描完成：${artifacts} 个文件入库`);

    await context.complete(true, 0, null);
  }
}
