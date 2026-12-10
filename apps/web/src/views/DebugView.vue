<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { ElMessage } from "element-plus";
import { VideoPlay } from "@element-plus/icons-vue";
import { listApps } from "@/api/apps";
import {
  getDebugOperation,
  triggerDebugOperation,
  type DebugOperationType
} from "@/api/debug";
import { getErrorMessage } from "@/api/http";
import type { AppOperation, AppRecord } from "@/types";

interface DebugApp {
  id: string;
  name: string;
  code: string;
  platform: string;
  isComponent: boolean;
}

interface OperationRow extends AppOperation {
  appName: string;
}

const TARGET_APP_NAMES = ["订单", "支付"];

const appCatalog = ref<DebugApp[]>([]);
const operations = ref<OperationRow[]>([]);
const loading = ref(false);
let pollTimer: ReturnType<typeof setInterval> | null = null;

const TYPE_LABELS: Record<DebugOperationType, string> = {
  merge: "合并",
  resolve: "冲突解决合入",
  build: "打包"
};

const STATUS_LABELS: Record<string, string> = {
  queued: "排队中",
  running: "执行中",
  success: "已完成",
  failed: "失败"
};

const ACTIONS: { type: DebugOperationType; label: string; hint: string }[] = [
  { type: "merge", label: "合并", hint: "模拟合并 5 秒" },
  { type: "build", label: "打包", hint: "模拟打包 5 秒" },
  { type: "resolve", label: "冲突解决合入", hint: "模拟冲突合入 5 秒" }
];

function formatTime(value?: string): string {
  if (!value) return "—";
  return new Date(value).toLocaleTimeString("zh-CN", { hour12: false });
}

function statusClass(status: string): string {
  return `status-${status}`;
}

function activeCount(appId: string): number {
  return operations.value.filter(
    (row) =>
      row.appId === appId && (row.status === "queued" || row.status === "running")
  ).length;
}

async function loadApps() {
  loading.value = true;
  try {
    const apps = await listApps();
    appCatalog.value = TARGET_APP_NAMES.map((name) =>
      apps.find((app) => app.name === name)
    )
      .filter((app): app is AppRecord => Boolean(app))
      .map((app) => ({
        id: app.id,
        name: app.name,
        code: app.code,
        platform: app.platform,
        isComponent: app.isComponent
      }));

    const missing = TARGET_APP_NAMES.filter(
      (name) => !appCatalog.value.some((app) => app.name === name)
    );
    if (missing.length) {
      ElMessage.warning(`未找到应用：${missing.join("、")}`);
    }
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "加载应用失败"));
  } finally {
    loading.value = false;
  }
}

async function runOperation(app: DebugApp, type: DebugOperationType) {
  try {
    const result = await triggerDebugOperation(app.id, type);
    operations.value.unshift({ ...result.operation, appName: app.name });
    ElMessage.success(
      result.operation.status === "queued"
        ? `${app.name} · ${TYPE_LABELS[type]} 已加入等待队列`
        : `${app.name} · ${TYPE_LABELS[type]} 开始执行`
    );
    ensurePolling();
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "触发调试操作失败"));
  }
}

function ensurePolling() {
  if (!pollTimer) {
    pollTimer = setInterval(() => {
      void pollOperations();
    }, 1000);
  }
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function pollOperations() {
  const active = operations.value.filter(
    (row) => row.status === "queued" || row.status === "running"
  );

  if (!active.length) {
    stopPolling();
    return;
  }

  await Promise.all(
    active.map(async (row) => {
      try {
        const next = await getDebugOperation(row.id);
        Object.assign(row, next);
      } catch {
        // 单条查询失败不影响其他操作
      }
    })
  );

  if (
    !operations.value.some(
      (row) => row.status === "queued" || row.status === "running"
    )
  ) {
    stopPolling();
  }
}

function clearFinished() {
  operations.value = operations.value.filter(
    (row) => row.status === "queued" || row.status === "running"
  );
}

onMounted(loadApps);
onBeforeUnmount(stopPolling);
</script>

<template>
  <div v-loading="loading" class="page-stack">
    <section class="page-head">
      <div>
        <h1>调试面板</h1>
        <p class="sub">
          模拟同一应用的合并、打包与冲突解决合入。每个操作执行约 5 秒；同一应用串行，其他操作进入等待队列，不同应用可并行执行。
        </p>
      </div>
      <el-button @click="clearFinished">清理已完成记录</el-button>
    </section>

    <section class="debug-apps">
      <div v-for="app in appCatalog" :key="app.id" class="debug-app-card">
        <div class="debug-app-head">
          <div>
            <b>{{ app.name }}</b>
            <span class="debug-app-code">{{ app.code }}</span>
          </div>
          <span class="debug-app-meta">
            {{ app.platform.toUpperCase() }} · {{ app.isComponent ? "组件" : "应用" }}
            <em v-if="activeCount(app.id)" class="debug-active">
              {{ activeCount(app.id) }} 个进行中
            </em>
          </span>
        </div>
        <div class="debug-actions">
          <el-button
            v-for="action in ACTIONS"
            :key="action.type"
            :icon="VideoPlay"
            @click="runOperation(app, action.type)"
          >
            {{ action.label }}
            <span class="action-hint">{{ action.hint }}</span>
          </el-button>
        </div>
      </div>
    </section>

    <section class="table-card">
      <div class="debug-table-head">
        <b>操作记录</b>
        <span>{{ operations.length }} 条</span>
      </div>
      <el-table :data="operations" stripe empty-text="还没有调试操作">
        <el-table-column label="应用" width="100">
          <template #default="{ row }">{{ row.appName }}</template>
        </el-table-column>
        <el-table-column label="操作" width="140">
          <template #default="{ row }">{{ TYPE_LABELS[row.type] }}</template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <span class="debug-status" :class="statusClass(row.status)">
              {{ STATUS_LABELS[row.status] ?? row.status }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="创建" width="100">
          <template #default="{ row }">{{ formatTime(row.createdAt) }}</template>
        </el-table-column>
        <el-table-column label="开始" width="100">
          <template #default="{ row }">{{ formatTime(row.startedAt) }}</template>
        </el-table-column>
        <el-table-column label="结束" width="100">
          <template #default="{ row }">{{ formatTime(row.finishedAt) }}</template>
        </el-table-column>
        <el-table-column label="操作 ID" min-width="220">
          <template #default="{ row }">
            <code class="debug-op-id">{{ row.id }}</code>
          </template>
        </el-table-column>
        <el-table-column label="失败原因" min-width="160">
          <template #default="{ row }">{{ row.message || "—" }}</template>
        </el-table-column>
      </el-table>
    </section>
  </div>
</template>

<style scoped>
.debug-apps {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
  gap: 14px;
}

.debug-app-card {
  padding: 16px 18px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--panel-solid);
}

.debug-app-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.debug-app-head b {
  font-size: 15px;
  color: var(--ink);
}

.debug-app-code {
  margin-left: 8px;
  color: var(--muted);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
}

.debug-app-meta {
  color: var(--muted);
  font-size: 11px;
  text-align: right;
}

.debug-active {
  display: inline-block;
  margin-top: 4px;
  color: #b45309;
  font-style: normal;
  font-weight: 600;
}

.debug-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.action-hint {
  margin-left: 4px;
  color: var(--muted);
  font-size: 10px;
}

.debug-table-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line);
  color: var(--muted);
  font-size: 12px;
}

.debug-table-head b {
  color: var(--ink);
  font-size: 13px;
}

.debug-status {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

.status-queued {
  border: 1px solid #fde68a;
  background: rgba(183, 121, 31, 0.07);
  color: #b45309;
}

.status-running {
  border: 1px solid rgba(30, 95, 208, 0.3);
  background: rgba(30, 95, 208, 0.06);
  color: #1a52b8;
}

.status-success {
  border: 1px solid #bbf7d0;
  background: rgba(31, 157, 107, 0.08);
  color: #15803d;
}

.status-failed {
  border: 1px solid #fecaca;
  background: rgba(217, 79, 79, 0.06);
  color: #b91c1c;
}

.debug-op-id {
  color: var(--muted);
  font-size: 11px;
}
</style>
