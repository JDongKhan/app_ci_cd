<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ElMessage } from "element-plus";
import { ArrowRight, Refresh } from "@element-plus/icons-vue";
import { listMyTasks } from "@/api/tasks";
import { listMyRequirements } from "@/api/requirements";
import { getErrorMessage } from "@/api/http";
import { useAuthStore } from "@/stores/auth";
import { LEVEL_META, ROLE_META } from "@/config/permissions";
import { REQUIREMENT_STATUS_CLASS, TASK_STATUS_META } from "@/config/tasks";
import { pipelineStatusClass } from "@/config/pipelines";
import RequirementDrawer from "@/components/requirements/RequirementDrawer.vue";
import TaskDrawer from "@/components/tasks/TaskDrawer.vue";
import PipelineDetailPanel from "@/components/pipelines/PipelineDetailPanel.vue";
import type { Pipeline, Requirement, TaskSummary } from "@/types";

const auth = useAuthStore();

const tasks = ref<TaskSummary[]>([]);
const requirements = ref<Requirement[]>([]);
const loading = ref(false);
const activeTab = ref("ongoing");
const taskDrawerVisible = ref(false);
const selectedTaskId = ref("");
const reqDrawerVisible = ref(false);
const selectedRequirementId = ref("");
const selectedPipelineId = ref("");
const selectedPipelineTaskId = ref("");

const roleLabel = computed(() =>
  auth.user ? ROLE_META[auth.user.role]?.label ?? auth.user.role : ""
);
const levelLabel = computed(() => {
  if (!auth.user?.level) return "管理员";
  return LEVEL_META[auth.user.level] ?? auth.user.level;
});

const ongoingStatuses = computed<string[]>(() => {
  if (auth.isAdmin || auth.user?.role === "pm") return [];
  if (auth.user?.role === "qa") return ["ready", "testing", "release"];
  return ["none", "dev"];
});

const overdueTasks = computed(() =>
  tasks.value.filter((task) => Boolean(task.overdueType))
);

const ongoingTasks = computed(() => {
  if (auth.isAdmin || auth.user?.role === "pm") {
    return tasks.value.filter((task) => task.status !== "done" && !task.overdueType);
  }
  return tasks.value.filter(
    (task) => ongoingStatuses.value.includes(task.status) && !task.overdueType
  );
});

const otherTasks = computed(() => {
  if (auth.isAdmin || auth.user?.role === "pm") {
    return tasks.value.filter((task) => task.status === "done");
  }
  return tasks.value.filter(
    (task) => !ongoingStatuses.value.includes(task.status) && !task.overdueType
  );
});

const devOverdue = computed(
  () => tasks.value.filter((task) => task.overdueType === "dev").length
);
const testOverdue = computed(
  () => tasks.value.filter((task) => task.overdueType === "test").length
);
const activeCount = computed(() => ongoingTasks.value.length);
const doneCount = computed(
  () => tasks.value.filter((task) => task.status === "done").length
);

const tabs = computed(() => [
  {
    key: "ongoing",
    label: "进行中",
    count: ongoingTasks.value.length,
    hint: "只看当前阶段归我处理的任务"
  },
  {
    key: "overdue",
    label: "待处理异常",
    count: overdueTasks.value.length,
    hint: "开发 / 测试超时的任务统一收在这里"
  },
  {
    key: "other",
    label: "其他状态",
    count: otherTasks.value.length,
    hint: "已交接 / 已结束，仍可跟踪"
  },
  {
    key: "requirements",
    label: "我的需求",
    count: requirements.value.length,
    hint: "只显示我是开发 / 测试 / 产品负责人的需求"
  }
]);

const activeTabMeta = computed(
  () => tabs.value.find((tab) => tab.key === activeTab.value) ?? tabs.value[0]
);

const visibleTasks = computed(() => {
  if (activeTab.value === "overdue") return overdueTasks.value;
  if (activeTab.value === "other") return otherTasks.value;
  return ongoingTasks.value;
});

// 开发角色只看自己负责的任务；其他角色看需求下全部任务
const devOnlyOwnTasks = computed(
  () => !auth.isAdmin && auth.user?.role === "dev"
);

const requirementGroups = computed(() =>
  requirements.value.map((requirement) => {
    const tasks = requirement.tasks.filter(
      (task) => !devOnlyOwnTasks.value || task.owner.id === auth.user?.id
    );

    return {
      requirement,
      tasks: tasks.map((task) => ({
        task,
        pipelines: task.pipelines ?? []
      }))
    };
  })
);

// 选中第一个可用流水；选中项被删除或不在当前列表时自动切回
function ensureSelection() {
  const entries = requirementGroups.value.flatMap((group) =>
    group.tasks.flatMap((entry) =>
      entry.pipelines.map((pipeline) => ({
        pipelineId: pipeline.id,
        taskId: entry.task.id
      }))
    )
  );

  const exists = entries.some(
    (item) =>
      item.pipelineId === selectedPipelineId.value &&
      item.taskId === selectedPipelineTaskId.value
  );
  if (exists) return;

  selectedPipelineId.value = entries[0]?.pipelineId ?? "";
  selectedPipelineTaskId.value = entries[0]?.taskId ?? "";
}

function selectPipeline(pipeline: Pipeline, task: TaskSummary) {
  selectedPipelineId.value = pipeline.id;
  selectedPipelineTaskId.value = task.id;
}

const collapsedRequirements = ref<Record<string, boolean>>({});

function toggleRequirement(id: string) {
  collapsedRequirements.value[id] = !collapsedRequirements.value[id];
}

function isRequirementCollapsed(id: string): boolean {
  return Boolean(collapsedRequirements.value[id]);
}

function progressPercent(task: TaskSummary): number {
  // 后端已按「已完成合并阶段 / 4」换算成 0~100
  return Math.min(100, Math.max(0, Math.round(task.progress ?? 0)));
}


function formatDate(value: string): string {
  if (!value) return "—";
  return new Date(value).toLocaleDateString("zh-CN");
}

function statusClass(status: string): string {
  return TASK_STATUS_META[status as keyof typeof TASK_STATUS_META]?.cls ?? "ts-none";
}

function reqStatusClass(status: string): string {
  return REQUIREMENT_STATUS_CLASS[status] ?? "ts-none";
}

async function load() {
  loading.value = true;
  try {
    const [taskList, requirementList] = await Promise.all([
      listMyTasks(),
      listMyRequirements()
    ]);
    tasks.value = taskList;
    requirements.value = requirementList;
    ensureSelection();
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "加载首页数据失败"));
  } finally {
    loading.value = false;
  }
}

function openTask(task: TaskSummary) {
  selectedTaskId.value = task.id;
  taskDrawerVisible.value = true;
}

function openRequirement(requirement: Requirement) {
  selectedRequirementId.value = requirement.id;
  reqDrawerVisible.value = true;
}

onMounted(load);
</script>

<template>
  <div class="page-stack">
    <section class="page-head">
      <div>
        <h1>你好，{{ auth.user?.name }}</h1>
        <p class="sub">
          {{ roleLabel }}{{ auth.user?.level ? ` · ${levelLabel}` : "" }} 视角 · 进行中
          {{ activeCount }} 个，开发超时 {{ devOverdue }} 个，测试超时 {{ testOverdue }} 个。
        </p>
      </div>
      <div class="head-actions">
        <el-button :icon="Refresh" @click="load">刷新</el-button>
      </div>
    </section>

    <section class="stats">
      <div class="stat">
        <div class="stat-k">我的任务</div>
        <div class="stat-v">{{ tasks.length }}</div>
        <div class="stat-n">按你的角色负责人归属</div>
      </div>
      <div class="stat">
        <div class="stat-k">进行中</div>
        <div class="stat-v">{{ activeCount }}</div>
        <div class="stat-n">未结束的任务</div>
      </div>
      <div class="stat">
        <div class="stat-k">开发超时</div>
        <div class="stat-v over">{{ devOverdue }}</div>
        <div class="stat-n">未开始 / 开发中且超过截止</div>
      </div>
      <div class="stat">
        <div class="stat-k">测试超时</div>
        <div class="stat-v over">{{ testOverdue }}</div>
        <div class="stat-n">提测后超过截止</div>
      </div>
      <div class="stat">
        <div class="stat-k">已结束</div>
        <div class="stat-v">{{ doneCount }}</div>
        <div class="stat-n">任务已发布并归档</div>
      </div>
    </section>

    <section class="home-tabs">
      <button
        v-for="tab in tabs"
        :key="tab.key"
        type="button"
        class="htab"
        :class="{ on: activeTab === tab.key }"
        @click="activeTab = tab.key"
      >
        {{ tab.label }}<span class="cnt">{{ tab.count }}</span>
      </button>
      <span class="htab-hint">{{ activeTabMeta.hint }}</span>
    </section>

    <section v-loading="loading" class="table-card">
      <div class="card-head">
        <h3>{{ activeTabMeta.label }} · {{ activeTabMeta.count }} 条</h3>
        <span class="muted-text">
          {{
            activeTab === "requirements"
              ? "左侧按需求分组选择流水，右侧查看详情、打包记录与提交记录"
              : activeTab === "overdue"
                ? "超时任务请尽快处理，进入详情继续流转"
                : "点任务打开详情，合并 / 打包在任务详情里操作"
          }}
        </span>
      </div>

      <el-table
        v-if="activeTab !== 'requirements' && visibleTasks.length"
        :data="visibleTasks"
        class="home-table"
        @row-click="openTask"
      >
        <el-table-column label="任务" min-width="240">
          <template #default="{ row }">
            <div class="task-title">{{ row.title }}</div>
            <div class="task-sub">{{ row.requirement?.code }} · {{ row.owner.name }}</div>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="110">
          <template #default="{ row }">
            <span class="task-status" :class="statusClass(row.status)">{{ row.statusLabel }}</span>
          </template>
        </el-table-column>
        <el-table-column v-if="activeTab === 'overdue'" label="异常" width="110">
          <template #default="{ row }">
            <span class="overdue-tag">
              {{ row.overdueType === "dev" ? "开发超时" : "测试超时" }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="开始 - 结束" width="200">
          <template #default="{ row }">
            <span class="task-range">
              {{ formatDate(row.startAt) }} ~ {{ formatDate(row.dueAt) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="进度" width="150">
          <template #default="{ row }">
            <div class="pbar"><span :style="{ width: `${progressPercent(row)}%` }"></span></div>
            <div class="pbar-t">{{ progressPercent(row) }}%</div>
          </template>
        </el-table-column>
        <el-table-column label="" width="90" align="right">
          <template #default="{ row }">
            <el-button size="small" @click.stop="openTask(row)">详情</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div v-else-if="activeTab !== 'requirements'" class="empty-hint">
        {{
          activeTab === "ongoing"
            ? "当前没有归你阶段的任务。"
            : activeTab === "overdue"
              ? "没有超时的任务，状态良好。"
              : "没有其他状态的任务。"
        }}
      </div>

      <div v-else-if="requirements.length" class="home-req-layout">
        <aside class="home-req-nav">
          <div
            v-for="group in requirementGroups"
            :key="group.requirement.id"
            class="home-req-group"
          >
            <div class="home-req-head">
              <button
                type="button"
                class="home-req-toggle"
                @click="toggleRequirement(group.requirement.id)"
              >
                <el-icon
                  class="req-chevron"
                  :class="{ open: !isRequirementCollapsed(group.requirement.id) }"
                >
                  <ArrowRight />
                </el-icon>
                <span class="home-req-title">
                  <span class="home-req-code">{{ group.requirement.code }}</span>
                  <b>{{ group.requirement.title }}</b>
                </span>
              </button>
              <span class="home-req-side">
                <span class="task-status" :class="reqStatusClass(group.requirement.status)">
                  {{ group.requirement.statusLabel }}
                </span>
                <el-button link type="primary" @click="openRequirement(group.requirement)">
                  详情
                </el-button>
              </span>
            </div>

            <div v-show="!isRequirementCollapsed(group.requirement.id)" class="home-req-body">
              <div v-for="entry in group.tasks" :key="entry.task.id" class="home-task">
                <div class="home-task-head">
                  <span class="home-task-title">{{ entry.task.title }}</span>
                  <span class="home-task-owner">{{ entry.task.owner.name }}</span>
                  <span class="task-status" :class="statusClass(entry.task.status)">
                    {{ entry.task.statusLabel }}
                  </span>
                </div>

                <button
                  v-for="pipeline in entry.pipelines"
                  :key="pipeline.id"
                  type="button"
                  class="home-pipe-item"
                  :class="{ on: pipeline.id === selectedPipelineId }"
                  @click="selectPipeline(pipeline, entry.task)"
                >
                  <span class="home-pipe-item-head">
                    <span class="home-pipe-app">
                      {{ pipeline.app.name }}
                      <span v-if="pipeline.app.isComponent" class="component-tag">组件</span>
                    </span>
                    <span class="pipe-status" :class="pipelineStatusClass(pipeline.status)">
                      {{ pipeline.statusLabel }}
                    </span>
                  </span>
                  <code class="home-pipe-branch">{{ pipeline.branch }}</code>
                  <span class="home-pipe-progress">
                    <span class="pbar">
                      <span :style="{ width: `${pipeline.progress}%` }"></span>
                    </span>
                    <span class="pbar-t">{{ pipeline.progress }}%</span>
                  </span>
                </button>

                <div v-if="!entry.pipelines.length" class="home-pipe-empty">还没有流水</div>
              </div>

              <div v-if="!group.tasks.length" class="home-pipe-empty">
                这个需求下没有你负责的任务。
              </div>
            </div>
          </div>
        </aside>

        <section class="home-req-detail">
          <PipelineDetailPanel
            v-if="selectedPipelineId"
            :pipeline-id="selectedPipelineId"
            :task-id="selectedPipelineTaskId"
            @refresh="load"
          />
          <div v-else class="home-detail-empty">选择左侧流水查看详情与状态操作</div>
        </section>
      </div>
      <div v-else class="empty-hint">还没有和你相关的需求。</div>
    </section>

    <RequirementDrawer v-model="reqDrawerVisible" :requirement-id="selectedRequirementId" />
    <TaskDrawer v-model="taskDrawerVisible" :task-id="selectedTaskId" />
  </div>
</template>

<style scoped>
.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px 12px;
  border-bottom: 1px solid var(--line-soft);
}

.card-head h3 {
  margin: 0;
  font-size: 13.5px;
  font-weight: 700;
}

.home-table {
  width: 100%;
  font-size: 12.5px;
}

.home-table :deep(.el-table__row) {
  cursor: pointer;
}

.task-title {
  font-weight: 500;
}

.task-sub {
  margin-top: 2px;
  color: var(--muted);
  font-size: 11px;
}

.task-range {
  color: var(--ink-2);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
}

.task-status {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
}

.overdue-tag {
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(217, 79, 79, 0.1);
  color: #b91c1c;
  font-size: 10.5px;
  font-weight: 600;
}

.ts-none {
  background: #f1f5f9;
  color: #8a95a9;
}

.ts-dev {
  background: rgba(30, 95, 208, 0.1);
  color: #1a52b8;
}

.ts-ready {
  background: rgba(31, 157, 107, 0.1);
  color: #127a51;
}

.ts-testing {
  background: rgba(30, 95, 208, 0.1);
  color: #1a52b8;
}

.ts-release {
  background: rgba(183, 121, 31, 0.12);
  color: #b45309;
}

.ts-done {
  background: rgba(31, 157, 107, 0.1);
  color: #15803d;
}

.empty-hint {
  padding: 34px 12px;
  color: var(--muted);
  font-size: 12.5px;
  text-align: center;
}

.home-req-layout {
  display: grid;
  grid-template-columns: 330px minmax(0, 1fr);
  align-items: start;
  gap: 12px;
  padding: 14px;
}

.home-req-nav {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.home-req-group {
  border: 1px solid var(--line);
  border-radius: 9px;
  background: var(--panel-solid);
  overflow: hidden;
}

.home-req-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 10px;
  padding: 10px 12px;
}

.home-req-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  text-align: left;
  font-family: inherit;
  cursor: pointer;
}

.req-chevron {
  flex: none;
  color: var(--muted);
  font-size: 12px;
  transition: transform 0.16s ease;
}

.req-chevron.open {
  transform: rotate(90deg);
}

.home-req-body {
  display: flex;
  flex-direction: column;
}

.home-req-title {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.home-req-title b {
  font-size: 12.5px;
  line-height: 1.4;
}

.home-req-code {
  color: var(--muted);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10px;
}

.home-req-side {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  color: var(--muted);
}

.home-task {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 8px 10px;
  border-top: 1px dashed var(--line);
  background: #f8fafd;
}

.home-task-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.home-task-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--ink);
}

.home-task-owner {
  color: var(--muted);
  font-size: 11px;
}

.home-pipe-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  border: 1px solid var(--line-soft);
  border-radius: 7px;
  background: #ffffff;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}

.home-pipe-item:hover {
  border-color: rgba(30, 95, 208, 0.28);
}

.home-pipe-item.on {
  border-color: var(--blue);
  background: #f3f7ff;
  box-shadow: inset 0 0 0 1px rgba(30, 95, 208, 0.2);
}

.home-pipe-item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.home-pipe-progress {
  display: flex;
  align-items: center;
  gap: 6px;
}

.home-pipe-progress .pbar {
  flex: 1;
}

.home-pipe-progress .pbar-t {
  margin-top: 0;
  min-width: 32px;
  text-align: right;
}

.home-req-detail {
  min-width: 0;
}

.home-detail-empty {
  padding: 60px 16px;
  border: 1px dashed var(--line);
  border-radius: 10px;
  color: var(--muted);
  font-size: 12.5px;
  text-align: center;
}

.home-pipe-app {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.component-tag {
  flex: none;
  padding: 0 5px;
  border-radius: 4px;
  background: rgba(31, 157, 107, 0.08);
  color: #15803d;
  font-size: 10px;
  font-weight: 500;
}

.home-pipe-branch {
  max-width: 200px;
  overflow: hidden;
  color: var(--muted);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pipe-status {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
}

.ps-none {
  background: #f1f5f9;
  color: #8a95a9;
}

.ps-busy {
  background: rgba(30, 95, 208, 0.1);
  color: #1a52b8;
}

.ps-merged,
.ps-built {
  background: rgba(31, 157, 107, 0.1);
  color: #127a51;
}

.ps-passed,
.ps-verified,
.ps-done {
  background: rgba(31, 157, 107, 0.1);
  color: #15803d;
}

.ps-testing {
  background: rgba(30, 95, 208, 0.1);
  color: #1a52b8;
}

.ps-check {
  background: rgba(183, 121, 31, 0.12);
  color: #b45309;
}

.ps-conflict {
  background: rgba(217, 79, 79, 0.1);
  color: #b91c1c;
}

.home-pipe-empty {
  color: var(--muted);
  font-size: 11px;
}
</style>
