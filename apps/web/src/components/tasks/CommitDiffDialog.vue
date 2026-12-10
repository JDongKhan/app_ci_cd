<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { getTaskCommitDiff } from "@/api/tasks";
import { getErrorMessage } from "@/api/http";
import type { TaskCommitDiff } from "@/types";

const props = defineProps<{
  modelValue: boolean;
  taskId: string;
  commitSha: string;
  pipelineId?: string;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
}>();

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value)
});

const info = ref<TaskCommitDiff | null>(null);
const loading = ref(false);
const error = ref("");

const diffLines = computed(() => {
  const text = info.value?.diff ?? "";
  return text.split("\n").map((line) => {
    let cls = "";
    if (
      line.startsWith("diff --git") ||
      line.startsWith("index ") ||
      line.startsWith("new file") ||
      line.startsWith("deleted file") ||
      line.startsWith("rename ") ||
      line.startsWith("similarity ") ||
      line.startsWith("Binary files")
    ) {
      cls = "meta";
    } else if (line.startsWith("@@")) {
      cls = "hunk";
    } else if (line.startsWith("+++") || line.startsWith("---")) {
      cls = "file";
    } else if (line.startsWith("+")) {
      cls = "add";
    } else if (line.startsWith("-")) {
      cls = "del";
    }
    return { text: line || " ", cls };
  });
});

function formatDate(value: string): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

async function load() {
  if (!props.taskId || !props.commitSha) return;

  loading.value = true;
  error.value = "";
  info.value = null;

  try {
    info.value = await getTaskCommitDiff(props.taskId, props.commitSha, props.pipelineId);
  } catch (err) {
    error.value = getErrorMessage(err, "加载提交内容失败");
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.modelValue,
  (value) => {
    if (value) load();
  }
);

watch(
  () => props.commitSha,
  () => {
    if (props.modelValue) load();
  }
);
</script>

<template>
  <el-dialog v-model="visible" title="提交详情" width="960px" append-to-body destroy-on-close>
    <div v-loading="loading" class="commit-diff">
      <template v-if="info">
        <div class="commit-head">
          <code class="commit-sha">{{ info.shortSha }}</code>
          <span class="commit-message">{{ info.message }}</span>
          <span class="commit-meta">{{ info.author }} · {{ formatDate(info.date) }}</span>
        </div>

        <div class="file-summary">
          <span class="file-count">共 {{ info.files.length }} 个文件</span>
          <span v-for="file in info.files" :key="file.path" class="file-chip">
            <span class="file-path">{{ file.path }}</span>
            <span class="file-add">+{{ file.additions ?? "–" }}</span>
            <span class="file-del">-{{ file.deletions ?? "–" }}</span>
          </span>
        </div>

        <pre v-if="info.diff.trim()" class="diff-box"><span
          v-for="(line, index) in diffLines"
          :key="index"
          class="diff-line"
          :class="line.cls"
        >{{ line.text }}</span></pre>
        <div v-else class="diff-empty">该提交没有可展示的差异（可能是合并提交或空提交）。</div>
      </template>

      <div v-else-if="!loading" class="diff-empty">{{ error || "暂无提交内容" }}</div>
    </div>

    <template #footer>
      <el-button @click="visible = false">关闭</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.commit-diff {
  min-height: 160px;
}

.commit-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 10px;
  margin-bottom: 12px;
}

.commit-sha {
  padding: 2px 7px;
  border-radius: 5px;
  background: #eef2ff;
  color: #4338ca;
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
}

.commit-message {
  font-size: 14px;
  font-weight: 600;
  color: var(--ink);
}

.commit-meta {
  margin-left: auto;
  color: var(--muted);
  font-size: 12px;
}

.file-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-height: 96px;
  margin-bottom: 12px;
  overflow: auto;
}

.file-count {
  color: var(--muted);
  font-size: 12px;
  line-height: 24px;
}

.file-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 2px 8px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--panel);
  font-size: 11.5px;
}

.file-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-add {
  color: #15803d;
}

.file-del {
  color: #b91c1c;
}

.diff-box {
  max-height: 480px;
  margin: 0;
  padding: 8px 0;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: #f7f9fc;
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  line-height: 1.65;
  white-space: pre;
}

.diff-line {
  display: block;
  padding: 0 12px;
}

.diff-line.add {
  background: #e7f7ec;
  color: #166534;
}

.diff-line.del {
  background: #fdecef;
  color: #9f1239;
}

.diff-line.hunk {
  background: #eef2ff;
  color: #4338ca;
}

.diff-line.file,
.diff-line.meta {
  color: var(--muted);
}

.diff-empty {
  padding: 32px 0;
  color: var(--muted);
  font-size: 12.5px;
  text-align: center;
}
</style>
