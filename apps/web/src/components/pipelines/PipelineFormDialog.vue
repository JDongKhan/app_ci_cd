<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { Delete } from "@element-plus/icons-vue";
import { listAppBranches, listApps } from "@/api/apps";
import { listComponentApps } from "@/api/components";
import { createPipeline } from "@/api/pipelines";
import { getErrorMessage } from "@/api/http";
import type { AppRecord, ComponentAppOption, TaskDetail } from "@/types";

type AppOption = AppRecord | ComponentAppOption;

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

const loading = ref(false);
const submitting = ref(false);
const apps = ref<AppOption[]>([]);
const selectedAppIds = ref<string[]>([]);
const branchDrafts = reactive<Record<string, string>>({});
const branchCache = reactive<Record<string, string[]>>({});

const appMap = computed(() => new Map(apps.value.map((app) => [app.id, app])));

const selectedRows = computed(() =>
  selectedAppIds.value.map((appId) => ({
    appId,
    app: appMap.value.get(appId) ?? null,
    branch: branchDrafts[appId] ?? ""
  }))
);

function defaultBranch(task: TaskDetail | null | undefined): string {
  if (!task) return "feature/";
  const shortId = task.id.replace(/-/g, "").slice(0, 8);
  return `feature/task-${shortId}`;
}

function optionLabel(app: {
  name: string;
  code: string;
  platform: string;
  isComponent: boolean;
  artifactType?: string;
}): string {
  return app.isComponent
    ? `${app.name} · ${app.code} · ${app.platform.toUpperCase()} · 组件`
    : `${app.name} · ${app.code} · ${app.platform.toUpperCase()} · ${app.artifactType ?? ""}`;
}

function effectiveBranch(appId: string): string {
  return (branchDrafts[appId] ?? "").trim() || defaultBranch(props.task);
}

function removeApp(appId: string) {
  selectedAppIds.value = selectedAppIds.value.filter((id) => id !== appId);
}

function clearBranchCache() {
  for (const key of Object.keys(branchCache)) {
    delete branchCache[key];
  }
}

async function suggestBranches(
  appId: string,
  query: string,
  callback: (items: { value: string }[]) => void
) {
  if (!appId) {
    callback([]);
    return;
  }

  try {
    let branches = branchCache[appId];
    if (!branches) {
      branches = await listAppBranches(appId);
      branchCache[appId] = branches;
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
    // 流水没有应用上下文：应用取宿主应用，组件取全部公共组件 + 各应用私有组件
    const [appList, componentList] = await Promise.all([
      listApps(),
      listComponentApps()
    ]);
    apps.value = [
      ...appList.filter((app) => !app.isComponent),
      ...componentList
    ];
    clearBranchCache();

    for (const key of Object.keys(branchDrafts)) {
      delete branchDrafts[key];
    }

    const firstApp = apps.value[0];
    selectedAppIds.value = firstApp ? [firstApp.id] : [];
    if (firstApp) {
      branchDrafts[firstApp.id] = defaultBranch(props.task);
    }
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "加载应用列表失败"));
  } finally {
    loading.value = false;
  }
}

// 选中的应用变化时，补齐/清理对应的分支草稿
watch(selectedAppIds, (ids) => {
  for (const id of ids) {
    if (branchDrafts[id] === undefined) {
      branchDrafts[id] = defaultBranch(props.task);
    }
  }
  for (const id of Object.keys(branchDrafts)) {
    if (!ids.includes(id)) {
      delete branchDrafts[id];
    }
  }
});

watch(
  () => props.modelValue,
  (value) => {
    if (!value) return;
    load();
  }
);

function validate(): string | null {
  if (!selectedAppIds.value.length) return "请至少选择一个应用";

  for (const appId of selectedAppIds.value) {
    const branch = effectiveBranch(appId);
    if (branch.length > 120) {
      return `应用「${appMap.value.get(appId)?.name ?? appId}」的分支名不超过 120 个字符`;
    }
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
      selectedAppIds.value.map((appId) =>
        createPipeline(taskId, {
          appId,
          branch: effectiveBranch(appId)
        })
      )
    );

    const failedIds: string[] = [];
    let failure: unknown = null;

    results.forEach((result, index) => {
      if (result.status === "rejected") {
        failedIds.push(selectedAppIds.value[index]);
        if (!failure) failure = result.reason;
      }
    });

    const successCount = results.length - failedIds.length;
    if (successCount > 0) {
      emit("saved");
    }

    if (failedIds.length === 0) {
      ElMessage.success(`已创建 ${successCount} 条流水`);
      visible.value = false;
      return;
    }

    selectedAppIds.value = failedIds;
    const reason = getErrorMessage(failure, "创建流水失败");
    ElMessage.error(
      successCount > 0
        ? `成功 ${successCount} 条，失败 ${failedIds.length} 条：${reason}`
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
      一次可选择多个应用，每个应用生成一条流水；Feature 分支选填，留空自动使用默认分支。流水名称默认按「应用名 + 创建时间」自动生成。组件应用也可建流水，供依赖它的应用检查发布状态。分支不存在时会自动创建并推送到远端。分支名包含
      <code>conflict</code> 时会模拟合并冲突，便于演示冲突处理。
    </p>

    <el-form label-position="top" class="app-picker">
      <el-form-item label="应用（可多选）" required>
        <el-select
          v-model="selectedAppIds"
          class="full-width"
          multiple
          filterable
          collapse-tags
          collapse-tags-tooltip
          placeholder="选择应用，可多选"
        >
          <el-option
            v-for="app in apps"
            :key="app.id"
            :label="optionLabel(app)"
            :value="app.id"
          />
        </el-select>
      </el-form-item>
    </el-form>

    <div v-loading="loading" class="draft-list">
      <div v-for="row in selectedRows" :key="row.appId" class="draft-row">
        <div class="draft-app">
          <b>{{ row.app?.name || row.appId }}</b>
          <small v-if="row.app">{{ row.app.code }}</small>
        </div>

        <div class="draft-branch-field">
          <el-autocomplete
            v-model="branchDrafts[row.appId]"
            class="draft-branch-input"
            placeholder="Feature 分支（选填）"
            :debounce="200"
            :trigger-on-focus="true"
            :fetch-suggestions="
              (query, callback) => suggestBranches(row.appId, query, callback)
            "
          />
        </div>

        <el-button
          class="draft-remove"
          link
          type="danger"
          :icon="Delete"
          title="移除"
          aria-label="移除"
          @click="removeApp(row.appId)"
        />
      </div>

      <div v-if="!selectedRows.length && !loading" class="empty-hint">
        先在上方选择应用，选中后会在这里按应用生成流水行。
      </div>
    </div>

    <p class="dialog-hint">聚焦 Feature 分支输入框可带出该应用最近的 10 个分支。</p>

    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="submitting" @click="submit">创建流水</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.app-picker {
  margin-bottom: 4px;
}

.draft-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 64px;
  margin-bottom: 12px;
}

.draft-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #f7f9fc;
}

.draft-app {
  display: flex;
  flex: 0 0 240px;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: var(--ink-2);
  font-size: 12.5px;
}

.draft-app b {
  flex: 0 0 auto;
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.draft-app small {
  overflow: hidden;
  color: var(--muted);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 分支框占整行 35%，并与删除按钮整体靠右 */
.draft-branch-field {
  display: flex;
  flex: 0 0 35%;
  width: 35%;
  margin-left: auto;
  min-width: 0;
}

.draft-branch-field :deep(.el-autocomplete) {
  width: 100%;
}

.draft-remove {
  margin-left: 0;
}

.empty-hint {
  padding: 22px 12px;
  border: 1px dashed var(--line);
  border-radius: 10px;
  color: var(--muted);
  font-size: 12px;
  text-align: center;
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
  background: #f7f9fc;
  font-size: 11px;
}
</style>
