<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { getTask } from "@/api/tasks";
import { getErrorMessage } from "@/api/http";
import { TASK_STATUS_META } from "@/config/tasks";
import { PIPELINE_STAGES, pipelineStatusClass } from "@/config/pipelines";
import PipelineActions from "@/components/pipelines/PipelineActions.vue";
import type { Pipeline, TaskStatus } from "@/types";

const props = defineProps<{
  modelValue: boolean;
  pipelineId: string;
  taskId: string;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
}>();

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value)
});

const loading = ref(false);
const pipeline = ref<Pipeline | null>(null);
const taskTitle = ref("");
const taskStatus = ref<TaskStatus>("none");

const taskStatusLabel = computed(
  () => TASK_STATUS_META[taskStatus.value]?.label ?? taskStatus.value
);

const latestBuild = computed(() => pipeline.value?.latestBuild ?? null);

const openConflict = computed(
  () => pipeline.value?.conflicts.find((conflict) => !conflict.resolvedAt) ?? null
);

function hasStage(stage: string): boolean {
  return Boolean(
    pipeline.value?.merges.some(
      (merge) => merge.stage === stage && !merge.invalidatedAt
    )
  );
}

function formatDateTime(value: string): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

async function load() {
  if (!props.pipelineId || !props.taskId) return;

  loading.value = true;
  try {
    const task = await getTask(props.taskId);
    taskTitle.value = task.title;
    taskStatus.value = task.status;
    pipeline.value =
      task.pipelines.find((item) => item.id === props.pipelineId) ?? null;
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "加载流水详情失败"));
  } finally {
    loading.value = false;
  }
}

watch(
  [() => props.modelValue, () => props.pipelineId],
  ([open]) => {
    if (open) void load();
  }
);
</script>

<template>
  <el-drawer
    v-model="visible"
    title="流水详情"
    size="680px"
    append-to-body
    destroy-on-close
    class="detail-drawer"
  >
    <div v-loading="loading" class="page-stack">
      <template v-if="pipeline">
        <section class="detail-card">
          <div class="detail-top">
            <div class="detail-main">
              <div class="detail-code">
                {{ pipeline.app.platform.toUpperCase() }}
                <span v-if="pipeline.app.isComponent" class="tag tag-component">组件</span>
                <span v-else class="tag tag-artifact">{{ pipeline.app.artifactType }}</span>
              </div>
              <h2 class="detail-title">{{ pipeline.name }}</h2>
              <div class="pipe-branch">
                分支 <code>{{ pipeline.branch }}</code>
              </div>
            </div>
            <span class="pipe-status" :class="pipelineStatusClass(pipeline.status)">
              {{ pipeline.statusLabel }}
            </span>
          </div>

          <div class="stage-row">
            <span
              v-for="stage in PIPELINE_STAGES"
              :key="stage.key"
              class="stage-dot"
              :class="{ on: hasStage(stage.key) }"
              :title="stage.label"
            />
            <span class="stage-label">{{ pipeline.progress }}%</span>
          </div>

          <div class="detail-meta">
            <span>所属任务 <b>{{ taskTitle || "—" }}</b></span>
            <span>任务状态 <b>{{ taskStatusLabel }}</b></span>
            <span v-if="latestBuild">
              最近打包
              <b>{{ latestBuild.stage.toUpperCase() }} · {{ latestBuild.statusLabel }}</b>
            </span>
            <span v-if="latestBuild">
              版本 <b>{{ latestBuild.versionName || "—" }} #{{ latestBuild.buildNumber }}</b>
            </span>
            <span v-if="latestBuild?.channel">渠道 <b>{{ latestBuild.channel }}</b></span>
          </div>

          <div v-if="latestBuild?.failReason" class="fail-reason">
            最近一次打包失败：{{ latestBuild.failReason }}
          </div>

          <div v-if="openConflict" class="conflict-box">
            <b>合并冲突 · {{ openConflict.stage.toUpperCase() }}</b>
            <div>临时分支：<code>{{ openConflict.tempBranch }}</code></div>
            <div>冲突文件：{{ openConflict.files.join("、") }}</div>
          </div>

          <div class="detail-actions">
            <PipelineActions
              :pipeline="pipeline"
              :task-status="taskStatus"
              @refresh="load"
            />
          </div>
        </section>

        <section class="detail-card">
          <div class="section-head">
            <h3>合并记录</h3>
            <span class="muted">共 {{ pipeline.merges.length }} 条</span>
          </div>

          <div v-if="pipeline.merges.length" class="merge-list">
            <div v-for="merge in pipeline.merges" :key="merge.id" class="merge-row">
              <span class="merge-stage">{{ merge.stage.toUpperCase() }}</span>
              <code class="merge-branches">
                {{ merge.fromBranch }} → {{ merge.toBranch }}
              </code>
              <span class="merge-sha">{{ merge.sha.slice(0, 7) }}</span>
              <span>{{ merge.commits }} commits</span>
              <span class="merge-time">{{ formatDateTime(merge.mergedAt) }}</span>
              <span v-if="merge.invalidatedAt" class="merge-invalid">已失效</span>
            </div>
          </div>
          <p v-else class="empty-hint">还没有合并记录</p>
        </section>
      </template>

      <section v-else-if="!loading" class="empty-card">
        <div class="empty-title">流水不存在或已被删除</div>
      </section>
    </div>
  </el-drawer>
</template>

<style scoped>
.detail-card {
  padding: 18px 20px;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 12px;
  box-shadow: var(--shadow);
}

.detail-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.detail-main {
  min-width: 0;
}

.detail-code {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
}

.tag {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 500;
  font-family: inherit;
}

.tag-artifact {
  background: rgba(30, 95, 208, 0.1);
  color: #1a52b8;
}

.tag-component {
  background: rgba(31, 157, 107, 0.08);
  color: #15803d;
}

.detail-title {
  margin: 4px 0 6px;
  font-size: 19px;
  line-height: 1.35;
  word-break: break-all;
}

.pipe-branch {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--muted);
  font-size: 11.5px;
}

.pipe-branch code {
  color: var(--ink-2);
  font-size: 11px;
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

.detail-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 20px;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px dashed var(--line);
  color: var(--muted);
  font-size: 12px;
}

.detail-meta b {
  color: var(--ink-2);
  font-weight: 500;
}

.fail-reason {
  margin-top: 10px;
  padding: 8px 10px;
  border: 1px solid #f1cccc;
  border-radius: 8px;
  background: #fdf6f6;
  color: #b91c1c;
  font-size: 11.5px;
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

.detail-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 14px;
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}

.section-head h3 {
  margin: 0;
  font-size: 14px;
}

.muted {
  color: var(--muted);
  font-size: 11.5px;
}

.merge-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.merge-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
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

.merge-branches,
.merge-sha {
  color: var(--ink-2);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10.5px;
}

.merge-invalid {
  color: #b91c1c;
}

.empty-hint {
  color: var(--muted);
  font-size: 12px;
}

.empty-card {
  padding: 40px 20px;
  border: 1px dashed var(--line);
  border-radius: 12px;
  text-align: center;
}

.empty-title {
  font-size: 16px;
  font-weight: 600;
}
</style>
