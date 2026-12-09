import {
  BadRequestException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException
} from "@nestjs/common";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { artifactsRoot } from "../common/storage";
import { PrismaService } from "../prisma/prisma.service";

export interface MarketDefinition {
  key: string;
  name: string;
  endpoint: string;
}

// 各应用市场的提交地址写死在服务端，应用侧只保存市场维度的配置信息
export const PUBLISH_MARKETS: MarketDefinition[] = [
  {
    key: "huawei",
    name: "华为应用市场",
    endpoint: "https://connect-api.cloud.huawei.com/api/publish/v2/app-submit"
  },
  {
    key: "honor",
    name: "荣耀应用市场",
    endpoint: "https://developer-api.honor.com/api/publish/v1/app/submit"
  },
  {
    key: "xiaomi",
    name: "小米应用商店",
    endpoint: "https://dev.mi.com/developer/api/app/publish"
  },
  {
    key: "oppo",
    name: "OPPO 软件商店",
    endpoint: "https://open.oppomobile.com/api/app/publish"
  },
  {
    key: "vivo",
    name: "vivo 应用商店",
    endpoint: "https://dev.vivo.com.cn/api/app/publish"
  },
  {
    key: "tencent",
    name: "腾讯应用宝",
    endpoint: "https://api.open.qq.com/app/publish"
  },
  {
    key: "qihu360",
    name: "360 手机助手",
    endpoint: "https://dev.360.cn/api/app/publish"
  },
  {
    key: "baidu",
    name: "百度手机助手",
    endpoint: "https://app.baidu.com/api/app/publish"
  }
];

type ArtifactWithBuild = {
  id: string;
  relativePath: string;
  displayName: string;
  type: string;
  status: string;
  sha256: string;
  build: {
    buildNumber: number;
    versionName: string | null;
    versionCode: number | null;
    channel: string | null;
    stage: string;
    pipeline: {
      app: {
        id: string;
        code: string;
        name: string;
        platform: string;
        marketConfigJson: string | null;
      };
    };
  };
};

export interface PublishResult {
  marketKey: string;
  marketName: string;
  status: "success" | "failed";
  message: string;
}

@Injectable()
export class MarketPublishService {
  private readonly logger = new Logger(MarketPublishService.name);

  constructor(private readonly prisma: PrismaService) {}

  async options(artifactId: string) {
    const artifact = await this.loadArtifact(artifactId);
    const missingFile = !(await this.fileExists(artifact));
    const reason =
      this.publishableReason(artifact) ??
      (missingFile ? "产物文件已不存在" : null);
    const config = this.parseConfig(artifact.build.pipeline.app.marketConfigJson);

    return {
      artifactId: artifact.id,
      appId: artifact.build.pipeline.app.id,
      appName: artifact.build.pipeline.app.name,
      publishable: reason === null,
      reason,
      markets: PUBLISH_MARKETS.filter(
        (market) => config[market.key] && config[market.key].enabled !== false
      ).map((market) => ({ key: market.key, name: market.name }))
    };
  }

  async publish(artifactId: string, marketKeys: string[]): Promise<{ items: PublishResult[] }> {
    const artifact = await this.loadArtifact(artifactId);
    const reason = this.publishableReason(artifact);
    if (reason) {
      throw new BadRequestException(reason);
    }

    await this.assertFileExists(artifact);

    const config = this.parseConfig(artifact.build.pipeline.app.marketConfigJson);
    const keys = Array.from(new Set(marketKeys.map((key) => key.trim()).filter(Boolean)));

    if (keys.length === 0) {
      throw new BadRequestException("请至少选择一个应用市场");
    }

    const invalid = keys.filter(
      (key) => !config[key] || config[key].enabled === false
    );
    if (invalid.length) {
      throw new BadRequestException(`市场未配置或已禁用：${invalid.join("、")}`);
    }

    const items: PublishResult[] = [];

    for (const key of keys) {
      const market = PUBLISH_MARKETS.find((item) => item.key === key);
      if (!market) {
        throw new BadRequestException(`不支持的市场：${key}`);
      }

      this.dispatch(market, artifact, config[key]);
      items.push({
        marketKey: market.key,
        marketName: market.name,
        status: "success",
        message: "已发起推送，暂未校验市场返回结果"
      });
    }

    return { items };
  }

  private async assertFileExists(artifact: ArtifactWithBuild) {
    const root = path.resolve(artifactsRoot());
    const fullPath = path.resolve(root, artifact.relativePath);

    if (!fullPath.startsWith(`${root}${path.sep}`)) {
      throw new NotFoundException("产物路径不合法");
    }

    try {
      await fs.access(fullPath);
    } catch {
      await this.prisma.artifact
        .update({ where: { id: artifact.id }, data: { status: "missing" } })
        .catch(() => undefined);
      throw new GoneException("产物文件已不存在");
    }
  }

  private async fileExists(artifact: ArtifactWithBuild): Promise<boolean> {
    const root = path.resolve(artifactsRoot());
    const fullPath = path.resolve(root, artifact.relativePath);
    if (!fullPath.startsWith(`${root}${path.sep}`)) return false;
    try {
      await fs.access(fullPath);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 发起市场推送后立即返回，不等待也不校验市场返回结果。
   * 各市场的接口协议和鉴权方式差异较大，后续可在这里按市场替换为正式实现。
   */
  private dispatch(
    market: MarketDefinition,
    artifact: ArtifactWithBuild,
    config: Record<string, unknown>
  ) {
    void (async () => {
      try {
        const root = path.resolve(artifactsRoot());
        const fullPath = path.resolve(root, artifact.relativePath);
        if (!fullPath.startsWith(`${root}${path.sep}`)) {
          throw new Error("产物路径不合法");
        }

        const file = await fs.readFile(fullPath);
        const app = artifact.build.pipeline.app;
        const form = new FormData();

        form.append("market", market.key);
        form.append("appId", app.id);
        form.append("appCode", app.code);
        form.append("appName", app.name);
        form.append("versionName", artifact.build.versionName ?? "");
        form.append("versionCode", String(artifact.build.versionCode ?? ""));
        form.append("buildNumber", String(artifact.build.buildNumber));
        form.append("channel", artifact.build.channel ?? "");
        form.append("sha256", artifact.sha256);
        form.append("config", JSON.stringify(config));
        form.append("file", new Blob([file]), artifact.displayName);

        const response = await fetch(market.endpoint, {
          method: "POST",
          body: form,
          signal: AbortSignal.timeout(10_000)
        });

        this.logger.log(
          `[market-publish] ${market.name} 已提交 ${artifact.displayName}，HTTP ${response.status}（未校验）`
        );
      } catch (error) {
        this.logger.warn(
          `[market-publish] ${market.name} 提交失败：${this.errorMessage(error)}`
        );
      }
    })();
  }

  private async loadArtifact(artifactId: string): Promise<ArtifactWithBuild> {
    const artifact = await this.prisma.artifact.findUnique({
      where: { id: artifactId },
      include: {
        build: {
          include: {
            pipeline: {
              include: {
                app: {
                  select: {
                    id: true,
                    code: true,
                    name: true,
                    platform: true,
                    marketConfigJson: true
                  }
                }
              }
            }
          }
        }
      }
    });

    if (!artifact || artifact.status === "deleted") {
      throw new NotFoundException("产物不存在");
    }

    return artifact as ArtifactWithBuild;
  }

  private publishableReason(artifact: ArtifactWithBuild): string | null {
    if (artifact.status !== "available") {
      return "产物文件不可用";
    }
    if (artifact.build.pipeline.app.platform !== "android") {
      return "只有安卓应用支持市场发布";
    }
    if (artifact.build.stage !== "release") {
      return "只有 Release 阶段的产物可以发布";
    }
    if (artifact.type !== "apk") {
      return "只有 APK 产物支持市场发布";
    }
    return null;
  }

  private parseConfig(value: string | null): Record<string, Record<string, unknown>> {
    if (!value) return {};

    try {
      const parsed = JSON.parse(value) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {};
      }
      return parsed as Record<string, Record<string, unknown>>;
    } catch {
      return {};
    }
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
