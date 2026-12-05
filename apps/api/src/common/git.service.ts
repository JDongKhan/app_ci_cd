import { Injectable } from "@nestjs/common";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import { workspaceRoot } from "./storage";

const execFileAsync = promisify(execFile);

function gitErrorText(error: unknown): string {
  if (error && typeof error === "object" && "stderr" in error) {
    const detail = String((error as { stderr?: unknown }).stderr || "").trim();
    if (detail) {
      return (
        detail
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
          .pop() ?? detail
      );
    }
  }
  return error instanceof Error ? error.message : "未知错误";
}

// 同一应用的克隆任务共享，避免合并与打包并发时重复克隆同一个 workspace。
const cloneLocks = new Map<string, Promise<void>>();

export type GitMergeOutcome =
  | { mode: "real"; conflict: false; sha: string; commits: number }
  | {
      mode: "real";
      conflict: true;
      files: string[];
      tempBranch: string;
    }
  | { mode: "error"; message: string };

@Injectable()
export class GitService {
  workspacePath(appId: string): string {
    return path.join(workspaceRoot(), appId);
  }

  async isReady(appId: string): Promise<boolean> {
    try {
      await fs.access(path.join(this.workspacePath(appId), ".git"));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 查询应用最近的远端分支，用于新建流水时的分支联想。
   * 只克隆到本地 workspace，不修改任何分支；失败时返回空列表。
   */
  async listRecentBranches(
    appId: string,
    repo: string,
    defaultBranch: string,
    limit = 10
  ): Promise<string[]> {
    try {
      await this.ensureWorkspace(appId, repo, defaultBranch);
      await this.git(appId, ["fetch", "--all", "--prune", "--quiet"]).catch(() => {});

      const result = await this.git(appId, [
        "for-each-ref",
        "--sort=-committerdate",
        `--count=${limit}`,
        "--format=%(refname:short)%09%(symref)",
        "refs/remotes/origin"
      ]);

      // 第二列是符号引用指向（如 origin/HEAD -> origin/master），需要排除
      const names = result.stdout
        .split("\n")
        .map((line) => line.split("\t"))
        .filter(([name, symref]) => name && name.trim() && !symref)
        .map(([name]) => name.trim().replace(/^origin\//, ""));

      return names.filter((name, index) => names.indexOf(name) === index).slice(0, limit);
    } catch {
      return [];
    }
  }

  /**
   * 确保 Feature 分支存在：远端已有则直接复用；否则从默认分支创建并推送到远端。
   */
  async ensureFeatureBranch(
    appId: string,
    repo: string,
    defaultBranch: string,
    branch: string
  ): Promise<{ created: boolean }> {
    let exists = false;
    try {
      exists = await this.remoteBranchExists(repo, branch);
    } catch (error) {
      throw new Error(`无法访问仓库 ${repo}：${gitErrorText(error)}`);
    }

    if (exists) return { created: false };

    await this.ensureWorkspace(appId, repo, defaultBranch);
    await this.git(appId, ["fetch", "--all", "--prune", "--quiet"]).catch(() => {});

    if (!(await this.refExists(appId, `origin/${branch}`))) {
      if (!(await this.refExists(appId, branch))) {
        const base = await this.firstExistingRef(appId, [
          `origin/${defaultBranch}`,
          defaultBranch,
          "origin/HEAD"
        ]);

        if (!base) {
          throw new Error(`仓库缺少默认分支 ${defaultBranch}，无法创建分支 ${branch}`);
        }

        await this.git(appId, ["branch", branch, base]);
      }
    }

    try {
      await this.git(appId, ["push", "-u", "origin", branch]);
    } catch (error) {
      throw new Error(`分支 ${branch} 推送到远端失败：${gitErrorText(error)}`);
    }

    return { created: true };
  }

  /**
   * 首次操作时按需克隆仓库；同一应用的并发请求共用一次克隆。
   * 仓库只克隆到本地 workspace；仅新建 Feature 分支时会推送到远端。
   */
  async ensureWorkspace(appId: string, repo: string, _defaultBranch: string): Promise<void> {
    if (await this.isReady(appId)) return;

    const pending = cloneLocks.get(appId);
    if (pending) return pending;

    const task = this.cloneWorkspace(appId, repo).finally(() =>
      cloneLocks.delete(appId)
    );

    cloneLocks.set(appId, task);
    return task;
  }

  async merge(
    appId: string,
    featureBranch: string,
    targetBranch: string,
    tempBranch: string,
    defaultBranch: string
  ): Promise<GitMergeOutcome> {
    if (!(await this.isReady(appId))) {
      return { mode: "error", message: "工作区未初始化，请先执行克隆" };
    }

    try {
      await this.git(appId, ["fetch", "--all", "--prune", "--quiet"]).catch(() => {});

      const featureRef = await this.resolveFeatureRef(appId, featureBranch);
      if (!featureRef) {
        return { mode: "error", message: `Feature 分支 ${featureBranch} 不存在` };
      }

      const targetRef = await this.checkoutTarget(appId, targetBranch, defaultBranch);
      if (!targetRef) {
        return { mode: "error", message: `目标分支 ${targetBranch} 不存在` };
      }

      const count = await this.git(appId, [
        "rev-list",
        "--count",
        `HEAD..${featureRef}`
      ]);
      const commits = Number(count.stdout.trim()) || 0;

      try {
        await this.git(appId, [
          "merge",
          "--no-ff",
          featureRef,
          "-m",
          `Merge branch '${featureBranch}' into ${targetBranch}`
        ]);
      } catch (error) {
        const conflicts = await this.git(appId, [
          "diff",
          "--name-only",
          "--diff-filter=U"
        ]).catch(() => ({ stdout: "" }));
        const files = conflicts.stdout.split("\n").map((line) => line.trim()).filter(Boolean);

        await this.git(appId, ["merge", "--abort"]).catch(() => {});

        if (files.length === 0) {
          const detail =
            error && typeof error === "object" && "stderr" in error
              ? String((error as { stderr?: unknown }).stderr || "").trim()
              : "";
          const lastLine = detail
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean)
            .pop();

          return {
            mode: "error",
            message: lastLine ? `Git 合并失败：${lastLine}` : "Git 合并失败，未识别到冲突文件"
          };
        }

        await this.git(appId, ["branch", "-f", tempBranch, featureRef]);

        // 冲突分支基于 Feature 创建并推送到远端，供开发拉取后合入目标分支解决冲突
        try {
          await this.git(appId, [
            "push",
            "-f",
            "-u",
            "origin",
            `${tempBranch}:${tempBranch}`
          ]);
        } catch (pushError) {
          return {
            mode: "error",
            message: `冲突分支 ${tempBranch} 推送失败：${gitErrorText(pushError)}`
          };
        }

        await this.git(appId, ["checkout", "-f", tempBranch]).catch(() => {});

        return { mode: "real", conflict: true, files, tempBranch };
      }

      const head = await this.git(appId, ["rev-parse", "HEAD"]);
      return {
        mode: "real",
        conflict: false,
        sha: head.stdout.trim(),
        commits
      };
    } catch (error) {
      return {
        mode: "error",
        message: error instanceof Error ? error.message : "Git 执行失败"
      };
    }
  }

  async mergeTemp(
    appId: string,
    tempBranch: string,
    targetBranch: string,
    defaultBranch: string
  ): Promise<GitMergeOutcome> {
    if (!(await this.isReady(appId))) {
      return { mode: "error", message: "工作区未初始化，请先执行克隆" };
    }

    try {
      await this.git(appId, ["fetch", "--all", "--prune", "--quiet"]).catch(() => {});

      const tempRef = (await this.refExists(appId, `origin/${tempBranch}`))
        ? `origin/${tempBranch}`
        : tempBranch;

      const targetRef = await this.checkoutTarget(appId, targetBranch, defaultBranch);
      if (!targetRef) {
        return { mode: "error", message: `目标分支 ${targetBranch} 不存在` };
      }

      const count = await this.git(appId, [
        "rev-list",
        "--count",
        `HEAD..${tempRef}`
      ]).catch(() => ({ stdout: "0" }));

      await this.git(appId, [
        "merge",
        "--no-ff",
        tempRef,
        "-m",
        `Merge ${tempBranch} into ${targetBranch}`
      ]);

      // 解决冲突后的目标分支同步回远端
      try {
        await this.git(appId, ["push", "origin", `${targetBranch}:${targetBranch}`]);
      } catch (pushError) {
        return {
          mode: "error",
          message: `目标分支 ${targetBranch} 推送失败：${gitErrorText(pushError)}`
        };
      }

      const head = await this.git(appId, ["rev-parse", "HEAD"]);

      return {
        mode: "real",
        conflict: false,
        sha: head.stdout.trim(),
        commits: Number(count.stdout.trim()) || 0
      };
    } catch (error) {
      await this.git(appId, ["merge", "--abort"]).catch(() => {});
      return {
        mode: "error",
        message: error instanceof Error ? error.message : "Git 合并失败"
      };
    }
  }

  private async cloneWorkspace(appId: string, repo: string) {
    if (!repo.trim()) {
      throw new Error("应用未配置 Git 仓库地址");
    }

    const target = this.workspacePath(appId);
    const root = workspaceRoot();

    await fs.mkdir(root, { recursive: true });
    // workspace 由平台管理；清理上次失败克隆留下的残留目录。
    await fs.rm(target, { recursive: true, force: true });

    try {
      await execFileAsync("git", ["clone", "--no-single-branch", repo, target], {
        maxBuffer: 8 * 1024 * 1024,
        timeout: 10 * 60 * 1000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
      });
    } catch (error) {
      await fs.rm(target, { recursive: true, force: true }).catch(() => {});

      const detail =
        error && typeof error === "object" && "stderr" in error
          ? String((error as { stderr?: unknown }).stderr || "")
          : "";

      throw new Error(
        `克隆仓库失败：${detail.trim() || (error instanceof Error ? error.message : "未知错误")}`
      );
    }

    if (!(await this.isReady(appId))) {
      throw new Error("克隆完成但未找到 .git 目录");
    }
  }

  private async remoteBranchExists(repo: string, branch: string): Promise<boolean> {
    const { stdout } = await execFileAsync(
      "git",
      ["ls-remote", "--heads", repo, `refs/heads/${branch}`],
      {
        maxBuffer: 1024 * 1024,
        timeout: 60 * 1000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
      }
    );

    return Boolean(stdout.trim());
  }

  private async resolveFeatureRef(appId: string, branch: string): Promise<string | null> {
    const candidates = [`origin/${branch}`, branch];

    for (const candidate of candidates) {
      if (await this.refExists(appId, candidate)) return candidate;
    }

    return null;
  }

  private async checkoutTarget(
    appId: string,
    branch: string,
    defaultBranch: string
  ): Promise<string | null> {
    // 目标分支优先使用本地分支：一期不推送，连续合并要累积在本地分支上。
    if (await this.refExists(appId, branch)) {
      await this.git(appId, ["checkout", "-f", branch]);
      return branch;
    }

    if (await this.refExists(appId, `origin/${branch}`)) {
      await this.git(appId, ["checkout", "-f", "-B", branch, `origin/${branch}`]);
      return branch;
    }

    const base = await this.firstExistingRef(appId, [
      `origin/${defaultBranch}`,
      defaultBranch,
      "origin/HEAD"
    ]);

    if (!base) return null;

    // 远端没有 qa / uat / release 时，从默认分支在本地创建同名分支，不推送。
    await this.git(appId, ["checkout", "-f", "-B", branch, base]);
    return branch;
  }

  private async firstExistingRef(appId: string, refs: string[]): Promise<string | null> {
    for (const ref of refs) {
      if (await this.refExists(appId, ref)) return ref;
    }
    return null;
  }

  private async refExists(appId: string, ref: string): Promise<boolean> {
    try {
      const result = await this.git(appId, [
        "rev-parse",
        "--verify",
        "--quiet",
        `${ref}^{commit}`
      ]);
      return Boolean(result.stdout.trim());
    } catch {
      return false;
    }
  }

  private git(appId: string, args: string[]) {
    return execFileAsync("git", ["-C", this.workspacePath(appId), ...args], {
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        // 服务器环境通常没有配置 git 身份，合并提交会因缺少 author 而失败
        GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME ?? "ShipFlow",
        GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL ?? "shipflow@local",
        GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME ?? "ShipFlow",
        GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL ?? "shipflow@local"
      }
    });
  }
}
