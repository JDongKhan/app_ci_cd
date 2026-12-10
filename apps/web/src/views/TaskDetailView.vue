<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ElMessage, ElMessageBox } from "element-plus";
import { ArrowLeft, Delete, Document, Edit, Plus } from "@element-plus/icons-vue";
import { deleteTask, getTask, listTaskCommits } from "@/api/tasks";
import {
  advanceTaskStatus,
  deletePipeline,
  fetchPipelineDependencies,
  mergePipeline,
  resolvePipeline,
  testReject,
  verifyPipeline
} from "@/api/pipelines";
import { cancelBuild, cancelPipelineBuild, listTaskBuilds, qaVerdict, triggerBuild } from "@/api/builds";
import { artifactDownloadUrl } from "@/api/artifacts";
import { getErrorMessage } from "@/api/http";
import { useAuthStore } from "@/stores/auth";
import { PRIORITY_META, TASK_STATUS_META } from "@/config/tasks";
import {
  PIPELINE_STAGES,
  isConflictStatus,
  pipelineStatusClass
} from "@/config/pipelines";
import TaskFormDialog from "@/components/tasks/TaskFormDialog.vue";
import PipelineFormDialog from "@/components/pipelines/PipelineFormDialog.vue";
import BuildLogDialog from "@/components/builds/BuildLogDialog.vue";
import CommitDiffDialog from "@/components/tasks/CommitDiffDialog.vue";
import CommitListDialog from "@/components/tasks/CommitListDialog.vue";
import type {
  AppOperation,
  AppOperationWaiting,
  BuildRecord,
  Pipeline,
  PipelineDependencyCheck,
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
const actingPipelineId = ref("");
const builds = ref<BuildRecord[]>([]);
const buildingPipelineId = ref("");
const buildLogVisible = ref(false);
const activeBuild = ref<BuildRecord | null>(null);
const buildDialogVisible = ref(false);
const buildTarget = ref<Pipeline | null>(null);
const buildForm = reactive({
  versionName: "",
  buildNumber: 1,
  channel: ""
});
const buildDependencies = ref<PipelineDependencyCheck | null>(null);
const dependenciesLoading = ref(false);
const pipelineCommits = ref<Record<string, TaskCommit[]>>({});
const commitListVisible = ref(false);
const commitListPipeline = ref<Pipeline | null>(null);
const commitDiffVisible = ref(false);
const activeCommitSha = ref("");
const activeCommitPipelineId = ref("");
const cancelingPipelineId = ref("");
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

const MERGE_PERMISSION: Record<string, string> = {
  qa: "merge_qa",
  uat: "merge_uat",
  release: "merge_release",
  master: "merge_master"
};

const MERGE_ALLOWED: Record<string, string[]> = {
  qa: ["none", "dev_merged"],
  uat: ["dev_passed"],
  release: ["testing"],
  master: ["release_verified"]
};

const CONFLICT_STAGE: Record<string, string> = {
  dev_conflict: "qa",
  test_conflict: "uat",
  release_conflict: "release",
  accept_conflict: "master"
};

const MERGE_LABEL: Record<string, string> = {
  qa: "合并 QA",
  uat: "合并 UAT",
  release: "合并 Release",
  master: "合回 master"
};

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

function canMerge(pipeline: Pipeline, stage: string): boolean {
  if (!auth.hasPermission(MERGE_PERMISSION[stage])) return false;

  if (stage === "qa") {
    if (pipeline.status === "none") return true;
    // 自测不通过 / 打包失败后需要先重新合并 QA；合并完成后才显示打包
    if (pipeline.status === "dev_merged") {
      return Boolean(pipeline.rework) || failedQaBuild(pipeline);
    }
    if (pipeline.status === "dev_built") return failedQaBuild(pipeline);
    return false;
  }

  if (stage === "uat") {
    return pipeline.status === "dev_passed" && taskStatus.value === "testing";
  }

  if (stage === "release") {
    return (
      pipeline.status === "testing" &&
      taskStatus.value === "release" &&
      pipeline.latestBuild?.status === "success"
    );
  }

  if (stage === "master") {
    return pipeline.status === "release_verified" && taskStatus.value === "release";
  }

  return MERGE_ALLOWED[stage].includes(pipeline.status);
}

function canResolve(pipeline: Pipeline): boolean {
  const stage = CONFLICT_STAGE[pipeline.status];
  return Boolean(stage) && auth.hasPermission(MERGE_PERMISSION[stage]);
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

// 最近一次 QA 打包失败且仍对应当前 QA 合并；失败后重新合并过即视为过期，可以再打包
function failedQaBuild(pipeline: Pipeline): boolean {
  const latest = pipeline.latestBuild;
  if (!latest || latest.stage !== "qa" || latest.status !== "failed") return false;

  const qaMerges = pipeline.merges.filter(
    (merge) => merge.stage === "qa" && !merge.invalidatedAt
  );
  if (!qaMerges.length) return true;

  const latestMerge = qaMerges[qaMerges.length - 1];
  if (new Date(latestMerge.mergedAt).getTime() > new Date(latest.createdAt).getTime()) {
    return false;
  }

  return !(
    latestMerge.sha &&
    latest.mergeSha &&
    latest.mergeSha !== latestMerge.sha
  );
}

const BUILD_LABEL: Record<string, string> = {
  dev_merged: "打包 QA",
  dev_built: "重新打包",
  testing: "打包 UAT",
  release_check: "打包 Release"
};

function buildStageFor(pipeline: Pipeline): string | null {
  if (
    pipeline.status === "dev_merged" &&
    !pipeline.rework &&
    !failedQaBuild(pipeline)
  ) {
    return "qa";
  }
  if (pipeline.status === "testing" && taskStatus.value === "testing") return "uat";
  if (pipeline.status === "release_check") return "release";
  return null;
}

function canBuild(pipeline: Pipeline): boolean {
  const stage = buildStageFor(pipeline);
  if (!stage || !auth.hasPermission("build_run")) return false;

  const stageRole = stage === "qa" ? "dev" : "qa";
  return auth.isAdmin || auth.user?.role === stageRole;
}

function isBuildRunning(pipeline: Pipeline): boolean {
  return pipeline.latestBuild?.status === "running";
}

function latestBuildFailed(pipeline: Pipeline): boolean {
  return pipeline.latestBuild?.status === "failed";
}

function canVerdict(pipeline: Pipeline): boolean {
  return (
    pipeline.status === "dev_built" &&
    pipeline.latestBuild?.status === "success" &&
    auth.hasPermission("build_run") &&
    (auth.isAdmin || auth.user?.role === "dev")
  );
}

function canRejectTest(pipeline: Pipeline): boolean {
  return (
    pipeline.status === "testing" &&
    taskStatus.value === "testing" &&
    auth.hasPermission("test_run")
  );
}

function canVerify(pipeline: Pipeline): boolean {
  return (
    pipeline.status === "release_check" &&
    taskStatus.value === "release" &&
    pipeline.latestBuild?.status === "success" &&
    auth.hasPermission("verify")
  );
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

function isWaitingResult(value: unknown): value is AppOperationWaiting {
  return Boolean(
    value && typeof value === "object" && (value as { waiting?: boolean }).waiting
  );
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

function operationLabel(operation: AppOperation | null): string {
  return operation?.status === "queued" ? "排队中" : "执行中";
}

function canCancelBuild(pipeline: Pipeline): boolean {
  return (
    pipeline.latestBuild?.status === "running" ||
    activeOperation(pipeline)?.type === "build"
  );
}

async function cancelPipelineBuildAction(pipeline: Pipeline) {
  try {
    await ElMessageBox.confirm(
      `确认取消流水「${pipeline.name}」的打包任务？`,
      "取消打包",
      { type: "warning", confirmButtonText: "取消打包", cancelButtonText: "返回" }
    );
  } catch {
    return;
  }

  cancelingPipelineId.value = pipeline.id;
  try {
    await cancelPipelineBuild(pipeline.id);
    ElMessage.success("打包已取消");
    await load();
    await loadBuilds();
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "取消打包失败"));
  } finally {
    cancelingPipelineId.value = "";
  }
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

async function removePipeline(pipeline: Pipeline) {
  try {
    await ElMessageBox.confirm(
      `确认删除流水「${pipeline.name}」（分支 ${pipeline.branch}）？删除后该流水的合并与打包记录一并移除。`,
      "删除流水",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }

  try {
    await deletePipeline(pipeline.id);
    ElMessage.success("流水已删除");
    await load();
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "删除流水失败"));
  }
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

async function doMerge(pipeline: Pipeline, stage: "qa" | "uat" | "release" | "master") {
  actingPipelineId.value = pipeline.id;
  try {
    const result = await mergePipeline(pipeline.id, stage);
    if (isWaitingResult(result)) {
      ElMessage.info(`${MERGE_LABEL[stage]}已加入等待队列`);
      await load();
      return;
    }
    ElMessage.success(`${MERGE_LABEL[stage]}完成`);
    await load();
  } catch (error) {
    ElMessage.error(getErrorMessage(error, `${MERGE_LABEL[stage]}失败`));
    await load();
  } finally {
    actingPipelineId.value = "";
  }
}

async function resolve(pipeline: Pipeline) {
  actingPipelineId.value = pipeline.id;
  try {
    const result = await resolvePipeline(pipeline.id);
    if (isWaitingResult(result)) {
      ElMessage.info("已解决冲突 · 合并已加入等待队列");
      await load();
      return;
    }
    ElMessage.success("冲突已解决并完成合并");
    await load();
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "解决冲突失败"));
    await load();
  } finally {
    actingPipelineId.value = "";
  }
}

function parseChannels(raw: string | null | undefined): string[] {
  return (raw ?? "")
    .split(/[,，]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

const buildChannelOptions = computed(() =>
  buildTarget.value ? parseChannels(buildTarget.value.app.channels) : []
);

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

// 依赖未就绪或仍在加载时禁止提交打包
const buildDependenciesBlocked = computed(
  () =>
    dependenciesLoading.value ||
    (buildDependencies.value ? !buildDependencies.value.satisfied : false)
);

const buildDialogTitle = computed(() => {
  if (!buildTarget.value) return "打包参数";
  const stage = buildStageFor(buildTarget.value);
  const label =
    stage === "qa" ? "QA" : stage === "uat" ? "UAT" : stage === "release" ? "Release" : "";
  return label ? `打包 ${label}` : "打包参数";
});

function openBuildDialog(pipeline: Pipeline) {
  buildTarget.value = pipeline;
  const last = pipeline.latestBuild;
  const channels = parseChannels(pipeline.app.channels);
  buildForm.versionName = last?.versionName || "1.0.0";
  buildForm.buildNumber = (last?.buildNumber ?? 0) + 1;
  buildForm.channel =
    last?.channel && channels.includes(last.channel) ? last.channel : channels[0] ?? "";

  buildDependencies.value = null;
  const stage = buildStageFor(pipeline);
  if (stage) {
    void loadBuildDependencies(pipeline.id, stage);
  }

  buildDialogVisible.value = true;
}

async function loadBuildDependencies(pipelineId: string, stage: string) {
  dependenciesLoading.value = true;
  try {
    buildDependencies.value = await fetchPipelineDependencies(pipelineId, stage);
  } catch (error) {
    buildDependencies.value = null;
    ElMessage.error(getErrorMessage(error, "加载依赖组件状态失败"));
  } finally {
    dependenciesLoading.value = false;
  }
}

function submitBuildDialog() {
  if (!buildTarget.value) return;

  if (!buildForm.versionName.trim()) {
    ElMessage.warning("请填写版本号");
    return;
  }

  if (!Number.isInteger(buildForm.buildNumber) || buildForm.buildNumber < 1) {
    ElMessage.warning("请填写正确的 Build 号");
    return;
  }

  if (buildChannelOptions.value.length && !buildForm.channel) {
    ElMessage.warning("请选择渠道");
    return;
  }

  if (buildDependenciesBlocked.value) {
    ElMessage.warning(
      dependenciesLoading.value ? "正在检查依赖组件状态" : "依赖组件未就绪，暂不能打包"
    );
    return;
  }

  void build(buildTarget.value);
}

async function build(pipeline: Pipeline) {
  buildingPipelineId.value = pipeline.id;
  try {
    const record = await triggerBuild(pipeline.id, {
      versionName: buildForm.versionName.trim(),
      buildNumber: buildForm.buildNumber,
      channel: buildForm.channel
    });
    if (isWaitingResult(record)) {
      ElMessage.info("打包已加入等待队列");
      buildDialogVisible.value = false;
      await load();
      return;
    }
    ElMessage.success("已进入打包队列");
    activeBuild.value = record;
    buildLogVisible.value = true;
    buildDialogVisible.value = false;
    await load();
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "触发打包失败"));
  } finally {
    buildingPipelineId.value = "";
  }
}

async function verdict(pipeline: Pipeline, pass: boolean) {
  let reason = "";

  if (!pass) {
    try {
      const result = await ElMessageBox.prompt("请填写自测拒绝原因", "自测拒绝", {
        confirmButtonText: "拒绝",
        cancelButtonText: "取消",
        inputPlaceholder: "例如 首页列表滚动卡顿"
      });
      reason = result.value || "自测拒绝";
    } catch {
      return;
    }
  } else {
    try {
      await ElMessageBox.confirm("确认 QA 包自测通过？", "自测通过", {
        type: "info",
        confirmButtonText: "通过",
        cancelButtonText: "取消"
      });
    } catch {
      return;
    }
  }

  try {
    await qaVerdict(pipeline.id, pass, reason || undefined);
    ElMessage.success(pass ? "已标记自测通过" : "已拒绝并退回开发");
    await load();
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "自测判定失败"));
  }
}

function openBuildLog(record: BuildRecord) {
  activeBuild.value = record;
  buildLogVisible.value = true;
}

function downloadArtifact(artifactId: string) {
  window.open(artifactDownloadUrl(artifactId), "_blank");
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

async function rejectTest(pipeline: Pipeline) {
  let reason = "";
  try {
    const result = await ElMessageBox.prompt("请填写测试不通过原因", "测试不通过", {
      confirmButtonText: "退回开发",
      cancelButtonText: "取消",
      inputPlaceholder: "例如 UAT 包登录态失效"
    });
    reason = result.value || "测试不通过";
  } catch {
    return;
  }

  try {
    await testReject(pipeline.id, reason);
    ElMessage.success("已退回开发，任务回到开发中");
    await load();
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "测试不通过操作失败"));
  }
}

async function verify(pipeline: Pipeline, pass: boolean) {
  let reason = "";

  if (!pass) {
    try {
      const result = await ElMessageBox.prompt("请填写验证不通过原因", "验证不通过", {
        confirmButtonText: "不通过",
        cancelButtonText: "取消",
        inputPlaceholder: "例如 Release 包闪退"
      });
      reason = result.value || "Release 验证不通过";
    } catch {
      return;
    }
  } else {
    try {
      await ElMessageBox.confirm("确认 Release 验证通过？", "验证通过", {
        type: "info",
        confirmButtonText: "通过",
        cancelButtonText: "取消"
      });
    } catch {
      return;
    }
  }

  try {
    await verifyPipeline(pipeline.id, pass, reason || undefined);
    ElMessage.success(pass ? "Release 验证通过" : "已退回测试中");
    await load();
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "发布验证失败"));
  }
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
                  <span v-if="activeOperation(pipeline)" class="pipe-operation">
                    {{ operationLabel(activeOperation(pipeline)) }}
                  </span>
                  <el-button
                    v-if="!isBuildRunning(pipeline) && canMerge(pipeline, 'qa')"
                    size="small"
                    type="primary"
                    :loading="actingPipelineId === pipeline.id"
                    :disabled="isPipelineBusy(pipeline)"
                    @click="doMerge(pipeline, 'qa')"
                  >
                    {{
                      pipeline.status === "dev_merged" || pipeline.status === "dev_built"
                        ? "重新合并 QA"
                        : "合并 QA"
                    }}
                  </el-button>
                  <el-button
                    v-if="isConflictStatus(pipeline.status) && canResolve(pipeline)"
                    size="small"
                    type="primary"
                    :loading="actingPipelineId === pipeline.id"
                    :disabled="isPipelineBusy(pipeline)"
                    @click="resolve(pipeline)"
                  >
                    已解决冲突 · 合并
                  </el-button>
                  <el-button
                    v-if="!isBuildRunning(pipeline) && canMerge(pipeline, 'uat')"
                    size="small"
                    type="primary"
                    :loading="actingPipelineId === pipeline.id"
                    :disabled="isPipelineBusy(pipeline)"
                    @click="doMerge(pipeline, 'uat')"
                  >
                    合并 UAT
                  </el-button>
                  <el-button
                    v-if="!isBuildRunning(pipeline) && canMerge(pipeline, 'release')"
                    size="small"
                    type="primary"
                    :loading="actingPipelineId === pipeline.id"
                    :disabled="isPipelineBusy(pipeline)"
                    @click="doMerge(pipeline, 'release')"
                  >
                    合并 Release
                  </el-button>
                  <el-button
                    v-if="!isBuildRunning(pipeline) && canMerge(pipeline, 'master')"
                    size="small"
                    type="primary"
                    :loading="actingPipelineId === pipeline.id"
                    :disabled="isPipelineBusy(pipeline)"
                    @click="doMerge(pipeline, 'master')"
                  >
                    合回 master
                  </el-button>

                  <el-button
                    v-if="canBuild(pipeline) && !isBuildRunning(pipeline)"
                    size="small"
                    :loading="buildingPipelineId === pipeline.id"
                    :disabled="isPipelineBusy(pipeline)"
                    @click="openBuildDialog(pipeline)"
                  >
                    {{ BUILD_LABEL[pipeline.status] }}
                  </el-button>
                  <template v-if="canVerdict(pipeline)">
                    <el-button
                      size="small"
                      type="success"
                      :disabled="isPipelineBusy(pipeline)"
                      @click="verdict(pipeline, true)"
                    >
                      自测通过
                    </el-button>
                    <el-button
                      size="small"
                      type="danger"
                      plain
                      :disabled="isPipelineBusy(pipeline)"
                      @click="verdict(pipeline, false)"
                    >
                      自测不通过
                    </el-button>
                  </template>

                  <el-button
                    v-if="!isBuildRunning(pipeline) && canRejectTest(pipeline)"
                    size="small"
                    type="danger"
                    plain
                    @click="rejectTest(pipeline)"
                  >
                    测试不通过
                  </el-button>
                  <template v-if="!isBuildRunning(pipeline) && canVerify(pipeline)">
                    <el-button size="small" type="success" @click="verify(pipeline, true)">
                      验证通过
                    </el-button>
                    <el-button size="small" type="danger" plain @click="verify(pipeline, false)">
                      验证不通过
                    </el-button>
                  </template>

                  <el-button
                    v-if="canCancelBuild(pipeline)"
                    size="small"
                    type="danger"
                    plain
                    :loading="cancelingPipelineId === pipeline.id"
                    @click="cancelPipelineBuildAction(pipeline)"
                  >
                    取消打包
                  </el-button>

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
                  <el-button
                    v-permission="'pipe_create'"
                    class="pipe-delete"
                    size="small"
                    type="danger"
                    link
                    :icon="Delete"
                    @click="removePipeline(pipeline)"
                  >
                    删除流水
                  </el-button>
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
                    @click="downloadArtifact(row.artifacts[0].id)"
                  >
                    下载产物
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

      <el-dialog
        v-model="buildDialogVisible"
        :title="buildDialogTitle"
        width="460px"
        append-to-body
        destroy-on-close
      >
        <div v-loading="dependenciesLoading" class="dependency-panel">
          <div class="dependency-head">
            <span>依赖组件</span>
            <span
              v-if="buildDependencies"
              class="dependency-summary"
              :class="buildDependencies.satisfied ? 'ok' : 'bad'"
            >
              {{
                buildDependencies.satisfied
                  ? "全部就绪"
                  : `${buildDependencies.missing.length} 项未就绪`
              }}
            </span>
          </div>
          <p
            v-if="buildDependencies && !buildDependencies.checked.length"
            class="dependency-empty"
          >
            {{
              buildDependencies.skipped.length
                ? "依赖组件都还没有创建流水，已跳过校验。"
                : "该应用没有依赖组件，可直接打包。"
            }}
          </p>
          <div v-else-if="buildDependencies" class="dependency-list">
            <div
              v-for="item in buildDependencies.checked"
              :key="item.appId"
              class="dependency-row"
              :class="{ bad: !item.satisfied }"
            >
              <div class="dependency-main">
                <b>{{ item.name }}</b>
                <span v-if="item.version" class="dependency-version">{{ item.version }}</span>
                <span v-if="item.transitive" class="dependency-tag">间接依赖</span>
              </div>
              <div class="dependency-meta">
                <template v-if="item.pipeline">
                  {{ item.pipeline.statusLabel }} ·
                  {{
                    item.pipeline.scope === "task" ? "本任务" : item.pipeline.taskTitle
                  }}
                </template>
                <template v-else>未创建流水</template>
              </div>
              <span class="dependency-state" :class="item.satisfied ? 'ok' : 'bad'">
                {{ item.satisfied ? "就绪" : "未就绪" }}
              </span>
            </div>
          </div>
          <p
            v-if="buildDependencies?.checked.length && buildDependencies.skipped.length"
            class="dependency-empty"
          >
            另有 {{ buildDependencies.skipped.length }} 个依赖组件未创建流水，已跳过校验。
          </p>
        </div>

        <el-form label-position="top">
          <el-form-item label="版本号" required>
            <el-input v-model="buildForm.versionName" placeholder="例如 3.2.0" />
          </el-form-item>
          <el-form-item label="Build 号" required>
            <el-input-number
              v-model="buildForm.buildNumber"
              :min="1"
              :step="1"
              step-strictly
              class="full-width"
            />
          </el-form-item>
          <el-form-item label="渠道" :required="buildChannelOptions.length > 0">
            <el-select
              v-model="buildForm.channel"
              class="full-width"
              :placeholder="buildChannelOptions.length ? '选择渠道' : '应用未配置渠道'"
              :disabled="!buildChannelOptions.length"
            >
              <el-option
                v-for="channel in buildChannelOptions"
                :key="channel"
                :label="channel"
                :value="channel"
              />
            </el-select>
            <span v-if="!buildChannelOptions.length" class="field-hint">
              应用配置里还没有渠道，可在「应用配置 → 编辑配置」中维护，多个用逗号隔开。
            </span>
          </el-form-item>
        </el-form>
        <p class="dialog-hint">
          版本号、Build 号与渠道会注入构建脚本（VERSION_NAME / BUILD_NUMBER / CHANNEL）。
        </p>
        <template #footer>
          <el-button @click="buildDialogVisible = false">取消</el-button>
          <el-button
            type="primary"
            :loading="buildingPipelineId === buildTarget?.id"
            :disabled="buildDependenciesBlocked"
            @click="submitBuildDialog"
          >
            开始打包
          </el-button>
        </template>
      </el-dialog>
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

.dependency-panel {
  margin-bottom: 14px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: #f7f9fc;
  min-height: 44px;
}

.dependency-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 600;
  color: var(--ink-2);
}

.dependency-summary.ok,
.dependency-state.ok {
  color: #15803d;
}

.dependency-summary.bad,
.dependency-state.bad {
  color: #b91c1c;
}

.dependency-empty {
  margin: 8px 0 0;
  color: var(--muted);
  font-size: 11.5px;
}

.dependency-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
}

.dependency-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--panel-solid);
  font-size: 11.5px;
}

.dependency-row.bad {
  background: rgba(217, 79, 79, 0.06);
}

.dependency-main {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
}

.dependency-version {
  color: var(--muted);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10.5px;
}

.dependency-tag {
  padding: 0 5px;
  border-radius: 4px;
  background: rgba(30, 95, 208, 0.1);
  color: #1a52b8;
  font-size: 10px;
}

.dependency-meta {
  flex: 0 0 auto;
  color: var(--muted);
  font-size: 11px;
}

.dependency-state {
  flex: 0 0 auto;
  font-size: 11px;
  font-weight: 600;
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
