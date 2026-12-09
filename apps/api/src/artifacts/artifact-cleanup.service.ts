import { Injectable, Logger, OnApplicationBootstrap } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { artifactsRoot } from "../common/storage";
import { PrismaService } from "../prisma/prisma.service";

// 制品文件保留 100 天，过期后清理文件但保留数据库记录
const RETENTION_DAYS = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class ArtifactCleanupService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ArtifactCleanupService.name);
  private running = false;

  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap() {
    void this.cleanup().catch((error) => {
      this.logger.error(`启动清理制品失败：${this.errorMessage(error)}`);
    });
  }

  @Cron("0 3 * * *")
  async handleCron() {
    await this.cleanup();
  }

  async cleanup(): Promise<{ deleted: number; retentionDays: number }> {
    if (this.running) {
      return { deleted: 0, retentionDays: RETENTION_DAYS };
    }

    this.running = true;
    try {
      const cutoff = new Date(Date.now() - RETENTION_DAYS * DAY_MS);
      const artifacts = await this.prisma.artifact.findMany({
        where: { status: "available", createdAt: { lt: cutoff } },
        select: { id: true, relativePath: true }
      });

      const root = path.resolve(artifactsRoot());
      let deleted = 0;

      for (const artifact of artifacts) {
        const fullPath = path.resolve(root, artifact.relativePath);
        if (!fullPath.startsWith(`${root}${path.sep}`)) continue;

        await fs.rm(fullPath, { force: true }).catch(() => {});
        await this.prisma.artifact.update({
          where: { id: artifact.id },
          data: { status: "deleted", deletedAt: new Date() }
        });
        await this.removeEmptyBuildDir(path.dirname(fullPath));
        deleted += 1;
      }

      if (deleted > 0) {
        this.logger.log(`已清理 ${deleted} 个超过 ${RETENTION_DAYS} 天的制品文件`);
      }

      return { deleted, retentionDays: RETENTION_DAYS };
    } finally {
      this.running = false;
    }
  }

  private async removeEmptyBuildDir(dir: string) {
    try {
      const entries = await fs.readdir(dir);
      if (entries.length === 0) {
        await fs.rmdir(dir);
      }
    } catch {
      // 目录不存在或非空时忽略
    }
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
