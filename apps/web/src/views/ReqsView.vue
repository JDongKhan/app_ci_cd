<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { ElMessage } from "element-plus";
import { Plus, Refresh, Search } from "@element-plus/icons-vue";
import { getOwnerOptions, listRequirementsPage } from "@/api/requirements";
import { getErrorMessage } from "@/api/http";
import RequirementFormDialog from "@/components/requirements/RequirementFormDialog.vue";
import RequirementDrawer from "@/components/requirements/RequirementDrawer.vue";
import type {
  Person,
  Requirement,
  RequirementOwnerOptions,
  RequirementPriority
} from "@/types";

const filters = reactive({
  keyword: "",
  priority: "",
  ownerId: "",
  range: [] as string[]
});

const requirements = ref<Requirement[]>([]);
const ownerOptions = ref<RequirementOwnerOptions>({ dev: [], qa: [], pm: [] });
const loading = ref(false);
const page = ref(1);
const pageSize = ref(10);
const total = ref(0);
const dialogVisible = ref(false);
const drawerVisible = ref(false);
const selectedRequirementId = ref("");

const PRIORITY_META: Record<RequirementPriority, { label: string; cls: string }> = {
  P0: { label: "P0 · 最高", cls: "pri-p0" },
  P1: { label: "P1 · 高", cls: "pri-p1" },
  P2: { label: "P2 · 普通", cls: "pri-p2" }
};

const STATUS_CLASS: Record<string, string> = {
  pending_tasks: "st-soft",
  pending: "st-none",
  in_progress: "st-dev",
  overdue: "st-overdue",
  done: "st-done"
};

async function load() {
  loading.value = true;
  try {
    const result = await listRequirementsPage({
      keyword: filters.keyword.trim() || undefined,
      priority: filters.priority || undefined,
      ownerId: filters.ownerId || undefined,
      dueStart: filters.range?.[0] || undefined,
      dueEnd: filters.range?.[1] || undefined,
      page: page.value,
      pageSize: pageSize.value
    });
    requirements.value = result.items;
    total.value = result.total;
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "加载需求列表失败"));
  } finally {
    loading.value = false;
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

function qaTesters(requirement: Requirement): Person[] {
  return requirement.qaMembers.filter((member) => member.id !== requirement.qaOwner.id);
}

async function loadOwnerOptions() {
  try {
    ownerOptions.value = await getOwnerOptions();
  } catch {
    ownerOptions.value = { dev: [], qa: [], pm: [] };
  }
}

function resetFilters() {
  filters.keyword = "";
  filters.priority = "";
  filters.ownerId = "";
  filters.range = [];
  page.value = 1;
  load();
}

function openDetail(requirement: Requirement) {
  selectedRequirementId.value = requirement.id;
  drawerVisible.value = true;
}

function dueText(requirement: Requirement): string {
  if (!requirement.dueAt) return "—";
  return new Date(requirement.dueAt).toLocaleDateString("zh-CN");
}

function onSaved() {
  page.value = 1;
  load();
}

onMounted(() => {
  loadOwnerOptions();
  load();
});
</script>

<template>
  <div class="page-stack">
    <section class="page-head">
      <div>
        <h1>需求管理</h1>
        <p class="sub">
          需求不绑定应用；应用在任务的 CI 流水里选择。开发负责人拆任务并指定任务负责人，测试负责人登记参与测试的测试人员。
        </p>
      </div>
      <div class="head-actions">
        <el-button :icon="Refresh" @click="load">刷新</el-button>
        <el-button
          v-permission:disable="'req_create'"
          type="primary"
          :icon="Plus"
          @click="dialogVisible = true"
        >
          新建需求
        </el-button>
      </div>
    </section>

    <section class="page-toolbar">
      <el-input
        v-model="filters.keyword"
        class="filter-input"
        placeholder="搜索需求编号 / 标题 / 描述"
        clearable
        @keyup.enter="load"
      >
        <template #prefix><el-icon><Search /></el-icon></template>
      </el-input>

      <el-select v-model="filters.priority" class="filter-select" placeholder="全部优先级" clearable>
        <el-option label="P0 · 最高" value="P0" />
        <el-option label="P1 · 高" value="P1" />
        <el-option label="P2 · 普通" value="P2" />
      </el-select>

      <el-select
        v-model="filters.ownerId"
        class="filter-select"
        placeholder="全部负责人"
        clearable
        filterable
      >
        <el-option-group label="开发负责人">
          <el-option
            v-for="person in ownerOptions.dev"
            :key="person.id"
            :label="person.name"
            :value="person.id"
          />
        </el-option-group>
        <el-option-group label="测试负责人">
          <el-option
            v-for="person in ownerOptions.qa"
            :key="person.id"
            :label="person.name"
            :value="person.id"
          />
        </el-option-group>
        <el-option-group label="产品负责人">
          <el-option
            v-for="person in ownerOptions.pm"
            :key="person.id"
            :label="person.name"
            :value="person.id"
          />
        </el-option-group>
      </el-select>

      <el-date-picker
        v-model="filters.range"
        class="filter-date"
        type="daterange"
        value-format="YYYY-MM-DD"
        start-placeholder="期望开始"
        end-placeholder="期望结束"
      />

      <el-button type="primary" :icon="Search" @click="search">查询</el-button>
      <el-button @click="resetFilters">重置</el-button>
      <span class="muted-text">共 {{ total }} 条需求</span>
    </section>

    <section
      v-loading="loading"
      class="req-section"
      :class="{ 'table-card': total > 0 }"
    >
      <el-table
        v-if="total"
        :data="requirements"
        class="req-table"
        @row-click="openDetail"
      >
        <el-table-column label="需求" min-width="280">
          <template #default="{ row }">
            <div class="req-main">
              <span class="req-code">{{ row.code }}</span>
              <b class="req-title">{{ row.title }}</b>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="优先级" width="105">
          <template #default="{ row }">
            <span class="pri" :class="PRIORITY_META[row.priority as RequirementPriority].cls">
              {{ PRIORITY_META[row.priority as RequirementPriority].label }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="开发" min-width="120">
          <template #default="{ row }">
            <div class="req-person">{{ row.devOwner.name }}</div>
            <small class="req-team">{{ row.devOwner.team || "—" }}</small>
          </template>
        </el-table-column>

        <el-table-column label="测试" min-width="160">
          <template #default="{ row }">
            <div class="req-person">{{ row.qaOwner.name }}</div>
            <small v-if="qaTesters(row).length" class="req-team">
              {{ qaTesters(row).map((person) => person.name).join("、") }}
            </small>
          </template>
        </el-table-column>

        <el-table-column label="产品" width="110">
          <template #default="{ row }">{{ row.pmOwner.name }}</template>
        </el-table-column>

        <el-table-column label="状态" width="110">
          <template #default="{ row }">
            <span class="pill" :class="STATUS_CLASS[row.status] || 'st-soft'">
              {{ row.statusLabel }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="任务" width="80">
          <template #default="{ row }">{{ row.taskCount }}</template>
        </el-table-column>

        <el-table-column label="期望时间" width="120">
          <template #default="{ row }">{{ dueText(row) }}</template>
        </el-table-column>

        <el-table-column label="" width="90" align="right">
          <template #default="{ row }">
            <el-button size="small" @click.stop="openDetail(row)">详情</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div v-else class="empty-card">
        <div class="empty-title">暂无需求</div>
        <p>新建一条需求，再把它拆成可以交付的任务。</p>
        <el-button
          v-permission:disable="'req_create'"
          type="primary"
          :icon="Plus"
          @click="dialogVisible = true"
        >
          新建需求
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

    <RequirementFormDialog v-model="dialogVisible" @saved="onSaved" />
    <RequirementDrawer v-model="drawerVisible" :requirement-id="selectedRequirementId" />
  </div>
</template>

<style scoped>
.filter-date {
  width: 260px;
}

.req-section {
  min-height: 160px;
}

.req-table {
  width: 100%;
  font-size: 12.5px;
}

.req-table :deep(.el-table__row) {
  cursor: pointer;
}

.req-main {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.req-code {
  color: var(--muted);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
}

.req-title {
  color: var(--ink);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.4;
}

.req-person {
  color: var(--ink-2);
  font-size: 12.5px;
}

.req-team {
  color: var(--muted);
  font-size: 11px;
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

.pri {
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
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

.pill {
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
}

.st-soft {
  background: #f1f5f9;
  color: #475569;
}

.st-none {
  background: #f1f5f9;
  color: #8a95a9;
}

.st-dev {
  background: rgba(30, 95, 208, 0.1);
  color: #1a52b8;
}

.st-overdue {
  background: rgba(217, 79, 79, 0.1);
  color: #b91c1c;
}

.st-done {
  background: rgba(31, 157, 107, 0.1);
  color: #15803d;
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
</style>
