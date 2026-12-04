<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { Delete, Plus } from "@element-plus/icons-vue";
import { listAppBranches, listApps } from "@/api/apps";
import { createPipeline } from "@/api/pipelines";
import { getErrorMessage } from "@/api/http";
import type { AppRecord, TaskDetail } from "@/types";

const props = defineProps<{
  modelValue: boolean;
  task?: TaskDetail | null;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  saved: [];
}>();

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value)
});

interface PipelineDraft {
  key: number;
  appId: string;
  name: string;
  branch: string;
}

let keySeed = 0;

const loading = ref(false);
const submitting = ref(false);
const apps = ref<AppRecord[]>([]);
const rows = ref<PipelineDraft[]>([]);
const branchCache = reactive<Record<string, string[]>>({});

function defaultBranch(task: TaskDetail | null | undefined): string {
  if (!task) return "feature/";
  const shortId = task.id.replace(/-/g, "").slice(0, 8);
  return `feature/task-${shortId}`;
}

function appNameOf(row: PipelineDraft): string {
  const app = apps.value.find((item) => item.id === row.appId);
  return app ? `${app.name} · ${app.artifactType}` : "";
}

function newRow(branch = ""): PipelineDraft {
  return { key: keySeed++, appId: "", name: "", branch };
}

function addRow() {
  rows.value.push(newRow());
}

function removeRow(index: number) {
  if (rows.value.length === 1) return;
  rows.value.splice(index, 1);
}

function onAppChange(row: PipelineDraft) {
  if (!row.name.trim()) {
    row.name = appNameOf(row);
  }
}

function clearBranchCache() {
  for (const key of Object.keys(branchCache)) {
    delete branchCache[key];
  }
}

async function suggestBranches(
  row: PipelineDraft,
  query: string,
  callback: (items: { value: string }[]) => void
) {
  if (!row.appId) {
    callback([]);
    return;
  }

  try {
    let branches = branchCache[row.appId];
    if (!branches) {
      branches = await listAppBranches(row.appId);
      branchCache[row.appId] = branches;
    }

    const keyword = query.trim().toLowerCase();
    callback(
      branches
        .filter((branch) => !keyword || branch.toLowerCase().includes(keyword))
        .map((branch) => ({ value: branch }))
    );
  } catch {
    callback([]);
  }
}

async function load() {
  loading.value = true;
  try {
    apps.value = await listApps();
    clearBranchCache();

    const firstApp = apps.value[0];
    const firstRow = newRow(defaultBranch(props.task));
    firstRow.appId = firstApp?.id ?? "";
    firstRow.name = firstApp ? `${firstApp.name} · ${firstApp.artifactType}` : "";
    rows.value = [firstRow];
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "加载应用列表失败"));
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.modelValue,
  (value) => {
    if (!value) return;
    load();
  }
);

function validate(): string | null {
  if (!rows.value.length) return "至少需要一条流水";
  const seen = new Set<string>();

  for (const [index, row] of rows.value.entries()) {
    if (!row.appId) return `第 ${index + 1} 条流水请选择应用`;
    const branch = row.branch.trim();
    if (!branch) return `第 ${index + 1} 条流水请输入 Feature 分支`;
    if (branch.length > 120) return `第 ${index + 1} 条流水的分支名不超过 120 个字符`;

    const key = `${row.appId}::${branch}`;
    if (seen.has(key)) return `第 ${index + 1} 条流水与其他流水使用了相同的应用和分支`;
    seen.add(key);
  }

  return null;
}

async function submit() {
  if (!props.task) return;

  const message = validate();
  if (message) {
    ElMessage.warning(message);
    return;
  }

  submitting.value = true;
  try {
    const taskId = props.task.id;
    const results = await Promise.allSettled(
      rows.value.map((row) =>
        createPipeline(taskId, {
          appId: row.appId,
          name: row.name.trim() || undefined,
          branch: row.branch.trim()
        })
      )
    );

    const failedRows: PipelineDraft[] = [];
    let failure: unknown = null;

    results.forEach((result, index) => {
      if (result.status === "rejected") {
        failedRows.push(rows.value[index]);
        if (!failure) failure = result.reason;
      }
    });

    const successCount = results.length - failedRows.length;
    if (successCount > 0) {
      emit("saved");
    }

    if (failedRows.length === 0) {
      ElMessage.success(`已创建 ${successCount} 条流水`);
      visible.value = false;
      return;
    }

    rows.value = failedRows;
    const reason = getErrorMessage(failure, "创建流水失败");
    ElMessage.error(
      successCount > 0
        ? `成功 ${successCount} 条，失败 ${failedRows.length} 条：${reason}`
        : reason
    );
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <el-dialog v-model="visible" title="新建 CI 流水" width="720px" destroy-on-close>
    <p class="dialog-hint">
      一次可创建多条流水，每条可选择不同的应用与 Feature 分支；组件应用也可建流水，供依赖它的应用检查发布状态。分支不存在时会自动创建并推送到远端。分支名包含
      <code>conflict</code> 时会模拟合并冲突，便于演示冲突处理。
    </p>

    <div v-loading="loading" class="draft-list">
      <div v-for="(row, index) in rows" :key="row.key" class="draft-row">
        <div class="draft-head">
          <span>流水 {{ index + 1 }}</span>
          <el-button
            link
            type="danger"
            :icon="Delete"
            :disabled="rows.length === 1"
            @click="removeRow(index)"
          >
            移除
          </el-button>
        </div>

        <el-form label-position="top">
          <el-form-item label="应用" required>
            <el-select
              v-model="row.appId"
              class="full-width"
              placeholder="选择应用"
              @change="onAppChange(row)"
            >
              <el-option
                v-for="app in apps"
                :key="app.id"
                :label="`${app.name} · ${app.platform.toUpperCase()} · ${app.artifactType}${app.isComponent ? ' · 组件' : ''}`"
                :value="app.id"
              />
            </el-select>
          </el-form-item>

          <el-form-item label="流水名称">
            <el-input v-model="row.name" placeholder="默认按应用与产物类型生成" />
          </el-form-item>

          <el-form-item label="Feature 分支" required>
            <el-autocomplete
              v-model="row.branch"
              class="full-width"
              placeholder="feature/xxx"
              :debounce="200"
              :trigger-on-focus="true"
              :fetch-suggestions="(query, callback) => suggestBranches(row, query, callback)"
            />
          </el-form-item>
        </el-form>
      </div>
    </div>

    <el-button plain :icon="Plus" :disabled="loading" @click="addRow">添加流水</el-button>
    <p class="dialog-hint">聚焦 Feature 分支输入框可带出该应用最近的 10 个分支。</p>

    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="submitting" @click="submit">创建流水</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.draft-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-bottom: 12px;
}

.draft-row {
  padding: 12px 14px 4px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #f8fafc;
}

.draft-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
  color: var(--ink-2);
  font-size: 12.5px;
  font-weight: 600;
}

.draft-row :deep(.el-autocomplete),
.draft-row :deep(.el-select) {
  width: 100%;
}

.dialog-hint {
  margin: 0 0 12px;
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.7;
}

.dialog-hint code {
  padding: 1px 5px;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: #f8fafc;
  font-size: 11px;
}
</style>
