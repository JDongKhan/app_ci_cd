<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { ElMessage } from "element-plus";
import { ArrowLeft, ArrowRight, Refresh } from "@element-plus/icons-vue";
import { getTeamOverview } from "@/api/team";
import { getErrorMessage } from "@/api/http";
import type { TeamOverview, TeamScheduleItem } from "@/types";

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

const router = useRouter();
const loading = ref(false);
const overview = ref<TeamOverview | null>(null);
const weekStart = ref(startOfWeek(new Date()));
const statsRange = ref<"month" | "quarter">("month");

function startOfWeek(date: Date): Date {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  const day = copy.getDay();
  copy.setDate(copy.getDate() + (day === 0 ? -6 : 1 - day));
  return copy;
}

function addDays(date: Date, days: number): Date {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + days);
  return copy;
}

function toISODate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function formatMonthDay(date: Date): string {
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

const days = computed(() => Array.from({ length: 7 }, (_, index) => addDays(weekStart.value, index)));

const weekLabel = computed(() => `${formatMonthDay(days.value[0])} - ${formatMonthDay(days.value[6])}`);

const statsPeriodLabel = computed(() => {
  const range = overview.value?.statsRange;
  if (!range) return "";
  const start = new Date(range.start);
  const end = new Date(new Date(range.end).getTime() - 1);
  return `${formatMonthDay(start)} - ${formatMonthDay(end)} · ${range.workdays} 个工作日`;
});

const isCurrentWeek = computed(
  () => weekStart.value.getTime() === startOfWeek(new Date()).getTime()
);

interface ScheduleRow {
  item: TeamScheduleItem;
  showOwner: boolean;
  columnStart: number;
  columnSpan: number;
}

const scheduleRows = computed<ScheduleRow[]>(() => {
  const data = overview.value;
  if (!data) return [];

  const memberOrder = new Map(data.members.map((member, index) => [member.id, index]));
  const sorted = [...data.schedule].sort((left, right) => {
    const leftOrder = memberOrder.get(left.ownerId) ?? 99;
    const rightOrder = memberOrder.get(right.ownerId) ?? 99;
    return (
      leftOrder - rightOrder ||
      new Date(left.startAt).getTime() - new Date(right.startAt).getTime()
    );
  });

  const weekStartTime = weekStart.value.getTime();
  const weekEndTime = addDays(weekStart.value, 7).getTime() - 1;

  return sorted.map((item, index) => {
    const overlapStart = Math.max(new Date(item.startAt).getTime(), weekStartTime);
    const overlapEnd = Math.min(new Date(item.dueAt).getTime(), weekEndTime);
    const startIndex = Math.max(0, Math.floor((overlapStart - weekStartTime) / DAY_MS));
    const endIndex = Math.min(6, Math.floor((overlapEnd - weekStartTime) / DAY_MS));

    return {
      item,
      showOwner: index === 0 || sorted[index - 1].ownerId !== item.ownerId,
      columnStart: startIndex + 2,
      columnSpan: Math.max(1, endIndex - startIndex + 1)
    };
  });
});

function barClass(item: TeamScheduleItem): string {
  if (item.overdue) return "overdue";
  if (item.status === "none") return "pending";
  if (item.status === "dev") return "dev";
  return "test";
}

function shiftWeek(delta: number) {
  weekStart.value = addDays(weekStart.value, delta * 7);
  load();
}

function goCurrentWeek() {
  weekStart.value = startOfWeek(new Date());
  load();
}

async function load() {
  loading.value = true;
  try {
    overview.value = await getTeamOverview(toISODate(weekStart.value), statsRange.value);
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "加载团队数据失败"));
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="page-stack">
    <section class="page-head">
      <div>
        <h1>我的团队</h1>
        <p class="sub">
          查看直接下属的排期与任务统计。汇报关系可在「人员管理」中维护。
        </p>
      </div>
      <div class="head-actions">
        <el-button :icon="ArrowLeft" @click="shiftWeek(-1)">上一周</el-button>
        <el-button :disabled="isCurrentWeek" @click="goCurrentWeek">本周</el-button>
        <el-button @click="shiftWeek(1)">
          下一周
          <el-icon class="el-icon--right"><ArrowRight /></el-icon>
        </el-button>
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
      </div>
    </section>

    <template v-if="overview && overview.members.length">
      <section class="metric-grid">
        <div class="metric-card">
          <span class="metric-label">团队成员</span>
          <b class="metric-value">{{ overview.summary.memberCount }}</b>
        </div>
        <div class="metric-card">
          <span class="metric-label">进行中任务</span>
          <b class="metric-value">{{ overview.summary.runningTasks }}</b>
        </div>
        <div class="metric-card">
          <span class="metric-label">本周到期</span>
          <b class="metric-value">{{ overview.summary.dueThisWeek }}</b>
        </div>
        <div class="metric-card">
          <span class="metric-label">已超时</span>
          <b class="metric-value" :class="{ danger: overview.summary.overdueTasks > 0 }">
            {{ overview.summary.overdueTasks }}
          </b>
        </div>
      </section>

      <section class="panel">
        <div class="panel-head">
          <div>
            <h3>本周排期</h3>
            <span class="muted-text"> {{ weekLabel }}</span>
          </div>
          <div class="legend">
            <span class="legend-item"><i class="dot pending" />未开始</span>
            <span class="legend-item"><i class="dot dev" />开发中</span>
            <span class="legend-item"><i class="dot test" />测试 / 待发布</span>
            <span class="legend-item"><i class="dot overdue" />已超时</span>
          </div>
        </div>

        <div v-loading="loading" class="gantt">
          <div class="gantt-row gantt-head">
            <span class="owner-cell">成员</span>
            <span v-for="(day, index) in days" :key="day.toISOString()" class="day-cell">
              {{ formatMonthDay(day) }}
              <small>{{ WEEKDAY_LABELS[index] }}</small>
            </span>
          </div>

          <div v-for="row in scheduleRows" :key="row.item.id" class="gantt-row">
            <span class="owner-cell">{{ row.showOwner ? row.item.ownerName : "" }}</span>
            <span
              class="bar"
              :class="barClass(row.item)"
              :style="{ gridColumn: `${row.columnStart} / span ${row.columnSpan}` }"
              :title="`${row.item.title} · ${row.item.statusLabel}`"
            >
              {{ row.item.title }}
            </span>
          </div>

          <div v-if="!scheduleRows.length" class="empty-line">
            本周没有安排中的任务。
          </div>
        </div>
      </section>

      <section class="panel">
        <div class="panel-head">
          <div>
            <h3>成员统计</h3>
            <span class="muted-text">自测通过率 = 自测通过 / 自测判定次数</span>
          </div>
        </div>

        <el-table :data="overview.stats" empty-text="暂无统计数据" class="stats-table">
          <el-table-column label="成员" min-width="120">
            <template #default="{ row }">
              <div class="person-cell">
                <span class="person-avatar">{{ row.name.slice(0, 1) }}</span>
                <b>{{ row.name }}</b>
              </div>
            </template>
          </el-table-column>
          <el-table-column prop="activeTasks" label="在手" width="90" align="right" />
          <el-table-column prop="runningTasks" label="进行中" width="100" align="right" />
          <el-table-column label="超时" width="90" align="right">
            <template #default="{ row }">
              <span :class="{ 'danger-text': row.overdueTasks > 0 }">
                {{ row.overdueTasks }}
              </span>
            </template>
          </el-table-column>
          <el-table-column prop="completedThisMonth" label="本月完成" width="110" align="right" />
          <el-table-column label="自测通过率" width="120" align="right">
            <template #default="{ row }">
              {{ row.qaPassRate === null ? "—" : `${row.qaPassRate}%` }}
            </template>
          </el-table-column>
        </el-table>
      </section>

      <section class="panel">
        <div class="panel-head">
          <div>
            <h3>工时统计</h3>
            <span class="muted-text">
              {{ statsPeriodLabel }} · 预估工时按任务计划开始日期归入周期
            </span>
          </div>
          <el-radio-group v-model="statsRange" size="small" @change="load">
            <el-radio-button value="month">本月</el-radio-button>
            <el-radio-button value="quarter">本季度</el-radio-button>
          </el-radio-group>
        </div>

        <div class="hours-summary">
          <span>总预估 <b>{{ overview.summary.estimatedHours }} h</b></span>
          <span>总可用 <b>{{ overview.summary.availableHours }} h</b></span>
          <span>
            整体空闲比例
            <b>{{ overview.summary.idleRate === null ? "—" : `${overview.summary.idleRate}%` }}</b>
          </span>
        </div>

        <el-table :data="overview.stats" empty-text="暂无统计数据" class="stats-table">
          <el-table-column label="成员" min-width="120">
            <template #default="{ row }">
              <div class="person-cell">
                <span class="person-avatar">{{ row.name.slice(0, 1) }}</span>
                <b>{{ row.name }}</b>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="预估工时" width="120" align="right">
            <template #default="{ row }">{{ row.estimatedHours }} h</template>
          </el-table-column>
          <el-table-column label="可用工时" width="120" align="right">
            <template #default="{ row }">{{ row.availableHours }} h</template>
          </el-table-column>
          <el-table-column label="空闲比例" width="120" align="right">
            <template #default="{ row }">
              <span :class="{ 'danger-text': (row.idleRate ?? 0) >= 50 }">
                {{ row.idleRate === null ? "—" : `${row.idleRate}%` }}
              </span>
            </template>
          </el-table-column>
        </el-table>
      </section>
    </template>

    <section v-else-if="!loading" class="empty-card">
      <div class="empty-title">还没有直属成员</div>
      <p class="muted-text">
        在「人员管理」编辑成员，把「直属上级」设置为你，这里就会显示他们的排期与统计。
      </p>
      <el-button type="primary" @click="router.push('/staff')">去人员管理</el-button>
    </section>
  </div>
</template>

<style scoped>
.metric-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 12px;
}

.metric-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 14px 16px;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 12px;
  box-shadow: var(--shadow);
}

.metric-label {
  color: var(--muted);
  font-size: 11.5px;
}

.metric-value {
  color: var(--ink);
  font-size: 20px;
  font-weight: 600;
  line-height: 1.3;
}

.metric-value.danger {
  color: var(--red);
}

.legend {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.legend-item {
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--muted);
  font-size: 11px;
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.dot.pending {
  background: #e2e8f0;
}

.dot.dev {
  background: var(--blue);
}

.dot.test {
  background: #7c6bd6;
}

.dot.overdue {
  background: #dc2626;
}

.gantt {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.gantt-row {
  display: grid;
  grid-template-columns: 90px repeat(7, minmax(0, 1fr));
  gap: 0;
  align-items: center;
}

.gantt-head {
  align-items: end;
}

.gantt-head .day-cell,
.gantt-head .owner-cell {
  padding-bottom: 6px;
  border-bottom: 1px solid var(--line);
}

.day-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-left: 6px;
  padding-right: 6px;
  color: var(--ink-2);
  font-size: 11.5px;
  line-height: 1.4;
}

.day-cell small {
  color: var(--muted);
  font-size: 10.5px;
}

.owner-cell {
  color: var(--ink-2);
  font-size: 12px;
  font-weight: 500;
  padding-right: 10px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bar {
  display: flex;
  align-items: center;
  height: 28px;
  margin: 2px 3px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bar.dev {
  background: var(--blue-soft);
  color: #1a52b8;
}

.bar.test {
  background: #f4f0ff;
  color: #1a52b8;
}

.bar.pending {
  background: #f1f5f9;
  color: var(--muted);
}

.bar.overdue {
  background: #fdecec;
  color: var(--red);
  border-color: #f1cccc;
}

.empty-line {
  padding: 24px;
  color: var(--muted);
  font-size: 12.5px;
  text-align: center;
}

.stats-table {
  width: 100%;
  font-size: 12.5px;
}

.hours-summary {
  display: flex;
  align-items: center;
  gap: 18px;
  flex-wrap: wrap;
  margin-bottom: 12px;
  color: var(--muted);
  font-size: 12px;
}

.hours-summary b {
  color: var(--ink-2);
  font-weight: 600;
}

.person-cell {
  display: flex;
  align-items: center;
  gap: 8px;
}

.person-avatar {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--blue-soft);
  color: var(--blue);
  font-size: 11px;
  font-weight: 600;
}

.danger-text {
  color: var(--red);
  font-weight: 600;
}

.empty-card {
  padding: 44px 24px;
  background: var(--panel-solid);
  border: 1px dashed var(--line);
  border-radius: 14px;
  text-align: center;
}

.empty-title {
  margin-bottom: 8px;
  font-size: 17px;
  font-weight: 600;
}

.empty-card .muted-text {
  margin: 0 0 16px;
}
</style>
