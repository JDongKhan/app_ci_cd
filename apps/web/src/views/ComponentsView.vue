<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { Document, Plus, Refresh } from "@element-plus/icons-vue";
import { listApps } from "@/api/apps";
import {
  addAppComponentWithDependencies,
  fetchComponentGraph,
  listAppComponents,
  removeAppComponent
} from "@/api/components";
import { getErrorMessage } from "@/api/http";
import { useAuthStore } from "@/stores/auth";
import type {
  AppComponentRecord,
  AppRecord,
  ComponentGraph,
  ComponentGraphEdge,
  ComponentGraphNode
} from "@/types";

const auth = useAuthStore();

const apps = ref<AppRecord[]>([]);
const components = ref<AppComponentRecord[]>([]);
const selectedAppId = ref("");
const loading = ref(false);
const activeTab = ref("list");
const graph = ref<ComponentGraph | null>(null);
const graphLoading = ref(false);

const addVisible = ref(false);
const addExisting = ref<Set<string>>(new Set());
const addComponentId = ref("");
const dependencyIds = ref<string[]>([]);
const dependencyExisting = ref<Set<string>>(new Set());
const addLoading = ref(false);
const submitting = ref(false);

const apiVisible = ref(false);

// 顶部只选择应用，组件仅作为应用下的依赖项展示
const hostApps = computed(() => apps.value.filter((app) => !app.isComponent));
const componentApps = computed(() => apps.value.filter((app) => app.isComponent));
const selectedApp = computed(
  () => hostApps.value.find((app) => app.id === selectedAppId.value) ?? null
);
const canEdit = computed(() => auth.hasPermission("component_edit"));

// 可加入当前应用组件列表的组件（排除自身和已关联的）
const componentOptions = computed(() =>
  componentApps.value.filter(
    (app) => app.id !== selectedAppId.value && !addExisting.value.has(app.id)
  )
);

// 所选组件可勾选的依赖（排除宿主和自身；已有依赖会显示为已勾选且不可修改）
const dependencyOptions = computed(() =>
  componentApps.value.filter(
    (app) => app.id !== selectedAppId.value && app.id !== addComponentId.value
  )
);

const GRAPH_NODE_WIDTH = 200;
const GRAPH_NODE_HEIGHT = 64;
const GRAPH_COL_GAP = 40;
const GRAPH_ROW_GAP = 88;
const GRAPH_PADDING = 28;
const GRAPH_SIDE_MARGIN = 90;

type GraphLayoutNode = ComponentGraphNode & { x: number; y: number };
type GraphLayoutEdge = ComponentGraphEdge & { d: string };

// 按依赖深度从上到下分层排版
const graphLayout = computed<{
  width: number;
  height: number;
  nodes: GraphLayoutNode[];
  edges: GraphLayoutEdge[];
} | null>(() => {
  if (!graph.value) return null;

  // 用最长路径分层，保证所有依赖边都是从上层指向下层，避免同层节点之间出现回边
  const graphNodes = graph.value.nodes;
  const graphEdges = graph.value.edges;
  const outgoing = new Map<string, string[]>();
  const indegree = new Map<string, number>();

  for (const node of graphNodes) {
    outgoing.set(node.id, []);
    indegree.set(node.id, 0);
  }
  for (const edge of graphEdges) {
    if (!outgoing.has(edge.source) || !indegree.has(edge.target)) continue;
    outgoing.get(edge.source)!.push(edge.target);
    indegree.set(edge.target, (indegree.get(edge.target) ?? 0) + 1);
  }

  const layerOf = new Map<string, number>(graphNodes.map((node) => [node.id, 0]));
  const queue = graphNodes
    .filter((node) => (indegree.get(node.id) ?? 0) === 0)
    .map((node) => node.id);

  while (queue.length) {
    const id = queue.shift()!;
    for (const next of outgoing.get(id) ?? []) {
      layerOf.set(next, Math.max(layerOf.get(next) ?? 0, (layerOf.get(id) ?? 0) + 1));
      const nextIndegree = (indegree.get(next) ?? 1) - 1;
      indegree.set(next, nextIndegree);
      if (nextIndegree === 0) {
        queue.push(next);
      }
    }
  }

  const layers = new Map<number, ComponentGraphNode[]>();
  for (const node of graphNodes) {
    const depth = layerOf.get(node.id) ?? node.depth;
    const list = layers.get(depth) ?? [];
    list.push(node);
    layers.set(depth, list);
  }

  const depths = Array.from(layers.keys()).sort((a, b) => a - b);
  const layerCount = depths.length ? depths[depths.length - 1] + 1 : 1;
  const layerWidth = (count: number) =>
    count * GRAPH_NODE_WIDTH + Math.max(count - 1, 0) * GRAPH_COL_GAP;
  const maxLayerWidth = Math.max(
    ...depths.map((depth) => layerWidth(layers.get(depth)!.length)),
    GRAPH_NODE_WIDTH
  );

  const width = GRAPH_PADDING * 2 + maxLayerWidth + GRAPH_SIDE_MARGIN * 2;
  const height =
    GRAPH_PADDING * 2 +
    layerCount * GRAPH_NODE_HEIGHT +
    Math.max(layerCount - 1, 0) * GRAPH_ROW_GAP;

  const contentLeft = GRAPH_PADDING + GRAPH_SIDE_MARGIN;
  const positions = new Map<string, { x: number; y: number }>();
  for (const depth of depths) {
    const list = layers.get(depth)!;
    const currentWidth = layerWidth(list.length);
    const startX = contentLeft + (maxLayerWidth - currentWidth) / 2;
    list.forEach((node, index) => {
      positions.set(node.id, {
        x: startX + index * (GRAPH_NODE_WIDTH + GRAPH_COL_GAP),
        y: GRAPH_PADDING + depth * (GRAPH_NODE_HEIGHT + GRAPH_ROW_GAP)
      });
    });
  }

  const nodes: GraphLayoutNode[] = graph.value.nodes
    .filter((node) => positions.has(node.id))
    .map((node) => ({ ...node, ...positions.get(node.id)! }));

  // 跨层边走右侧通道，避免从中间层节点中间穿过
  const rightLane = width - GRAPH_PADDING - GRAPH_SIDE_MARGIN / 2;

  const edges: GraphLayoutEdge[] = graph.value.edges
    .filter((edge) => positions.has(edge.source) && positions.has(edge.target))
    .map((edge, index) => {
      const source = positions.get(edge.source)!;
      const target = positions.get(edge.target)!;
      const x1 = source.x + GRAPH_NODE_WIDTH / 2;
      const y1 = source.y + GRAPH_NODE_HEIGHT;
      const x2 = target.x + GRAPH_NODE_WIDTH / 2;
      const y2 = target.y;
      const span =
        (layerOf.get(edge.target) ?? 0) - (layerOf.get(edge.source) ?? 0);
      const curve = Math.max(32, (y2 - y1) / 2);

      if (span > 1) {
        // 跨层边沿右侧通道垂直绕行，再从目标上方进入，避免斜穿中间层节点
        const lane = rightLane - (index % 4) * 14;
        const exitY = y1 + 10 + (index % 3) * 6;
        const entryY = y2 - 20 - (index % 3) * 6;

        return {
          ...edge,
          d: [
            `M ${x1} ${y1}`,
            `L ${x1} ${exitY}`,
            `L ${lane} ${exitY}`,
            `L ${lane} ${entryY}`,
            `L ${x2} ${entryY}`,
            `L ${x2} ${y2}`
          ].join(" ")
        };
      }

      return {
        ...edge,
        d: `M ${x1} ${y1} C ${x1} ${y1 + curve}, ${x2} ${
          y2 - curve
        }, ${x2} ${y2}`
      };
    });

  return { width, height, nodes, edges };
});

const apiSample = computed(() =>
  JSON.stringify(
    {
      appCode: selectedApp.value?.code ?? "",
      appName: selectedApp.value?.name ?? "",
      components: components.value.map((row) => ({
        name: row.component.name,
        code: row.component.code,
        repo: row.component.repo,
        version: row.version ?? "—"
      }))
    },
    null,
    2
  )
);

const versionSample = computed(() =>
  JSON.stringify(
    {
      appCode: selectedApp.value?.code ?? "{应用标识}",
      componentCode: components.value[0]?.component.code ?? "{组件标识}",
      version: components.value[0]?.version ?? "1.0.0"
    },
    null,
    2
  )
);

const versionResponseSample = computed(() => {
  const first = components.value[0]?.component;
  return JSON.stringify(
    {
      appCode: selectedApp.value?.code ?? "{应用标识}",
      appName: selectedApp.value?.name ?? "{应用名称}",
      componentCode: first?.code ?? "{组件标识}",
      componentName: first?.name ?? "{组件名称}",
      version: components.value[0]?.version ?? "1.0.0",
      component: {
        id: first?.id ?? "{组件应用ID}",
        name: first?.name ?? "{组件名称}",
        code: first?.code ?? "{组件标识}",
        repo: first?.repo ?? "{项目地址}",
        platform: first?.platform ?? "{平台}",
        isComponent: true
      }
    },
    null,
    2
  );
});

function formatDateTime(value: string): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

async function loadApps() {
  try {
    apps.value = await listApps();
    if (!selectedAppId.value && hostApps.value.length) {
      selectedAppId.value = hostApps.value[0].id;
    }
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "加载应用列表失败"));
  }
}

async function loadComponents() {
  if (!selectedAppId.value) {
    components.value = [];
    return;
  }

  loading.value = true;
  try {
    components.value = await listAppComponents(selectedAppId.value);
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "加载组件列表失败"));
  } finally {
    loading.value = false;
  }
}

async function loadGraph() {
  if (!selectedAppId.value) {
    graph.value = null;
    return;
  }

  graphLoading.value = true;
  try {
    graph.value = await fetchComponentGraph(selectedAppId.value);
  } catch (error) {
    graph.value = null;
    ElMessage.error(getErrorMessage(error, "加载依赖图失败"));
  } finally {
    graphLoading.value = false;
  }
}

async function refreshCurrent() {
  if (activeTab.value === "graph") {
    await loadGraph();
    return;
  }
  await loadComponents();
}

async function refreshAfterChange() {
  await loadComponents();
  if (activeTab.value === "graph") {
    await loadGraph();
  }
}

async function loadHostExisting() {
  addExisting.value = new Set();
  if (!selectedAppId.value) return;

  addLoading.value = true;
  try {
    const rows = await listAppComponents(selectedAppId.value);
    addExisting.value = new Set(rows.map((row) => row.component.id));
  } catch {
    addExisting.value = new Set();
  } finally {
    addLoading.value = false;
  }
}

async function onAddComponentChange() {
  dependencyIds.value = [];
  dependencyExisting.value = new Set();
  if (!addComponentId.value) return;

  addLoading.value = true;
  try {
    const rows = await listAppComponents(addComponentId.value);
    const existing = new Set(rows.map((row) => row.component.id));
    dependencyExisting.value = existing;
    // 已有依赖默认勾选并禁用，便于看到当前依赖状态
    dependencyIds.value = Array.from(existing);
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "加载组件依赖失败"));
  } finally {
    addLoading.value = false;
  }
}

function openAdd() {
  if (!selectedAppId.value) {
    ElMessage.warning("请先在顶部选择应用");
    return;
  }

  addComponentId.value = "";
  dependencyIds.value = [];
  dependencyExisting.value = new Set();
  addVisible.value = true;
  void loadHostExisting();
}

async function submitAdd() {
  if (!selectedAppId.value) {
    ElMessage.warning("请先在顶部选择应用");
    return;
  }
  if (!addComponentId.value) {
    ElMessage.warning("请选择要添加的组件");
    return;
  }

  submitting.value = true;
  try {
    // 只提交新增的依赖，已有依赖不重复写入
    const deps = dependencyIds.value.filter(
      (id) => id !== addComponentId.value && !dependencyExisting.value.has(id)
    );

    await addAppComponentWithDependencies(
      selectedAppId.value,
      addComponentId.value,
      deps
    );

    ElMessage.success("组件已添加");
    addVisible.value = false;
    await refreshAfterChange();
  } catch (error) {
    // 后端会先做环检测，存在循环时整次添加都会被拒绝
    ElMessage.error(getErrorMessage(error, "添加组件失败"));
  } finally {
    submitting.value = false;
  }
}

async function remove(row: AppComponentRecord) {
  try {
    await ElMessageBox.confirm(
      `确认移除组件「${row.component.name}」？`,
      "移除组件",
      { type: "warning", confirmButtonText: "移除", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }

  try {
    await removeAppComponent(selectedAppId.value, row.component.id);
    ElMessage.success("组件已移除");
    await refreshAfterChange();
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "移除组件失败"));
  }
}

watch(selectedAppId, () => {
  void loadComponents();
  if (activeTab.value === "graph") {
    void loadGraph();
  }
});

watch(activeTab, (value) => {
  if (value === "graph") {
    void loadGraph();
  }
});

onMounted(loadApps);
</script>

<template>
  <div class="page-stack">
    <section class="page-head">
      <div>
        <h1>组件管理</h1>
        <p class="sub">
          顶部选择应用后，新增组件时选择要加入的组件，并可勾选它依赖的其他组件。组件不产出安装包，但可以建流水，应用打包时会检查依赖组件的流水状态。
        </p>
      </div>
      <div class="head-actions">
        <el-button :icon="Document" @click="apiVisible = true">获取版本接口</el-button>
        <el-button v-permission:disable="'component_edit'" type="primary" :icon="Plus" @click="openAdd">
          新增组件
        </el-button>
      </div>
    </section>

    <section class="page-toolbar">
      <el-select
        v-model="selectedAppId"
        class="app-select"
        placeholder="选择应用"
        filterable
      >
        <el-option
          v-for="app in hostApps"
          :key="app.id"
          :label="`${app.name} · ${app.code}`"
          :value="app.id"
        />
      </el-select>
      <span class="muted-text">{{ components.length }} 个组件</span>
      <el-button :icon="Refresh" @click="refreshCurrent">刷新</el-button>
    </section>

    <el-tabs v-model="activeTab" class="component-tabs">
      <el-tab-pane label="组件列表" name="list">
        <section v-loading="loading" class="table-card">
          <el-table v-if="components.length" :data="components" class="component-table">
            <el-table-column label="组件名称" min-width="200">
              <template #default="{ row }">
                <div class="comp-name">{{ row.component.name }}</div>
                <div class="comp-code">{{ row.component.code }}</div>
              </template>
            </el-table-column>
            <el-table-column label="仓库地址" min-width="280">
              <template #default="{ row }">
                <span class="mono">{{ row.component.repo }}</span>
              </template>
            </el-table-column>
            <el-table-column label="版本号" width="120">
              <template #default="{ row }">
                <el-tag size="small" type="info">{{ row.version || "—" }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column label="添加时间" width="180">
              <template #default="{ row }">{{ formatDateTime(row.createdAt) }}</template>
            </el-table-column>
            <el-table-column v-if="canEdit" label="" width="90" align="right">
              <template #default="{ row }">
                <el-button link type="danger" @click="remove(row)">移除</el-button>
              </template>
            </el-table-column>
          </el-table>
          <div v-else class="empty-state">
            <div class="empty-title">该应用还没有组件</div>
            <p>点右上角「新增组件」，选择要加入的组件，并按需勾选它依赖的其他组件。</p>
          </div>
        </section>
      </el-tab-pane>

      <el-tab-pane label="依赖图" name="graph">
        <section v-loading="graphLoading" class="table-card graph-card">
          <template v-if="graphLayout && graphLayout.nodes.length > 1">
            <div class="graph-legend">
              <span class="legend-item"><i class="legend-dot app" />应用</span>
              <span class="legend-item"><i class="legend-dot component" />组件</span>
              <span class="graph-note">箭头方向：宿主 → 依赖</span>
            </div>
            <div class="graph-scroll">
              <svg
                :width="graphLayout.width"
                :height="graphLayout.height"
                class="graph-canvas"
              >
                <defs>
                  <marker
                    id="component-graph-arrow"
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto"
                  >
                    <path d="M 0 0 L 10 5 L 0 10 z" fill="#94a3b8" />
                  </marker>
                </defs>
                <path
                  v-for="edge in graphLayout.edges"
                  :key="`${edge.source}-${edge.target}`"
                  :d="edge.d"
                  class="graph-edge"
                  marker-end="url(#component-graph-arrow)"
                />
                <g
                  v-for="node in graphLayout.nodes"
                  :key="node.id"
                  :transform="`translate(${node.x}, ${node.y})`"
                >
                  <rect
                    :width="GRAPH_NODE_WIDTH"
                    :height="GRAPH_NODE_HEIGHT"
                    rx="10"
                    class="graph-node"
                    :class="node.isComponent ? 'component' : 'root'"
                  />
                  <text x="14" y="26" class="graph-node-name">{{ node.name }}</text>
                  <text x="14" y="46" class="graph-node-code">{{ node.code }}</text>
                  <text
                    :x="GRAPH_NODE_WIDTH - 12"
                    y="26"
                    text-anchor="end"
                    class="graph-node-type"
                  >
                    {{ node.isComponent ? "组件" : "应用" }}
                  </text>
                </g>
              </svg>
            </div>
          </template>
          <div v-else-if="!graphLoading" class="empty-state">
            <div class="empty-title">该应用还没有依赖组件</div>
            <p>点击右上角「新增组件」后，这里会展示应用与组件之间的依赖关系。</p>
          </div>
        </section>
      </el-tab-pane>
    </el-tabs>

    <el-dialog v-model="addVisible" title="新增组件" width="560px" destroy-on-close>
      <p class="dialog-hint">
        将组件加入「{{ selectedApp?.name || "当前应用" }}」的组件列表；选择组件后，可以继续勾选它依赖的组件。
      </p>
      <el-form v-loading="addLoading" label-position="top">
        <el-form-item label="组件" required>
          <el-select
            v-model="addComponentId"
            class="full-width"
            placeholder="选择要添加的组件"
            filterable
            @change="onAddComponentChange"
          >
            <el-option
              v-for="app in componentOptions"
              :key="app.id"
              :label="`${app.name} · ${app.code}`"
              :value="app.id"
            />
          </el-select>
          <span v-if="componentOptions.length" class="dialog-hint">
            组件也可以继续依赖其他组件；不能依赖自身，也不能形成循环依赖。
          </span>
          <span v-else class="dialog-hint">
            没有可添加的组件应用，请先在「应用配置」勾选「组件」。
          </span>
        </el-form-item>

        <el-form-item label="依赖组件（可选）">
          <div v-if="addComponentId && dependencyOptions.length" class="comp-pool">
            <label
              v-for="app in dependencyOptions"
              :key="app.id"
              class="comp-option"
            >
              <el-checkbox
                v-model="dependencyIds"
                :value="app.id"
                :disabled="dependencyExisting.has(app.id)"
              >
                <b>{{ app.name }}</b>
                <span class="comp-option-meta">{{ app.code }}</span>
                <span v-if="dependencyExisting.has(app.id)" class="comp-option-meta">
                  已依赖
                </span>
              </el-checkbox>
            </label>
          </div>
          <span v-else class="dialog-hint">
            {{
              addComponentId
                ? "没有其他可依赖的组件。"
                : "先选择组件，再按需勾选它依赖的组件。"
            }}
          </span>
          <span v-if="addComponentId && dependencyExisting.size" class="dialog-hint">
            已依赖的组件不可在这里取消；如需移除，请在顶部把它切换为宿主后操作。
          </span>
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="addVisible = false">取消</el-button>
        <el-button
          type="primary"
          :loading="submitting"
          :disabled="addLoading"
          @click="submitAdd"
        >
          保存
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="apiVisible" title="获取组件版本" width="600px">
      <p class="api-hint">构建脚本按应用标识拉取组件列表与版本：</p>
      <pre class="api-code">GET /api/components?appCode={{ selectedApp?.code || "{应用标识}" }}</pre>
      <pre class="api-code">{{ apiSample }}</pre>

      <p class="api-hint api-hint-gap">
        组件合并代码并推送仓库后，调用下面接口更新版本号：
      </p>
      <pre class="api-code">POST /api/components/version
Content-Type: application/json

{{ versionSample }}</pre>
      <p class="api-hint">返回更新后的版本与组件应用信息（含项目地址）：</p>
      <pre class="api-code">{{ versionResponseSample }}</pre>
    </el-dialog>
  </div>
</template>

<style scoped>
.app-select {
  width: 340px;
}

.component-table {
  width: 100%;
}

.comp-name {
  font-weight: 500;
}

.comp-code {
  margin-top: 2px;
  color: var(--muted);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
}

.mono {
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
}

.component-tabs {
  margin-top: 2px;
}

.graph-card {
  min-height: 220px;
}

.graph-legend {
  display: flex;
  align-items: center;
  gap: 16px;
  margin-bottom: 12px;
  color: var(--muted);
  font-size: 11.5px;
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.legend-dot {
  width: 9px;
  height: 9px;
  border-radius: 3px;
}

.legend-dot.app {
  background: #1d4ed8;
}

.legend-dot.component {
  background: #15803d;
}

.graph-note {
  margin-left: auto;
}

.graph-scroll {
  overflow: auto;
}

.graph-canvas {
  display: block;
}

.graph-edge {
  fill: none;
  stroke: #cbd5e1;
  stroke-width: 1.5;
  stroke-linejoin: round;
  stroke-linecap: round;
}

.graph-node {
  fill: #ffffff;
  stroke: var(--line);
  stroke-width: 1;
}

.graph-node.root {
  fill: #eef3ff;
  stroke: #bfd3ff;
}

.graph-node.component {
  fill: #f0fdf4;
  stroke: #bbf7d0;
}

.graph-node-name {
  fill: var(--ink-2);
  font-size: 12.5px;
  font-weight: 600;
}

.graph-node-code {
  fill: var(--muted);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10.5px;
}

.graph-node-type {
  fill: var(--muted);
  font-size: 10px;
}

.empty-state {
  padding: 48px 24px;
  text-align: center;
}

.empty-title {
  font-size: 15px;
  font-weight: 600;
}

.empty-state p {
  margin: 8px 0 0;
  color: var(--muted);
  font-size: 12.5px;
}

.comp-pool {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}

.comp-option {
  padding: 9px 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: #fbfcfe;
  cursor: pointer;
}

.comp-option:hover {
  border-color: #c9d9f8;
}

.comp-option-meta {
  margin-left: 8px;
  color: var(--muted);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
}

.api-hint {
  margin: 0 0 8px;
  color: var(--muted);
  font-size: 12.5px;
}

.api-hint-gap {
  margin-top: 16px;
}

.api-code {
  margin: 0 0 8px;
  padding: 10px 12px;
  background: #f8fafc;
  border: 1px solid var(--line);
  border-radius: 8px;
  color: var(--ink-2);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 240px;
  overflow: auto;
}
</style>
