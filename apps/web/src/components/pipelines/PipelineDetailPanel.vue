<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { getTask, listTaskCommits } from "@/api/tasks";
import { listTaskBuilds } from "@/api/builds";
import { getErrorMessage } from "@/api/http";
import { PRIORITY_META, TASK_STATUS_META } from "@/config/tasks";
import { PIPELINE_STAGES, pipelineStatusClass } from "@/config/pipelines";
import PipelineActions from "@/components/pipelines/PipelineActions.vue";
import BuildLogDialog from "@/components/builds/BuildLogDialog.vue";
import CommitDiffDialog from "@/components/tasks/CommitDiffDialog.vue";
import type { BuildRecord, Pipeline, TaskCommit, TaskStatus } from "@/types";

const props = defineProps<{
  pipelineId: string;
  taskId: string;
}>();

const emit = defineEmits<{
  refresh: [];
}>();

const loading = ref(false);
const activeTab = ref("builds");
const pipeline = ref<Pipeline | null>(null);
const taskTitle = ref("");
const taskPriority = ref<"P0" | "P1" | "P2">("P2");
const taskStatus = ref<TaskStatus>("none");

const builds = ref<BuildRecord[]>([]);
const commits = ref<TaskCommit[]>([]);

const buildLogVisible = ref(false);
const activeBuild = ref<BuildRecord | null>(null);
const commitDiffVisible = ref(false);
const activeCommitSha = ref("");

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

function mergedStagesOf(commit: TaskCommit) {
  const merged = new Set(commit.mergedStages ?? []);
  return PIPELINE_STAGES.filter((stage) => merged.has(stage.key));
}

function formatDateTime(value: string): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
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

function buildStatusClass(status: string): string {
  if (status === "success") return "bs-success";
  if (status === "failed") return "bs-failed";
  if (status === "canceled") return "bs-canceled";
  return "bs-running";
}

async function loadTask() {
  if (!props.taskId) return;

  loading.value = true;
  try {
    const task = await getTask(props.taskId);
    taskTitle.value = task.title;
    taskPriority.value = task.priority;
    taskStatus.value = task.status;
    pipeline.value =
      task.pipelines.find((item) => item.id === props.pipelineId) ?? null;
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "加载流水详情失败"));
  } finally {
    loading.value = false;
  }
}

async function loadBuilds() {
  if (!props.taskId) return;
  try {
    const list = await listTaskBuilds(props.taskId);
    builds.value = list.filter((item) => item.pipelineId === props.pipelineId);
  } catch {
    builds.value = [];
  }
}

async function loadCommits() {
  if (!props.taskId) return;
  try {
    commits.value = await listTaskCommits(props.taskId, 10, props.pipelineId);
  } catch {
    commits.value = [];
  }
}

async function reloadAll() {
  await Promise.all([loadTask(), loadBuilds(), loadCommits()]);
  emit("refresh");
}

function onPipelineBuilt(record: BuildRecord | null) {
  if (!record) return;
  activeBuild.value = record;
  buildLogVisible.value = true;
}

function openBuildLog(record: BuildRecord) {
  activeBuild.value = record;
  buildLogVisible.value = true;
}

function openCommitDiff(commit: TaskCommit) {
  activeCommitSha.value = commit.sha;
  commitDiffVisible.value = true;
}

watch(
  [() => props.pipelineId, () => props.taskId],
  ([pipelineId]) => {
    if (!pipelineId) {
      pipeline.value = null;
      builds.value = [];
      commits.value = [];
      return;
    }
    void reloadAll();
  },
  { immediate: true }
);
</script>

<template>
  <div v-loading="loading" class="pipeline-panel">
    <template v-if="pipeline">
      <section class="panel-card">
        <div class="panel-head">
          <div class="panel-main">
            <div class="panel-code">
              {{ pipeline.app.platform.toUpperCase() }}
              <span v-if="pipeline.app.isComponent" class="tag tag-component">组件</span>
              <span v-else class="tag tag-artifact">{{ pipeline.app.artifactType }}</span>
              <span class="pri" :class="PRIORITY_META[taskPriority].cls">
                {{ PRIORITY_META[taskPriority].label }}
              </span>
            </div>
            <h3 class="panel-title">{{ pipeline.name }}</h3>
            <div class="panel-branch">
              分支 <code>{{ pipeline.branch }}</code>
            </div>
          </div>
          <div class="panel-head-side">
            <span class="pipe-status" :class="pipelineStatusClass(pipeline.status)">
              {{ pipeline.statusLabel }}
            </span>
            <el-button size="small" @click="reloadAll">刷新</el-button>
          </div>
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

        <div class="panel-meta">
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

        <div class="panel-actions">
          <PipelineActions
            :pipeline="pipeline"
            :task-status="taskStatus"
            @refresh="reloadAll"
            @built="onPipelineBuilt"
          />
        </div>
      </section>

      <section class="panel-card tabs-card">
        <el-tabs v-model="activeTab">
          <el-tab-pane :label="`打包记录 (${builds.length})`" name="builds">
            <el-table v-if="builds.length" :data="builds" size="small" class="build-table">
              <el-table-column label="阶段" width="80">
                <template #default="{ row }">{{ row.stageLabel }}</template>
              </el-table-column>
              <el-table-column label="版本 / Build" width="130">
                <template #default="{ row }">
                  <div>{{ row.versionName || "—" }}</div>
                  <small class="muted">#{{ row.buildNumber }}</small>
                </template>
              </el-table-column>
              <el-table-column label="状态" width="90">
                <template #default="{ row }">
                  <span class="build-status" :class="buildStatusClass(row.status)">
                    {{ row.statusLabel }}
                  </span>
                </template>
              </el-table-column>
              <el-table-column label="耗时" width="80">
                <template #default="{ row }">{{ formatDuration(row.durationMs) }}</template>
              </el-table-column>
              <el-table-column label="触发人" width="90">
                <template #default="{ row }">{{ row.triggeredByName || "—" }}</template>
              </el-table-column>
              <el-table-column label="开始时间" min-width="150">
                <template #default="{ row }">
                  {{ row.startedAt ? formatDateTime(row.startedAt) : "排队中" }}
                </template>
              </el-table-column>
              <el-table-column label="" width="70" align="right">
                <template #default="{ row }">
                  <el-button link type="primary" @click="openBuildLog(row)">日志</el-button>
                </template>
              </el-table-column>
            </el-table>
            <div v-else class="section-empty">还没有打包记录。</div>
          </el-tab-pane>

          <el-tab-pane :label="`代码提交记录 (${commits.length})`" name="commits">
            <div v-if="commits.length" class="commit-list">
              <div v-for="commit in commits" :key="commit.sha" class="commit-row">
                <code class="commit-sha">{{ commit.sha.slice(0, 7) }}</code>
                <span class="commit-msg">{{ commit.message }}</span>
                <span class="commit-stages">
                  <span
                    v-for="stage in mergedStagesOf(commit)"
                    :key="stage.key"
                    class="commit-stage"
                    :class="`stage-${stage.key}`"
                  >
                    {{ stage.label }}
                  </span>
                  <span v-if="!commit.mergedStages?.length" class="commit-stage unmerged">
                    未合入
                  </span>
                </span>
                <span class="commit-time">{{ formatDateTime(commit.date) }}</span>
                <el-button link type="primary" @click="openCommitDiff(commit)">Diff</el-button>
              </div>
            </div>
            <div v-else class="section-empty">还没有提交记录。</div>
          </el-tab-pane>

          <el-tab-pane :label="`合并记录 (${pipeline.merges.length})`" name="merges">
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
            <div v-else class="section-empty">还没有合并记录。</div>
          </el-tab-pane>
        </el-tabs>
      </section>
    </template>

    <div v-else-if="!loading" class="panel-empty">
      选择左侧流水查看详情与状态操作
    </div>

    <BuildLogDialog v-model="buildLogVisible" :build="activeBuild" />
    <CommitDiffDialog
      v-model="commitDiffVisible"
      :task-id="taskId"
      :pipeline-id="pipelineId"
      :commit-sha="activeCommitSha"
    />
  </div>
</template>

<style scoped>
.pipeline-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.panel-card {
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--panel-solid);
}

.tabs-card {
  padding: 6px 16px 12px;
}

.panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.panel-main {
  min-width: 0;
}

.panel-code {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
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

.pri {
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  font-family: inherit;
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

.panel-title {
  margin: 4px 0 5px;
  font-size: 16px;
  line-height: 1.35;
  word-break: break-all;
}

.panel-branch {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: 11px;
}

.panel-branch code {
  color: var(--ink-2);
  font-size: 10.5px;
}

.panel-head-side {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}

.pipe-status {
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
}

.ps-none {
  background: #f1f5f9;
  color: #8a95a9;
}

.ps-busy,
.ps-testing {
  background: rgba(30, 95, 208, 0.1);
  color: #1a52b8;
}

.ps-merged,
.ps-built,
.ps-passed,
.ps-verified,
.ps-done {
  background: rgba(31, 157, 107, 0.1);
  color: #15803d;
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

.panel-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 18px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--line);
  color: var(--muted);
  font-size: 11.5px;
}

.panel-meta b {
  color: var(--ink-2);
  font-weight: 500;
}

.fail-reason,
.conflict-box {
  margin-top: 10px;
  padding: 8px 10px;
  border: 1px solid #f1cccc;
  border-radius: 8px;
  background: #fdf6f6;
  color: #7f1d1d;
  font-size: 11.5px;
  line-height: 1.7;
}

.conflict-box b {
  display: block;
  margin-bottom: 2px;
  color: #991b1b;
  font-size: 12px;
}

.conflict-box code {
  font-size: 10.5px;
  word-break: break-all;
}

.panel-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}

.muted {
  color: var(--muted);
  font-size: 11px;
}

.section-empty {
  padding: 14px 0;
  color: var(--muted);
  font-size: 11.5px;
  text-align: center;
}

.build-table {
  width: 100%;
  font-size: 11.5px;
}

.build-status {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10px;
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

.commit-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.commit-row {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  font-size: 11px;
}

.commit-sha {
  flex: none;
  padding: 0 5px;
  border-radius: 4px;
  background: #eef2ff;
  color: #4338ca;
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10.5px;
}

.commit-msg {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--ink-2);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.commit-stages {
  flex: none;
  display: inline-flex;
  gap: 4px;
}

.commit-stage {
  padding: 0 5px;
  border-radius: 4px;
  font-size: 9.5px;
  font-weight: 600;
}

.stage-qa {
  background: rgba(30, 95, 208, 0.1);
  color: #1a52b8;
}

.stage-uat {
  background: rgba(183, 121, 31, 0.12);
  color: #b45309;
}

.stage-release {
  background: rgba(31, 157, 107, 0.1);
  color: #15803d;
}

.stage-master {
  background: rgba(67, 56, 202, 0.1);
  color: #4338ca;
}

.commit-stage.unmerged {
  background: #f1f5f9;
  color: var(--muted);
}

.commit-time {
  flex: none;
  color: var(--muted);
  font-size: 10.5px;
}

.merge-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.merge-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 9px;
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

.panel-empty {
  padding: 60px 16px;
  border: 1px dashed var(--line);
  border-radius: 10px;
  color: var(--muted);
  font-size: 12.5px;
  text-align: center;
}
</style>
