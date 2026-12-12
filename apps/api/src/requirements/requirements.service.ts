import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { AuthUser } from "../common/auth-user.interface";
import { averageProgress } from "../common/pipeline-status";
import {
  summarizeRequirement,
  taskOverdueType,
  taskStatusLabel
} from "../common/task-status";
import { PrismaService } from "../prisma/prisma.service";
import { PipelinesService } from "../pipelines/pipelines.service";
import {
  CreateRequirementDto,
  UpdateRequirementDelegatesDto,
  UpdateRequirementDto,
  UpdateRequirementScheduleDto
} from "./dto/requirement.dto";
const PERSON_SELECT = {
  id: true,
  account: true,
  name: true,
  role: true,
  level: true,
  team: true
} as const;

const DELEGATE_INCLUDE = {
  user: { select: PERSON_SELECT },
  grantedBy: { select: PERSON_SELECT }
} as const;

const RELATED_REQUIREMENT_SELECT = {
  id: true,
  code: true,
  title: true,
  priority: true,
  startAt: true,
  dueAt: true,
  devStartAt: true,
  devEndAt: true,
  qaStartAt: true,
  qaEndAt: true,
  devHours: true,
  qaHours: true,
  devOwner: { select: PERSON_SELECT },
  qaOwner: { select: PERSON_SELECT },
  qaMembers: {
    include: { user: { select: PERSON_SELECT } },
    orderBy: { userId: "asc" }
  },
  delegates: {
    include: DELEGATE_INCLUDE,
    orderBy: { createdAt: "asc" }
  },
  tasks: {
    where: { deletedAt: null },
    select: {
      status: true,
      dueAt: true,
      ownerId: true,
      owner: { select: PERSON_SELECT }
    }
  }
} as const;

const REQUIREMENT_INCLUDE = {
  devOwner: { select: PERSON_SELECT },
  qaOwner: { select: PERSON_SELECT },
  pmOwner: { select: PERSON_SELECT },
  qaMembers: {
    include: { user: { select: PERSON_SELECT } },
    orderBy: { userId: "asc" }
  },
  delegates: {
    include: DELEGATE_INCLUDE,
    orderBy: { createdAt: "asc" }
  },
  tasks: {
    where: { deletedAt: null },
    include: {
      owner: { select: PERSON_SELECT },
      pipelines: {
        include: { merges: true, app: { select: { isComponent: true } } }
      }
    },
    orderBy: { createdAt: "asc" }
  },
  outgoingLinks: {
    include: { relatedRequirement: { select: RELATED_REQUIREMENT_SELECT } }
  },
  incomingLinks: {
    include: { requirement: { select: RELATED_REQUIREMENT_SELECT } }
  }
} as const;

type RequirementWithPeople = Prisma.RequirementGetPayload<{
  include: typeof REQUIREMENT_INCLUDE;
}>;

type RelatedRequirementRow = Prisma.RequirementGetPayload<{
  select: typeof RELATED_REQUIREMENT_SELECT;
}>;

type TaskPipelineView = Awaited<ReturnType<PipelinesService["listByTask"]>>[number];

type RequirementQuery = {
  keyword?: string;
  priority?: string;
  devOwnerId?: string;
  ownerId?: string;
  dueStart?: Date;
  dueEnd?: Date;
  status?: string;
};

@Injectable()
export class RequirementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pipelinesService: PipelinesService
  ) {}

  async list(query: RequirementQuery) {
    const where = this.buildWhere(query);
    const all = await this.prisma.requirement.findMany({
      where,
      include: REQUIREMENT_INCLUDE,
      orderBy: { createdAt: "desc" }
    });

    const items = all.map((item) => this.sanitize(item));

    if (!query.status) return items;

    return items.filter((item) => item.status === query.status);
  }

  async page(query: RequirementQuery & { page: number; pageSize: number }) {
    const where = this.buildWhere(query);
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.requirement.count({ where }),
      this.prisma.requirement.findMany({
        where,
        include: REQUIREMENT_INCLUDE,
        orderBy: { createdAt: "desc" },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize
      })
    ]);

    return {
      items: rows.map((item) => this.sanitize(item)),
      total,
      page: query.page,
      pageSize: query.pageSize
    };
  }

  private buildWhere(query: RequirementQuery): Prisma.RequirementWhereInput {
    const where: Prisma.RequirementWhereInput = {};
    const and: Prisma.RequirementWhereInput[] = [];
    const keyword = query.keyword?.trim();

    if (keyword) {
      and.push({
        OR: [
          { code: { contains: keyword } },
          { title: { contains: keyword } },
          { description: { contains: keyword } }
        ]
      });
    }

    if (query.ownerId) {
      and.push({
        OR: [
          { devOwnerId: query.ownerId },
          { qaOwnerId: query.ownerId },
          { pmOwnerId: query.ownerId },
          { qaMembers: { some: { userId: query.ownerId } } }
        ]
      });
    }

    if (and.length) {
      where.AND = and;
    }

    if (query.priority) {
      where.priority = query.priority;
    }

    if (query.devOwnerId) {
      where.devOwnerId = query.devOwnerId;
    }

    if (query.dueStart || query.dueEnd) {
      where.dueAt = {
        ...(query.dueStart ? { gte: query.dueStart } : {}),
        ...(query.dueEnd ? { lte: query.dueEnd } : {})
      };
    }

    return where;
  }

  async detail(id: string, user?: AuthUser) {
    const requirement = await this.prisma.requirement.findUnique({
      where: { id },
      include: REQUIREMENT_INCLUDE
    });

    if (!requirement) {
      throw new NotFoundException("需求不存在");
    }

    if (user) {
      await this.assertCanView(requirement, user);
    }

    const data = this.sanitize(requirement);
    const relatedIds = await this.collectRelatedIds(id);
    if (relatedIds.length) {
      const rows = await this.prisma.requirement.findMany({
        where: { id: { in: relatedIds } },
        select: RELATED_REQUIREMENT_SELECT
      });
      data.relatedRequirements = rows
        .map((item) => this.serializeRelated(item))
        .sort((a, b) => a.code.localeCompare(b.code, "zh-CN"));
    }

    return data;
  }

  // 关联关系按连通分组展示：A-B、B-C 时 A 也能看到 C
  private async collectRelatedIds(rootId: string): Promise<string[]> {
    const links = await this.prisma.requirementLink.findMany({
      select: { requirementId: true, relatedRequirementId: true }
    });

    const graph = new Map<string, Set<string>>();
    const connect = (from: string, to: string) => {
      const set = graph.get(from) ?? new Set<string>();
      set.add(to);
      graph.set(from, set);
    };
    for (const link of links) {
      connect(link.requirementId, link.relatedRequirementId);
      connect(link.relatedRequirementId, link.requirementId);
    }

    const visited = new Set<string>([rootId]);
    const queue = [rootId];
    while (queue.length) {
      const current = queue.shift() as string;
      for (const next of graph.get(current) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }

    visited.delete(rootId);
    return Array.from(visited);
  }

  async myRequirements(user: AuthUser) {
    const where: Prisma.RequirementWhereInput = {};

    if (user.role === "dev") {
      where.OR = [
        { devOwnerId: user.id },
        { delegates: { some: { userId: user.id } } }
      ];
    } else if (user.role === "qa") {
      where.OR = [
        { qaOwnerId: user.id },
        { qaMembers: { some: { userId: user.id } } },
        { delegates: { some: { userId: user.id } } }
      ];
    } else if (user.role === "pm") {
      where.pmOwnerId = user.id;
    }

    const requirements = await this.prisma.requirement.findMany({
      where,
      include: REQUIREMENT_INCLUDE,
      orderBy: { createdAt: "desc" }
    });

    // 首页「我的需求」需要在需求下展示任务流水并直接操作，这里带上完整流水状态
    const taskIds = requirements.flatMap((item) =>
      item.tasks.map((task) => task.id)
    );
    const taskPipelines = await this.pipelinesService.listByTasks(taskIds);

    return requirements.map((item) => this.sanitize(item, taskPipelines));
  }

  async ownerOptions() {
    const users = await this.prisma.user.findMany({
      where: { active: true, role: { in: ["dev", "qa", "pm"] } },
      select: PERSON_SELECT,
      orderBy: [{ role: "asc" }, { level: "asc" }, { name: "asc" }]
    });

    return {
      dev: users.filter((user) => user.role === "dev"),
      qa: users.filter((user) => user.role === "qa"),
      pm: users.filter((user) => user.role === "pm")
    };
  }

  async create(dto: CreateRequirementDto) {
    const owners = await this.validateOwners(dto);
    const qaMemberIds = await this.resolveQaMemberIds(dto.qaMemberIds, owners.qa.id);
    const code = await this.resolveCode(dto.code);

    const requirement = await this.prisma.requirement.create({
      data: {
        code,
        title: dto.title.trim(),
        description: dto.description?.trim() || null,
        devOwnerId: owners.dev.id,
        qaOwnerId: owners.qa.id,
        pmOwnerId: owners.pm.id,
        priority: dto.priority,
        startAt: new Date(dto.startAt ?? dto.dueAt),
        dueAt: new Date(dto.dueAt),
        qaMembers: {
          create: qaMemberIds.map((userId) => ({ userId }))
        }
      },
      include: REQUIREMENT_INCLUDE
    });

    await this.syncLinks(requirement.id, dto.relatedRequirementIds);

    return this.detail(requirement.id);
  }

  async update(id: string, dto: UpdateRequirementDto) {
    const exists = await this.prisma.requirement.findUnique({ where: { id } });
    if (!exists) {
      throw new NotFoundException("需求不存在");
    }

    const owners = await this.validateOwners(dto);
    const qaMemberIds =
      dto.qaMemberIds === undefined
        ? null
        : await this.resolveQaMemberIds(dto.qaMemberIds, owners.qa.id);
    const code = dto.code?.trim() || exists.code;

    if (code !== exists.code) {
      const duplicated = await this.prisma.requirement.findUnique({ where: { code } });
      if (duplicated) {
        throw new BadRequestException("需求编号已存在");
      }
    }

    await this.prisma.requirement.update({
      where: { id },
      data: {
        code,
        title: dto.title.trim(),
        description: dto.description?.trim() || null,
        devOwnerId: owners.dev.id,
        qaOwnerId: owners.qa.id,
        pmOwnerId: owners.pm.id,
        priority: dto.priority,
        startAt: new Date(dto.startAt ?? dto.dueAt),
        dueAt: new Date(dto.dueAt),
        ...(qaMemberIds
          ? {
              qaMembers: {
                deleteMany: {},
                create: qaMemberIds.map((userId) => ({ userId }))
              }
            }
          : {})
      },
      include: REQUIREMENT_INCLUDE
    });

    await this.syncLinks(id, dto.relatedRequirementIds);

    return this.detail(id);
  }

  async updateQaMembers(id: string, userIds: string[], user: AuthUser) {
    const requirement = await this.prisma.requirement.findUnique({ where: { id } });
    if (!requirement) {
      throw new NotFoundException("需求不存在");
    }

    if (user.role !== "admin" && requirement.qaOwnerId !== user.id) {
      throw new ForbiddenException("只有测试负责人可以分配测试人员");
    }

    const uniqueIds = await this.resolveQaMemberIds(userIds, requirement.qaOwnerId);

    await this.prisma.$transaction([
      this.prisma.requirementQaMember.deleteMany({ where: { requirementId: id } }),
      this.prisma.requirementQaMember.createMany({
        data: uniqueIds.map((userId) => ({ requirementId: id, userId }))
      })
    ]);

    return this.detail(id);
  }

  async updateDelegates(
    id: string,
    dto: UpdateRequirementDelegatesDto,
    user: AuthUser
  ) {
    const requirement = await this.prisma.requirement.findUnique({
      where: { id },
      include: { qaMembers: true }
    });

    if (!requirement) {
      throw new NotFoundException("需求不存在");
    }

    const operations: Prisma.PrismaPromise<unknown>[] = [];

    if (dto.devUserIds !== undefined) {
      if (user.role !== "admin" && requirement.devOwnerId !== user.id) {
        throw new ForbiddenException("只有开发负责人可以设置开发代理");
      }
      const userIds = await this.resolveDelegateIds(
        dto.devUserIds,
        "dev",
        requirement.devOwnerId
      );
      operations.push(
        this.prisma.requirementDelegate.deleteMany({
          where: { requirementId: id, scope: "dev" }
        })
      );
      if (userIds.length) {
        operations.push(
          this.prisma.requirementDelegate.createMany({
            data: userIds.map((userId) => ({
              requirementId: id,
              userId,
              scope: "dev",
              grantedById: user.id
            }))
          })
        );
      }
    }

    if (dto.qaUserIds !== undefined) {
      const qaMemberIds = requirement.qaMembers.map((member) => member.userId);
      const canManageQa =
        user.role === "admin" ||
        requirement.qaOwnerId === user.id ||
        qaMemberIds.includes(user.id);
      if (!canManageQa) {
        throw new ForbiddenException("只有测试负责人或测试人员可以设置测试代理");
      }
      const userIds = await this.resolveDelegateIds(
        dto.qaUserIds,
        "qa",
        requirement.qaOwnerId
      );
      operations.push(
        this.prisma.requirementDelegate.deleteMany({
          where: { requirementId: id, scope: "qa" }
        })
      );
      if (userIds.length) {
        operations.push(
          this.prisma.requirementDelegate.createMany({
            data: userIds.map((userId) => ({
              requirementId: id,
              userId,
              scope: "qa",
              grantedById: user.id
            }))
          })
        );
      }
    }

    if (operations.length) {
      await this.prisma.$transaction(operations);
    }

    return this.detail(id);
  }

  async updateSchedule(
    id: string,
    dto: UpdateRequirementScheduleDto,
    user: AuthUser
  ) {
    const requirement = await this.prisma.requirement.findUnique({
      where: { id },
      include: {
        qaMembers: true,
        delegates: { where: { userId: user.id } }
      }
    });

    if (!requirement) {
      throw new NotFoundException("需求不存在");
    }

    const hasDevDates =
      dto.devStartAt !== undefined || dto.devEndAt !== undefined;
    const hasQaDates =
      dto.qaStartAt !== undefined || dto.qaEndAt !== undefined;
    const hasDevHours = dto.devHours !== undefined;
    const hasQaHours = dto.qaHours !== undefined;
    const hasDev = hasDevDates || hasDevHours;
    const hasQa = hasQaDates || hasQaHours;

    if (!hasDev && !hasQa) {
      throw new BadRequestException("没有需要更新的排期");
    }

    const isAdmin = user.role === "admin";

    if (hasDev) {
      const isDelegate = requirement.delegates.some(
        (delegate) => delegate.scope === "dev"
      );
      if (!isAdmin && requirement.devOwnerId !== user.id && !isDelegate) {
        throw new ForbiddenException("只有开发负责人或开发代理可以填写研发排期");
      }
    }

    if (hasQa) {
      const qaMemberIds = requirement.qaMembers.map((member) => member.userId);
      const isDelegate = requirement.delegates.some(
        (delegate) => delegate.scope === "qa"
      );
      if (
        !isAdmin &&
        requirement.qaOwnerId !== user.id &&
        !qaMemberIds.includes(user.id) &&
        !isDelegate
      ) {
        throw new ForbiddenException(
          "只有测试负责人、测试人员或测试代理可以填写测试排期"
        );
      }
    }

    const data: Prisma.RequirementUpdateInput = {};

    if (hasDevDates) {
      const pair = this.normalizeSchedule(dto.devStartAt, dto.devEndAt, "研发");
      data.devStartAt = pair.start;
      data.devEndAt = pair.end;
    }
    if (hasDevHours) {
      data.devHours = dto.devHours ?? null;
    }

    if (hasQaDates) {
      const pair = this.normalizeSchedule(dto.qaStartAt, dto.qaEndAt, "测试");
      data.qaStartAt = pair.start;
      data.qaEndAt = pair.end;
    }
    if (hasQaHours) {
      data.qaHours = dto.qaHours ?? null;
    }

    await this.prisma.requirement.update({ where: { id }, data });

    return this.detail(id);
  }

  private normalizeSchedule(
    startInput?: string | null,
    endInput?: string | null,
    label = "排期"
  ): { start: Date | null; end: Date | null } {
    const start = startInput ? new Date(startInput) : null;
    const end = endInput ? new Date(endInput) : null;

    if ((start && !end) || (!start && end)) {
      throw new BadRequestException(`请同时填写${label}开始和结束时间`);
    }

    if (start && end && start.getTime() > end.getTime()) {
      throw new BadRequestException(`${label}结束时间不能早于开始时间`);
    }

    return { start, end };
  }

  private async resolveDelegateIds(
    userIds: string[],
    scope: "dev" | "qa",
    ownerId: string
  ): Promise<string[]> {
    const uniqueIds = Array.from(new Set(userIds)).filter(
      (userId) => userId !== ownerId
    );
    if (!uniqueIds.length) return [];

    const users = await this.prisma.user.findMany({
      where: { id: { in: uniqueIds } }
    });

    if (users.length !== uniqueIds.length) {
      throw new BadRequestException("存在不存在的代理人员");
    }

    const invalid = users.find((user) => user.role !== scope || !user.active);
    if (invalid) {
      throw new BadRequestException(
        scope === "dev"
          ? `「${invalid.name}」不是启用的开发人员`
          : `「${invalid.name}」不是启用的测试人员`
      );
    }

    return uniqueIds;
  }

  private async assertCanView(
    requirement: RequirementWithPeople,
    user: AuthUser
  ) {
    if (user.role === "admin") return;

    if (user.level) {
      const row = await this.prisma.rolePermission.findFirst({
        where: { role: user.role, level: user.level, permissionKey: "reqs" }
      });
      if (row) return;
    }

    const involved =
      requirement.devOwnerId === user.id ||
      requirement.qaOwnerId === user.id ||
      requirement.pmOwnerId === user.id ||
      requirement.qaMembers.some((member) => member.userId === user.id) ||
      requirement.delegates.some((delegate) => delegate.userId === user.id) ||
      requirement.tasks.some((task) => task.ownerId === user.id);

    if (!involved) {
      throw new ForbiddenException("没有该需求的查看权限");
    }
  }

  private async syncLinks(
    requirementId: string,
    relatedIds: string[] | undefined
  ) {
    const unique = Array.from(
      new Set((relatedIds ?? []).filter((id) => id && id !== requirementId))
    );

    if (unique.length) {
      const count = await this.prisma.requirement.count({
        where: { id: { in: unique } }
      });
      if (count !== unique.length) {
        throw new BadRequestException("存在不存在的关联需求");
      }
    }

    await this.prisma.$transaction([
      this.prisma.requirementLink.deleteMany({
        where: {
          OR: [{ requirementId }, { relatedRequirementId: requirementId }]
        }
      }),
      ...(unique.length
        ? [
            this.prisma.requirementLink.createMany({
              data: unique.map((relatedRequirementId) => ({
                requirementId,
                relatedRequirementId
              }))
            })
          ]
        : [])
    ]);
  }

  private async resolveQaMemberIds(
    userIds: string[] | undefined,
    qaOwnerId: string
  ): Promise<string[]> {
    const uniqueIds = Array.from(new Set([...(userIds ?? []), qaOwnerId]));

    const users = await this.prisma.user.findMany({
      where: { id: { in: uniqueIds } }
    });

    if (users.length !== uniqueIds.length) {
      throw new BadRequestException("存在不存在的测试人员");
    }

    const invalid = users.find((user) => user.role !== "qa" || !user.active);
    if (invalid) {
      throw new BadRequestException(`「${invalid.name}」不是启用的测试人员`);
    }

    return uniqueIds;
  }

  private async validateOwners(dto: CreateRequirementDto) {
    const users = await this.prisma.user.findMany({
      where: { id: { in: [dto.devOwnerId, dto.qaOwnerId, dto.pmOwnerId] } }
    });

    const dev = users.find((user) => user.id === dto.devOwnerId);
    const qa = users.find((user) => user.id === dto.qaOwnerId);
    const pm = users.find((user) => user.id === dto.pmOwnerId);

    if (!dev || dev.role !== "dev" || !dev.active) {
      throw new BadRequestException("开发负责人必须是启用的开发人员");
    }
    if (!qa || qa.role !== "qa" || !qa.active) {
      throw new BadRequestException("测试负责人必须是启用的测试人员");
    }
    if (!pm || pm.role !== "pm" || !pm.active) {
      throw new BadRequestException("产品负责人必须是启用的产品人员");
    }

    return { dev, qa, pm };
  }

  private async resolveCode(input?: string): Promise<string> {
    const code = input?.trim();
    if (code) {
      const exists = await this.prisma.requirement.findUnique({ where: { code } });
      if (exists) {
        throw new BadRequestException("需求编号已存在");
      }
      return code;
    }

    let seq = (await this.prisma.requirement.count()) + 1045;
    let candidate = `REQ-${seq}`;
    while (await this.prisma.requirement.findUnique({ where: { code: candidate } })) {
      seq += 1;
      candidate = `REQ-${seq}`;
    }
    return candidate;
  }

  async comments(requirementId: string) {
    const requirement = await this.prisma.requirement.findUnique({
      where: { id: requirementId }
    });
    if (!requirement) {
      throw new NotFoundException("需求不存在");
    }

    const rows = await this.prisma.requirementComment.findMany({
      where: { requirementId },
      include: { author: { select: PERSON_SELECT } },
      orderBy: { createdAt: "asc" }
    });

    return rows.map((row) => ({
      id: row.id,
      content: row.content,
      createdAt: row.createdAt,
      author: row.author
    }));
  }

  async addComment(requirementId: string, content: string, user: AuthUser) {
    const requirement = await this.prisma.requirement.findUnique({
      where: { id: requirementId }
    });
    if (!requirement) {
      throw new NotFoundException("需求不存在");
    }

    const text = content.trim();
    if (!text) {
      throw new BadRequestException("评论内容不能为空");
    }

    const comment = await this.prisma.requirementComment.create({
      data: { requirementId, authorId: user.id, content: text },
      include: { author: { select: PERSON_SELECT } }
    });

    return {
      id: comment.id,
      content: comment.content,
      createdAt: comment.createdAt,
      author: comment.author
    };
  }

  private serializeDelegates(
    rows: { id: string; scope: string; user: RequirementWithPeople["devOwner"] }[]
  ) {
    return rows.map((row) => ({ id: row.id, scope: row.scope, user: row.user }));
  }

  private serializeRelated(item: RelatedRequirementRow) {
    const relatedSummary = summarizeRequirement(item.tasks);
    const ownerMap = new Map<string, (typeof item.tasks)[number]["owner"]>();
    for (const task of item.tasks) {
      ownerMap.set(task.ownerId, task.owner);
    }

    return {
      id: item.id,
      code: item.code,
      title: item.title,
      priority: item.priority,
      startAt: item.startAt,
      dueAt: item.dueAt,
      devStartAt: item.devStartAt,
      devEndAt: item.devEndAt,
      qaStartAt: item.qaStartAt,
      qaEndAt: item.qaEndAt,
      devHours: item.devHours,
      qaHours: item.qaHours,
      devOwner: item.devOwner,
      qaOwner: item.qaOwner,
      qaMembers: item.qaMembers.map((member) => member.user),
      delegates: this.serializeDelegates(item.delegates),
      taskOwners: Array.from(ownerMap.values()),
      status: relatedSummary.status,
      statusLabel: relatedSummary.statusLabel
    };
  }

  private sanitize(
    requirement: RequirementWithPeople,
    taskPipelines?: Map<string, TaskPipelineView[]>
  ) {
    const summary = summarizeRequirement(requirement.tasks);
    type RelatedRow = RequirementWithPeople["outgoingLinks"][number]["relatedRequirement"];
    const relatedMap = new Map<string, RelatedRow>();

    for (const link of requirement.outgoingLinks) {
      relatedMap.set(link.relatedRequirement.id, link.relatedRequirement);
    }
    for (const link of requirement.incomingLinks) {
      relatedMap.set(link.requirement.id, link.requirement);
    }

    const relatedRequirements = Array.from(relatedMap.values())
      .map((item) => this.serializeRelated(item))
      .sort((a, b) => a.code.localeCompare(b.code, "zh-CN"));

    return {
      id: requirement.id,
      code: requirement.code,
      title: requirement.title,
      description: requirement.description ?? "",
      devOwner: requirement.devOwner,
      qaOwner: requirement.qaOwner,
      pmOwner: requirement.pmOwner,
      qaMembers: requirement.qaMembers.map((member) => member.user),
      delegates: this.serializeDelegates(requirement.delegates),
      priority: requirement.priority,
      startAt: requirement.startAt,
      dueAt: requirement.dueAt,
      devStartAt: requirement.devStartAt,
      devEndAt: requirement.devEndAt,
      qaStartAt: requirement.qaStartAt,
      qaEndAt: requirement.qaEndAt,
      devHours: requirement.devHours,
      qaHours: requirement.qaHours,
      createdAt: requirement.createdAt,
      updatedAt: requirement.updatedAt,
      taskCount: requirement.tasks.length,
      status: summary.status,
      statusLabel: summary.statusLabel,
      relatedRequirements,
      tasks: requirement.tasks.map((task) => {
        const pipelines = task.pipelines.filter(
          (pipeline) => !pipeline.app.isComponent
        );

        return {
          id: task.id,
          reqId: task.reqId,
          title: task.title,
          owner: task.owner,
          priority: task.priority,
          status: task.status,
          statusLabel: taskStatusLabel(task.status),
          startAt: task.startAt,
          dueAt: task.dueAt,
          estimatedHours: task.estimatedHours,
          overdueType: taskOverdueType(task),
          pipelineCount: pipelines.length,
          progress: averageProgress(pipelines),
          ...(taskPipelines ? { pipelines: taskPipelines.get(task.id) ?? [] } : {})
        };
      })
    };
  }
}
