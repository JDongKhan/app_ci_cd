<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from "element-plus";
import { Plus, Refresh } from "@element-plus/icons-vue";
import {
  createApp,
  deleteApp,
  listAppChildren,
  listAppsPage,
  updateApp,
  updateAppStatus
} from "@/api/apps";
import { getErrorMessage } from "@/api/http";
import { useAuthStore } from "@/stores/auth";
import AppIntegrationGuideDialog from "@/components/apps/AppIntegrationGuideDialog.vue";
import type {
  AppBranches,
  AppPlatform,
  AppRecord,
  ArtifactType,
  BranchStage
} from "@/types";

const auth = useAuthStore();

const PLATFORM_OPTIONS: { value: AppPlatform; label: string }[] = [
  { value: "android", label: "Android" },
  { value: "ios", label: "iOS" },
  { value: "server", label: "服务端" },
  { value: "web", label: "Web" },
  { value: "flutter", label: "Flutter" }
];

const ARTIFACT_OPTIONS: ArtifactType[] = ["apk", "ipa", "jar", "war"];

const BRANCH_STAGES: { key: BranchStage; label: string }[] = [
  { key: "qa", label: "QA" },
  { key: "uat", label: "UAT" },
  { key: "release", label: "Release" },
  { key: "master", label: "master" }
];

const DEFAULT_BRANCHES: AppBranches = {
  qa: "qa",
  uat: "uat",
  release: "release",
  master: "master"
};

const apps = ref<AppRecord[]>([]);
const loading = ref(false);
const page = ref(1);
const pageSize = ref(10);
const total = ref(0);

const dialogVisible = ref(false);
const guideVisible = ref(false);
const dialogMode = ref<"create" | "edit">("create");
const dialogComponent = ref(false);
const dialogParentId = ref<string | null>(null);
const editingId = ref("");
const formRef = ref<FormInstance>();
const submitting = ref(false);

const detailVisible = ref(false);
const detailApp = ref<AppRecord | null>(null);
const childApps = ref<AppRecord[]>([]);
const childLoading = ref(false);

const form = reactive({
  name: "",
  platform: "android" as AppPlatform,
  code: "",
  repo: "",
  defaultBranch: "main",
  buildScript: "./build_app",
  artifactType: "apk" as ArtifactType,
  artifactPattern: "",
  channels: "",
  marketConfig: "",
  isComponent: false,
  machine: "builder-01",
  branches: { ...DEFAULT_BRANCHES } as AppBranches
});

const dialogTitle = computed(() => {
  if (dialogMode.value === "create") {
    return dialogComponent.value ? "添加组件" : "新建应用";
  }
  return form.isComponent ? "编辑组件" : "编辑应用";
});

const dialogParentName = computed(() => {
  if (!dialogParentId.value) return "";
  return (
    detailApp.value?.id === dialogParentId.value
      ? detailApp.value.name
      : apps.value.find((app) => app.id === dialogParentId.value)?.name
  ) ?? "";
});

const rules: FormRules = {
  name: [
    { required: true, message: "请输入应用名称", trigger: "blur" },
    { max: 64, message: "应用名称不超过 64 个字符", trigger: "blur" }
  ],
  platform: [{ required: true, message: "请选择平台", trigger: "change" }],
  code: [
    { required: true, message: "请输入项目标识", trigger: "blur" },
    { max: 128, message: "项目标识不超过 128 个字符", trigger: "blur" }
  ],
  repo: [{ required: true, message: "请输入 Git 仓库地址", trigger: "blur" }],
  artifactType: [{ required: true, message: "请选择产物类型", trigger: "change" }]
};

function platformLabel(platform: AppPlatform): string {
  return PLATFORM_OPTIONS.find((item) => item.value === platform)?.label ?? platform;
}

async function load() {
  loading.value = true;
  try {
    const result = await listAppsPage(page.value, pageSize.value);
    apps.value = result.items;
    total.value = result.total;
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "加载应用配置失败"));
  } finally {
    loading.value = false;
  }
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

function resetForm() {
  form.name = "";
  form.platform = "android";
  form.code = "";
  form.repo = "";
  form.defaultBranch = "main";
  form.buildScript = "./build_app";
  form.artifactType = "apk";
  form.artifactPattern = "";
  form.channels = "";
  form.marketConfig = "";
  form.isComponent = false;
  form.machine = "builder-01";
  form.branches = { ...DEFAULT_BRANCHES };
}

function openCreate() {
  dialogMode.value = "create";
  editingId.value = "";
  dialogComponent.value = false;
  dialogParentId.value = null;
  resetForm();
  dialogVisible.value = true;
  formRef.value?.clearValidate();
}

function openAddComponent(parent: AppRecord) {
  dialogMode.value = "create";
  editingId.value = "";
  dialogComponent.value = true;
  dialogParentId.value = parent.id;
  resetForm();
  form.isComponent = true;
  dialogVisible.value = true;
  formRef.value?.clearValidate();
}

function openEdit(app: AppRecord) {
  dialogMode.value = "edit";
  editingId.value = app.id;
  dialogComponent.value = app.isComponent;
  dialogParentId.value = app.parentAppId;
  form.name = app.name;
  form.platform = app.platform;
  form.code = app.code;
  form.repo = app.repo;
  form.defaultBranch = app.defaultBranch;
  form.buildScript = app.buildScript;
  form.artifactType = app.artifactType;
  form.artifactPattern = app.artifactPattern ?? "";
  form.channels = app.channels ?? "";
  form.marketConfig = app.marketConfig ?? "";
  form.isComponent = app.isComponent;
  form.machine = app.machine;
  form.branches = { ...app.branches };
  dialogVisible.value = true;
  formRef.value?.clearValidate();
}

async function submit() {
  if (!formRef.value) return;

  const valid = await formRef.value.validate().catch(() => false);
  if (!valid) return;

  const marketConfig = form.marketConfig.trim();
  if (marketConfig) {
    try {
      const parsed = JSON.parse(marketConfig) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("not object");
      }
    } catch {
      ElMessage.error("应用市场配置必须是合法的 JSON 对象");
      return;
    }
  }

  const payload = {
    name: form.name.trim(),
    platform: form.platform,
    code: form.code.trim(),
    repo: form.repo.trim(),
    defaultBranch: form.defaultBranch.trim() || "main",
    buildScript: form.buildScript.trim() || "./build_app",
    artifactType: form.artifactType,
    artifactPattern: form.artifactPattern.trim() || null,
    channels: form.channels.trim() || null,
    marketConfig: marketConfig || null,
    isComponent: form.isComponent,
    branches: { ...form.branches },
    machine: form.machine.trim() || "builder-01",
    parentAppId: dialogParentId.value
  };

  submitting.value = true;
  try {
    if (dialogMode.value === "create") {
      await createApp(payload);
      ElMessage.success(dialogComponent.value ? "组件已添加" : "应用已创建");
      if (!dialogComponent.value) {
        page.value = 1;
      }
    } else {
      await updateApp(editingId.value, payload);
      ElMessage.success("配置已更新");
    }
    dialogVisible.value = false;
    await load();
    if (detailApp.value) {
      await loadChildren(detailApp.value.id);
    }
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "保存应用配置失败"));
  } finally {
    submitting.value = false;
  }
}

onMounted(load);

async function toggleStatus(app: AppRecord) {
  const next = app.status === "offline" ? "online" : "offline";

  if (next === "offline") {
    try {
      await ElMessageBox.confirm(
        `确认下线「${app.name}」？下线后不再出现在组件选择与依赖图中，历史流水与构建记录保留。`,
        "下线应用",
        { type: "warning", confirmButtonText: "下线", cancelButtonText: "取消" }
      );
    } catch {
      return;
    }
  }

  try {
    const updated = await updateAppStatus(app.id, next);
    // 先就地更新当前行，再刷新列表与详情，避免看到旧状态
    app.status = updated.status;
    if (detailApp.value?.id === app.id) {
      detailApp.value = { ...detailApp.value, status: updated.status };
    }
    if (detailApp.value) {
      const target = childApps.value.find((item) => item.id === app.id);
      if (target) target.status = updated.status;
    }

    ElMessage.success(next === "offline" ? "应用已下线" : "应用已上线");
    await load();
    if (detailVisible.value && detailApp.value) {
      await loadChildren(detailApp.value.id);
    }
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "更新应用状态失败"));
  }
}

async function removeApp(app: AppRecord) {
  try {
    await ElMessageBox.confirm(
      `确认删除应用「${app.name}」？删除后该应用的组件依赖关系也会一并移除。`,
      "删除应用",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }

  try {
    await deleteApp(app.id);
    ElMessage.success("应用已删除");
    if (apps.value.length === 1 && page.value > 1) {
      page.value -= 1;
    }
    await load();
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "删除应用失败"));
  }
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("zh-CN");
}

async function loadChildren(appId: string) {
  childLoading.value = true;
  try {
    childApps.value = await listAppChildren(appId);
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "加载组件列表失败"));
  } finally {
    childLoading.value = false;
  }
}

async function openDetail(app: AppRecord) {
  detailApp.value = app;
  childApps.value = [];
  detailVisible.value = true;
  await loadChildren(app.id);
}

async function removeChild(child: AppRecord) {
  try {
    await ElMessageBox.confirm(
      `确认从「${detailApp.value?.name ?? "应用"}」下删除组件「${child.name}」？`,
      "删除组件",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }

  try {
    await deleteApp(child.id);
    ElMessage.success("组件已删除");
    if (detailApp.value) {
      await loadChildren(detailApp.value.id);
    }
    await load();
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "删除组件失败"));
  }
}
</script>

<template>
  <div class="page-stack">
    <section class="page-head">
      <div>
        <h1>应用配置</h1>
        <p class="sub">
          应用按平台分开建（Android / iOS 各一个），仓库、分支映射、产物类型与构建脚本都在这里配置；CI 流水只选应用和 Feature 分支。
        </p>
      </div>
      <div class="head-actions">
        <el-button :icon="Refresh" @click="load">刷新</el-button>
        <el-button @click="guideVisible = true">接入引导</el-button>
        <el-button
          v-if="auth.hasPermission('app_edit')"
          type="primary"
          :icon="Plus"
          @click="openCreate"
        >
          新建应用
        </el-button>
      </div>
    </section>

    <section
      v-loading="loading"
      class="apps-section"
      :class="{ 'table-card': total > 0 }"
    >
      <el-table v-if="total" :data="apps" class="app-table" stripe>
        <el-table-column label="应用" min-width="190">
          <template #default="{ row }">
            <div class="app-cell">
              <b class="app-name">{{ row.name }}</b>
              <span class="app-code">{{ row.code }}</span>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="平台" width="90">
          <template #default="{ row }">
            <span class="platform-pill" :class="`platform-${row.platform}`">
              {{ platformLabel(row.platform) }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="类型" width="80">
          <template #default="{ row }">
            <span class="artifact-pill" :class="{ 'component-pill': row.isComponent }">
              {{ row.isComponent ? "组件" : row.artifactType }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="状态" width="80">
          <template #default="{ row }">
            <span
              class="status-pill"
              :class="row.status === 'offline' ? 'status-offline' : 'status-online'"
            >
              {{ row.status === "offline" ? "已下线" : "在线" }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="组件数" width="80" align="center">
          <template #default="{ row }">
            <span class="component-count">{{ row.componentCount ?? 0 }}</span>
          </template>
        </el-table-column>

        <el-table-column label="仓库" min-width="240" show-overflow-tooltip>
          <template #default="{ row }">
            <div class="app-repo">{{ row.repo }}</div>
          </template>
        </el-table-column>

        <el-table-column label="构建" width="150">
          <template #default="{ row }">
            <div class="app-build">{{ row.machine }}</div>
            <div class="app-stack">默认分支 {{ row.defaultBranch }}</div>
          </template>
        </el-table-column>

        <el-table-column label="操作" width="282" align="right" fixed="right">
          <template #default="{ row }">
            <el-button
              v-if="!row.isComponent"
              link
              type="primary"
              @click="openDetail(row)"
            >
              详情
            </el-button>
            <template v-if="auth.hasPermission('app_edit')">
              <el-button
                v-if="!row.isComponent"
                link
                type="primary"
                @click="openAddComponent(row)"
              >
                添加组件
              </el-button>
              <el-button link type="primary" @click="toggleStatus(row)">
                {{ row.status === "offline" ? "上线" : "下线" }}
              </el-button>
              <el-button link type="primary" @click="openEdit(row)">编辑</el-button>
              <el-button link type="danger" @click="removeApp(row)">删除</el-button>
            </template>
          </template>
        </el-table-column>
      </el-table>

      <div v-else class="empty-card">
        <div class="empty-title">还没有应用</div>
        <p>应用描述仓库、构建脚本与产物，创建后才能在任务里挂 CI 流水。</p>
        <el-button
          v-if="auth.hasPermission('app_edit')"
          type="primary"
          :icon="Plus"
          @click="openCreate"
        >
          新建应用
        </el-button>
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

    <el-dialog
      v-model="dialogVisible"
      :title="dialogTitle"
      width="720px"
      destroy-on-close
    >
      <p v-if="dialogParentName" class="dialog-hint">
        组件将挂载到应用「{{ dialogParentName }}」下，并自动建立依赖关系。
      </p>
      <p class="dialog-hint">应用只描述仓库、构建脚本与产物，被流水引用；构建脚本等同执行任意命令，请谨慎修改。</p>
      <el-form ref="formRef" :model="form" :rules="rules" label-position="top">
        <div class="form-grid">
          <el-form-item label="应用名称" prop="name">
            <el-input v-model="form.name" placeholder="例如 出行 App" />
          </el-form-item>

          <el-form-item label="平台" prop="platform">
            <el-select v-model="form.platform" class="full-width">
              <el-option
                v-for="option in PLATFORM_OPTIONS"
                :key="option.value"
                :label="option.label"
                :value="option.value"
              />
            </el-select>
          </el-form-item>

          <el-form-item label="项目标识" prop="code">
            <el-input v-model="form.code" placeholder="例如 com.travel.overseas.app" />
          </el-form-item>

          <el-form-item label="默认分支">
            <el-input v-model="form.defaultBranch" placeholder="main" />
          </el-form-item>

          <el-form-item class="full-span" label="Git 仓库地址" prop="repo">
            <el-input v-model="form.repo" placeholder="git@git.example.com:travel/app.git" />
          </el-form-item>

          <el-form-item class="full-span" label="构建脚本">
            <el-input
              v-model="form.buildScript"
              type="textarea"
              :autosize="{ minRows: 4, maxRows: 12 }"
              class="script-input"
              placeholder="支持多行命令，例如：&#10;set -e&#10;./build_app"
            />
            <span class="field-hint">脚本按多行原样用 bash 执行，支持 set -e、变量与管道等 shell 语法。</span>
          </el-form-item>

          <el-form-item v-if="!form.isComponent" label="产物类型" prop="artifactType">
            <el-select v-model="form.artifactType" class="full-width">
              <el-option
                v-for="type in ARTIFACT_OPTIONS"
                :key="type"
                :label="type"
                :value="type"
              />
            </el-select>
          </el-form-item>

          <el-form-item label="构建机">
            <el-input v-model="form.machine" placeholder="builder-01" />
          </el-form-item>

          <el-form-item v-if="!form.isComponent" label="产物扫描目录">
            <el-input
              v-model="form.artifactPattern"
              type="textarea"
              :rows="3"
              placeholder="每行一个 glob，例如：&#10;build/**/*.apk&#10;build/**/*.txt&#10;build/symbols/**"
            />
            <span class="field-hint">
              支持多个匹配规则，每行一个（也可用逗号分隔），可匹配任意格式（如 apk、txt、zip、符号文件等）；
              留空时按产物类型使用默认规则。
            </span>
          </el-form-item>

          <el-form-item v-if="!form.isComponent" label="渠道">
            <el-input
              v-model="form.channels"
              placeholder="多个渠道用逗号隔开，如 official,googleplay,huawei"
            />
            <span class="field-hint">打包弹窗的渠道下拉从这里读取，支持多个，逗号分隔。</span>
          </el-form-item>

          <el-form-item
            v-if="!form.isComponent && form.platform === 'android'"
            class="full-span"
            label="应用市场配置"
          >
            <el-input
              v-model="form.marketConfig"
              type="textarea"
              :rows="5"
              placeholder='{"huawei": {"appId": "xxx"}, "xiaomi": {"appId": "xxx"}}'
            />
            <span class="field-hint">
              JSON 对象，key 为市场标识（huawei / honor / xiaomi / oppo / vivo / tencent /
              qihu360 / baidu），value 为该市场的发布配置；只校验 JSON 是否合法。
            </span>
          </el-form-item>

          <el-form-item class="full-span" label="分支映射">
            <div class="branch-inputs">
              <div v-for="stage in BRANCH_STAGES" :key="stage.key" class="branch-input">
                <span class="branch-key">{{ stage.label }}</span>
                <el-input v-model="form.branches[stage.key]" :placeholder="stage.key" />
              </div>
            </div>
            <span class="field-hint">流水按阶段合并到这里配置的真实分支。</span>
          </el-form-item>
        </div>
      </el-form>

      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" @click="submit">
          {{
            dialogMode === "create"
              ? dialogComponent
                ? "添加组件"
                : "创建应用"
              : "保存配置"
          }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="detailVisible"
      :title="`应用详情${detailApp ? ` · ${detailApp.name}` : ''}`"
      width="820px"
      destroy-on-close
    >
      <div v-if="detailApp" class="detail-head">
        <div class="detail-title">
          <b class="app-name">{{ detailApp.name }}</b>
          <span class="app-code">{{ detailApp.code }}</span>
        </div>
        <div class="detail-meta">
          <span class="platform-pill" :class="`platform-${detailApp.platform}`">
            {{ platformLabel(detailApp.platform) }}
          </span>
          <span class="app-repo">{{ detailApp.repo }}</span>
          <span class="muted-text">默认分支 {{ detailApp.defaultBranch }}</span>
        </div>
      </div>

      <div class="detail-section-head">
        <span class="detail-section-title">子组件（{{ childApps.length }}）</span>
        <el-button
          v-if="auth.hasPermission('app_edit') && detailApp"
          size="small"
          type="primary"
          :icon="Plus"
          @click="openAddComponent(detailApp)"
        >
          添加组件
        </el-button>
      </div>

      <el-table
        v-if="childApps.length"
        v-loading="childLoading"
        :data="childApps"
        class="child-table"
        size="small"
      >
        <el-table-column label="组件" min-width="180">
          <template #default="{ row }">
            <div class="app-cell">
              <b class="app-name">{{ row.name }}</b>
              <span class="app-code">{{ row.code }}</span>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="平台" width="90">
          <template #default="{ row }">
            <span class="platform-pill" :class="`platform-${row.platform}`">
              {{ platformLabel(row.platform) }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="状态" width="80">
          <template #default="{ row }">
            <span
              class="status-pill"
              :class="row.status === 'offline' ? 'status-offline' : 'status-online'"
            >
              {{ row.status === "offline" ? "已下线" : "在线" }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="仓库" min-width="220" show-overflow-tooltip>
          <template #default="{ row }">
            <div class="app-repo">{{ row.repo }}</div>
          </template>
        </el-table-column>

        <el-table-column label="创建时间" width="120">
          <template #default="{ row }">{{ formatDate(row.createdAt) }}</template>
        </el-table-column>

        <el-table-column label="操作" width="190" align="right">
          <template #default="{ row }">
            <template v-if="auth.hasPermission('app_edit')">
              <el-button link type="primary" @click="toggleStatus(row)">
                {{ row.status === "offline" ? "上线" : "下线" }}
              </el-button>
              <el-button link type="primary" @click="openEdit(row)">编辑</el-button>
              <el-button link type="danger" @click="removeChild(row)">删除</el-button>
            </template>
          </template>
        </el-table-column>
      </el-table>

      <div v-else v-loading="childLoading" class="child-empty">该应用下还没有组件</div>

      <template #footer>
        <el-button @click="detailVisible = false">关闭</el-button>
      </template>
    </el-dialog>

    <AppIntegrationGuideDialog v-model="guideVisible" />
  </div>
</template>

<style scoped>
.apps-section {
  min-height: 160px;
}

.app-table {
  width: 100%;
  font-size: 12.5px;
}

.app-cell {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  text-align: left;
}

.app-name {
  color: var(--ink);
  font-size: 13px;
  font-weight: 500;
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

.platform-pill {
  padding: 1px 7px;
  border-radius: 5px;
  font-size: 10.5px;
  font-weight: 600;
}

.platform-android {
  background: rgba(31, 157, 107, 0.1);
  color: #15803d;
}

.platform-ios {
  background: rgba(30, 95, 208, 0.1);
  color: #1a52b8;
}

.platform-server {
  background: rgba(30, 95, 208, 0.1);
  color: #1a52b8;
}

.platform-web {
  background: rgba(183, 121, 31, 0.12);
  color: #b45309;
}

.platform-flutter {
  background: #e6f7fb;
  color: #0e7490;
}

.app-code {
  color: var(--muted);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
}

.artifact-pill {
  flex: 0 0 auto;
  padding: 2px 9px;
  border-radius: 999px;
  background: #f1f5f9;
  color: var(--ink-2);
  font-size: 11px;
  font-weight: 600;
}

.app-repo {
  color: var(--ink-2);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.app-stack {
  margin-top: 2px;
  color: var(--muted);
  font-size: 11px;
  line-height: 1.4;
}

.app-build {
  color: var(--ink-2);
  font-size: 12px;
}

.component-pill {
  background: #eef4ff;
  color: #1a52b8;
}

.status-pill {
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
}

.status-online {
  background: rgba(31, 157, 107, 0.1);
  color: #15803d;
}

.status-offline {
  background: #f1f5f9;
  color: #8a95a9;
}

.script-input :deep(.el-textarea__inner) {
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.6;
}

.branch-key {
  color: var(--muted);
  font-size: 11px;
}

.readonly-hint {
  color: var(--muted);
  font-size: 11px;
}

.component-count {
  color: var(--ink-2);
  font-size: 12px;
  font-weight: 600;
}

.detail-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--line);
}

.detail-title {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.detail-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  font-size: 11.5px;
}

.detail-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 16px 0 10px;
}

.detail-section-title {
  color: var(--ink);
  font-size: 13px;
  font-weight: 600;
}

.child-table {
  width: 100%;
  font-size: 12px;
}

.child-empty {
  padding: 32px 16px;
  border: 1px dashed var(--line);
  border-radius: 10px;
  color: var(--muted);
  font-size: 12.5px;
  text-align: center;
}

.empty-card {
  padding: 44px 24px;
  background: var(--panel-solid);
  border: 1px dashed var(--line);
  border-radius: 14px;
  text-align: center;
}

.empty-title {
  font-size: 17px;
  font-weight: 600;
}

.empty-card p {
  margin: 8px 0 16px;
  color: var(--muted);
  font-size: 12.5px;
}

.full-span {
  grid-column: 1 / -1;
}

.branch-inputs {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  width: 100%;
}

.branch-input {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.field-hint {
  margin-top: 4px;
  color: var(--muted);
  font-size: 11px;
  line-height: 1.5;
}

@media (max-width: 640px) {
  .branch-inputs {
    grid-template-columns: 1fr 1fr;
  }
}
</style>
