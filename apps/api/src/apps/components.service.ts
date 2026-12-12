import {
  BadRequestException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { AuthUser } from "../common/auth-user.interface";
import { GitService } from "../common/git.service";
import { workspaceRoot } from "../common/storage";
import { PrismaService } from "../prisma/prisma.service";
import {
  AddComponentWithDependenciesDto,
  AddComponentsDto,
  RegisterAppDto,
  RegisterAppsDto,
  SaveComponentGraphDto,
  SyncComponentDependenciesDto,
  UpdateComponentVersionDto
} from "./dto/component.dto";

const COMPONENT_APP_SELECT = {
  id: true,
  name: true,
  code: true,
  repo: true,
  platform: true,
  isComponent: true
} as const;

const DEFAULT_BRANCHES = {
  qa: "qa",
  uat: "uat",
  release: "release",
  master: "master"
};

// 接入脚本只声明平台与产物可选项时，按平台给出默认产物类型
const DEFAULT_ARTIFACT_TYPE: Record<string, string> = {
  android: "apk",
  ios: "ipa",
  server: "jar",
  web: "war",
  flutter: "apk"
};

@Injectable()
export class ComponentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gitService: GitService
  ) {}

  // 查询可选组件：传 appId 时返回该应用的私有组件 + 公共组件；不传时返回全部组件
  async componentApps(appId?: string) {
    if (appId) {
      const app = await this.prisma.app.findUnique({
        where: { id: appId },
        select: { id: true }
      });
      if (!app) {
        throw new NotFoundException("应用不存在");
      }
    }

    const rows = await this.prisma.app.findMany({
      where: {
        isComponent: true,
        status: "online",
        ...(appId ? { OR: [{ parentAppId: null }, { parentAppId: appId }] } : {})
      },
      orderBy: [{ platform: "asc" }, { createdAt: "asc" }]
    });

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      code: row.code,
      repo: row.repo,
      platform: row.platform,
      isComponent: row.isComponent,
      parentAppId: row.parentAppId
    }));
  }

  // 组件列表展示应用依赖图中的全部组件（直接 + 间接），并标注来源
  async list(appId: string, directOnly = false) {
    const app = await this.prisma.app.findUnique({ where: { id: appId } });
    if (!app) {
      throw new NotFoundException("应用不存在");
    }

    if (directOnly) {
      return this.listRows(appId);
    }

    const rows = await this.prisma.appComponent.findMany({
      where: { componentApp: { status: "online" } },
      include: { componentApp: { select: COMPONENT_APP_SELECT } },
      orderBy: { createdAt: "asc" }
    });

    const adjacency = new Map<string, typeof rows>();
    for (const row of rows) {
      const list = adjacency.get(row.appId) ?? [];
      list.push(row);
      adjacency.set(row.appId, list);
    }

    const nameMap = new Map<string, string>([[app.id, app.name]]);
    for (const row of rows) {
      nameMap.set(row.componentApp.id, row.componentApp.name);
    }

    const items: {
      id: string;
      version: string | null;
      createdAt: Date;
      component: (typeof rows)[number]["componentApp"];
      direct: boolean;
      via: string[];
    }[] = [];
    const index = new Map<string, (typeof items)[number]>();
    const visited = new Set<string>([app.id]);
    const queue: string[] = [app.id];

    while (queue.length) {
      const current = queue.shift()!;
      const isDirect = current === app.id;

      for (const row of adjacency.get(current) ?? []) {
        const existing = index.get(row.componentAppId);
        if (existing) {
          if (isDirect) {
            existing.direct = true;
          } else {
            const parentName = nameMap.get(current) ?? current;
            if (!existing.via.includes(parentName)) {
              existing.via.push(parentName);
            }
          }
          continue;
        }

        const item = {
          id: row.id,
          version: row.version,
          createdAt: row.createdAt,
          component: row.componentApp,
          direct: isDirect,
          via: isDirect ? [] : [nameMap.get(current) ?? current]
        };
        items.push(item);
        index.set(row.componentAppId, item);

        if (!visited.has(row.componentAppId)) {
          visited.add(row.componentAppId);
          queue.push(row.componentAppId);
        }
      }
    }

    return items.sort((a, b) => {
      if (a.direct !== b.direct) return a.direct ? -1 : 1;
      return a.component.name.localeCompare(b.component.name, "zh-CN");
    });
  }

  // 返回应用下所有组件及其传递依赖的图结构
  async graph(appId: string) {
    const app = await this.prisma.app.findUnique({ where: { id: appId } });
    if (!app) {
      throw new NotFoundException("应用不存在");
    }

    const rows = await this.prisma.appComponent.findMany({
      where: { componentApp: { status: "online" } },
      include: { componentApp: { select: COMPONENT_APP_SELECT } },
      orderBy: { createdAt: "asc" }
    });

    const adjacency = new Map<string, typeof rows>();
    for (const row of rows) {
      const list = adjacency.get(row.appId) ?? [];
      list.push(row);
      adjacency.set(row.appId, list);
    }

    const nodes = [
      {
        id: app.id,
        name: app.name,
        code: app.code,
        repo: app.repo,
        platform: app.platform,
        isComponent: app.isComponent,
        depth: 0,
        version: null as string | null
      }
    ];
    const edges: { source: string; target: string; version: string | null }[] = [];
    const visited = new Set<string>([app.id]);
    const queue: { appId: string; depth: number }[] = [{ appId, depth: 0 }];

    while (queue.length) {
      const current = queue.shift()!;
      for (const row of adjacency.get(current.appId) ?? []) {
        edges.push({
          source: current.appId,
          target: row.componentAppId,
          version: row.version
        });

        if (visited.has(row.componentAppId)) continue;
        visited.add(row.componentAppId);

        nodes.push({
          id: row.componentApp.id,
          name: row.componentApp.name,
          code: row.componentApp.code,
          repo: row.componentApp.repo,
          platform: row.componentApp.platform,
          isComponent: row.componentApp.isComponent,
          depth: current.depth + 1,
          version: row.version
        });
        queue.push({ appId: row.componentAppId, depth: current.depth + 1 });
      }
    }

    return {
      app: { id: app.id, name: app.name, code: app.code },
      nodes,
      edges
    };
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
      where: { componentApp: { status: "online" } },
      include: { componentApp: { select: COMPONENT_APP_SELECT } },
      orderBy: { createdAt: "asc" }
    });

    // 与组件列表保持一致：返回直接依赖 + 传递依赖
    const adjacency = new Map<string, typeof rows>();
    for (const row of rows) {
      const list = adjacency.get(row.appId) ?? [];
      list.push(row);
      adjacency.set(row.appId, list);
    }

    const components: {
      name: string;
      code: string;
      repo: string;
      version: string;
      depth: number;
      transitive: boolean;
    }[] = [];
    const visited = new Set<string>([app.id]);
    const queue = (adjacency.get(app.id) ?? []).map((row) => ({
      row,
      depth: 1
    }));

    while (queue.length) {
      const { row, depth } = queue.shift()!;
      if (visited.has(row.componentAppId)) continue;
      visited.add(row.componentAppId);

      components.push({
        name: row.componentApp.name,
        code: row.componentApp.code,
        repo: row.componentApp.repo,
        version: row.version ?? "—",
        depth,
        transitive: depth > 1
      });

      for (const child of adjacency.get(row.componentAppId) ?? []) {
        queue.push({ row: child, depth: depth + 1 });
      }
    }

    return {
      appId: app.id,
      appCode: app.code,
      appName: app.name,
      components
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

    await this.assertNoCycles(
      toAdd.map((item) => ({ appId, componentAppId: item.id }))
    );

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

  // 一次性提交「应用 → 组件」以及「组件 → 依赖组件」，任一关系成环则整体拒绝
  async addWithDependencies(
    appId: string,
    dto: AddComponentWithDependenciesDto,
    user: AuthUser
  ) {
    const app = await this.prisma.app.findUnique({ where: { id: appId } });
    if (!app) {
      throw new NotFoundException("应用不存在");
    }

    const componentId = dto.componentAppId.trim();
    if (!componentId) {
      throw new BadRequestException("请选择组件应用");
    }
    if (componentId === appId) {
      throw new BadRequestException("应用不能依赖自身");
    }

    const component = await this.prisma.app.findUnique({
      where: { id: componentId }
    });
    if (!component) {
      throw new BadRequestException("组件应用不存在");
    }
    if (!component.isComponent) {
      throw new BadRequestException("所选应用不是组件应用");
    }

    const depIds = Array.from(
      new Set((dto.dependencyAppIds ?? []).map((id) => id.trim()).filter(Boolean))
    ).filter((id) => id !== componentId && id !== appId);

    const depApps = depIds.length
      ? await this.prisma.app.findMany({ where: { id: { in: depIds } } })
      : [];

    if (depApps.length !== depIds.length) {
      throw new BadRequestException("存在不存在的组件应用");
    }
    if (depApps.some((item) => !item.isComponent)) {
      throw new BadRequestException("依赖的应用不是组件应用");
    }

    const existingHost = await this.prisma.appComponent.findUnique({
      where: { appId_componentAppId: { appId, componentAppId: componentId } }
    });
    if (existingHost) {
      throw new BadRequestException("该组件已添加");
    }

    const existingDeps = depIds.length
      ? await this.prisma.appComponent.findMany({
          where: { appId: componentId, componentAppId: { in: depIds } },
          select: { componentAppId: true }
        })
      : [];
    const existingDepIds = new Set(existingDeps.map((row) => row.componentAppId));
    const newDeps = depApps.filter((item) => !existingDepIds.has(item.id));

    // 统一按「拟新增的关系」做环检测，避免先加组件再加依赖时产生半成品数据
    await this.assertNoCycles([
      { appId, componentAppId: componentId },
      ...newDeps.map((item) => ({
        appId: componentId,
        componentAppId: item.id
      }))
    ]);

    const hostVersion = await this.readVersion(
      component.id,
      component.repo,
      component.defaultBranch
    );

    const depRows: {
      appId: string;
      componentAppId: string;
      version: string;
      createdBy: string;
    }[] = [];

    for (const item of newDeps) {
      const version = await this.readVersion(
        item.id,
        item.repo,
        item.defaultBranch
      );
      depRows.push({
        appId: componentId,
        componentAppId: item.id,
        version: version ?? "—",
        createdBy: user.id
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.appComponent.create({
        data: {
          appId,
          componentAppId: componentId,
          version: hostVersion ?? "—",
          createdBy: user.id
        }
      });

      for (const row of depRows) {
        await tx.appComponent.create({ data: row });
      }
    });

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

  // 编辑单个组件的依赖关系：只替换该组件的出边，保留已有关系的版本
  async updateDependencies(
    appId: string,
    componentAppId: string,
    dependencyAppIds: string[],
    user: AuthUser
  ) {
    const host = await this.prisma.app.findUnique({ where: { id: appId } });
    if (!host) {
      throw new NotFoundException("应用不存在");
    }

    const component = await this.prisma.app.findUnique({
      where: { id: componentAppId }
    });
    if (!component) {
      throw new NotFoundException("组件不存在");
    }
    if (!component.isComponent) {
      throw new BadRequestException("所选应用不是组件应用");
    }

    const allRows = await this.prisma.appComponent.findMany({
      select: { appId: true, componentAppId: true }
    });
    if (!this.collectReachable(appId, allRows).has(componentAppId)) {
      throw new BadRequestException("该组件不在当前应用的依赖图中");
    }

    const depIds = Array.from(
      new Set(dependencyAppIds.map((id) => id.trim()).filter(Boolean))
    ).filter((id) => id !== componentAppId);

    const depApps = depIds.length
      ? await this.prisma.app.findMany({ where: { id: { in: depIds } } })
      : [];

    if (depApps.length !== depIds.length) {
      throw new BadRequestException("存在不存在的组件应用");
    }
    if (depApps.some((item) => !item.isComponent)) {
      throw new BadRequestException("依赖的应用不是组件应用");
    }

    const existing = await this.prisma.appComponent.findMany({
      where: { appId: componentAppId },
      select: { componentAppId: true }
    });
    const existingIds = new Set(existing.map((row) => row.componentAppId));
    const removeIds = Array.from(existingIds).filter((id) => !depIds.includes(id));
    const addApps = depApps.filter((item) => !existingIds.has(item.id));

    const removeSet = new Set(removeIds.map((id) => `${componentAppId}|${id}`));
    const finalEdges = allRows
      .map((row) => ({
        appId: row.appId,
        componentAppId: row.componentAppId
      }))
      .filter((edge) => !removeSet.has(`${edge.appId}|${edge.componentAppId}`));
    for (const item of addApps) {
      finalEdges.push({ appId: componentAppId, componentAppId: item.id });
    }
    this.assertAcyclic(finalEdges);

    const createRows: {
      appId: string;
      componentAppId: string;
      version: string;
      createdBy: string;
    }[] = [];
    for (const item of addApps) {
      const version = await this.readVersion(
        item.id,
        item.repo,
        item.defaultBranch
      );
      createRows.push({
        appId: componentAppId,
        componentAppId: item.id,
        version: version ?? "—",
        createdBy: user.id
      });
    }

    await this.prisma.$transaction(async (tx) => {
      if (removeIds.length) {
        await tx.appComponent.deleteMany({
          where: {
            appId: componentAppId,
            componentAppId: { in: removeIds }
          }
        });
      }
      for (const row of createRows) {
        await tx.appComponent.create({ data: row });
      }
    });

    return this.listRows(appId);
  }

  // 图形化编辑依赖：一次性提交新增与删除的关系，后端做环与可达性校验
  async saveGraph(appId: string, dto: SaveComponentGraphDto, user: AuthUser) {
    const app = await this.prisma.app.findUnique({ where: { id: appId } });
    if (!app) {
      throw new NotFoundException("应用不存在");
    }

    const normalize = (
      edges: { source: string; target: string }[] | undefined
    ) => {
      const map = new Map<string, { source: string; target: string }>();
      for (const edge of edges ?? []) {
        const source = edge?.source?.trim();
        const target = edge?.target?.trim();
        if (!source || !target) {
          throw new BadRequestException("依赖关系参数不完整");
        }
        if (source === target) {
          throw new BadRequestException("应用不能依赖自身");
        }
        map.set(`${source}|${target}`, { source, target });
      }
      return Array.from(map.values());
    };

    const addEdges = normalize(dto.addEdges);
    const removeEdges = normalize(dto.removeEdges);

    if (!addEdges.length && !removeEdges.length) {
      return this.graph(appId);
    }

    const relatedIds = Array.from(
      new Set(
        [...addEdges, ...removeEdges].flatMap((edge) => [
          edge.source,
          edge.target
        ])
      )
    );
    const related = await this.prisma.app.findMany({
      where: { id: { in: relatedIds } }
    });
    if (related.length !== relatedIds.length) {
      throw new BadRequestException("存在不存在的应用");
    }
    const appMap = new Map(related.map((item) => [item.id, item]));

    for (const edge of addEdges) {
      const source = appMap.get(edge.source)!;
      const target = appMap.get(edge.target)!;
      if (edge.source !== appId && !source.isComponent) {
        throw new BadRequestException("依赖来源必须是应用或组件");
      }
      if (!target.isComponent) {
        throw new BadRequestException(`「${target.name}」不是组件应用`);
      }
    }

    const rows = await this.prisma.appComponent.findMany({
      select: { appId: true, componentAppId: true }
    });
    const keyOf = (source: string, target: string) => `${source}|${target}`;
    const existingKeys = new Set(
      rows.map((row) => keyOf(row.appId, row.componentAppId))
    );
    const removeKeys = new Set(
      removeEdges.map((edge) => keyOf(edge.source, edge.target))
    );

    const finalEdges = new Map<string, { appId: string; componentAppId: string }>();
    for (const row of rows) {
      const key = keyOf(row.appId, row.componentAppId);
      if (!removeKeys.has(key)) {
        finalEdges.set(key, {
          appId: row.appId,
          componentAppId: row.componentAppId
        });
      }
    }
    for (const edge of addEdges) {
      finalEdges.set(keyOf(edge.source, edge.target), {
        appId: edge.source,
        componentAppId: edge.target
      });
    }

    this.assertAcyclic(Array.from(finalEdges.values()));

    const reachable = this.collectReachable(
      appId,
      Array.from(finalEdges.values())
    );
    for (const edge of addEdges) {
      if (!reachable.has(edge.source)) {
        throw new BadRequestException("请先把组件连接到应用，再设置依赖关系");
      }
    }

    const toCreate = addEdges.filter(
      (edge) => !existingKeys.has(keyOf(edge.source, edge.target))
    );
    const createRows: {
      appId: string;
      componentAppId: string;
      version: string;
      createdBy: string;
    }[] = [];

    for (const edge of toCreate) {
      const component = appMap.get(edge.target)!;
      const version = await this.readVersion(
        component.id,
        component.repo,
        component.defaultBranch
      );
      createRows.push({
        appId: edge.source,
        componentAppId: edge.target,
        version: version ?? "—",
        createdBy: user.id
      });
    }

    await this.prisma.$transaction(async (tx) => {
      for (const edge of removeEdges) {
        await tx.appComponent.deleteMany({
          where: { appId: edge.source, componentAppId: edge.target }
        });
      }
      for (const row of createRows) {
        await tx.appComponent.create({ data: row });
      }
    });

    return this.graph(appId);
  }

  private assertAcyclic(edges: { appId: string; componentAppId: string }[]) {
    const graph = new Map<string, string[]>();
    for (const edge of edges) {
      const list = graph.get(edge.appId) ?? [];
      list.push(edge.componentAppId);
      graph.set(edge.appId, list);
    }

    const state = new Map<string, 1 | 2>();
    const visit = (node: string): boolean => {
      if (state.get(node) === 1) return true;
      if (state.get(node) === 2) return false;
      state.set(node, 1);
      for (const next of graph.get(node) ?? []) {
        if (visit(next)) return true;
      }
      state.set(node, 2);
      return false;
    };

    for (const node of graph.keys()) {
      if (visit(node)) {
        throw new BadRequestException("依赖关系存在循环，请检查组件依赖");
      }
    }
  }

  private collectReachable(
    appId: string,
    edges: { appId: string; componentAppId: string }[]
  ): Set<string> {
    const graph = new Map<string, string[]>();
    for (const edge of edges) {
      const list = graph.get(edge.appId) ?? [];
      list.push(edge.componentAppId);
      graph.set(edge.appId, list);
    }

    const reachable = new Set<string>([appId]);
    const stack = [appId];
    while (stack.length) {
      const current = stack.pop()!;
      for (const next of graph.get(current) ?? []) {
        if (!reachable.has(next)) {
          reachable.add(next);
          stack.push(next);
        }
      }
    }

    return reachable;
  }

  // 供接入脚本批量注册项目中的主工程与组件：按 code 判重，已注册的跳过，可重复执行
  async registerApps(dto: RegisterAppsDto) {
    const declarations = new Map<string, RegisterAppDto>();
    const skipped: { code: string; name: string; reason: string }[] = [];

    for (const item of dto.apps) {
      const code = item.code.trim();
      if (declarations.has(code)) {
        skipped.push({
          code,
          name: item.name.trim(),
          reason: "本次请求内重复声明，已忽略"
        });
        continue;
      }
      declarations.set(code, { ...item, code });
    }

    const existing = await this.prisma.app.findMany({
      where: { code: { in: Array.from(declarations.keys()) } },
      select: { code: true }
    });
    const existingCodes = new Set(existing.map((row) => row.code));

    const created: {
      id: string;
      code: string;
      name: string;
      platform: string;
      isComponent: boolean;
    }[] = [];
    const pendingParents: { appId: string; code: string; parentCode: string }[] =
      [];

    for (const [code, item] of declarations) {
      if (existingCodes.has(code)) {
        skipped.push({
          code,
          name: item.name.trim(),
          reason: "已注册（code 重复），已跳过"
        });
        continue;
      }

      try {
        const app = await this.prisma.app.create({
          data: {
            name: item.name.trim(),
            platform: item.platform,
            code,
            repo: item.repo.trim(),
            defaultBranch: item.defaultBranch?.trim() || "main",
            buildScript: "./build_app",
            artifactType:
              item.artifactType ?? DEFAULT_ARTIFACT_TYPE[item.platform] ?? "apk",
            isComponent: item.isComponent !== false,
            branchesJson: JSON.stringify(DEFAULT_BRANCHES)
          }
        });

        created.push({
          id: app.id,
          code: app.code,
          name: app.name,
          platform: app.platform,
          isComponent: app.isComponent
        });

        const parentCode = item.parentCode?.trim();
        if (parentCode) {
          pendingParents.push({ appId: app.id, code, parentCode });
        }
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        ) {
          skipped.push({
            code,
            name: item.name.trim(),
            reason: "同名同平台应用已存在，已跳过"
          });
          continue;
        }
        throw error;
      }
    }

    // 子组件归属在全部应用创建后再挂载，允许父应用与组件出现在同一批次
    const warnings: { code: string; reason: string }[] = [];
    for (const item of pendingParents) {
      if (item.parentCode === item.code) {
        warnings.push({ code: item.code, reason: "父应用不能是自身" });
        continue;
      }

      const parent = await this.prisma.app.findFirst({
        where: { code: item.parentCode },
        orderBy: { createdAt: "asc" }
      });
      if (!parent) {
        warnings.push({
          code: item.code,
          reason: `父应用不存在：${item.parentCode}`
        });
        continue;
      }
      if (parent.isComponent) {
        warnings.push({
          code: item.code,
          reason: `父应用是组件，不能挂子组件：${item.parentCode}`
        });
        continue;
      }

      await this.prisma.app.update({
        where: { id: item.appId },
        data: { parentAppId: parent.id }
      });
    }

    return { created, skipped, warnings };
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

  // 供项目脚本调用：按项目标识同步组件及其依赖，只新增/更新关系，不删除未声明的关系
  async syncDependencies(dto: SyncComponentDependenciesDto) {
    const appCode = dto.appCode.trim();
    const app = await this.prisma.app.findFirst({
      where: { code: appCode },
      orderBy: { createdAt: "asc" }
    });
    if (!app) {
      throw new NotFoundException(`应用不存在：${appCode}`);
    }
    if (app.isComponent) {
      throw new BadRequestException("appCode 对应的应用是组件，不能作为宿主应用同步依赖");
    }

    // 同名组件声明合并；自身与宿主应用标识不纳入依赖
    const declarations = new Map<string, Set<string>>();
    for (const item of dto.components) {
      const code = item.componentCode.trim();
      if (!code || code === app.code) continue;
      const deps = declarations.get(code) ?? new Set<string>();
      for (const dependencyCode of item.dependencyCodes ?? []) {
        const depCode = dependencyCode.trim();
        if (depCode && depCode !== code && depCode !== app.code) {
          deps.add(depCode);
        }
      }
      declarations.set(code, deps);
    }

    // 可选：显式声明主工程直接依赖的组件；其余组件只作为传递依赖出现
    const directCodes = dto.appComponentCodes
      ? new Set(
          dto.appComponentCodes
            .map((code) => code.trim())
            .filter((code) => code && code !== app.code)
        )
      : null;

    const codes = Array.from(
      new Set([
        ...declarations.keys(),
        ...Array.from(declarations.values()).flatMap((deps) => Array.from(deps)),
        ...(directCodes ? Array.from(directCodes) : [])
      ])
    );
    const related = await this.prisma.app.findMany({
      where: { code: { in: codes }, isComponent: true, status: "online" },
      orderBy: { createdAt: "asc" }
    });
    const componentByCode = new Map<string, (typeof related)[number]>();
    const componentById = new Map<string, (typeof related)[number]>();
    for (const row of related) {
      componentById.set(row.id, row);
      if (!componentByCode.has(row.code)) {
        componentByCode.set(row.code, row);
      }
    }

    // 未注册或已下线的组件直接跳过，由响应告知调用方
    const skipped = new Set<string>();
    const edges: { appId: string; componentAppId: string }[] = [];
    const linkToApp = (code: string) =>
      directCodes ? directCodes.has(code) : true;

    for (const [code, depCodes] of declarations) {
      const component = componentByCode.get(code);
      if (!component) {
        skipped.add(code);
        for (const depCode of depCodes) {
          if (!componentByCode.has(depCode)) {
            skipped.add(depCode);
          }
        }
        continue;
      }

      if (linkToApp(code)) {
        edges.push({ appId: app.id, componentAppId: component.id });
      }
      for (const depCode of depCodes) {
        const dep = componentByCode.get(depCode);
        if (!dep) {
          skipped.add(depCode);
          continue;
        }
        edges.push({ appId: component.id, componentAppId: dep.id });
      }
    }

    // 直接依赖里未在 components 中声明的组件也要挂到主工程下
    if (directCodes) {
      for (const code of directCodes) {
        if (declarations.has(code)) continue;
        const component = componentByCode.get(code);
        if (!component) {
          skipped.add(code);
          continue;
        }
        edges.push({ appId: app.id, componentAppId: component.id });
      }
    }

    const existingRows = await this.prisma.appComponent.findMany({
      select: { appId: true, componentAppId: true }
    });
    const existingKeys = new Set(
      existingRows.map((row) => `${row.appId}|${row.componentAppId}`)
    );
    const toCreate: { appId: string; componentAppId: string }[] = [];
    for (const edge of edges) {
      const key = `${edge.appId}|${edge.componentAppId}`;
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);
      toCreate.push(edge);
    }

    this.assertAcyclic([
      ...existingRows.map((row) => ({
        appId: row.appId,
        componentAppId: row.componentAppId
      })),
      ...toCreate
    ]);

    const createRows: {
      appId: string;
      componentAppId: string;
      version: string;
    }[] = [];
    for (const edge of toCreate) {
      const component = componentById.get(edge.componentAppId);
      if (!component) continue;
      const version = await this.readVersion(
        component.id,
        component.repo,
        component.defaultBranch
      );
      createRows.push({
        appId: edge.appId,
        componentAppId: edge.componentAppId,
        version: version ?? "—"
      });
    }

    if (createRows.length) {
      await this.prisma.$transaction(async (tx) => {
        for (const row of createRows) {
          await tx.appComponent.create({ data: row });
        }
      });
    }

    const result = await this.byCode(app.code);
    return { ...result, added: createRows.length, skipped: Array.from(skipped) };
  }

  // 组件之间也允许互相依赖，但不能形成环
  private async assertNoCycles(
    edges: { appId: string; componentAppId: string }[]
  ) {
    if (edges.some((edge) => edge.appId === edge.componentAppId)) {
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

    for (const edge of edges) {
      const list = graph.get(edge.appId) ?? [];
      if (!list.includes(edge.componentAppId)) {
        list.push(edge.componentAppId);
      }
      graph.set(edge.appId, list);
    }

    for (const edge of edges) {
      if (this.reachable(graph, edge.componentAppId, edge.appId)) {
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

  private async listRows(appId: string) {
    const rows = await this.prisma.appComponent.findMany({
      where: { appId, componentApp: { status: "online" } },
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
