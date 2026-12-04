<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { getErrorMessage } from "@/api/http";
import { listTaskCommits } from "@/api/tasks";
import { PIPELINE_STAGES } from "@/config/pipelines";
import CommitDiffDialog from "@/components/tasks/CommitDiffDialog.vue";
import type { TaskCommit } from "@/types";

const props = defineProps<{
  modelValue: boolean;
  taskId: string;
  pipelineId: string;
  pipelineName: string;
  branch: string;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
}>();

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value)
});

const commits = ref<TaskCommit[]>([]);
const loading = ref(false);
const error = ref("");
const diffVisible = ref(false);
const activeSha = ref("");

function formatCommitDate(value: string): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

function mergedStagesOf(commit: TaskCommit) {
  const merged = new Set(commit.mergedStages ?? []);
  return PIPELINE_STAGES.filter((stage) => merged.has(stage.key));
}

async function load() {
  if (!props.taskId || !props.pipelineId) return;

  loading.value = true;
  error.value = "";
  commits.value = [];

  try {
    commits.value = await listTaskCommits(props.taskId, 50, props.pipelineId);
  } catch (err) {
    error.value = getErrorMessage(err, "加载提交记录失败");
  } finally {
    loading.value = false;
  }
}

function openDiff(commit: TaskCommit) {
  activeSha.value = commit.sha;
  diffVisible.value = true;
}

watch(
  () => props.modelValue,
  (value) => {
    if (value) load();
  }
);

watch(
  () => props.pipelineId,
  () => {
    if (props.modelValue) load();
  }
);
</script>

<template>
  <el-dialog
    v-model="visible"
    :title="`提交记录 · ${pipelineName}`"
    width="880px"
    append-to-body
    destroy-on-close
  >
    <div class="commit-list-head">
      <span class="commit-branch">分支 <code>{{ branch }}</code></span>
      <span class="commit-count">最近 {{ commits.length }} 条提交</span>
    </div>

    <el-table v-loading="loading" :data="commits" empty-text="暂无提交记录" max-height="480">
      <el-table-column label="提交" width="100">
        <template #default="{ row }">
          <code class="commit-sha">{{ row.sha.slice(0, 7) }}</code>
        </template>
      </el-table-column>
      <el-table-column prop="message" label="说明" min-width="260" show-overflow-tooltip />
      <el-table-column label="合入状态" width="190">
        <template #default="{ row }">
          <div class="commit-merge-tags">
            <span
              v-for="stage in mergedStagesOf(row)"
              :key="stage.key"
              class="commit-merge-tag"
              :class="`stage-${stage.key}`"
            >
              {{ stage.label }}
            </span>
            <span v-if="!row.mergedStages?.length" class="commit-merge-tag unmerged">
              未合入
            </span>
          </div>
        </template>
      </el-table-column>
      <el-table-column prop="author" label="作者" width="120" />
      <el-table-column label="时间" width="180">
        <template #default="{ row }">{{ formatCommitDate(row.date) }}</template>
      </el-table-column>
      <el-table-column label="操作" width="110" fixed="right">
        <template #default="{ row }">
          <el-button link type="primary" @click="openDiff(row)">查看 Diff</el-button>
        </template>
      </el-table-column>
    </el-table>

    <div v-if="error" class="commit-error">{{ error }}</div>

    <CommitDiffDialog
      v-model="diffVisible"
      :task-id="taskId"
      :pipeline-id="pipelineId"
      :commit-sha="activeSha"
    />

    <template #footer>
      <el-button @click="visible = false">关闭</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.commit-list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
  color: var(--muted);
  font-size: 12px;
}

.commit-branch code {
  color: var(--ink-2);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.commit-sha {
  font-size: 11px;
}

.commit-merge-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.commit-error {
  margin-top: 10px;
  color: var(--red);
  font-size: 12px;
}
</style>
