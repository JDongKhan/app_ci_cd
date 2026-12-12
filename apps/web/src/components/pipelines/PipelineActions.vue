<script setup lang="ts">
import { computed, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { Delete } from "@element-plus/icons-vue";
import {
  deletePipeline,
  mergePipeline,
  resolvePipeline,
  testReject,
  verifyPipeline
} from "@/api/pipelines";
import { cancelPipelineBuild, qaVerdict } from "@/api/builds";
import { getErrorMessage } from "@/api/http";
import { useAuthStore } from "@/stores/auth";
import { pipelineBuildStage } from "@/config/pipelines";
import PipelineBuildDialog from "@/components/pipelines/PipelineBuildDialog.vue";
import type { AppOperation, AppOperationWaiting, BuildRecord, Pipeline } from "@/types";

const props = defineProps<{
  pipeline: Pipeline;
  taskStatus: string;
  showDelete?: boolean;
}>();

const emit = defineEmits<{
  refresh: [];
  built: [record: BuildRecord | null];
}>();

const auth = useAuthStore();

const acting = ref(false);
const canceling = ref(false);
const buildDialogVisible = ref(false);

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

const BUILD_LABEL: Record<string, string> = {
  dev_merged: "打包 QA",
  dev_built: "重新打包",
  testing: "打包 UAT",
  release_check: "打包 Release"
};

const activeOperation = computed<AppOperation | null>(() => {
  const operation = props.pipeline.operation;
  return operation && (operation.status === "queued" || operation.status === "running")
    ? operation
    : null;
});

const busy = computed(() => Boolean(activeOperation.value));
const isBuildRunning = computed(
  () => props.pipeline.latestBuild?.status === "running"
);

function openConflict() {
  return props.pipeline.conflicts.find((conflict) => !conflict.resolvedAt) ?? null;
}

// 最近一次 QA 打包失败且仍对应当前 QA 合并；失败后重新合并过即视为过期，可以再打包
function failedQaBuild(): boolean {
  const latest = props.pipeline.latestBuild;
  if (!latest || latest.stage !== "qa" || latest.status !== "failed") return false;

  const qaMerges = props.pipeline.merges.filter(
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

function canMerge(stage: string): boolean {
  if (!auth.hasPermission(MERGE_PERMISSION[stage])) return false;
  const pipeline = props.pipeline;

  if (stage === "qa") {
    if (pipeline.status === "none") return true;
    // 自测不通过 / 打包失败后需要先重新合并 QA；合并完成后才显示打包
    if (pipeline.status === "dev_merged") {
      return Boolean(pipeline.rework) || failedQaBuild();
    }
    if (pipeline.status === "dev_built") return failedQaBuild();
    return false;
  }

  if (stage === "uat") {
    return pipeline.status === "dev_passed" && props.taskStatus === "testing";
  }

  if (stage === "release") {
    return (
      pipeline.status === "testing" &&
      props.taskStatus === "release" &&
      pipeline.latestBuild?.status === "success"
    );
  }

  if (stage === "master") {
    return pipeline.status === "release_verified" && props.taskStatus === "release";
  }

  return MERGE_ALLOWED[stage].includes(pipeline.status);
}

function canResolve(): boolean {
  const stage = CONFLICT_STAGE[props.pipeline.status];
  return Boolean(stage) && auth.hasPermission(MERGE_PERMISSION[stage]);
}

function canBuild(): boolean {
  const stage = pipelineBuildStage(props.pipeline, props.taskStatus);
  if (!stage || !auth.hasPermission("build_run")) return false;

  const stageRole = stage === "qa" ? "dev" : "qa";
  return auth.isAdmin || auth.user?.role === stageRole;
}

function canVerdict(): boolean {
  return (
    props.pipeline.status === "dev_built" &&
    props.pipeline.latestBuild?.status === "success" &&
    auth.hasPermission("build_run") &&
    (auth.isAdmin || auth.user?.role === "dev")
  );
}

function canRejectTest(): boolean {
  return (
    props.pipeline.status === "testing" &&
    props.taskStatus === "testing" &&
    auth.hasPermission("test_run")
  );
}

function canVerify(): boolean {
  return (
    props.pipeline.status === "release_check" &&
    props.taskStatus === "release" &&
    props.pipeline.latestBuild?.status === "success" &&
    auth.hasPermission("verify")
  );
}

function canCancelBuild(): boolean {
  return (
    props.pipeline.latestBuild?.status === "running" ||
    activeOperation.value?.type === "build"
  );
}

function operationLabel(operation: AppOperation | null): string {
  return operation?.status === "queued" ? "排队中" : "执行中";
}

function isWaitingResult(value: unknown): value is AppOperationWaiting {
  return Boolean(
    value && typeof value === "object" && (value as { waiting?: boolean }).waiting
  );
}

async function doMerge(stage: "qa" | "uat" | "release" | "master") {
  acting.value = true;
  try {
    const result = await mergePipeline(props.pipeline.id, stage);
    if (isWaitingResult(result)) {
      ElMessage.info(`${MERGE_LABEL[stage]}已加入等待队列`);
      emit("refresh");
      return;
    }
    ElMessage.success(`${MERGE_LABEL[stage]}完成`);
    emit("refresh");
  } catch (error) {
    ElMessage.error(getErrorMessage(error, `${MERGE_LABEL[stage]}失败`));
    emit("refresh");
  } finally {
    acting.value = false;
  }
}

async function resolve() {
  acting.value = true;
  try {
    const result = await resolvePipeline(props.pipeline.id);
    if (isWaitingResult(result)) {
      ElMessage.info("已解决冲突 · 合并已加入等待队列");
      emit("refresh");
      return;
    }
    ElMessage.success("冲突已解决并完成合并");
    emit("refresh");
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "解决冲突失败"));
    emit("refresh");
  } finally {
    acting.value = false;
  }
}

async function verdict(pass: boolean) {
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
    await qaVerdict(props.pipeline.id, pass, reason || undefined);
    ElMessage.success(pass ? "已标记自测通过" : "已拒绝并退回开发");
    emit("refresh");
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "自测判定失败"));
  }
}

async function rejectTest() {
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
    await testReject(props.pipeline.id, reason);
    ElMessage.success("已退回开发，任务回到开发中");
    emit("refresh");
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "测试不通过操作失败"));
  }
}

async function verify(pass: boolean) {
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
    await verifyPipeline(props.pipeline.id, pass, reason || undefined);
    ElMessage.success(pass ? "Release 验证通过" : "已退回测试中");
    emit("refresh");
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "发布验证失败"));
  }
}

async function cancelBuildAction() {
  try {
    await ElMessageBox.confirm(
      `确认取消流水「${props.pipeline.name}」的打包任务？`,
      "取消打包",
      { type: "warning", confirmButtonText: "取消打包", cancelButtonText: "返回" }
    );
  } catch {
    return;
  }

  canceling.value = true;
  try {
    await cancelPipelineBuild(props.pipeline.id);
    ElMessage.success("打包已取消");
    emit("refresh");
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "取消打包失败"));
  } finally {
    canceling.value = false;
  }
}

async function removePipeline() {
  try {
    await ElMessageBox.confirm(
      `确认删除流水「${props.pipeline.name}」（分支 ${props.pipeline.branch}）？删除后该流水的合并与打包记录一并移除。`,
      "删除流水",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }

  acting.value = true;
  try {
    await deletePipeline(props.pipeline.id);
    ElMessage.success("流水已删除");
    emit("refresh");
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "删除流水失败"));
  } finally {
    acting.value = false;
  }
}

function onBuilt(record: BuildRecord | null) {
  emit("built", record);
  emit("refresh");
}
</script>

<template>
  <div class="pipe-actions">
    <span v-if="activeOperation" class="pipe-operation">
      {{ operationLabel(activeOperation) }}
    </span>
    <el-button
      v-if="!isBuildRunning && canMerge('qa')"
      size="small"
      type="primary"
      :loading="acting"
      :disabled="busy"
      @click="doMerge('qa')"
    >
      {{
        pipeline.status === "dev_merged" || pipeline.status === "dev_built"
          ? "重新合并 QA"
          : "合并 QA"
      }}
    </el-button>
    <el-button
      v-if="openConflict() && canResolve()"
      size="small"
      type="primary"
      :loading="acting"
      :disabled="busy"
      @click="resolve"
    >
      已解决冲突 · 合并
    </el-button>
    <el-button
      v-if="!isBuildRunning && canMerge('uat')"
      size="small"
      type="primary"
      :loading="acting"
      :disabled="busy"
      @click="doMerge('uat')"
    >
      合并 UAT
    </el-button>
    <el-button
      v-if="!isBuildRunning && canMerge('release')"
      size="small"
      type="primary"
      :loading="acting"
      :disabled="busy"
      @click="doMerge('release')"
    >
      合并 Release
    </el-button>
    <el-button
      v-if="!isBuildRunning && canMerge('master')"
      size="small"
      type="primary"
      :loading="acting"
      :disabled="busy"
      @click="doMerge('master')"
    >
      合回 master
    </el-button>

    <el-button
      v-if="canBuild() && !isBuildRunning"
      size="small"
      :disabled="busy"
      @click="buildDialogVisible = true"
    >
      {{ BUILD_LABEL[pipeline.status] }}
    </el-button>
    <template v-if="canVerdict()">
      <el-button
        size="small"
        type="success"
        :disabled="busy"
        @click="verdict(true)"
      >
        自测通过
      </el-button>
      <el-button
        size="small"
        type="danger"
        plain
        :disabled="busy"
        @click="verdict(false)"
      >
        自测不通过
      </el-button>
    </template>

    <el-button
      v-if="!isBuildRunning && canRejectTest()"
      size="small"
      type="danger"
      plain
      @click="rejectTest"
    >
      测试不通过
    </el-button>
    <template v-if="!isBuildRunning && canVerify()">
      <el-button size="small" type="success" @click="verify(true)">
        验证通过
      </el-button>
      <el-button size="small" type="danger" plain @click="verify(false)">
        验证不通过
      </el-button>
    </template>

    <el-button
      v-if="canCancelBuild()"
      size="small"
      type="danger"
      plain
      :loading="canceling"
      @click="cancelBuildAction"
    >
      取消打包
    </el-button>

    <el-button
      v-if="showDelete !== false"
      v-permission="'pipe_create'"
      class="pipe-delete"
      size="small"
      type="danger"
      link
      :icon="Delete"
      @click="removePipeline"
    >
      删除流水
    </el-button>

    <PipelineBuildDialog
      v-model="buildDialogVisible"
      :pipeline="pipeline"
      :task-status="taskStatus"
      @built="onBuilt"
    />
  </div>
</template>

<style scoped>
.pipe-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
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

.pipe-delete {
  margin-left: auto;
}
</style>
