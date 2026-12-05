import { Injectable } from "@nestjs/common";
import type { BuildStrategy, BuildStrategyContext } from "./build-strategy.interface";

const BUILD_PROVIDER_JENKINS = "jenkins";

@Injectable()
export class JenkinsBuildStrategy implements BuildStrategy {
  readonly provider = BUILD_PROVIDER_JENKINS;

  async execute(context: BuildStrategyContext): Promise<void> {
    const { build, buildId } = context;
    const baseUrl = process.env.JENKINS_URL?.replace(/\/+$/, "");
    const job = process.env.JENKINS_JOB;
    const callbackBase =
      process.env.PUBLIC_API_URL?.replace(/\/+$/, "") ||
      "http://localhost:3000/api";

    await context.appendLog("构建开始 · 执行方式：Jenkins");
    await context.appendLog(`流水 ${build.pipeline.name} · 阶段 ${build.stage}`);
    await context.appendLog(`Feature 分支 ${build.pipeline.branch}`);
    await context.appendLog(`合并提交 ${build.mergeSha ?? "—"}`);

    if (!baseUrl || !job) {
      const message = "Jenkins 未配置：请设置 JENKINS_URL 与 JENKINS_JOB";
      await context.appendLog(message, "stderr");
      await context.complete(false, 1, message);
      return;
    }

    const callbackUrl = `${callbackBase}/builds/${buildId}/jenkins-callback`;
    const params = new URLSearchParams({
      buildId,
      pipelineId: build.pipeline.id,
      appId: build.pipeline.appId,
      appCode: build.pipeline.app.code,
      repo: build.pipeline.app.repo,
      branch: build.pipeline.branch,
      targetBranch: context.targetBranch(),
      stage: build.stage,
      mergeSha: build.mergeSha ?? "",
      versionName: build.versionName ?? "",
      versionCode: build.versionCode === null ? "" : String(build.versionCode),
      buildNumber: String(build.buildNumber),
      channel: build.channel ?? "",
      callbackUrl
    });

    const triggerUrl = `${baseUrl}/job/${encodeURIComponent(job)}/buildWithParameters?${params.toString()}`;
    const headers: Record<string, string> = {};

    if (process.env.JENKINS_USER && process.env.JENKINS_TOKEN) {
      headers.Authorization = `Basic ${Buffer.from(
        `${process.env.JENKINS_USER}:${process.env.JENKINS_TOKEN}`
      ).toString("base64")}`;
    }

    try {
      const response = await fetch(triggerUrl, { method: "POST", headers });
      if (!response.ok) {
        throw new Error(`Jenkins 返回 HTTP ${response.status}`);
      }
      const queueUrl = response.headers.get("location");
      await context.appendLog(
        `已触发 Jenkins 构建${queueUrl ? `：${queueUrl}` : ""}`
      );
      await context.appendLog("等待 Jenkins 回调更新构建状态");
      // Jenkins 异步执行，构建保持 running，等待回调完成
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "触发 Jenkins 构建失败";
      await context.appendLog(message, "stderr");
      await context.complete(false, 1, message);
    }
  }
}
