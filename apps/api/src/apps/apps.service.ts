import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { BRANCH_STAGES, BranchStage } from "../common/constants";
import { GitService } from "../common/git.service";
import { PrismaService } from "../prisma/prisma.service";
import { CreateAppDto, UpdateAppDto } from "./dto/app.dto";

type AppRecord = {
  id: string;
  name: string;
  platform: string;
  code: string;
  repo: string;
  defaultBranch: string;
  buildScript: string;
  artifactType: string;
  artifactPattern: string | null;
  channels: string | null;
  isComponent: boolean;
  status: string;
  branchesJson: string;
  marketConfigJson: string | null;
  machine: string;
  parentAppId?: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type AppBranches = Record<BranchStage, string>;

const DEFAULT_BRANCHES: AppBranches = {
  qa: "qa",
  uat: "uat",
  release: "release",
  master: "master"
};

@Injectable()
export class AppsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gitService: GitService
  ) {}

  async list() {
    const apps = await this.prisma.app.findMany({
      orderBy: [{ platform: "asc" }, { createdAt: "asc" }]
    });

    return apps.map((app) => this.sanitize(app));
  }

  async page(page: number, pageSize: number) {
    // 应用列表展示宿主应用与公共组件（无父应用）；应用下的私有组件在应用详情里管理
    const where = { OR: [{ isComponent: false }, { parentAppId: null }] };
    const [total, apps] = await this.prisma.$transaction([
      this.prisma.app.count({ where }),
      this.prisma.app.findMany({
        where,
        include: { _count: { select: { children: true } } },
        orderBy: [{ platform: "asc" }, { createdAt: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize
      })
    ]);

    return {
      items: apps.map((app) => this.sanitize(app, app._count.children)),
      total,
      page,
      pageSize
    };
  }

  async children(id: string) {
    const app = await this.prisma.app.findUnique({ where: { id } });
    if (!app) {
      throw new NotFoundException("应用不存在");
    }

    const rows = await this.prisma.app.findMany({
      where: { parentAppId: id },
      orderBy: { createdAt: "asc" }
    });
    return rows.map((row) => this.sanitize(row));
  }

  async listBranches(id: string): Promise<string[]> {
    const app = await this.prisma.app.findUnique({ where: { id } });
    if (!app) {
      throw new NotFoundException("应用不存在");
    }

    return this.gitService.listRecentBranches(app.id, app.repo, app.defaultBranch, 10);
  }

  async create(dto: CreateAppDto) {
    const parentAppId = dto.parentAppId?.trim() || null;
    let parent: { id: string; isComponent: boolean } | null = null;

    if (parentAppId) {
      parent = await this.prisma.app.findUnique({
        where: { id: parentAppId },
        select: { id: true, isComponent: true }
      });
      if (!parent) {
        throw new BadRequestException("父应用不存在");
      }
      if (parent.isComponent) {
        throw new BadRequestException("只有应用可以添加组件");
      }
    }

    try {
      // 挂载关系只由 parentAppId 表示，组件是否加入应用依赖由组件管理里显式维护
      const app = await this.prisma.app.create({
        data: {
          ...this.buildData(dto),
          isComponent: parentAppId ? true : Boolean(dto.isComponent),
          parentAppId
        }
      });

      return this.sanitize(app);
    } catch (error) {
      this.handleUniqueError(error);
      throw error;
    }
  }

  async update(id: string, dto: UpdateAppDto) {
    const exists = await this.prisma.app.findUnique({ where: { id } });
    if (!exists) {
      throw new NotFoundException("应用不存在");
    }

    if (dto.isComponent && !exists.isComponent) {
      const childCount = await this.prisma.app.count({
        where: { parentAppId: id }
      });
      if (childCount > 0) {
        throw new BadRequestException("该应用下还有组件，不能改为组件类型");
      }
    }

    try {
      const app = await this.prisma.app.update({
        where: { id },
        data: this.buildData(dto)
      });
      return this.sanitize(app);
    } catch (error) {
      this.handleUniqueError(error);
      throw error;
    }
  }

  async updateStatus(id: string, status: string) {
    const exists = await this.prisma.app.findUnique({ where: { id } });
    if (!exists) {
      throw new NotFoundException("应用不存在");
    }

    const app = await this.prisma.app.update({
      where: { id },
      data: { status }
    });
    return this.sanitize(app);
  }

  async remove(id: string) {
    const app = await this.prisma.app.findUnique({ where: { id } });
    if (!app) {
      throw new NotFoundException("应用不存在");
    }

    const pipelineCount = await this.prisma.pipeline.count({
      where: { appId: id }
    });
    if (pipelineCount > 0) {
      throw new BadRequestException("该应用下还有 CI 流水，请先删除相关流水");
    }

    const childCount = await this.prisma.app.count({
      where: { parentAppId: id }
    });
    if (childCount > 0) {
      throw new BadRequestException("该应用下还有组件，请先删除子组件");
    }

    // 子组件被父应用挂载属于正常关系，只拦截被其他应用额外依赖的情况
    const usedBy = await this.prisma.appComponent.count({
      where: {
        componentAppId: id,
        ...(app.parentAppId ? { NOT: { appId: app.parentAppId } } : {})
      }
    });
    if (usedBy > 0) {
      throw new BadRequestException(
        "该应用正被其他应用作为组件依赖，请先在组件管理中移除"
      );
    }

    // 应用自身的组件依赖行会按 schema 的级联规则一并删除
    await this.prisma.app.delete({ where: { id } });
    return { ok: true };
  }

  private buildData(dto: CreateAppDto) {
    return {
      name: dto.name.trim(),
      platform: dto.platform,
      code: dto.code.trim(),
      repo: dto.repo.trim(),
      defaultBranch: dto.defaultBranch?.trim() || "main",
      buildScript: dto.buildScript?.trim() || "./build_app",
      artifactType: dto.artifactType,
      artifactPattern: dto.artifactPattern?.trim() || null,
      channels: dto.channels?.trim() || null,
      marketConfigJson: this.normalizeMarketConfig(dto.marketConfig),
      isComponent: Boolean(dto.isComponent),
      branchesJson: JSON.stringify(this.normalizeBranches(dto.branches)),
      machine: dto.machine?.trim() || "builder-01"
    };
  }

  private normalizeMarketConfig(value?: string | null): string | null {
    const raw = value?.trim();
    if (!raw) return null;

    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("not object");
      }
      return JSON.stringify(parsed);
    } catch {
      throw new BadRequestException("市场配置必须是合法的 JSON 对象");
    }
  }

  private normalizeBranches(branches?: Record<string, string>): AppBranches {
    const result = { ...DEFAULT_BRANCHES };

    if (!branches) return result;

    for (const stage of BRANCH_STAGES) {
      const value = branches[stage];
      if (typeof value === "string" && value.trim()) {
        result[stage] = value.trim();
      }
    }

    return result;
  }

  private handleUniqueError(error: unknown) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      throw new ConflictException("同名同平台的应用已存在");
    }
  }

  private sanitize(app: AppRecord, componentCount?: number) {
    return {
      id: app.id,
      name: app.name,
      platform: app.platform,
      code: app.code,
      repo: app.repo,
      defaultBranch: app.defaultBranch,
      buildScript: app.buildScript,
      artifactType: app.artifactType,
      artifactPattern: app.artifactPattern,
      channels: app.channels,
      isComponent: app.isComponent,
      status: app.status,
      branches: this.parseBranches(app.branchesJson),
      marketConfig: app.marketConfigJson ?? "",
      machine: app.machine,
      parentAppId: app.parentAppId ?? null,
      componentCount: componentCount ?? 0,
      createdAt: app.createdAt,
      updatedAt: app.updatedAt
    };
  }

  private parseBranches(value: string): AppBranches {
    try {
      const parsed = JSON.parse(value) as Record<string, unknown>;
      const result = { ...DEFAULT_BRANCHES };
      for (const stage of BRANCH_STAGES) {
        if (typeof parsed[stage] === "string" && parsed[stage]) {
          result[stage] = parsed[stage] as string;
        }
      }
      return result;
    } catch {
      return { ...DEFAULT_BRANCHES };
    }
  }
}
