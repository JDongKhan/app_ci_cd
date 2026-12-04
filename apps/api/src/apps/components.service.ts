import {
  BadRequestException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { AuthUser } from "../common/auth-user.interface";
import { GitService } from "../common/git.service";
import { workspaceRoot } from "../common/storage";
import { PrismaService } from "../prisma/prisma.service";
import { AddComponentsDto, UpdateComponentVersionDto } from "./dto/component.dto";

const COMPONENT_APP_SELECT = {
  id: true,
  name: true,
  code: true,
  repo: true,
  platform: true,
  isComponent: true
} as const;

@Injectable()
export class ComponentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gitService: GitService
  ) {}

  async list(appId: string) {
    const app = await this.prisma.app.findUnique({ where: { id: appId } });
    if (!app) {
      throw new NotFoundException("应用不存在");
    }

    return this.listRows(appId);
  }

  async byCode(appCode: string) {
    const code = appCode?.trim();
    if (!code) {
      throw new BadRequestException("缺少 appCode");
    }

    const app = await this.prisma.app.findFirst({
      where: { code },
      orderBy: { createdAt: "asc" }
    });

    if (!app) {
      throw new NotFoundException("应用不存在");
    }

    const rows = await this.prisma.appComponent.findMany({
      where: { appId: app.id },
      include: { componentApp: { select: COMPONENT_APP_SELECT } },
      orderBy: { createdAt: "asc" }
    });

    return {
      appId: app.id,
      appCode: app.code,
      appName: app.name,
      components: rows.map((row) => ({
        name: row.componentApp.name,
        code: row.componentApp.code,
        repo: row.componentApp.repo,
        version: row.version ?? "—"
      }))
    };
  }

  async add(appId: string, dto: AddComponentsDto, user: AuthUser) {
    const app = await this.prisma.app.findUnique({ where: { id: appId } });
    if (!app) {
      throw new NotFoundException("应用不存在");
    }

    const ids = Array.from(
      new Set(dto.componentAppIds.map((id) => id.trim()).filter(Boolean))
    );

    if (!ids.length) {
      throw new BadRequestException("请选择组件应用");
    }

    const componentApps = await this.prisma.app.findMany({
      where: { id: { in: ids } }
    });

    if (componentApps.length !== ids.length) {
      throw new BadRequestException("存在不存在的组件应用");
    }
    if (componentApps.some((item) => !item.isComponent)) {
      throw new BadRequestException("所选应用不是组件应用");
    }

    const existing = await this.prisma.appComponent.findMany({
      where: { appId, componentAppId: { in: ids } },
      select: { componentAppId: true }
    });
    const existingIds = new Set(existing.map((row) => row.componentAppId));
    const toAdd = componentApps.filter((item) => !existingIds.has(item.id));

    if (toAdd.length === 0) {
      throw new BadRequestException("所选组件都已添加");
    }

    await this.assertNoCycle(appId, toAdd.map((item) => item.id));

    for (const item of toAdd) {
      const version = await this.readVersion(
        item.id,
        item.repo,
        item.defaultBranch
      );
      await this.prisma.appComponent.create({
        data: {
          appId,
          componentAppId: item.id,
          version: version ?? "—",
          createdBy: user.id
        }
      });
    }

    return this.listRows(appId);
  }

  async remove(appId: string, componentAppId: string) {
    const row = await this.prisma.appComponent.findUnique({
      where: { appId_componentAppId: { appId, componentAppId } }
    });

    if (!row) {
      throw new NotFoundException("组件不存在");
    }

    await this.prisma.$transaction([
      this.prisma.appComponent.delete({ where: { id: row.id } }),
      // 组件从应用移除后，同步清理它自身依赖其他组件的关系
      this.prisma.appComponent.deleteMany({ where: { appId: componentAppId } })
    ]);
    return this.listRows(appId);
  }

  async updateVersion(dto: UpdateComponentVersionDto) {
    const appCode = dto.appCode.trim();
    const componentCode = dto.componentCode.trim();
    const version = dto.version.trim();

    const app = await this.prisma.app.findFirst({
      where: { code: appCode },
      orderBy: { createdAt: "asc" }
    });
    if (!app) {
      throw new NotFoundException("应用不存在");
    }

    const componentApp = await this.prisma.app.findFirst({
      where: { code: componentCode, isComponent: true }
    });
    if (!componentApp) {
      throw new NotFoundException("组件应用不存在");
    }

    const row = await this.prisma.appComponent.findUnique({
      where: {
        appId_componentAppId: {
          appId: app.id,
          componentAppId: componentApp.id
        }
      }
    });
    if (!row) {
      throw new NotFoundException("该应用未关联此组件");
    }

    const updated = await this.prisma.appComponent.update({
      where: { id: row.id },
      data: { version },
      include: { componentApp: { select: COMPONENT_APP_SELECT } }
    });

    return {
      appCode: app.code,
      appName: app.name,
      componentCode: updated.componentApp.code,
      componentName: updated.componentApp.name,
      version: updated.version,
      component: updated.componentApp
    };
  }

  // 组件之间也允许互相依赖，但不能形成环
  private async assertNoCycle(appId: string, componentAppIds: string[]) {
    if (componentAppIds.includes(appId)) {
      throw new BadRequestException("应用不能依赖自身");
    }

    const rows = await this.prisma.appComponent.findMany({
      select: { appId: true, componentAppId: true }
    });

    const graph = new Map<string, string[]>();
    for (const row of rows) {
      const list = graph.get(row.appId) ?? [];
      list.push(row.componentAppId);
      graph.set(row.appId, list);
    }

    for (const id of componentAppIds) {
      const list = graph.get(appId) ?? [];
      if (!list.includes(id)) list.push(id);
      graph.set(appId, list);
    }

    for (const id of componentAppIds) {
      if (this.reachable(graph, id, appId)) {
        throw new BadRequestException("依赖关系存在循环，请检查组件依赖");
      }
    }
  }

  private reachable(
    graph: Map<string, string[]>,
    from: string,
    to: string
  ): boolean {
    const stack = [from];
    const visited = new Set<string>();

    while (stack.length) {
      const node = stack.pop()!;
      if (node === to) return true;
      if (visited.has(node)) continue;
      visited.add(node);
      for (const next of graph.get(node) ?? []) {
        stack.push(next);
      }
    }

    return false;
  }

  private async listRows(appId: string) {    const rows = await this.prisma.appComponent.findMany({
      where: { appId },
      include: { componentApp: { select: COMPONENT_APP_SELECT } },
      orderBy: { createdAt: "asc" }
    });

    return rows.map((row) => ({
      id: row.id,
      version: row.version,
      createdAt: row.createdAt,
      component: row.componentApp
    }));
  }

  private async readVersion(
    appId: string,
    repo: string,
    defaultBranch: string
  ): Promise<string | null> {
    try {
      await this.gitService.ensureWorkspace(appId, repo, defaultBranch);
      const dir = path.join(workspaceRoot(), appId);

      const pubspec = await fs
        .readFile(path.join(dir, "pubspec.yaml"), "utf8")
        .catch(() => null);
      if (pubspec) {
        const match = pubspec.match(/^version:\s*([^\s#]+)/m);
        if (match) return match[1].split("+")[0];
      }

      const pkgRaw = await fs
        .readFile(path.join(dir, "package.json"), "utf8")
        .catch(() => null);
      if (pkgRaw) {
        const pkg = JSON.parse(pkgRaw) as { version?: string };
        if (typeof pkg.version === "string" && pkg.version) {
          return pkg.version;
        }
      }
    } catch {
      return null;
    }

    return null;
  }
}
