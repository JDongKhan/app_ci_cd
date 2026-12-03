import { Injectable } from "@nestjs/common";
import { AuthUser } from "../common/auth-user.interface";
import { taskOverdueType, taskStatusLabel } from "../common/task-status";
import { PrismaService } from "../prisma/prisma.service";

const RUNNING_STATUSES = new Set(["dev", "ready", "testing", "release"]);
const DAY_MS = 24 * 60 * 60 * 1000;
const HOURS_PER_WORKDAY = 8;

type StatsRange = "month" | "quarter";

@Injectable()
export class TeamService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(user: AuthUser, weekStartInput?: string, statsRangeInput?: string) {
    const weekStart = this.resolveWeekStart(weekStartInput);
    const weekEnd = new Date(weekStart.getTime() + 7 * DAY_MS - 1);
    const range = statsRangeInput === "quarter" ? "quarter" : "month";
    const period = this.resolveStatsPeriod(range);

    const members = await this.prisma.user.findMany({
      where: { reportsToId: user.id, active: true },
      orderBy: [{ role: "asc" }, { level: "asc" }, { createdAt: "asc" }]
    });

    const memberRows = members.map((member) => ({
      id: member.id,
      account: member.account,
      name: member.name,
      role: member.role,
      level: member.level,
      team: member.team
    }));

    if (members.length === 0) {
      return {
        weekStart,
        weekEnd,
        statsRange: {
          type: range,
          start: period.start,
          end: period.end,
          workdays: period.workdays,
          availableHours: period.availableHours
        },
        members: [],
        summary: {
          memberCount: 0,
          runningTasks: 0,
          dueThisWeek: 0,
          overdueTasks: 0,
          estimatedHours: 0,
          availableHours: 0,
          idleRate: null
        },
        schedule: [],
        stats: []
      };
    }

    const tasks = await this.prisma.task.findMany({
      where: { ownerId: { in: members.map((member) => member.id) }, deletedAt: null },
      include: { pipelines: { select: { id: true } } },
      orderBy: [{ dueAt: "asc" }, { createdAt: "asc" }]
    });

    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const memberName = new Map(members.map((member) => [member.id, member.name]));

    const pipelineIds = tasks.flatMap((task) => task.pipelines.map((pipeline) => pipeline.id));
    const verdicts = pipelineIds.length
      ? await this.prisma.pipelineEvent.findMany({
          where: {
            pipelineId: { in: pipelineIds },
            type: { in: ["qa_passed", "qa_rejected"] }
          },
          select: { pipelineId: true, type: true }
        })
      : [];

    const stats = members.map((member) => {
      const own = tasks.filter((task) => task.ownerId === member.id);
      const open = own.filter((task) => task.status !== "done");
      const ownPipelineIds = new Set(
        own.flatMap((task) => task.pipelines.map((pipeline) => pipeline.id))
      );

      const ownVerdicts = verdicts.filter((verdict) => ownPipelineIds.has(verdict.pipelineId));
      const passed = ownVerdicts.filter((verdict) => verdict.type === "qa_passed").length;
      const rejected = ownVerdicts.filter((verdict) => verdict.type === "qa_rejected").length;
      const totalVerdicts = passed + rejected;

      // 工时按任务计划开始日期归属到统计周期，不按起止时间推算
      const estimatedHours = own
        .filter(
          (task) =>
            task.estimatedHours !== null &&
            task.startAt >= period.start &&
            task.startAt < period.end
        )
        .reduce((sum, task) => sum + (task.estimatedHours ?? 0), 0);

      return {
        memberId: member.id,
        name: member.name,
        activeTasks: open.length,
        runningTasks: own.filter((task) => RUNNING_STATUSES.has(task.status)).length,
        overdueTasks: own.filter((task) => taskOverdueType(task, now) !== null).length,
        completedThisMonth: own.filter(
          (task) =>
            task.finishedAt && task.finishedAt >= monthStart && task.finishedAt < monthEnd
        ).length,
        estimatedHours: Math.round(estimatedHours * 10) / 10,
        availableHours: period.availableHours,
        idleRate: this.idleRate(estimatedHours, period.availableHours),
        qaPassRate: totalVerdicts ? Math.round((passed / totalVerdicts) * 100) : null
      };
    });

    const totalEstimatedHours = stats.reduce((sum, item) => sum + item.estimatedHours, 0);
    const totalAvailableHours = period.availableHours * members.length;

    const schedule = tasks
      .filter(
        (task) =>
          task.status !== "done" &&
          task.startAt.getTime() <= weekEnd.getTime() &&
          task.dueAt.getTime() >= weekStart.getTime()
      )
      .map((task) => ({
        id: task.id,
        title: task.title,
        ownerId: task.ownerId,
        ownerName: memberName.get(task.ownerId) ?? "",
        startAt: task.startAt,
        dueAt: task.dueAt,
        status: task.status,
        statusLabel: taskStatusLabel(task.status),
        overdue: taskOverdueType(task, now) !== null
      }));

    return {
      weekStart,
      weekEnd,
      statsRange: {
        type: range,
        start: period.start,
        end: period.end,
        workdays: period.workdays,
        availableHours: period.availableHours
      },
      members: memberRows,
      summary: {
        memberCount: members.length,
        runningTasks: stats.reduce((sum, item) => sum + item.runningTasks, 0),
        dueThisWeek: tasks.filter(
          (task) =>
            task.status !== "done" &&
            task.dueAt.getTime() >= weekStart.getTime() &&
            task.dueAt.getTime() <= weekEnd.getTime()
        ).length,
        overdueTasks: stats.reduce((sum, item) => sum + item.overdueTasks, 0),
        estimatedHours: Math.round(totalEstimatedHours * 10) / 10,
        availableHours: totalAvailableHours,
        idleRate: this.idleRate(totalEstimatedHours, totalAvailableHours)
      },
      schedule,
      stats
    };
  }

  private resolveStatsPeriod(range: StatsRange) {
    const now = new Date();
    const start =
      range === "quarter"
        ? new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1)
        : new Date(now.getFullYear(), now.getMonth(), 1);
    const end =
      range === "quarter"
        ? new Date(start.getFullYear(), start.getMonth() + 3, 1)
        : new Date(start.getFullYear(), start.getMonth() + 1, 1);

    let workdays = 0;
    const cursor = new Date(start);
    while (cursor < end) {
      const day = cursor.getDay();
      if (day !== 0 && day !== 6) workdays += 1;
      cursor.setDate(cursor.getDate() + 1);
    }

    return { start, end, workdays, availableHours: workdays * HOURS_PER_WORKDAY };
  }

  private idleRate(estimatedHours: number, availableHours: number): number | null {
    if (!availableHours) return null;
    const rate = 1 - estimatedHours / availableHours;
    return Math.max(0, Math.round(rate * 100));
  }

  private resolveWeekStart(input?: string): Date {
    const base = input ? new Date(input) : new Date();
    const date = Number.isNaN(base.getTime()) ? new Date() : base;
    date.setHours(0, 0, 0, 0);

    // 周一作为一周起点
    const day = date.getDay();
    const offset = day === 0 ? -6 : 1 - day;
    date.setDate(date.getDate() + offset);
    return date;
  }
}
