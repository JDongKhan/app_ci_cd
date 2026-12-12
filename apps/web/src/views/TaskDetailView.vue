<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ElMessage, ElMessageBox } from "element-plus";
import { ArrowLeft, Delete, Document, Edit, Plus } from "@element-plus/icons-vue";
import { deleteTask, getTask, listTaskCommits } from "@/api/tasks";
import { advanceTaskStatus } from "@/api/pipelines";
import { cancelBuild, listTaskBuilds } from "@/api/builds";
import { getErrorMessage } from "@/api/http";
import { useAuthStore } from "@/stores/auth";
import { PRIORITY_META, TASK_STATUS_META } from "@/config/tasks";
import {
  PIPELINE_STAGES,
  failedQaBuild,
  pipelineStatusClass
} from "@/config/pipelines";
import TaskFormDialog from "@/components/tasks/TaskFormDialog.vue";
import PipelineFormDialog from "@/components/pipelines/PipelineFormDialog.vue";
import PipelineActions from "@/components/pipelines/PipelineActions.vue";
import ArtifactDownloadDialog from "@/components/artifacts/ArtifactDownloadDialog.vue";
import BuildLogDialog from "@/components/builds/BuildLogDialog.vue";
import CommitDiffDialog from "@/components/tasks/CommitDiffDialog.vue";
import CommitListDialog from "@/components/tasks/CommitListDialog.vue";
import type {
  AppOperation,
  BuildRecord,
  Pipeline,
  TaskCommit,
  TaskDetail
} from "@/types";

const props = defineProps<{
  taskId?: string;
  embedded?: boolean;
}>();

const emit = defineEmits<{
  close: [];
}>();

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();

const task = ref<TaskDetail | null>(null);
const loading = ref(false);
const activeTab = ref("overview");
const editVisible = ref(false);
const pipelineVisible = ref(false);
const builds = ref<BuildRecord[]>([]);
const buildLogVisible = ref(false);
const activeBuild = ref<BuildRecord | null>(null);
const artifactVisible = ref(false);
const artifactBuild = ref<BuildRecord | null>(null);
const pipelineCommits = ref<Record<string, TaskCommit[]>>({});
const commitListVisible = ref(false);
const commitListPipeline = ref<Pipeline | null>(null);
const commitDiffVisible = ref(false);
const activeCommitSha = ref("");
const activeCommitPipelineId = ref("");
const cancelingBuildId = ref("");
let buildsTimer: ReturnType<typeof setInterval> | null = null;
let operationsTimer: ReturnType<typeof setInterval> | null = null;
const notifiedFailedOperations = new Set<string>();

const taskId = computed(() => props.taskId || String(route.params.id || ""));
const requirementHref = computed(() => {
  if (!task.value) return "#";
  return router.resolve({
    name: "req-detail",
    params: { id: task.value.requirement.id }
  }).href;
});
const statusMeta = computed(() =>
  task.value ? TASK_STATUS_META[task.value.status] : null
);

const NEXT_ACTION: Record<string, { label: string; target: string; role: string }> = {
  none: { label: "开始开发", target: "dev", role: "dev" },
  dev: { label: "提测", target: "ready", role: "dev" },
  ready: { label: "开始测试", target: "testing", role: "qa" },
  testing: { label: "进入待发布", target: "release", role: "qa" },
  release: { label: "完成发布", target: "done", role: "qa" }
};

const nextAction = computed(() => (task.value ? NEXT_ACTION[task.value.status] : null));
const taskStatus = computed(() => task.value?.status ?? "");

// 任务负责人可编辑自己的任务；非负责人需要 L2/L3 开发或管理员
const canEditTask = computed(() => {
  if (!task.value) return false;
  if (auth.isAdmin) return true;

  const user = auth.user;
  if (!user || user.role !== "dev") return false;

  return task.value.owner.id === user.id || user.level !== "l1";
});

function formatDate(value: string | null): string {
  if (!value) return "—";
  return new Date(value).toLocaleDateString("zh-CN");
}

function formatDateTime(value: string): string {
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

function formatCommitDate(value: string): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

function mergedStagesOf(commit: TaskCommit) {
  const merged = new Set(commit.mergedStages ?? []);
  return PIPELINE_STAGES.filter((stage) => merged.has(stage.key));
}

function canRoleAct(role: string): boolean {
  return auth.isAdmin || auth.user?.role === role;
}

function openConflict(pipeline: Pipeline) {
  return pipeline.conflicts.find((conflict) => !conflict.resolvedAt) ?? null;
}

function conflictTargetBranch(pipeline: Pipeline): string {
  const conflict = openConflict(pipeline);
  if (!conflict) return "";
  return (
    pipeline.app.branches[conflict.stage as keyof typeof pipeline.app.branches] ??
    conflict.stage
  );
}

function hasStage(pipeline: Pipeline, stage: string): boolean {
  return pipeline.merges.some((merge) => merge.stage === stage && !merge.invalidatedAt);
}

// 合并记录只展示最近 2 条，完整记录仍可在详情数据中查看
const RECENT_MERGE_LIMIT = 2;

function recentMerges(pipeline: Pipeline) {
  return pipeline.merges.slice(-RECENT_MERGE_LIMIT);
}

function isBuildRunning(pipeline: Pipeline): boolean {
  return pipeline.latestBuild?.status === "running";
}

function latestBuildFailed(pipeline: Pipeline): boolean {
  return pipeline.latestBuild?.status === "failed";
}

async function loadBuilds() {
  try {
    builds.value = await listTaskBuilds(taskId.value);
  } catch {
    builds.value = [];
  }

  if (builds.value.some((record) => record.status === "running")) {
    if (!buildsTimer) {
      buildsTimer = setInterval(async () => {
        await loadBuilds();
        await load();
      }, 2000);
    }
  } else if (buildsTimer) {
    clearInterval(buildsTimer);
    buildsTimer = null;
  }
}

async function loadPipelineCommits() {
  if (!task.value) return;

  const entries = await Promise.all(
    task.value.pipelines.map(async (pipeline) => {
      try {
        const list = await listTaskCommits(taskId.value, 2, pipeline.id);
        return [pipeline.id, list] as const;
      } catch {
        return [pipeline.id, []] as const;
      }
    })
  );

  pipelineCommits.value = Object.fromEntries(entries);
}

function openCommitDiff(pipeline: Pipeline, commit: TaskCommit) {
  activeCommitPipelineId.value = pipeline.id;
  activeCommitSha.value = commit.sha;
  commitDiffVisible.value = true;
}

function openCommitList(pipeline: Pipeline) {
  commitListPipeline.value = pipeline;
  commitListVisible.value = true;
}

function activeOperation(pipeline: Pipeline): AppOperation | null {
  const operation = pipeline.operation;
  return operation && (operation.status === "queued" || operation.status === "running")
    ? operation
    : null;
}

function isPipelineBusy(pipeline: Pipeline): boolean {
  return Boolean(activeOperation(pipeline));
}

async function cancelBuildRecord(row: BuildRecord) {
  try {
    await ElMessageBox.confirm(
      `确认取消流水「${row.pipeline.name}」正在执行的打包？`,
      "取消打包",
      { type: "warning", confirmButtonText: "取消打包", cancelButtonText: "返回" }
    );
  } catch {
    return;
  }

  cancelingBuildId.value = row.id;
  try {
    await cancelBuild(row.id);
    ElMessage.success("打包已取消");
    await load();
    await loadBuilds();
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "取消打包失败"));
  } finally {
    cancelingBuildId.value = "";
  }
}

function refreshOperationPolling() {
  const active = task.value?.pipelines.some((pipeline) => isPipelineBusy(pipeline));
  if (active) {
    if (!operationsTimer) {
      operationsTimer = setInterval(() => {
        void pollOperations();
      }, 5000);
    }
    return;
  }

  if (operationsTimer) {
    clearInterval(operationsTimer);
    operationsTimer = null;
  }
}

async function pollOperations() {
  if (!task.value) return;

  try {
    const next = await getTask(taskId.value);
    task.value = next;

    for (const pipeline of next.pipelines) {
      const operation = pipeline.operation;
      if (operation?.status === "failed" && !notifiedFailedOperations.has(operation.id)) {
        notifiedFailedOperations.add(operation.id);
        ElMessage.error(operation.message || "排队操作执行失败");
      }
    }

    if (next.pipelines.some((pipeline) => pipeline.latestBuild?.status === "running")) {
      await loadBuilds();
    }
  } catch {
    // 轮询失败不打扰用户，下一轮继续
  }

  refreshOperationPolling();
}

async function load() {
  loading.value = true;
  try {
    task.value = await getTask(taskId.value);
    await Promise.all([loadBuilds(), loadPipelineCommits()]);
    refreshOperationPolling();
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "加载任务详情失败"));
  } finally {
    loading.value = false;
  }
}

function onSaved(next: TaskDetail) {
  task.value = next;
}

async function onPipelineSaved() {
  await load();
}

async function reload() {
  await load();
  await loadBuilds();
}

async function advance() {
  if (!task.value || !nextAction.value) return;

  try {
    await ElMessageBox.confirm(
      `确认将任务推进到「${TASK_STATUS_META[nextAction.value.target].label}」？`,
      nextAction.value.label,
      { type: "info", confirmButtonText: "确认", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }

  try {
    task.value = await advanceTaskStatus(task.value.id, nextAction.value.target);
    ElMessage.success(`任务已进入「${task.value.statusLabel}」`);
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "推进任务状态失败"));
  }
}

const appPipelines = computed(
  () => task.value?.pipelines.filter((pipeline) => !pipeline.app.isComponent) ?? []
);
const componentPipelines = computed(
  () => task.value?.pipelines.filter((pipeline) => pipeline.app.isComponent) ?? []
);
const orderedPipelines = computed(() => [
  ...appPipelines.value,
  ...componentPipelines.value
]);

async function onPipelineBuilt(record: BuildRecord | null) {
  if (record) {
    activeBuild.value = record;
    buildLogVisible.value = true;
  }
  await reload();
}

function openBuildLog(record: BuildRecord) {
  activeBuild.value = record;
  buildLogVisible.value = true;
}

function openArtifacts(record: BuildRecord) {
  artifactBuild.value = record;
  artifactVisible.value = true;
}

function buildStatusClass(status: string): string {
  if (status === "success") return "bs-success";
  if (status === "failed") return "bs-failed";
  if (status === "canceled") return "bs-canceled";
  return "bs-running";
}

function formatDuration(value: number | null): string {
  if (!value && value !== 0) return "—";
  if (value < 1000) return `${value}ms`;
  const seconds = value / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = seconds / 60;
  if (minutes < 60) return `${minutes.toFixed(1)}min`;
  return `${(minutes / 60).toFixed(1)}h`;
}

function openRequirement() {
  if (!task.value) return;

  const requirementId = task.value.requirement.id;
  if (props.embedded) {
    emit("close");
  }
  router.push(`/reqs/${requirementId}`);
}

async function removeTask() {
  if (!task.value) return;

  try {
    await ElMessageBox.confirm(
      `确认删除任务「${task.value.title}」？删除后任务从需求中移除，历史流水与产物保留。`,
      "删除任务",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }

  try {
    await deleteTask(task.value.id);
    ElMessage.success("任务已删除");
    if (props.embedded) {
      emit("close");
      return;
    }
    router.push(`/reqs/${task.value.requirement.id}`);
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "删除任务失败"));
  }
}

onMounted(load);

// 同一组件内直接切换任务 URL 时，需要重新加载对应任务
watch(taskId, () => {
  activeTab.value = "overview";
  load();
});

onBeforeUnmount(() => {
  if (buildsTimer) clearInterval(buildsTimer);
  if (operationsTimer) clearInterval(operationsTimer);
  buildsTimer = null;
  operationsTimer = null;
});
</script>

<template>
  <div v-loading="loading" class="page-stack">
    <div v-if="!embedded" class="crumb">
      <el-button link :icon="ArrowLeft" @click="router.push('/reqs')">需求管理</el-button>
      <span class="crumb-sep">/</span>
      <el-button v-if="task" link @click="router.push(`/reqs/${task.requirement.id}`)">
        {{ task.requirement.code }}
      </el-button>
      <span class="crumb-sep">/</span>
      <span>{{ task?.title ?? "任务详情" }}</span>
    </div>

    <template v-if="task">
      <section class="detail-card">
        <div class="detail-top">
          <div class="detail-main">
            <div class="detail-code">
              <a
                class="req-link"
                :href="requirementHref"
                target="_blank"
                rel="noopener"
                title="在新标签页打开需求详情"
              >
                {{ task.requirement.code }}
              </a>
              · 任务
            </div>
            <h2 class="detail-title">{{ task.title }}</h2>
            <p class="detail-desc">{{ task.description || "暂无任务描述" }}</p>
          </div>
          <div class="detail-badges">
            <span class="pri" :class="PRIORITY_META[task.priority].cls">
              {{ PRIORITY_META[task.priority].label }}
            </span>
            <span class="task-status" :class="statusMeta?.cls">{{ task.statusLabel }}</span>
            <span v-if="task.overdueType" class="overdue-tag">
              {{ task.overdueType === "dev" ? "开发超时" : "测试超时" }}
            </span>
          </div>
        </div>

        <div class="detail-meta">
          <span>任务负责人 <b>{{ task.owner.name }}</b></span>
          <span>开始 <b>{{ formatDate(task.startAt) }}</b></span>
          <span>截止 <b>{{ formatDate(task.dueAt) }}</b></span>
          <span>工时评估 <b>{{ task.estimatedHours ?? "—" }}{{ task.estimatedHours !== null ? " h" : "" }}</b></span>
          <span>CI 流水 <b>{{ task.pipelineCount }}</b></span>
          <span>进度 <b>{{ task.progress }}%</b></span>
        </div>

        <div class="detail-actions">
          <el-button :icon="Document" @click="openRequirement">查看需求详情</el-button>
          <el-button v-if="auth.isAdmin" type="danger" plain :icon="Delete" @click="removeTask">
            删除任务
          </el-button>
          <el-button
            v-if="nextAction && canRoleAct(nextAction.role)"
            type="primary"
            @click="advance"
          >
            {{ nextAction.label }}
          </el-button>
          <el-button
            :icon="Edit"
            :disabled="!canEditTask"
            @click="editVisible = true"
          >
            编辑任务
          </el-button>
        </div>
      </section>

      <section class="tab-card">
        <el-tabs v-model="activeTab">
          <el-tab-pane label="概览" name="overview">
            <div class="overview-grid">
              <div class="overview-item">
                <span class="ov-label">所属需求</span>
                <b>{{ task.requirement.code }} · {{ task.requirement.title }}</b>
              </div>
              <div class="overview-item">
                <span class="ov-label">任务负责人</span>
                <b>{{ task.owner.name }}（{{ task.owner.account }}）</b>
              </div>
              <div class="overview-item">
                <span class="ov-label">优先级</span>
                <b>{{ PRIORITY_META[task.priority].label }}</b>
              </div>
              <div class="overview-item">
                <span class="ov-label">当前状态</span>
                <b>{{ task.statusLabel }}</b>
              </div>
              <div class="overview-item">
                <span class="ov-label">最近状态变更</span>
                <b>{{ formatDate(task.statusAt) }}</b>
              </div>
              <div class="overview-item">
                <span class="ov-label">创建时间</span>
                <b>{{ formatDate(task.createdAt) }}</b>
              </div>
            </div>
          </el-tab-pane>

          <el-tab-pane label="CI 流水" name="pipelines">
            <div class="pipeline-head">
              <span class="muted-text">
                共 {{ task.pipelines.length }} 条流水（应用 {{ appPipelines.length }} · 组件
                {{ componentPipelines.length }}） · 合并 / 打包 / 验证都在这里操作
              </span>
              <el-button
                v-permission:disable="'pipe_create'"
                type="primary"
                size="small"
                :icon="Plus"
                @click="pipelineVisible = true"
              >
                新建流水
              </el-button>
            </div>

            <div v-if="orderedPipelines.length" class="pipe-list">
              <template v-for="(pipeline, index) in orderedPipelines" :key="pipeline.id">
                <div
                  v-if="componentPipelines.length && index === appPipelines.length"
                  class="pipe-section-head"
                >
                  <span>组件流水</span>
                  <span class="pipe-section-note">
                    组件流水同样走合并 / 打包 / 验证，供依赖它的应用检查
                  </span>
                </div>

                <article class="pipe-card">
                  <div class="pipe-top">
                    <div>
                      <div class="pipe-name">
                        {{ pipeline.name }}
                        <span class="platform-tag">{{ pipeline.app.platform.toUpperCase() }}</span>
                        <span v-if="!pipeline.app.isComponent" class="artifact-tag">
                          {{ pipeline.app.artifactType }}
                        </span>
                        <span v-if="pipeline.app.isComponent" class="component-tag">组件</span>
                      </div>
                      <div class="pipe-repo">{{ pipeline.app.repo }}</div>
                    </div>
                    <span class="pipe-status" :class="pipelineStatusClass(pipeline.status)">
                      {{ pipeline.statusLabel }}
                    </span>
                  </div>

                <div class="pipe-branch">
                  <span class="branch-key">分支</span>
                  <code>{{ pipeline.branch }}</code>
                </div>

                <div class="stage-row">
                  <span
                    v-for="stage in PIPELINE_STAGES"
                    :key="stage.key"
                    class="stage-dot"
                    :class="{ on: hasStage(pipeline, stage.key) }"
                    :title="stage.label"
                  />
                  <span class="stage-label">{{ pipeline.progress }}%</span>
                </div>

                <div v-if="openConflict(pipeline)" class="conflict-box">
                  <b>合并冲突 · {{ openConflict(pipeline)?.stage.toUpperCase() }}</b>
                  <div>临时分支：<code>{{ openConflict(pipeline)?.tempBranch }}</code></div>
                  <div class="conflict-files">
                    冲突文件：{{ openConflict(pipeline)?.files.join("、") }}
                  </div>
                  <div class="conflict-note">
                    <div>
                      冲突分支 <code>{{ openConflict(pipeline)?.tempBranch }}</code>
                      已基于 Feature 分支创建并推送。
                    </div>
                    <div>
                      解决方式：<code>git fetch origin</code> →
                      <code>git checkout {{ openConflict(pipeline)?.tempBranch }}</code> →
                      <code>git merge origin/{{ conflictTargetBranch(pipeline) }}</code>，
                      解决冲突后执行
                      <code>git push origin {{ openConflict(pipeline)?.tempBranch }}</code>。
                    </div>
                    <div>完成后点击「已解决冲突 · 合并」，平台会把冲突分支合入目标分支并推送。</div>
                  </div>
                </div>

                <div class="pipe-actions">
                  <PipelineActions
                    :pipeline="pipeline"
                    :task-status="taskStatus"
                    @refresh="reload"
                    @built="onPipelineBuilt"
                  />

                  <span v-if="isBuildRunning(pipeline)" class="stage-hint">
                    打包中 {{ pipeline.latestBuild?.progress ?? 0 }}%，请等待完成
                  </span>
                  <span
                    v-else-if="latestBuildFailed(pipeline)"
                    class="stage-hint build-failed-hint"
                  >
                    最近一次打包失败：{{ pipeline.latestBuild?.failReason || "未知原因" }}，
                    请修复后{{ failedQaBuild(pipeline) ? "重新合并 QA，再打包" : "重新打包" }}
                  </span>

                  <span v-if="pipeline.status === 'none'" class="stage-hint">
                    任务进入开发中后可合并 QA
                  </span>
                  <span
                    v-else-if="pipeline.status === 'dev_merged' && pipeline.rework"
                    class="stage-hint"
                  >
                    自测不通过或测试退回：修复代码后先重新合并 QA
                  </span>
                  <span
                    v-else-if="
                      pipeline.status === 'dev_merged' &&
                      !pipeline.rework &&
                      !failedQaBuild(pipeline)
                    "
                    class="stage-hint"
                  >
                    已合入 QA，可以打包
                  </span>
                  <span
                    v-else-if="pipeline.status === 'dev_built' && pipeline.latestBuild?.status === 'success'"
                    class="stage-hint"
                  >
                    QA 包已就绪，请完成自测
                  </span>
                  <span v-else-if="pipeline.status === 'dev_passed'" class="stage-hint">
                    {{ taskStatus === "testing" ? "可以合并 UAT" : "先提测，进入测试中后可合并 UAT" }}
                  </span>
                  <span
                    v-else-if="pipeline.status === 'testing' && taskStatus === 'testing'"
                    class="stage-hint"
                  >
                    打包 UAT 后进入待发布
                  </span>
                  <span
                    v-else-if="pipeline.status === 'testing' && taskStatus === 'release'"
                    class="stage-hint"
                  >
                    UAT 包已就绪，可以合并 Release
                  </span>
                  <span
                    v-else-if="pipeline.status === 'release_check' && pipeline.latestBuild?.status === 'success'"
                    class="stage-hint"
                  >
                    Release 包已就绪，等待验证
                  </span>
                  <span v-else-if="pipeline.status === 'release_verified'" class="stage-hint">
                    验证通过，可合回 master
                  </span>
                  <span v-else-if="pipeline.status === 'done'" class="stage-hint">
                    流水已结束，可从构建记录查看日志
                  </span>
                </div>

                <div v-if="pipeline.merges.length" class="merge-list">
                  <div class="merge-list-head">
                    <span>合并记录</span>
                    <span class="merge-list-note">每次合并产生一条，最多展示最近 2 条</span>
                  </div>
                  <div v-for="merge in recentMerges(pipeline)" :key="merge.id" class="merge-row">
                    <span class="merge-stage">{{ merge.stage.toUpperCase() }}</span>
                    <code class="merge-branches">{{ merge.fromBranch }} → {{ merge.toBranch }}</code>
                    <span class="merge-sha">{{ merge.sha.slice(0, 7) }}</span>
                    <span class="merge-commits">{{ merge.commits }} commits</span>
                    <span class="merge-time">{{ formatDateTime(merge.mergedAt) }}</span>
                  </div>
                </div>

                <div class="pipe-commits">
                  <div class="pipe-commits-head">
                    <span class="pipe-commits-title">最近提交</span>
                    <el-button link type="primary" @click="openCommitList(pipeline)">
                      提交记录
                    </el-button>
                  </div>

                  <div
                    v-if="pipelineCommits[pipeline.id]?.length"
                    class="pipe-commit-list"
                  >
                    <div
                      v-for="commit in pipelineCommits[pipeline.id]"
                      :key="commit.sha"
                      class="pipe-commit-row"
                    >
                      <code class="pipe-commit-sha">{{ commit.sha.slice(0, 7) }}</code>
                      <span class="pipe-commit-msg">{{ commit.message }}</span>
                      <span class="pipe-commit-merge">
                        <span
                          v-for="stage in mergedStagesOf(commit)"
                          :key="stage.key"
                          class="commit-merge-tag"
                          :class="`stage-${stage.key}`"
                        >
                          {{ stage.label }}
                        </span>
                        <span
                          v-if="!commit.mergedStages?.length"
                          class="commit-merge-tag unmerged"
                        >
                          未合入
                        </span>
                      </span>
                      <span class="pipe-commit-time">{{ formatCommitDate(commit.date) }}</span>
                      <el-button link type="primary" @click="openCommitDiff(pipeline, commit)">
                        Diff
                      </el-button>
                    </div>
                  </div>
                  <div v-else class="pipe-commit-empty">暂无提交记录</div>
                </div>
                </article>
              </template>
            </div>

            <div v-else class="tab-empty">
              还没有 CI 流水。新建流水后，任务进入开发中即可合并 QA。
            </div>
          </el-tab-pane>

          <el-tab-pane label="构建记录" name="builds">
            <el-table
              v-if="builds.length"
              :data="builds"
              class="build-table"
              empty-text="暂无构建"
            >
              <el-table-column label="流水 / 阶段" min-width="200">
                <template #default="{ row }">
                  <div class="build-name">{{ row.pipeline.name }}</div>
                  <div class="build-sub">
                    {{ row.stageLabel }} · {{ row.pipeline.branch }}
                  </div>
                </template>
              </el-table-column>

              <el-table-column label="版本 / Build" width="140">
                <template #default="{ row }">
                  <div class="build-version">{{ row.versionName || "—" }}</div>
                  <div class="build-sub">#{{ row.buildNumber }}</div>
                </template>
              </el-table-column>

              <el-table-column label="状态" width="130">
                <template #default="{ row }">
                  <span class="build-status" :class="buildStatusClass(row.status)">
                    {{ row.statusLabel }}
                  </span>
                </template>
              </el-table-column>

              <el-table-column label="进度" width="150">
                <template #default="{ row }">
                  <div class="build-progress">
                    <div class="build-progress-bar">
                      <span
                        :class="{ failed: row.status === 'failed' }"
                        :style="{ width: `${row.status === 'failed' ? 100 : row.progress}%` }"
                      />
                    </div>
                    <span class="build-progress-text">
                      {{ row.status === "failed" ? "失败" : `${row.progress}%` }}
                    </span>
                  </div>
                </template>
              </el-table-column>

              <el-table-column label="耗时" width="90">
                <template #default="{ row }">{{ formatDuration(row.durationMs) }}</template>
              </el-table-column>

              <el-table-column label="触发人" width="100">
                <template #default="{ row }">{{ row.triggeredByName || "—" }}</template>
              </el-table-column>

              <el-table-column label="开始时间" width="170">
                <template #default="{ row }">{{ row.startedAt ? formatDateTime(row.startedAt) : "排队中" }}</template>
              </el-table-column>

              <el-table-column label="" width="230" align="right">
                <template #default="{ row }">
                  <el-button
                    v-if="row.status === 'running'"
                    size="small"
                    type="danger"
                    plain
                    :loading="cancelingBuildId === row.id"
                    @click="cancelBuildRecord(row)"
                  >
                    取消
                  </el-button>
                  <el-button
                    v-if="row.artifacts.length"
                    size="small"
                    type="primary"
                    @click="openArtifacts(row)"
                  >
                    产物<span v-if="row.artifacts.length > 1">（{{ row.artifacts.length }}）</span>
                  </el-button>
                  <el-button size="small" @click="openBuildLog(row)">日志</el-button>
                </template>
              </el-table-column>
            </el-table>
            <div v-else class="tab-empty">
              还没有构建记录。在 CI 流水里打包后，这里会展示每次构建的状态、耗时与日志。
            </div>
          </el-tab-pane>
        </el-tabs>
      </section>

      <TaskFormDialog v-model="editVisible" :task="task" @saved="onSaved" />
      <PipelineFormDialog v-model="pipelineVisible" :task="task" @saved="onPipelineSaved" />
      <BuildLogDialog v-model="buildLogVisible" :build="activeBuild" />
      <ArtifactDownloadDialog
        v-model="artifactVisible"
        :artifacts="artifactBuild?.artifacts ?? []"
        :subtitle="
          artifactBuild
            ? `${artifactBuild.pipeline.name} · ${artifactBuild.versionName || '—'} · #${artifactBuild.buildNumber}`
            : ''
        "
      />
      <CommitListDialog
        v-model="commitListVisible"
        :task-id="taskId"
        :pipeline-id="commitListPipeline?.id ?? ''"
        :pipeline-name="commitListPipeline?.name ?? ''"
        :branch="commitListPipeline?.branch ?? ''"
      />
      <CommitDiffDialog
        v-model="commitDiffVisible"
        :task-id="taskId"
        :pipeline-id="activeCommitPipelineId"
        :commit-sha="activeCommitSha"
      />
    </template>

    <section v-else-if="!loading" class="empty-card">
      <div class="empty-title">任务不存在或已被删除</div>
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
.tab-card {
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

.req-link {
  color: var(--blue);
  text-decoration: none;
}

.req-link:hover {
  text-decoration: underline;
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

.detail-badges {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
  flex-wrap: wrap;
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

.task-status {
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11px;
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
  color: #b91c1c;
  font-size: 10.5px;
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

.overview-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 12px;
}

.overview-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 12px 14px;
  border: 1px solid var(--line-soft);
  border-radius: 9px;
  background: #f7f9fc;
}

.ov-label {
  color: var(--muted);
  font-size: 11px;
}

.overview-item b {
  font-size: 13px;
  font-weight: 500;
}

.tab-empty {
  padding: 34px 24px;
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

.pipeline-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.pipe-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pipe-card {
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--panel-solid);
}

.pipe-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.pipe-name {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 13.5px;
  font-weight: 600;
}

.platform-tag,
.artifact-tag {
  padding: 1px 6px;
  border-radius: 4px;
  background: #f1f5f9;
  color: var(--muted);
  font-size: 10px;
  font-weight: 500;
}

.artifact-tag {
  background: rgba(30, 95, 208, 0.1);
  color: #1a52b8;
}

.component-tag {
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(31, 157, 107, 0.08);
  color: #15803d;
  font-size: 10px;
  font-weight: 500;
}

.pipe-section-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 4px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink-2);
}

.pipe-section-note {
  color: var(--muted);
  font-size: 11px;
  font-weight: 400;
}

.pipe-repo {
  margin-top: 2px;
  color: var(--muted);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pipe-status {
  flex: 0 0 auto;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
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

.ps-passed {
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

.ps-verified,
.ps-done {
  background: rgba(31, 157, 107, 0.1);
  color: #15803d;
}

.ps-conflict {
  background: rgba(217, 79, 79, 0.1);
  color: #b91c1c;
}

.pipe-branch {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  color: var(--muted);
  font-size: 11.5px;
}

.pipe-branch code {
  color: var(--ink-2);
  font-size: 11px;
}

.branch-key {
  color: var(--muted);
  font-size: 11px;
}

.stage-row {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
}

.stage-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #e2e8f0;
}

.stage-dot.on {
  background: var(--blue);
}

.stage-label {
  margin-left: 5px;
  color: var(--muted);
  font-size: 10.5px;
}

.conflict-box {
  margin-top: 10px;
  padding: 10px 12px;
  border: 1px solid #f1cccc;
  border-radius: 8px;
  background: #fdf6f6;
  color: #7f1d1d;
  font-size: 11.5px;
  line-height: 1.7;
}

.conflict-box b {
  display: block;
  margin-bottom: 3px;
  color: #991b1b;
  font-size: 12px;
}

.conflict-box code {
  font-size: 10.5px;
  word-break: break-all;
}

.conflict-files {
  color: #7f1d1d;
}

.conflict-note {
  display: flex;
  flex-direction: column;
  gap: 3px;
  color: #a15c5c;
  font-size: 11px;
  line-height: 1.6;
}

.pipe-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

.pipe-operation {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 8px;
  border: 1px solid #fde68a;
  border-radius: 999px;
  background: rgba(183, 121, 31, 0.07);
  color: #b45309;
  font-size: 11px;
  font-weight: 600;
}

.stage-hint {
  color: var(--muted);
  font-size: 11px;
}

.pipe-delete {
  margin-left: auto;
}

.build-failed-hint {
  color: #b91c1c;
}

.merge-list {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--line);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.merge-list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  color: var(--ink-2);
  font-size: 11.5px;
  font-weight: 600;
}

.merge-list-note {
  color: var(--muted);
  font-size: 10.5px;
  font-weight: 400;
}

.merge-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  color: var(--muted);
  font-size: 10.5px;
}

.merge-stage {
  padding: 0 6px;
  border-radius: 4px;
  background: #f1f5f9;
  color: var(--ink-2);
  font-weight: 600;
}

.merge-branches {
  color: var(--ink-2);
  font-size: 10.5px;
}

.merge-sha {
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.build-table {
  width: 100%;
  font-size: 12.5px;
}

.build-name {
  font-weight: 500;
}

.build-version {
  font-size: 12px;
  font-weight: 500;
}

.build-sub {
  margin-top: 2px;
  color: var(--muted);
  font-size: 11px;
}

.build-status {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
}

.bs-running {
  background: rgba(30, 95, 208, 0.1);
  color: #1a52b8;
}

.bs-success {
  background: rgba(31, 157, 107, 0.1);
  color: #15803d;
}

.bs-failed {
  background: rgba(217, 79, 79, 0.1);
  color: #b91c1c;
}

.bs-canceled {
  background: #f1f5f9;
  color: #8a95a9;
}

.build-progress {
  display: flex;
  align-items: center;
  gap: 7px;
}

.build-progress-bar {
  flex: 1;
  height: 6px;
  border-radius: 999px;
  background: #eef2f7;
  overflow: hidden;
}

.build-progress-bar span {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--blue);
}

.build-progress-bar span.failed {
  background: #dc2626;
}

.build-progress-text {
  min-width: 32px;
  color: var(--muted);
  font-size: 10.5px;
  text-align: right;
}

.pipe-commits {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--line);
}

.pipe-commits-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
}

.pipe-commits-title {
  color: var(--muted);
  font-size: 11px;
}

.pipe-commit-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pipe-commit-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  font-size: 11px;
}

.pipe-commit-sha {
  flex: none;
  padding: 0 5px;
  border-radius: 4px;
  background: #eef2ff;
  color: #4338ca;
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10.5px;
}

.pipe-commit-msg {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--ink-2);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pipe-commit-merge {
  flex: none;
  display: inline-flex;
  gap: 4px;
}

.pipe-commit-time {
  flex: none;
  color: var(--muted);
  font-size: 10.5px;
}

.pipe-commit-empty {
  color: var(--muted);
  font-size: 11px;
}
</style>
