<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { Refresh } from "@element-plus/icons-vue";
import QRCode from "qrcode";
import { listApps } from "@/api/apps";
import {
  artifactDownloadUrl,
  cleanupArtifacts,
  getPublishOptions,
  listArtifactTriggerers,
  listArtifactsPage,
  publishArtifact,
  type PublishOptions
} from "@/api/artifacts";
import { cancelBuild } from "@/api/builds";
import { getErrorMessage } from "@/api/http";
import { useAuthStore } from "@/stores/auth";
import BuildLogDialog from "@/components/builds/BuildLogDialog.vue";
import type { AppRecord, BuildRecord } from "@/types";

const auth = useAuthStore();
const builds = ref<BuildRecord[]>([]);
const apps = ref<AppRecord[]>([]);
const triggerers = ref<{ id: string; name: string }[]>([]);
const loading = ref(false);
const statusFilter = ref("");
const filters = reactive({
  appId: "",
  triggeredBy: "",
  range: [] as string[]
});
const logVisible = ref(false);
const activeBuild = ref<BuildRecord | null>(null);
const qrCodes = ref<Record<string, string>>({});
const page = ref(1);
const pageSize = ref(10);
const total = ref(0);
const stats = ref({ success: 0, running: 0, failed: 0 });
const cleaning = ref(false);
const cancelingId = ref("");
const publishVisible = ref(false);
const publishLoading = ref(false);
const publishSubmitting = ref(false);
const publishOptions = ref<PublishOptions | null>(null);
const publishTarget = ref<BuildRecord | null>(null);
const selectedMarkets = ref<string[]>([]);
let timer: ReturnType<typeof setInterval> | null = null;

async function loadOptions() {
  try {
    const [appList, people] = await Promise.all([listApps(), listArtifactTriggerers()]);
    apps.value = appList.filter((app) => !app.isComponent);
    triggerers.value = people;
  } catch {
    apps.value = [];
    triggerers.value = [];
  }
}

async function load() {
  loading.value = true;
  try {
    const result = await listArtifactsPage({
      status: statusFilter.value || undefined,
      appId: filters.appId || undefined,
      triggeredBy: filters.triggeredBy || undefined,
      start: filters.range?.[0] || undefined,
      end: filters.range?.[1] || undefined,
      page: page.value,
      pageSize: pageSize.value
    });
    builds.value = result.items;
    total.value = result.total;
    stats.value = result.stats;
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "加载打包产物失败"));
  } finally {
    loading.value = false;
  }

  if (builds.value.some((build) => build.status === "running")) {
    if (!timer) {
      timer = setInterval(load, 2000);
    }
  } else if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

function search() {
  page.value = 1;
  load();
}

function onPageChange(next: number) {
  page.value = next;
  load();
}

function onSizeChange(size: number) {
  pageSize.value = size;
  page.value = 1;
  load();
}

function resetFilters() {
  statusFilter.value = "";
  filters.appId = "";
  filters.triggeredBy = "";
  filters.range = [];
  page.value = 1;
  load();
}

function formatDateTime(value: string | null): string {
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

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function buildStatusClass(status: string): string {
  if (status === "success") return "bs-success";
  if (status === "failed") return "bs-failed";
  if (status === "canceled") return "bs-canceled";
  return "bs-running";
}

function openLog(build: BuildRecord) {
  activeBuild.value = build;
  logVisible.value = true;
}

function download(artifactId: string) {
  window.open(artifactDownloadUrl(artifactId), "_blank");
}

function canPublish(row: BuildRecord): boolean {
  return (
    row.status === "success" &&
    row.stage === "release" &&
    row.pipeline.app.platform === "android" &&
    row.artifacts.some((artifact) => artifact.type === "apk") &&
    auth.hasPermission("publish_artifact")
  );
}

async function openPublish(row: BuildRecord) {
  const artifact = row.artifacts.find((item) => item.type === "apk");
  if (!artifact) return;

  publishTarget.value = row;
  publishOptions.value = null;
  selectedMarkets.value = [];
  publishVisible.value = true;
  publishLoading.value = true;

  try {
    const options = await getPublishOptions(artifact.id);
    publishOptions.value = options;
    selectedMarkets.value = options.markets.map((market) => market.key);
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "加载应用市场配置失败"));
    publishVisible.value = false;
  } finally {
    publishLoading.value = false;
  }
}

async function submitPublish() {
  const artifact = publishTarget.value?.artifacts.find((item) => item.type === "apk");
  if (!artifact || selectedMarkets.value.length === 0) return;

  publishSubmitting.value = true;
  try {
    const result = await publishArtifact(artifact.id, selectedMarkets.value);
    ElMessage.success(
      `已发起发布：${result.items.map((item) => item.marketName).join("、")}`
    );
    publishVisible.value = false;
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "发布产物失败"));
  } finally {
    publishSubmitting.value = false;
  }
}

async function cancelRunning(row: BuildRecord) {
  try {
    await ElMessageBox.confirm(
      `确认取消流水「${row.pipeline.name}」正在执行的打包？`,
      "取消打包",
      { type: "warning", confirmButtonText: "取消打包", cancelButtonText: "返回" }
    );
  } catch {
    return;
  }

  cancelingId.value = row.id;
  try {
    await cancelBuild(row.id);
    ElMessage.success("打包已取消");
    await load();
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "取消打包失败"));
  } finally {
    cancelingId.value = "";
  }
}

async function cleanupExpired() {
  try {
    await ElMessageBox.confirm(
      "将清理超过 100 天的制品文件，数据库记录会保留。确认继续？",
      "清理过期制品",
      { type: "warning", confirmButtonText: "清理", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }

  cleaning.value = true;
  try {
    const result = await cleanupArtifacts();
    ElMessage.success(
      result.deleted > 0
        ? `已清理 ${result.deleted} 个超过 ${result.retentionDays} 天的制品`
        : "没有需要清理的制品"
    );
    await load();
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "清理制品失败"));
  } finally {
    cleaning.value = false;
  }
}

async function ensureQrCode(artifactId: string) {
  if (qrCodes.value[artifactId]) return;

  try {
    // 下载地址可能是相对路径（开发环境走代理），二维码需要完整链接才能被手机识别
    const link = new URL(artifactDownloadUrl(artifactId), window.location.origin).href;
    const dataUrl = await QRCode.toDataURL(link, {
      width: 180,
      margin: 1
    });
    qrCodes.value = { ...qrCodes.value, [artifactId]: dataUrl };
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "生成二维码失败"));
  }
}

onMounted(() => {
  loadOptions();
  load();
});

onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
});
</script>

<template>
  <div class="page-stack">
    <section class="page-head">
      <div>
        <h1>打包产物</h1>
        <p class="sub">
          已入库产物可下载；正在打包与打包失败的构建也在列表里，点行看详情与打包日志。
        </p>
      </div>
      <div class="head-actions">
        <el-button :icon="Refresh" @click="load">刷新</el-button>
      </div>
    </section>

    <section class="page-toolbar">
      <el-select v-model="statusFilter" class="filter-select" placeholder="全部状态" clearable @change="search">
        <el-option label="已入库" value="success" />
        <el-option label="打包中" value="running" />
        <el-option label="失败" value="failed" />
        <el-option label="已取消" value="canceled" />
      </el-select>
      <el-select
        v-model="filters.appId"
        class="filter-select"
        placeholder="全部应用"
        clearable
        filterable
        @change="search"
      >
        <el-option
          v-for="app in apps"
          :key="app.id"
          :label="`${app.name} · ${app.code}`"
          :value="app.id"
        />
      </el-select>
      <el-select
        v-model="filters.triggeredBy"
        class="filter-select"
        placeholder="全部触发人"
        clearable
        filterable
        @change="search"
      >
        <el-option
          v-for="person in triggerers"
          :key="person.id"
          :label="person.name"
          :value="person.id"
        />
      </el-select>
      <el-date-picker
        v-model="filters.range"
        class="filter-date"
        type="daterange"
        value-format="YYYY-MM-DD"
        start-placeholder="开始日期"
        end-placeholder="结束日期"
        @change="search"
      />
      <el-button @click="resetFilters">重置</el-button>
      <el-button :loading="cleaning" @click="cleanupExpired">清理过期制品</el-button>
      <span class="muted-text">
        已入库 {{ stats.success }} · 打包中 {{ stats.running }} · 失败 {{ stats.failed }}
      </span>
    </section>

    <section v-loading="loading" class="table-card">
      <el-table v-if="builds.length" :data="builds" stripe empty-text="暂无构建">
        <el-table-column label="流水 / 应用" min-width="220">
          <template #default="{ row }">
            <div class="art-name">{{ row.pipeline.name }}</div>
            <div class="art-sub">
              {{ row.pipeline.app.name }} · {{ row.pipeline.app.platform.toUpperCase() }} ·
              {{ row.pipeline.branch }}
            </div>
          </template>
        </el-table-column>

        <el-table-column label="版本 / Build" width="140">
          <template #default="{ row }">
            <div>{{ row.versionName || "—" }}</div>
            <div class="art-sub">#{{ row.buildNumber }} · {{ row.channel || "—" }}</div>
          </template>
        </el-table-column>

        <el-table-column label="阶段" width="90">
          <template #default="{ row }">
            <span class="stage-tag">{{ row.stageLabel }}</span>
          </template>
        </el-table-column>

        <el-table-column label="状态" width="110">
          <template #default="{ row }">
            <span class="build-status" :class="buildStatusClass(row.status)">
              {{ row.statusLabel }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="产物文件" min-width="220">
          <template #default="{ row }">
            <template v-if="row.artifacts.length">
              <div v-for="artifact in row.artifacts" :key="artifact.id" class="artifact-line">
                <span class="artifact-name" :title="artifact.displayName">
                  {{ artifact.displayName }}
                </span>
                <span class="artifact-size">{{ formatSize(artifact.sizeBytes) }}</span>
              </div>
            </template>
            <span v-else class="muted-text">
              {{ row.status === "running" ? `打包中 ${row.progress}%` : row.failReason || "无产物" }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="触发人" width="100">
          <template #default="{ row }">{{ row.triggeredByName || "—" }}</template>
        </el-table-column>

        <el-table-column label="时间" width="170">
          <template #default="{ row }">{{ formatDateTime(row.startedAt || row.createdAt) }}</template>
        </el-table-column>

        <el-table-column label="耗时" width="90">
          <template #default="{ row }">{{ formatDuration(row.durationMs) }}</template>
        </el-table-column>

        <el-table-column label="" width="300" align="right">
          <template #default="{ row }">
            <el-button
              v-if="row.status === 'running'"
              size="small"
              type="danger"
              plain
              :loading="cancelingId === row.id"
              @click="cancelRunning(row)"
            >
              取消
            </el-button>
            <template v-else-if="row.artifacts.length">
              <el-button size="small" type="primary" @click="download(row.artifacts[0].id)">
                下载
              </el-button>
              <el-popover
                placement="left"
                :width="200"
                trigger="click"
                @show="ensureQrCode(row.artifacts[0].id)"
              >
                <template #reference>
                  <el-button size="small">二维码</el-button>
                </template>
                <div class="qr-box">
                  <img
                    v-if="qrCodes[row.artifacts[0].id]"
                    :src="qrCodes[row.artifacts[0].id]"
                    class="qr-img"
                    alt="产物下载二维码"
                  />
                  <span v-else class="muted-text">生成中…</span>
                  <p class="qr-hint">扫码下载产物</p>
                </div>
              </el-popover>
            </template>
            <el-button v-if="canPublish(row)" size="small" type="success" @click="openPublish(row)">
              发布
            </el-button>
            <el-button size="small" @click="openLog(row)">日志</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div v-else-if="!loading" class="empty-card">
        <div class="empty-title">暂无打包记录</div>
        <p>在任务的 CI 流水中点击打包后，构建与产物会出现在这里。</p>
      </div>

      <div v-if="total" class="table-foot">
        <span class="muted-text">第 {{ page }} 页 · 每页 {{ pageSize }} 条</span>
        <el-pagination
          :current-page="page"
          :page-size="pageSize"
          :page-sizes="[10, 20, 50]"
          :total="total"
          layout="sizes, prev, pager, next, jumper"
          background
          @current-change="onPageChange"
          @size-change="onSizeChange"
        />
      </div>
    </section>

    <BuildLogDialog v-model="logVisible" :build="activeBuild" />

    <el-dialog
      v-model="publishVisible"
      title="发布到应用市场"
      width="480px"
      append-to-body
      destroy-on-close
    >
      <div v-loading="publishLoading" class="publish-body">
        <template v-if="publishOptions">
          <p class="muted-text">
            {{ publishOptions.appName }} · {{ publishTarget?.versionName || "—" }} ·
            #{{ publishTarget?.buildNumber }}
          </p>
          <el-alert
            v-if="!publishOptions.publishable"
            :title="publishOptions.reason || '当前产物不可发布'"
            type="warning"
            :closable="false"
            show-icon
          />
          <template v-else>
            <el-checkbox-group v-model="selectedMarkets" class="market-list">
              <el-checkbox
                v-for="market in publishOptions.markets"
                :key="market.key"
                :value="market.key"
              >
                {{ market.name }}
              </el-checkbox>
            </el-checkbox-group>
            <p v-if="!publishOptions.markets.length" class="muted-text">
              该应用还没有配置任何应用市场，请先在应用配置里填写市场 JSON。
            </p>
          </template>
        </template>
      </div>
      <template #footer>
        <el-button @click="publishVisible = false">取消</el-button>
        <el-button
          type="primary"
          :disabled="!publishOptions?.publishable || selectedMarkets.length === 0"
          :loading="publishSubmitting"
          @click="submitPublish"
        >
          确认发布
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.filter-date {
  width: 260px;
}

.table-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px 14px;
  border-top: 1px solid var(--line);
  background: var(--panel-solid);
}

.art-name {
  font-weight: 500;
}

.art-sub {
  margin-top: 2px;
  color: var(--muted);
  font-size: 11px;
}

.stage-tag {
  padding: 1px 7px;
  border-radius: 4px;
  background: #f1f5f9;
  color: var(--ink-2);
  font-size: 10.5px;
  font-weight: 600;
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

.publish-body {
  min-height: 60px;
}

.market-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
}

.artifact-line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.artifact-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ink-2);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
}

.artifact-size {
  flex: 0 0 auto;
  color: var(--muted);
  font-size: 10.5px;
}

.qr-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 4px 0;
}

.qr-img {
  width: 180px;
  height: 180px;
  border-radius: 6px;
  background: #fff;
}

.qr-hint {
  margin: 0;
  color: var(--muted);
  font-size: 11.5px;
}

.empty-card {
  padding: 44px 24px;
  text-align: center;
}

.empty-title {
  font-size: 17px;
  font-weight: 600;
}

.empty-card p {
  margin: 8px 0 0;
  color: var(--muted);
  font-size: 12.5px;
}
</style>
