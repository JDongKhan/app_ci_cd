<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ElMessage } from "element-plus";
import { ArrowLeft, Edit, Plus } from "@element-plus/icons-vue";
import {
  createRequirementComment,
  getRequirement,
  listRequirementComments
} from "@/api/requirements";
import { getErrorMessage } from "@/api/http";
import { descriptionHtml, linkifyText } from "@/utils/rich-text";
import { TASK_STATUS_META } from "@/config/tasks";
import { useAuthStore } from "@/stores/auth";
import RequirementDelegateDialog from "@/components/requirements/RequirementDelegateDialog.vue";
import RequirementFormDialog from "@/components/requirements/RequirementFormDialog.vue";
import RequirementQaMembersDialog from "@/components/requirements/RequirementQaMembersDialog.vue";
import RequirementScheduleDialog from "@/components/requirements/RequirementScheduleDialog.vue";
import TaskFormDialog from "@/components/tasks/TaskFormDialog.vue";
import type {
  Person,
  Requirement,
  RequirementComment,
  RequirementDelegate,
  RequirementPriority,
  TaskSummary
} from "@/types";

const props = defineProps<{
  requirementId?: string;
  embedded?: boolean;
}>();

const emit = defineEmits<{
  close: [];
  "open-task": [taskId: string];
}>();

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const requirement = ref<Requirement | null>(null);
const loading = ref(false);
const formVisible = ref(false);
const taskDialogVisible = ref(false);
const delegateVisible = ref(false);
const scheduleVisible = ref(false);
const scheduleScope = ref<"dev" | "qa">("dev");
const qaMembersVisible = ref(false);
const comments = ref<RequirementComment[]>([]);
const commentText = ref("");
const commentsLoading = ref(false);
const commentSubmitting = ref(false);

const PRIORITY_META: Record<RequirementPriority, { label: string; cls: string }> = {
  P0: { label: "P0 · 最高", cls: "pri-p0" },
  P1: { label: "P1 · 高", cls: "pri-p1" },
  P2: { label: "P2 · 普通", cls: "pri-p2" }
};

const STATUS_CLASS: Record<string, string> = {
  pending_tasks: "st-soft",
  pending: "st-none",
  in_progress: "st-dev",
  overdue: "st-overdue",
  done: "st-done"
};

interface CollaborationRow {
  id: string;
  code: string;
  title: string;
  isCurrent: boolean;
  devStartAt: string | null;
  devEndAt: string | null;
  qaStartAt: string | null;
  qaEndAt: string | null;
  devOwner: Person;
  qaOwner: Person;
  qaMembers: Person[];
  taskOwners: Person[];
  delegates: RequirementDelegate[];
  devHours: number | null;
  qaHours: number | null;
  status: string;
  statusLabel: string;
  devSchedule: ScheduleState;
  qaSchedule: ScheduleState;
}

interface ScheduleState {
  label: string;
  cls: string;
  range: string;
}

function formatPersonList(people: Person[]): string {
  return people.map((person) => person.name).join("、");
}

function scheduleRange(start: Date, due: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const fmt = (date: Date, withYear: boolean) =>
    `${withYear ? `${date.getFullYear()}/` : ""}${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;
  return `${fmt(start, true)} → ${fmt(due, start.getFullYear() !== due.getFullYear())}`;
}

function scheduleFor(
  startInput: string | null,
  endInput: string | null,
  status: string
): ScheduleState {
  if (!startInput || !endInput) {
    return { label: "未排期", cls: "sched-none", range: "—" };
  }

  const start = new Date(startInput);
  const end = new Date(endInput);
  const now = Date.now();

  let label = "进行中";
  let cls = "sched-active";
  if (status === "done") {
    label = "已完成";
    cls = "sched-done";
  } else if (now > end.getTime()) {
    label = "已逾期";
    cls = "sched-overdue";
  } else if (now < start.getTime()) {
    label = "未开始";
    cls = "sched-pending";
  }

  return { label, cls, range: scheduleRange(start, end) };
}

const collaborationRows = computed<CollaborationRow[]>(() => {
  if (!requirement.value) return [];
  const current = requirement.value;
  const ownerMap = new Map<string, Person>();
  for (const task of current.tasks) {
    ownerMap.set(task.owner.id, task.owner);
  }

  const currentRow = {
    id: current.id,
    code: current.code,
    title: current.title,
    isCurrent: true,
    devStartAt: current.devStartAt,
    devEndAt: current.devEndAt,
    qaStartAt: current.qaStartAt,
    qaEndAt: current.qaEndAt,
    devOwner: current.devOwner,
    qaOwner: current.qaOwner,
    qaMembers: current.qaMembers,
    taskOwners: Array.from(ownerMap.values()),
    delegates: current.delegates,
    devHours: current.devHours,
    qaHours: current.qaHours,
    status: current.status,
    statusLabel: current.statusLabel
  };

  const rows = [
    currentRow,
    ...current.relatedRequirements.map((item) => ({
      ...item,
      isCurrent: false
    }))
  ];

  return rows.map((row) => ({
    ...row,
    devSchedule: scheduleFor(row.devStartAt, row.devEndAt, row.status),
    qaSchedule: scheduleFor(row.qaStartAt, row.qaEndAt, row.status)
  }));
});

function taskParticipants(row: CollaborationRow): Person[] {
  return row.taskOwners.filter((person) => person.id !== row.devOwner.id);
}

function delegatesOf(row: CollaborationRow, scope: "dev" | "qa"): Person[] {
  return row.delegates
    .filter((delegate) => delegate.scope === scope)
    .map((delegate) => delegate.user);
}

const canManageDelegates = computed(() => {
  if (!requirement.value) return false;
  if (auth.isAdmin) return true;
  const userId = auth.user?.id;
  return (
    userId === requirement.value.devOwner.id ||
    userId === requirement.value.qaOwner.id ||
    requirement.value.qaMembers.some((member) => member.id === userId)
  );
});

const canEditDevSchedule = computed(() => {
  if (!requirement.value) return false;
  if (auth.isAdmin) return true;
  const userId = auth.user?.id;
  return (
    userId === requirement.value.devOwner.id ||
    requirement.value.delegates.some(
      (delegate) => delegate.scope === "dev" && delegate.user.id === userId
    )
  );
});

const canEditQaSchedule = computed(() => {
  if (!requirement.value) return false;
  if (auth.isAdmin) return true;
  const userId = auth.user?.id;
  return (
    userId === requirement.value.qaOwner.id ||
    requirement.value.qaMembers.some((member) => member.id === userId) ||
    requirement.value.delegates.some(
      (delegate) => delegate.scope === "qa" && delegate.user.id === userId
    )
  );
});

const canManageQaMembers = computed(() => {
  if (!requirement.value) return false;
  if (auth.isAdmin) return true;
  return auth.user?.id === requirement.value.qaOwner.id;
});

const qaTesters = computed(() => {
  if (!requirement.value) return [];
  return requirement.value.qaMembers.filter(
    (member) => member.id !== requirement.value?.qaOwner.id
  );
});

const devSchedule = computed<ScheduleState>(() => {
  if (!requirement.value) return { label: "未排期", cls: "sched-none", range: "—" };
  return scheduleFor(
    requirement.value.devStartAt,
    requirement.value.devEndAt,
    requirement.value.status
  );
});

const qaSchedule = computed<ScheduleState>(() => {
  if (!requirement.value) return { label: "未排期", cls: "sched-none", range: "—" };
  return scheduleFor(
    requirement.value.qaStartAt,
    requirement.value.qaEndAt,
    requirement.value.status
  );
});

function openSchedule(scope: "dev" | "qa") {
  scheduleScope.value = scope;
  scheduleVisible.value = true;
}

function requirementHref(id: string): string {
  return router.resolve({ name: "req-detail", params: { id } }).href;
}

function statusClassFor(status: string): string {
  return STATUS_CLASS[status] ?? "st-soft";
}

const requirementId = computed(() => props.requirementId || String(route.params.id || ""));

function formatDate(value: string): string {
  if (!value) return "—";
  return new Date(value).toLocaleDateString("zh-CN");
}

function formatDateTime(value: string): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

async function loadComments() {
  if (!requirementId.value) return;

  commentsLoading.value = true;
  try {
    comments.value = await listRequirementComments(requirementId.value);
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "加载评论失败"));
  } finally {
    commentsLoading.value = false;
  }
}

async function submitComment() {
  const content = commentText.value.trim();
  if (!content) {
    ElMessage.warning("请输入评论内容");
    return;
  }

  commentSubmitting.value = true;
  try {
    const comment = await createRequirementComment(requirementId.value, content);
    comments.value.push(comment);
    commentText.value = "";
    ElMessage.success("评论已发布");
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "发表评论失败"));
  } finally {
    commentSubmitting.value = false;
  }
}

async function load() {
  loading.value = true;
  try {
    requirement.value = await getRequirement(requirementId.value);
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "加载需求详情失败"));
  } finally {
    loading.value = false;
  }
}

function onSaved(next: Requirement) {
  requirement.value = next;
}

async function onTaskSaved() {
  await load();
}

function openTask(task: TaskSummary) {
  if (props.embedded) {
    emit("open-task", task.id);
    return;
  }
  router.push(`/tasks/${task.id}`);
}

onMounted(() => {
  load();
  loadComments();
});
</script>

<template>
  <div v-loading="loading" class="page-stack">
    <div v-if="!embedded" class="crumb">
      <el-button link :icon="ArrowLeft" @click="router.push('/reqs')">需求管理</el-button>
      <span class="crumb-sep">/</span>
      <span>{{ requirement?.code ?? "需求详情" }}</span>
    </div>

    <template v-if="requirement">
      <section class="detail-card">
        <div class="detail-top">
          <div class="detail-main">
            <div class="detail-code">{{ requirement.code }}</div>
            <h2 class="detail-title">{{ requirement.title }}</h2>
            <div
              v-if="requirement.description"
              class="detail-desc rich-desc"
              v-html="descriptionHtml(requirement.description)"
            ></div>
            <p v-else class="detail-desc">暂无描述</p>
          </div>
          <div class="detail-badges">
            <span class="pri" :class="PRIORITY_META[requirement.priority].cls">
              {{ PRIORITY_META[requirement.priority].label }}
            </span>
            <span class="pill" :class="STATUS_CLASS[requirement.status] || 'st-soft'">
              {{ requirement.statusLabel }}
            </span>
          </div>
        </div>

        <div class="detail-meta">
          <span>开发负责人 <b>{{ requirement.devOwner.name }}</b></span>
          <span>测试负责人 <b>{{ requirement.qaOwner.name }}</b></span>
          <span>产品负责人 <b>{{ requirement.pmOwner.name }}</b></span>
          <span>期望时间 <b>{{ formatDate(requirement.dueAt) }}</b></span>
          <span>研发工时 <b>{{ requirement.devHours ?? "—" }}{{ requirement.devHours !== null ? " h" : "" }}</b></span>
          <span>测试工时 <b>{{ requirement.qaHours ?? "—" }}{{ requirement.qaHours !== null ? " h" : "" }}</b></span>
          <span>任务 <b>{{ requirement.taskCount }}</b></span>
        </div>

        <div class="detail-actions">
          <el-button
            v-permission:disable="'req_create'"
            type="primary"
            :icon="Edit"
            @click="formVisible = true"
          >
            编辑需求
          </el-button>
        </div>
      </section>

      <section class="task-card">
        <div class="card-head">
          <h3>任务拆分</h3>
          <div class="task-head-actions">
            <span class="muted-text">{{ requirement.taskCount }} 个任务</span>
            <el-button
              v-permission:disable="'task_create'"
              type="primary"
              size="small"
              :icon="Plus"
              @click="taskDialogVisible = true"
            >
              新建任务
            </el-button>
          </div>
        </div>

        <el-table
          v-if="requirement.tasks.length"
          :data="requirement.tasks"
          class="task-table"
          @row-click="openTask"
        >
          <el-table-column label="任务" min-width="240">
            <template #default="{ row }">
              <div class="task-title">{{ row.title }}</div>
              <div class="task-sub">{{ row.owner.name }} · {{ TASK_STATUS_META[row.status as keyof typeof TASK_STATUS_META]?.label }}</div>
            </template>
          </el-table-column>

          <el-table-column label="状态" width="140">
            <template #default="{ row }">
              <span class="task-status" :class="TASK_STATUS_META[row.status as keyof typeof TASK_STATUS_META]?.cls">
                {{ row.statusLabel }}
              </span>
              <span v-if="row.overdueType" class="overdue-tag">
                {{ row.overdueType === "dev" ? "开发超时" : "测试超时" }}
              </span>
            </template>
          </el-table-column>

          <el-table-column label="进度" width="130">
            <template #default="{ row }">
              <div class="progress-wrap">
                <div class="progress-bar"><span :style="{ width: `${row.progress}%` }" /></div>
                <span class="progress-text">{{ row.progress }}%</span>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="流水" width="80">
            <template #default="{ row }">{{ row.pipelineCount }}</template>
          </el-table-column>

          <el-table-column label="工时" width="90">
            <template #default="{ row }">
              {{ row.estimatedHours ?? "—" }}{{ row.estimatedHours !== null ? " h" : "" }}
            </template>
          </el-table-column>

          <el-table-column label="截止" width="120">
            <template #default="{ row }">{{ formatDate(row.dueAt) }}</template>
          </el-table-column>

          <el-table-column label="" width="90" align="right">
            <template #default="{ row }">
              <el-button size="small" @click.stop="openTask(row)">详情</el-button>
            </template>
          </el-table-column>
        </el-table>

        <div v-else class="task-empty">
          还没有任务。开发负责人可以把需求拆成任务，任务下再挂 CI 流水。
        </div>
      </section>

      <section class="schedule-card">
        <div class="card-head">
          <h3>排期</h3>
          <span class="muted-text">研发、测试分别填写各自时间；两个时间都填写后才算已排期</span>
        </div>

        <div class="schedule-grid">
          <div class="schedule-block">
            <div class="schedule-block-head">
              <span class="schedule-block-title">研发排期</span>
              <span class="schedule-pill" :class="devSchedule.cls">
                {{ devSchedule.label }}
              </span>
            </div>
            <div class="schedule-range">{{ devSchedule.range }}</div>
            <div class="schedule-hours">研发工时：{{ requirement.devHours ?? "—" }}{{ requirement.devHours !== null ? " h" : "" }}</div>
            <el-button v-if="canEditDevSchedule" size="small" @click="openSchedule('dev')">
              {{ requirement.devStartAt && requirement.devEndAt ? "修改研发排期" : "填写研发排期" }}
            </el-button>
          </div>

          <div class="schedule-block">
            <div class="schedule-block-head">
              <span class="schedule-block-title">测试排期</span>
              <span class="schedule-pill" :class="qaSchedule.cls">
                {{ qaSchedule.label }}
              </span>
            </div>
            <div class="schedule-range">{{ qaSchedule.range }}</div>
            <div class="schedule-hours">测试工时：{{ requirement.qaHours ?? "—" }}{{ requirement.qaHours !== null ? " h" : "" }}</div>
            <div class="schedule-hours">
              测试人员：{{ qaTesters.length ? qaTesters.map((member) => member.name).join("、") : "—" }}
            </div>
            <div class="schedule-actions">
              <el-button v-if="canEditQaSchedule" size="small" @click="openSchedule('qa')">
                {{ requirement.qaStartAt && requirement.qaEndAt ? "修改测试排期" : "填写测试排期" }}
              </el-button>
              <el-button v-if="canManageQaMembers" size="small" @click="qaMembersVisible = true">
                分配测试人员
              </el-button>
            </div>
          </div>
        </div>
      </section>

      <section class="team-card">
        <div class="card-head">
          <h3>团队协作</h3>
          <div class="card-head-actions">
            <span class="muted-text">
              当前需求 + {{ requirement.relatedRequirements.length }} 个关联需求
            </span>
            <el-button v-if="canManageDelegates" size="small" @click="delegateVisible = true">
              设置代理
            </el-button>
          </div>
        </div>

        <el-table :data="collaborationRows" class="team-table">
          <el-table-column label="需求" min-width="220">
            <template #default="{ row }">
              <div class="collab-req">
                <a
                  v-if="!row.isCurrent"
                  class="collab-link"
                  :href="requirementHref(row.id)"
                  target="_blank"
                  rel="noopener"
                >
                  {{ row.code }}
                </a>
                <b v-else>{{ row.code }}</b>
                <span v-if="row.isCurrent" class="collab-current">当前需求</span>
              </div>
              <div class="collab-title">{{ row.title }}</div>
            </template>
          </el-table-column>

          <el-table-column label="开发" min-width="170">
            <template #default="{ row }">
              <div class="collab-person">
                <b>{{ row.devOwner.name }}</b>
                <small>{{ row.devOwner.team || "未分配团队" }}</small>
              </div>
              <div v-if="taskParticipants(row).length" class="collab-more">
                任务参与：{{ formatPersonList(taskParticipants(row)) }}
              </div>
              <div v-if="delegatesOf(row, 'dev').length" class="collab-more">
                代理：{{ formatPersonList(delegatesOf(row, "dev")) }}
              </div>
            </template>
          </el-table-column>

          <el-table-column label="测试" min-width="190">
            <template #default="{ row }">
              <div class="collab-person">
                <b>{{ row.qaOwner.name }}</b>
                <small>{{ row.qaOwner.team || "未分配团队" }}</small>
              </div>
              <div
                v-if="row.qaMembers.filter((member) => member.id !== row.qaOwner.id).length"
                class="collab-more"
              >
                +
                {{
                  row.qaMembers
                    .filter((member) => member.id !== row.qaOwner.id)
                    .map((member) => member.name)
                    .join("、")
                }}
              </div>
              <div v-if="delegatesOf(row, 'qa').length" class="collab-more">
                代理：{{ formatPersonList(delegatesOf(row, "qa")) }}
              </div>
            </template>
          </el-table-column>

          <el-table-column label="研发排期" width="160">
            <template #default="{ row }">
              <div class="collab-schedule">{{ row.devSchedule.range }}</div>
              <span class="schedule-pill" :class="row.devSchedule.cls">
                {{ row.devSchedule.label }}
              </span>
            </template>
          </el-table-column>

          <el-table-column label="测试排期" width="160">
            <template #default="{ row }">
              <div class="collab-schedule">{{ row.qaSchedule.range }}</div>
              <span class="schedule-pill" :class="row.qaSchedule.cls">
                {{ row.qaSchedule.label }}
              </span>
            </template>
          </el-table-column>

          <el-table-column label="工时评估" width="120">
            <template #default="{ row }">
              <div class="collab-more">研发 {{ row.devHours ?? "—" }} h</div>
              <div class="collab-more">测试 {{ row.qaHours ?? "—" }} h</div>
            </template>
          </el-table-column>

          <el-table-column label="当前状态" width="110">
            <template #default="{ row }">
              <span class="task-status" :class="statusClassFor(row.status)">
                {{ row.statusLabel }}
              </span>
            </template>
          </el-table-column>
        </el-table>

        <div v-if="!requirement.relatedRequirements.length" class="team-empty-hint">
          还没有关联需求，可在「编辑需求」里添加。
        </div>
      </section>

      <section class="comment-card">
        <div class="card-head">
          <h3>评论</h3>
          <span class="muted-text">{{ comments.length }} 条讨论</span>
        </div>

        <div class="comment-editor">
          <el-input
            v-model="commentText"
            type="textarea"
            :rows="3"
            maxlength="2000"
            show-word-limit
            placeholder="补充背景、验收细节或测试反馈…"
          />
          <div class="comment-editor-actions">
            <el-button type="primary" :loading="commentSubmitting" @click="submitComment">
              发表评论
            </el-button>
          </div>
        </div>

        <div v-loading="commentsLoading" class="comment-list">
          <div v-for="comment in comments" :key="comment.id" class="comment-item">
            <div class="comment-avatar">{{ comment.author.name.slice(0, 1) }}</div>
            <div class="comment-main">
              <div class="comment-head">
                <b>{{ comment.author.name }}</b>
                <span>{{ formatDateTime(comment.createdAt) }}</span>
              </div>
              <div class="comment-content" v-html="linkifyText(comment.content)"></div>
            </div>
          </div>
          <div v-if="!comments.length && !commentsLoading" class="comment-empty">
            还没有评论，来说两句。
          </div>
        </div>
      </section>

      <RequirementQaMembersDialog
        v-model="qaMembersVisible"
        :requirement="requirement"
        @saved="onSaved"
      />
      <RequirementScheduleDialog
        v-model="scheduleVisible"
        :requirement="requirement"
        :scope="scheduleScope"
        @saved="onSaved"
      />
      <RequirementDelegateDialog
        v-model="delegateVisible"
        :requirement="requirement"
        @saved="onSaved"
      />
      <RequirementFormDialog
        v-model="formVisible"
        :requirement="requirement"
        @saved="onSaved"
      />
      <TaskFormDialog
        v-model="taskDialogVisible"
        :requirement="requirement"
        @saved="onTaskSaved"
      />
    </template>

    <section v-else-if="!loading" class="empty-card">
      <div class="empty-title">需求不存在或已被删除</div>
      <el-button @click="router.push('/reqs')">返回需求列表</el-button>
    </section>
  </div>
</template>

<style scoped>
.crumb {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: 12.5px;
}

.crumb-sep {
  color: #cbd5e1;
}

.detail-card,
.task-card,
.schedule-card,
.team-card,
.comment-card {
  padding: 20px 22px;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 12px;
  box-shadow: var(--shadow);
}

.detail-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
}

.detail-main {
  min-width: 0;
}

.detail-code {
  color: var(--muted);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
}

.detail-title {
  margin: 4px 0 6px;
  font-size: 21px;
  line-height: 1.35;
}

.detail-desc {
  margin: 0;
  max-width: 820px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.7;
  white-space: pre-wrap;
}

.rich-desc {
  color: var(--ink-2);
  white-space: normal;
}

.rich-desc :deep(p) {
  margin: 0 0 6px;
}

.rich-desc :deep(ul),
.rich-desc :deep(ol) {
  margin: 4px 0 6px;
  padding-left: 20px;
}

.rich-desc :deep(a) {
  color: var(--blue);
  text-decoration: underline;
  word-break: break-all;
}

.rich-desc :deep(blockquote) {
  margin: 6px 0;
  padding-left: 10px;
  border-left: 3px solid var(--line);
  color: var(--muted);
}

.detail-badges {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}

.pri {
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

.pri-p0 {
  background: rgba(217, 79, 79, 0.1);
  color: #b91c1c;
}

.pri-p1 {
  background: rgba(183, 121, 31, 0.12);
  color: #b45309;
}

.pri-p2 {
  background: #f1f5f9;
  color: #475569;
}

.pill {
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

.st-soft {
  background: #f1f5f9;
  color: #475569;
}

.st-none {
  background: #f1f5f9;
  color: #8a95a9;
}

.st-dev {
  background: rgba(30, 95, 208, 0.1);
  color: #1a52b8;
}

.st-overdue {
  background: rgba(217, 79, 79, 0.1);
  color: #b91c1c;
}

.st-done {
  background: rgba(31, 157, 107, 0.1);
  color: #15803d;
}

.detail-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 20px;
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px dashed var(--line);
  color: var(--muted);
  font-size: 12px;
}

.detail-meta b {
  color: var(--ink-2);
  font-weight: 500;
}

.detail-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 14px;
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}

.card-head h3 {
  margin: 0;
  font-size: 15px;
}

.task-empty {
  padding: 26px;
  border: 1px dashed var(--line);
  border-radius: 10px;
  color: var(--muted);
  font-size: 12.5px;
  text-align: center;
}

.empty-card {
  padding: 44px 24px;
  background: var(--panel-solid);
  border: 1px dashed var(--line);
  border-radius: 14px;
  text-align: center;
}

.empty-title {
  margin-bottom: 16px;
  font-size: 17px;
  font-weight: 600;
}

.task-head-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}

.task-table {
  width: 100%;
  font-size: 12.5px;
}

.task-table :deep(.el-table__row) {
  cursor: pointer;
}

.task-title {
  color: var(--ink);
  font-weight: 500;
}

.task-sub {
  margin-top: 2px;
  color: var(--muted);
  font-size: 11px;
}

.task-status {
  padding: 2px 8px;
  border-radius: 999px;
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

.overdue-tag {
  margin-left: 6px;
  color: #b91c1c;
  font-size: 10px;
}

.progress-wrap {
  display: flex;
  align-items: center;
  gap: 7px;
}

.progress-bar {
  flex: 1;
  height: 6px;
  border-radius: 999px;
  background: #eef2f7;
  overflow: hidden;
}

.progress-bar span {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--blue);
}

.progress-text {
  color: var(--muted);
  font-size: 10.5px;
  min-width: 28px;
  text-align: right;
}

.team-table {
  width: 100%;
  font-size: 12.5px;
}

.collab-req {
  display: flex;
  align-items: center;
  gap: 8px;
}

.collab-link {
  color: var(--blue);
  text-decoration: underline;
}

.collab-current {
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(30, 95, 208, 0.1);
  color: #1a52b8;
  font-size: 10px;
  font-weight: 600;
}

.collab-title {
  margin-top: 3px;
  color: var(--muted);
  font-size: 11.5px;
}

.collab-person {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.collab-person b {
  font-size: 12.5px;
}

.collab-person small {
  color: var(--muted);
  font-size: 11px;
}

.collab-more {
  margin-top: 3px;
  color: var(--muted);
  font-size: 11px;
}

.card-head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.collab-schedule {
  color: var(--muted);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
}

.schedule-pill {
  display: inline-block;
  margin-top: 4px;
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
}

.sched-none {
  background: #f1f5f9;
  color: #94a3b8;
}

.sched-pending {
  background: #f1f5f9;
  color: #8a95a9;
}

.schedule-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
}

.schedule-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #f8fafc;
}

.schedule-block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.schedule-block-title {
  font-size: 13px;
  font-weight: 600;
}

.schedule-range {
  color: var(--ink-2);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
}

.schedule-hours {
  color: var(--muted);
  font-size: 11.5px;
}

.schedule-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.sched-active {
  background: rgba(30, 95, 208, 0.1);
  color: #1a52b8;
}

.sched-overdue {
  background: rgba(217, 79, 79, 0.1);
  color: #b91c1c;
}

.sched-done {
  background: rgba(31, 157, 107, 0.1);
  color: #15803d;
}

.team-empty-hint {
  margin-top: 10px;
  color: var(--muted);
  font-size: 12px;
}

.comment-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 16px;
}

.comment-editor-actions {
  display: flex;
  justify-content: flex-end;
}

.comment-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 40px;
}

.comment-item {
  display: flex;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #f8fafc;
}

.comment-avatar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: #e0e7ff;
  color: #3730a3;
  font-size: 12px;
  font-weight: 600;
}

.comment-main {
  flex: 1;
  min-width: 0;
}

.comment-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 4px;
  color: var(--muted);
  font-size: 11.5px;
}

.comment-head b {
  color: var(--ink-2);
  font-size: 12.5px;
}

.comment-content {
  color: var(--ink-2);
  font-size: 12.5px;
  line-height: 1.7;
  white-space: normal;
  word-break: break-word;
}

.comment-content :deep(a) {
  color: var(--blue);
  text-decoration: underline;
  word-break: break-all;
}

.comment-empty {
  color: var(--muted);
  font-size: 12px;
}
</style>
