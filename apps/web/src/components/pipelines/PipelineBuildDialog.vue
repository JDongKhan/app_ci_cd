<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { triggerBuild } from "@/api/builds";
import { fetchPipelineDependencies } from "@/api/pipelines";
import { getErrorMessage } from "@/api/http";
import { pipelineBuildStage } from "@/config/pipelines";
import type {
  AppOperationWaiting,
  BuildRecord,
  Pipeline,
  PipelineDependencyCheck
} from "@/types";

const props = defineProps<{
  modelValue: boolean;
  pipeline: Pipeline | null;
  taskStatus: string;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  built: [record: BuildRecord | null];
}>();

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value)
});

const form = reactive({
  versionName: "",
  buildNumber: 1,
  channel: ""
});
const dependencies = ref<PipelineDependencyCheck | null>(null);
const dependenciesLoading = ref(false);
const submitting = ref(false);

function parseChannels(raw: string | null | undefined): string[] {
  return (raw ?? "")
    .split(/[,，]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

const stage = computed(() =>
  props.pipeline ? pipelineBuildStage(props.pipeline, props.taskStatus) : null
);

const dialogTitle = computed(() => {
  const label =
    stage.value === "qa" ? "QA" : stage.value === "uat" ? "UAT" : stage.value === "release" ? "Release" : "";
  return label ? `打包 ${label}` : "打包参数";
});

const channelOptions = computed(() =>
  props.pipeline ? parseChannels(props.pipeline.app.channels) : []
);

const submitBlocked = computed(
  () =>
    dependenciesLoading.value ||
    (dependencies.value ? !dependencies.value.satisfied : false)
);

function isWaitingResult(value: unknown): value is AppOperationWaiting {
  return Boolean(
    value && typeof value === "object" && (value as { waiting?: boolean }).waiting
  );
}

async function loadDependencies(pipeline: Pipeline, targetStage: string) {
  dependenciesLoading.value = true;
  try {
    dependencies.value = await fetchPipelineDependencies(pipeline.id, targetStage);
  } catch (error) {
    dependencies.value = null;
    ElMessage.error(getErrorMessage(error, "加载依赖组件状态失败"));
  } finally {
    dependenciesLoading.value = false;
  }
}

function resetForm(pipeline: Pipeline) {
  const last = pipeline.latestBuild;
  const channels = parseChannels(pipeline.app.channels);
  form.versionName = last?.versionName || "1.0.0";
  form.buildNumber = (last?.buildNumber ?? 0) + 1;
  form.channel =
    last?.channel && channels.includes(last.channel) ? last.channel : channels[0] ?? "";

  dependencies.value = null;
  const targetStage = pipelineBuildStage(pipeline, props.taskStatus);
  if (targetStage) {
    void loadDependencies(pipeline, targetStage);
  }
}

watch(
  [() => props.modelValue, () => props.pipeline],
  ([open, pipeline]) => {
    if (!open || !pipeline) return;
    resetForm(pipeline);
  }
);

async function submit() {
  if (!props.pipeline) return;

  if (!form.versionName.trim()) {
    ElMessage.warning("请填写版本号");
    return;
  }

  if (!Number.isInteger(form.buildNumber) || form.buildNumber < 1) {
    ElMessage.warning("请填写正确的 Build 号");
    return;
  }

  if (channelOptions.value.length && !form.channel) {
    ElMessage.warning("请选择渠道");
    return;
  }

  if (submitBlocked.value) {
    ElMessage.warning(
      dependenciesLoading.value ? "正在检查依赖组件状态" : "依赖组件未就绪，暂不能打包"
    );
    return;
  }

  submitting.value = true;
  try {
    const record = await triggerBuild(props.pipeline.id, {
      versionName: form.versionName.trim(),
      buildNumber: form.buildNumber,
      channel: form.channel
    });
    visible.value = false;
    if (isWaitingResult(record)) {
      ElMessage.info("打包已加入等待队列");
      emit("built", null);
      return;
    }
    ElMessage.success("已进入打包队列");
    emit("built", record);
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "触发打包失败"));
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <el-dialog
    v-model="visible"
    :title="dialogTitle"
    width="460px"
    append-to-body
    destroy-on-close
  >
    <div v-loading="dependenciesLoading" class="dependency-panel">
      <div class="dependency-head">
        <span>依赖组件</span>
        <span
          v-if="dependencies"
          class="dependency-summary"
          :class="dependencies.satisfied ? 'ok' : 'bad'"
        >
          {{
            dependencies.satisfied
              ? "全部就绪"
              : `${dependencies.missing.length} 项未就绪`
          }}
        </span>
      </div>
      <p
        v-if="dependencies && !dependencies.checked.length"
        class="dependency-empty"
      >
        {{
          dependencies.skipped.length
            ? "依赖组件都还没有创建流水，已跳过校验。"
            : "该应用没有依赖组件，可直接打包。"
        }}
      </p>
      <div v-else-if="dependencies" class="dependency-list">
        <div
          v-for="item in dependencies.checked"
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
              {{ item.pipeline.scope === "task" ? "本任务" : item.pipeline.taskTitle }}
            </template>
            <template v-else>未创建流水</template>
          </div>
          <span class="dependency-state" :class="item.satisfied ? 'ok' : 'bad'">
            {{ item.satisfied ? "就绪" : "未就绪" }}
          </span>
        </div>
      </div>
      <p
        v-if="dependencies?.checked.length && dependencies.skipped.length"
        class="dependency-empty"
      >
        另有 {{ dependencies.skipped.length }} 个依赖组件未创建流水，已跳过校验。
      </p>
    </div>

    <el-form label-position="top">
      <el-form-item label="版本号" required>
        <el-input v-model="form.versionName" placeholder="例如 3.2.0" />
      </el-form-item>
      <el-form-item label="Build 号" required>
        <el-input-number
          v-model="form.buildNumber"
          :min="1"
          :step="1"
          step-strictly
          class="full-width"
        />
      </el-form-item>
      <el-form-item label="渠道" :required="channelOptions.length > 0">
        <el-select
          v-model="form.channel"
          class="full-width"
          :placeholder="channelOptions.length ? '选择渠道' : '应用未配置渠道'"
          :disabled="!channelOptions.length"
        >
          <el-option
            v-for="channel in channelOptions"
            :key="channel"
            :label="channel"
            :value="channel"
          />
        </el-select>
        <span v-if="!channelOptions.length" class="field-hint">
          应用配置里还没有渠道，可在「应用配置 → 编辑配置」中维护，多个用逗号隔开。
        </span>
      </el-form-item>
    </el-form>
    <p class="dialog-hint">
      版本号、Build 号与渠道会注入构建脚本（VERSION_NAME / BUILD_NUMBER / CHANNEL）。
    </p>
    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button
        type="primary"
        :loading="submitting"
        :disabled="submitBlocked"
        @click="submit"
      >
        开始打包
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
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

.field-hint {
  margin-top: 4px;
  color: var(--muted);
  font-size: 11px;
  line-height: 1.5;
}
</style>
