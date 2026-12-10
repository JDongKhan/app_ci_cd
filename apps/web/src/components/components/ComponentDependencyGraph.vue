<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { saveComponentGraph } from "@/api/components";
import { getErrorMessage } from "@/api/http";
import type {
  ComponentAppOption,
  ComponentGraph,
  ComponentGraphEdge,
  ComponentGraphNode
} from "@/types";

const props = defineProps<{
  graph: ComponentGraph;
  components: ComponentAppOption[];
  appId: string;
  canEdit: boolean;
}>();

const emit = defineEmits<{
  saved: [graph: ComponentGraph];
}>();

const GRAPH_NODE_WIDTH = 200;
const GRAPH_NODE_HEIGHT = 64;
const GRAPH_COL_GAP = 40;
const GRAPH_ROW_GAP = 88;
const GRAPH_PADDING = 28;

type EditorNode = ComponentGraphNode & { x: number; y: number };
type EditorEdge = ComponentGraphEdge;

const editorNodes = ref<EditorNode[]>([]);
const editorEdges = ref<EditorEdge[]>([]);
const originalEdgeKeys = ref<Set<string>>(new Set());
const graphRootId = ref("");
const graphSaving = ref(false);
const svgRef = ref<SVGSVGElement | null>(null);
const graphScrollRef = ref<HTMLDivElement | null>(null);
const zoom = ref(1);
const viewportHeight = ref(480);
const dragNode = ref<{ id: string; dx: number; dy: number } | null>(null);
const linkDraft = ref<{ source: string; x: number; y: number } | null>(null);
const panState = ref<{
  startX: number;
  startY: number;
  left: number;
  top: number;
} | null>(null);

const paletteVisible = ref(false);
const draggingPalette = ref(false);
let hideTimer: ReturnType<typeof setTimeout> | null = null;

function clearHideTimer() {
  if (hideTimer) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
}

function openPalette() {
  if (!props.canEdit) return;
  clearHideTimer();
  paletteVisible.value = true;
}

function scheduleHidePalette() {
  if (draggingPalette.value) return;
  clearHideTimer();
  hideTimer = setTimeout(() => {
    paletteVisible.value = false;
  }, 450);
}

function edgeKey(edge: { source: string; target: string }): string {
  return `${edge.source}|${edge.target}`;
}

// 按依赖深度从上到下分层排版，返回每个节点的坐标
function layoutGraph(
  graphNodes: ComponentGraphNode[],
  graphEdges: ComponentGraphEdge[]
): Map<string, { x: number; y: number }> {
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
  const layerWidth = (count: number) =>
    count * GRAPH_NODE_WIDTH + Math.max(count - 1, 0) * GRAPH_COL_GAP;
  const maxLayerWidth = Math.max(
    ...depths.map((depth) => layerWidth(layers.get(depth)!.length)),
    GRAPH_NODE_WIDTH
  );

  const positions = new Map<string, { x: number; y: number }>();
  for (const depth of depths) {
    const list = layers.get(depth)!;
    const currentWidth = layerWidth(list.length);
    const startX = GRAPH_PADDING + (maxLayerWidth - currentWidth) / 2;
    list.forEach((node, index) => {
      positions.set(node.id, {
        x: startX + index * (GRAPH_NODE_WIDTH + GRAPH_COL_GAP),
        y: GRAPH_PADDING + depth * (GRAPH_NODE_HEIGHT + GRAPH_ROW_GAP)
      });
    });
  }

  return positions;
}

function applyGraph(data: ComponentGraph) {
  graphRootId.value = data.app.id;
  const positions = layoutGraph(data.nodes, data.edges);
  editorNodes.value = data.nodes.map((node) => ({
    ...node,
    ...(positions.get(node.id) ?? { x: GRAPH_PADDING, y: GRAPH_PADDING })
  }));
  editorEdges.value = data.edges.map((edge) => ({ ...edge }));
  originalEdgeKeys.value = new Set(data.edges.map((edge) => edgeKey(edge)));
  dragNode.value = null;
  linkDraft.value = null;
  void nextTick(fitGraph);
}

watch(
  () => props.graph,
  (value) => {
    if (value) applyGraph(value);
  },
  { immediate: true }
);

onMounted(() => {
  void nextTick(updateViewportHeight);
  window.addEventListener("resize", updateViewportHeight);
});

onBeforeUnmount(() => {
  clearHideTimer();
  stopPaletteDrag();
  window.removeEventListener("resize", updateViewportHeight);
});

const graphNodeIds = computed(() => new Set(editorNodes.value.map((node) => node.id)));

const availableComponents = computed(() =>
  props.components.filter((app) => !graphNodeIds.value.has(app.id))
);

const canvas = computed(() => {
  const maxX = Math.max(
    GRAPH_PADDING,
    ...editorNodes.value.map((node) => node.x + GRAPH_NODE_WIDTH)
  );
  const maxY = Math.max(
    GRAPH_PADDING,
    ...editorNodes.value.map((node) => node.y + GRAPH_NODE_HEIGHT)
  );
  return {
    width: Math.max(maxX + GRAPH_PADDING, 640),
    height: Math.max(maxY + GRAPH_PADDING, 360)
  };
});

const reachableIds = computed(() => {
  const graphMap = new Map<string, string[]>();
  for (const edge of editorEdges.value) {
    const list = graphMap.get(edge.source) ?? [];
    list.push(edge.target);
    graphMap.set(edge.source, list);
  }

  const reachable = new Set<string>();
  if (!graphRootId.value) return reachable;
  const stack = [graphRootId.value];
  while (stack.length) {
    const current = stack.pop()!;
    if (reachable.has(current)) continue;
    reachable.add(current);
    for (const next of graphMap.get(current) ?? []) {
      stack.push(next);
    }
  }
  return reachable;
});

const currentEdgeKeys = computed(
  () => new Set(editorEdges.value.map((edge) => edgeKey(edge)))
);

const addedEdges = computed(() =>
  editorEdges.value.filter((edge) => !originalEdgeKeys.value.has(edgeKey(edge)))
);

const removedEdges = computed(() => {
  const current = currentEdgeKeys.value;
  return props.graph.edges.filter((edge) => !current.has(edgeKey(edge)));
});

const dirty = computed(
  () => addedEdges.value.length > 0 || removedEdges.value.length > 0
);

function nodeById(id: string): EditorNode | undefined {
  return editorNodes.value.find((node) => node.id === id);
}

// 根据两个节点的相对位置选择连线锚点，并生成贝塞尔曲线
function edgeGeometry(edge: { source: string; target: string }) {
  const source = nodeById(edge.source);
  const target = nodeById(edge.target);
  if (!source || !target) return null;

  const sourceCenter = {
    x: source.x + GRAPH_NODE_WIDTH / 2,
    y: source.y + GRAPH_NODE_HEIGHT / 2
  };
  const targetCenter = {
    x: target.x + GRAPH_NODE_WIDTH / 2,
    y: target.y + GRAPH_NODE_HEIGHT / 2
  };

  let x1: number;
  let y1: number;
  let x2: number;
  let y2: number;
  let c1x: number;
  let c1y: number;
  let c2x: number;
  let c2y: number;

  if (Math.abs(targetCenter.y - sourceCenter.y) >= Math.abs(targetCenter.x - sourceCenter.x)) {
    const down = targetCenter.y > sourceCenter.y;
    x1 = sourceCenter.x;
    y1 = down ? source.y + GRAPH_NODE_HEIGHT : source.y;
    x2 = targetCenter.x;
    y2 = down ? target.y : target.y + GRAPH_NODE_HEIGHT;
    const curve = Math.max(24, Math.abs(y2 - y1) / 2);
    c1x = x1;
    c1y = y1 + (down ? curve : -curve);
    c2x = x2;
    c2y = y2 - (down ? curve : -curve);
  } else {
    const right = targetCenter.x > sourceCenter.x;
    x1 = right ? source.x + GRAPH_NODE_WIDTH : source.x;
    y1 = sourceCenter.y;
    x2 = right ? target.x : target.x + GRAPH_NODE_WIDTH;
    y2 = targetCenter.y;
    const curve = Math.max(24, Math.abs(x2 - x1) / 2);
    c1x = x1 + (right ? curve : -curve);
    c1y = y1;
    c2x = x2 - (right ? curve : -curve);
    c2y = y2;
  }

  return {
    d: `M ${x1} ${y1} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${x2} ${y2}`,
    mid: {
      x: (x1 + 3 * c1x + 3 * c2x + x2) / 8,
      y: (y1 + 3 * c1y + 3 * c2y + y2) / 8
    }
  };
}

function edgePath(edge: { source: string; target: string }): string {
  return edgeGeometry(edge)?.d ?? "";
}

function edgeMid(edge: { source: string; target: string }): { x: number; y: number } {
  return edgeGeometry(edge)?.mid ?? { x: 0, y: 0 };
}

const draftPath = computed(() => {
  if (!linkDraft.value) return "";
  const source = nodeById(linkDraft.value.source);
  if (!source) return "";
  const x1 = source.x + GRAPH_NODE_WIDTH / 2;
  const y1 = source.y + GRAPH_NODE_HEIGHT;
  const x2 = linkDraft.value.x;
  const y2 = linkDraft.value.y;
  const curve = Math.max(24, Math.abs(y2 - y1) / 2);
  return `M ${x1} ${y1} C ${x1} ${y1 + curve}, ${x2} ${y2 - curve}, ${x2} ${y2}`;
});

// 画布高度固定为窗口剩余高度，内容超出时在画布内拖动/滚动
function updateViewportHeight() {
  const element = graphScrollRef.value;
  if (!element) return;
  const top = element.getBoundingClientRect().top;
  const available = window.innerHeight - top - 28;
  viewportHeight.value = Math.max(300, Math.min(available, window.innerHeight - 24));
  void nextTick(fitGraph);
}

// 默认缩放到完整展示整张图，同时保留手动缩放
function fitGraph() {
  const viewport = graphScrollRef.value;
  if (!viewport) return;
  const padding = 20;
  const scaleX = (viewport.clientWidth - padding * 2) / canvas.value.width;
  const scaleY = (viewport.clientHeight - padding * 2) / canvas.value.height;
  zoom.value = Math.min(1, Math.max(0.25, Math.min(scaleX, scaleY)));
}

const ZOOM_PRESETS = [30, 50, 100, 200];

function zoomBy(delta: number) {
  zoom.value = Math.min(2, Math.max(0.25, Math.round((zoom.value + delta) * 100) / 100));
}

function setZoom(command: number | string) {
  if (command === "fit") {
    fitGraph();
    return;
  }
  const percent = Number(command);
  if (!Number.isFinite(percent)) return;
  zoom.value = Math.min(2, Math.max(0.25, percent / 100));
}

function canvasPoint(event: { clientX: number; clientY: number }) {
  const element = svgRef.value;
  if (!element) return { x: 0, y: 0 };
  const rect = element.getBoundingClientRect();
  const ratio = rect.width ? canvas.value.width / rect.width : 1;
  return {
    x: (event.clientX - rect.left) * ratio,
    y: (event.clientY - rect.top) * ratio
  };
}

function startNodeDrag(event: PointerEvent, node: EditorNode) {
  if (!props.canEdit) return;
  const point = canvasPoint(event);
  dragNode.value = {
    id: node.id,
    dx: point.x - node.x,
    dy: point.y - node.y
  };
  (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
}

function startLink(event: PointerEvent, node: EditorNode) {
  if (!props.canEdit) return;
  const point = canvasPoint(event);
  linkDraft.value = { source: node.id, x: point.x, y: point.y };
  (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
}

// 拖拽画布空白处平移整张图
function startPan(event: PointerEvent) {
  if (event.target !== event.currentTarget) return;
  const viewport = graphScrollRef.value;
  if (!viewport) return;
  panState.value = {
    startX: event.clientX,
    startY: event.clientY,
    left: viewport.scrollLeft,
    top: viewport.scrollTop
  };
  (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
}

function onCanvasMove(event: PointerEvent) {
  if (panState.value) {
    const viewport = graphScrollRef.value;
    if (viewport) {
      viewport.scrollLeft = panState.value.left - (event.clientX - panState.value.startX);
      viewport.scrollTop = panState.value.top - (event.clientY - panState.value.startY);
    }
    return;
  }

  const point = canvasPoint(event);
  if (dragNode.value) {
    const node = nodeById(dragNode.value.id);
    if (node) {
      node.x = Math.max(0, Math.min(point.x - dragNode.value.dx, canvas.value.width - GRAPH_NODE_WIDTH));
      node.y = Math.max(0, Math.min(point.y - dragNode.value.dy, canvas.value.height - GRAPH_NODE_HEIGHT));
    }
    return;
  }
  if (linkDraft.value) {
    linkDraft.value.x = point.x;
    linkDraft.value.y = point.y;
  }
}

function onCanvasUp(event: PointerEvent) {
  if (panState.value) {
    panState.value = null;
    return;
  }
  if (linkDraft.value) {
    const point = canvasPoint(event);
    const target = editorNodes.value.find(
      (node) =>
        node.id !== linkDraft.value!.source &&
        point.x >= node.x &&
        point.x <= node.x + GRAPH_NODE_WIDTH &&
        point.y >= node.y &&
        point.y <= node.y + GRAPH_NODE_HEIGHT
    );
    if (target) {
      tryAddEdge(linkDraft.value.source, target.id);
    }
    linkDraft.value = null;
  }
  dragNode.value = null;
}

function wouldCreateCycle(source: string, target: string): boolean {
  const graphMap = new Map<string, string[]>();
  for (const edge of editorEdges.value) {
    const list = graphMap.get(edge.source) ?? [];
    list.push(edge.target);
    graphMap.set(edge.source, list);
  }

  const stack = [target];
  const visited = new Set<string>();
  while (stack.length) {
    const current = stack.pop()!;
    if (current === source) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const next of graphMap.get(current) ?? []) {
      stack.push(next);
    }
  }
  return false;
}

function tryAddEdge(source: string, target: string) {
  const targetNode = nodeById(target);
  if (!targetNode) return;
  if (!targetNode.isComponent) {
    ElMessage.warning("只能关联到组件");
    return;
  }
  if (editorEdges.value.some((edge) => edge.source === source && edge.target === target)) {
    return;
  }
  if (wouldCreateCycle(source, target)) {
    ElMessage.warning("该关联会形成循环依赖");
    return;
  }
  editorEdges.value.push({ source, target, version: null });
}

function removeEdge(edge: { source: string; target: string }) {
  if (!props.canEdit) return;
  editorEdges.value = editorEdges.value.filter(
    (item) => !(item.source === edge.source && item.target === edge.target)
  );
}

function removeNode(node: EditorNode) {
  if (!props.canEdit || node.id === graphRootId.value) return;
  editorNodes.value = editorNodes.value.filter((item) => item.id !== node.id);
  editorEdges.value = editorEdges.value.filter(
    (edge) => edge.source !== node.id && edge.target !== node.id
  );
}

function addComponentNode(app: ComponentAppOption, point: { x: number; y: number }) {
  if (!props.canEdit) return;
  if (graphNodeIds.value.has(app.id)) {
    ElMessage.warning("该组件已在图中");
    return;
  }

  editorNodes.value.push({
    id: app.id,
    name: app.name,
    code: app.code,
    repo: app.repo,
    platform: app.platform,
    isComponent: app.isComponent,
    depth: 0,
    version: null,
    x: Math.max(0, point.x - GRAPH_NODE_WIDTH / 2),
    y: Math.max(0, point.y - GRAPH_NODE_HEIGHT / 2)
  });
}

const paletteDrag = ref<{
  app: ComponentAppOption;
  x: number;
  y: number;
  startX: number;
  startY: number;
  overCanvas: boolean;
} | null>(null);

function isOverCanvas(event: { clientX: number; clientY: number }): boolean {
  const rect = graphScrollRef.value?.getBoundingClientRect();
  if (!rect) return false;
  return (
    event.clientX >= rect.left &&
    event.clientX <= rect.right &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom
  );
}

function onPalettePointerDown(event: PointerEvent, app: ComponentAppOption) {
  if (!props.canEdit || event.button !== 0) return;
  event.preventDefault();
  clearHideTimer();
  draggingPalette.value = true;
  paletteDrag.value = {
    app,
    x: event.clientX,
    y: event.clientY,
    startX: event.clientX,
    startY: event.clientY,
    overCanvas: false
  };
  window.addEventListener("pointermove", onPalettePointerMove);
  window.addEventListener("pointerup", onPalettePointerUp);
  window.addEventListener("pointercancel", onPalettePointerCancel);
}

function onPalettePointerMove(event: PointerEvent) {
  if (!paletteDrag.value) return;
  paletteDrag.value = {
    ...paletteDrag.value,
    x: event.clientX,
    y: event.clientY,
    overCanvas: isOverCanvas(event)
  };
}

function stopPaletteDrag() {
  window.removeEventListener("pointermove", onPalettePointerMove);
  window.removeEventListener("pointerup", onPalettePointerUp);
  window.removeEventListener("pointercancel", onPalettePointerCancel);
  paletteDrag.value = null;
  draggingPalette.value = false;
}

function onPalettePointerUp(event: PointerEvent) {
  const drag = paletteDrag.value;
  const moved =
    drag !== null &&
    Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 4;
  const onPalette = (event.target as Element | null)?.closest?.(".graph-palette");
  const droppedOnCanvas = moved && !onPalette && isOverCanvas(event);
  stopPaletteDrag();
  if (drag && droppedOnCanvas) {
    addComponentNode(drag.app, canvasPoint(event));
  }
  scheduleHidePalette();
}

function onPalettePointerCancel() {
  stopPaletteDrag();
  scheduleHidePalette();
}

function validateEditor(): string | null {
  const unreachable = editorNodes.value.filter(
    (node) => node.id !== graphRootId.value && !reachableIds.value.has(node.id)
  );
  if (unreachable.length) {
    return `请先将组件连接到应用：${unreachable.map((node) => node.name).join("、")}`;
  }
  return null;
}

async function saveGraph() {
  if (!props.appId || !props.canEdit || !dirty.value) return;

  const error = validateEditor();
  if (error) {
    ElMessage.warning(error);
    return;
  }

  graphSaving.value = true;
  try {
    const result = await saveComponentGraph(props.appId, {
      addEdges: addedEdges.value.map((edge) => ({
        source: edge.source,
        target: edge.target
      })),
      removeEdges: removedEdges.value.map((edge) => ({
        source: edge.source,
        target: edge.target
      }))
    });
    applyGraph(result);
    emit("saved", result);
    ElMessage.success("依赖关系已保存");
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "保存依赖关系失败"));
  } finally {
    graphSaving.value = false;
  }
}

</script>

<template>
  <div class="graph-panel">
    <div class="graph-toolbar">
      <div class="graph-legend">
        <span class="legend-item"><i class="legend-dot app" />应用</span>
        <span class="legend-item"><i class="legend-dot component" />组件</span>
        <span class="graph-note">
          {{
            canEdit
              ? "悬停右侧边缘拖入组件；悬停节点从底部圆点拉线；点连线上的 × 删除"
              : "箭头方向：宿主 → 依赖"
          }}
        </span>
      </div>
      <div v-if="canEdit" class="graph-actions">
        <span v-if="dirty" class="dirty-hint">有未保存的修改</span>
        <el-button size="small" :disabled="!dirty || graphSaving" @click="applyGraph(graph)">
          放弃修改
        </el-button>
        <el-button
          size="small"
          type="primary"
          :disabled="!dirty || graphSaving"
          :loading="graphSaving"
          @click="saveGraph"
        >
          保存修改
        </el-button>
      </div>
    </div>

    <div class="graph-editor">
      <div
        ref="graphScrollRef"
        class="graph-scroll"
        :style="{ height: viewportHeight + 'px' }"
      >
        <div class="zoom-controls">
          <button type="button" title="缩小" @click="zoomBy(-0.1)">−</button>
          <el-dropdown trigger="click" @command="setZoom">
            <button type="button" class="zoom-value">
              {{ Math.round(zoom * 100) }}%
              <span class="zoom-caret">▾</span>
            </button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item
                  v-for="preset in ZOOM_PRESETS"
                  :key="preset"
                  :command="preset"
                  :class="{ 'zoom-active': Math.round(zoom * 100) === preset }"
                >
                  {{ preset }}%
                </el-dropdown-item>
                <el-dropdown-item divided command="fit">适应画布</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <button type="button" title="放大" @click="zoomBy(0.1)">+</button>
          <button type="button" class="zoom-fit" @click="fitGraph">适应</button>
        </div>

        <svg
          ref="svgRef"
          :viewBox="'0 0 ' + canvas.width + ' ' + canvas.height"
          :width="canvas.width * zoom"
          :height="canvas.height * zoom"
          class="graph-canvas"
          :class="{ panning: panState }"
          @pointerdown="startPan"
          @pointermove="onCanvasMove"
          @pointerup="onCanvasUp"
          @pointercancel="onCanvasUp"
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

          <g
            v-for="edge in editorEdges"
            :key="edgeKey(edge)"
            class="graph-edge-group"
          >
            <path
              :d="edgePath(edge)"
              class="graph-edge"
              marker-end="url(#component-graph-arrow)"
            />
            <path :d="edgePath(edge)" class="graph-edge-hit" />
            <g
              v-if="canEdit"
              class="edge-delete"
              :transform="'translate(' + edgeMid(edge).x + ', ' + edgeMid(edge).y + ')'"
              @click.stop="removeEdge(edge)"
            >
              <circle r="9" />
              <text y="3.5" text-anchor="middle">×</text>
            </g>
          </g>

          <path
            v-if="draftPath"
            :d="draftPath"
            class="graph-edge draft"
            marker-end="url(#component-graph-arrow)"
          />

          <g
            v-for="node in editorNodes"
            :key="node.id"
            class="graph-node-group"
            :transform="'translate(' + node.x + ', ' + node.y + ')'"
            @pointerdown.stop.prevent="startNodeDrag($event, node)"
          >
            <rect
              :width="GRAPH_NODE_WIDTH"
              :height="GRAPH_NODE_HEIGHT"
              rx="10"
              class="graph-node"
              :class="[
                node.isComponent ? 'component' : 'root',
                !reachableIds.has(node.id) ? 'unlinked' : ''
              ]"
            />
            <text x="20" y="26" class="graph-node-name">{{ node.name }}</text>
            <text x="20" y="46" class="graph-node-code">{{ node.code }}</text>
            <text
              :x="GRAPH_NODE_WIDTH - 20"
              y="26"
              text-anchor="end"
              class="graph-node-type"
            >
              {{ node.isComponent ? "组件" : "应用" }}
            </text>

            <g
              v-if="canEdit && node.id !== graphRootId"
              class="node-delete"
              :transform="
                'translate(' + (GRAPH_NODE_WIDTH - 16) + ', ' + (GRAPH_NODE_HEIGHT - 16) + ')'
              "
              @pointerdown.stop
              @click.stop="removeNode(node)"
            >
              <circle r="8" />
              <text y="3" text-anchor="middle">×</text>
            </g>

            <circle
              v-if="canEdit"
              class="link-handle"
              :cx="GRAPH_NODE_WIDTH / 2"
              :cy="GRAPH_NODE_HEIGHT"
              r="6"
              @pointerdown.stop.prevent="startLink($event, node)"
            />
          </g>
        </svg>

        <div v-if="editorNodes.length <= 1" class="canvas-hint">
          悬停右侧边缘，拖拽组件到画布开始搭建依赖
        </div>
      </div>

      <div
        v-if="canEdit"
        class="palette-trigger"
        @mouseenter="openPalette"
      >
        <div class="palette-tab">组件</div>
      </div>

      <transition name="palette-slide">
        <aside
          v-if="canEdit && paletteVisible"
          class="graph-palette"
          @mouseenter="openPalette"
          @mouseleave="scheduleHidePalette"
        >
          <div class="palette-head">
            <div>
              <div class="palette-title">可添加组件</div>
              <div class="palette-sub">拖到左侧画布</div>
            </div>
            <button class="palette-close" type="button" @click="paletteVisible = false">
              ×
            </button>
          </div>
          <div class="palette-list">
            <div
              v-for="app in availableComponents"
              :key="app.id"
              class="palette-item"
              :class="{ 'palette-item-active': paletteDrag?.app.id === app.id }"
              @pointerdown="onPalettePointerDown($event, app)"
            >
              <b>{{ app.name }}</b>
              <span>{{ app.code }}</span>
            </div>
            <div v-if="!availableComponents.length" class="palette-empty">
              所有组件都已在图中
            </div>
          </div>
        </aside>
      </transition>

      <Teleport to="body">
        <div
          v-if="paletteDrag"
          class="palette-drag-preview"
          :class="{ 'over-canvas': paletteDrag.overCanvas }"
          :style="{ left: paletteDrag.x + 'px', top: paletteDrag.y + 'px' }"
        >
          <b>{{ paletteDrag.app.name }}</b>
          <span>{{ paletteDrag.app.code }}</span>
          <i>组件</i>
        </div>
      </Teleport>
    </div>
  </div>
</template>

<style scoped>
.graph-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.graph-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.graph-legend {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  color: var(--muted);
  font-size: 11.5px;
}

.graph-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.dirty-hint {
  color: #b45309;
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
  background: #1a52b8;
}

.legend-dot.component {
  background: #15803d;
}

.graph-editor {
  position: relative;
}

.graph-scroll {
  position: relative;
  min-height: 300px;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #fbfcfe;
}

.graph-canvas {
  display: block;
  cursor: grab;
}

.graph-canvas.panning {
  cursor: grabbing;
}

.zoom-controls {
  position: sticky;
  top: 10px;
  left: 10px;
  z-index: 5;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin: 10px 0 -38px 10px;
  padding: 3px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: #ffffff;
  box-shadow: var(--shadow);
  font-size: 11.5px;
  color: var(--muted);
}

.zoom-controls button {
  min-width: 24px;
  height: 24px;
  padding: 0 6px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--ink-2);
  font-size: 13px;
  cursor: pointer;
}

.zoom-controls button:hover {
  background: rgba(30, 95, 208, 0.06);
  color: #1a52b8;
}

.zoom-controls .zoom-fit {
  font-size: 11.5px;
}

.zoom-controls .zoom-value {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-width: 48px;
  justify-content: center;
  font-size: 11.5px;
  color: var(--muted);
}

.zoom-caret {
  font-size: 9px;
  color: var(--muted);
}

.zoom-controls :deep(.zoom-active) {
  color: #1a52b8;
  font-weight: 600;
}

.canvas-hint {
  position: absolute;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  padding: 6px 12px;
  border: 1px dashed var(--line);
  border-radius: 999px;
  background: #ffffff;
  color: var(--muted);
  font-size: 11.5px;
  pointer-events: none;
  white-space: nowrap;
}

.graph-edge {
  fill: none;
  stroke: #cbd5e1;
  stroke-width: 1.5;
  stroke-linejoin: round;
  stroke-linecap: round;
  transition: stroke 0.15s;
}

.graph-edge-group:hover .graph-edge {
  stroke: #60a5fa;
}

.graph-edge.draft {
  stroke: #1e5fd0;
  stroke-dasharray: 5 4;
}

.graph-edge-hit {
  fill: none;
  stroke: transparent;
  stroke-width: 14;
}

.edge-delete {
  opacity: 0;
  pointer-events: none;
  cursor: pointer;
}

.graph-edge-group:hover .edge-delete {
  opacity: 1;
  pointer-events: all;
}

.edge-delete circle {
  fill: #fee2e2;
  stroke: #fecaca;
}

.edge-delete text {
  fill: #b91c1c;
  font-size: 12px;
  font-weight: 600;
}

.graph-node-group {
  cursor: grab;
}

.graph-node-group:active {
  cursor: grabbing;
}

.graph-node {
  fill: #ffffff;
  stroke: var(--line);
  stroke-width: 1;
}

.graph-node.root {
  fill: rgba(30, 95, 208, 0.1);
  stroke: #bfd3ff;
}

.graph-node.component {
  fill: rgba(31, 157, 107, 0.08);
  stroke: #bbf7d0;
}

.graph-node.unlinked {
  stroke: #f59e0b;
  stroke-dasharray: 5 4;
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

.node-delete {
  opacity: 0;
  pointer-events: none;
  cursor: pointer;
}

.graph-node-group:hover .node-delete {
  opacity: 1;
  pointer-events: all;
}

.node-delete circle {
  fill: #fff1f2;
  stroke: #fecdd3;
}

.node-delete text {
  fill: #be123c;
  font-size: 12px;
  font-weight: 600;
}

.link-handle {
  fill: #1e5fd0;
  stroke: #ffffff;
  stroke-width: 2;
  opacity: 0;
  cursor: crosshair;
  transition: opacity 0.15s;
}

.graph-node-group:hover .link-handle {
  opacity: 1;
}

.palette-trigger {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 18px;
  z-index: 4;
}

.palette-tab {
  position: absolute;
  top: 50%;
  right: 0;
  transform: translateY(-50%);
  padding: 10px 3px;
  border: 1px solid var(--line);
  border-right: none;
  border-radius: 8px 0 0 8px;
  background: var(--panel-solid);
  color: var(--muted);
  font-size: 10.5px;
  letter-spacing: 2px;
  writing-mode: vertical-rl;
  box-shadow: -2px 0 6px rgba(15, 23, 42, 0.04);
  transition: 0.15s;
}

.palette-trigger:hover .palette-tab {
  border-color: rgba(30, 95, 208, 0.3);
  background: rgba(30, 95, 208, 0.06);
  color: #1a52b8;
}

.graph-palette {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 6;
  display: flex;
  flex-direction: column;
  width: 230px;
  max-height: 100%;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #f7f9fc;
  box-shadow: -8px 0 24px rgba(15, 23, 42, 0.12);
}

.palette-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.palette-title {
  font-size: 12.5px;
  font-weight: 600;
}

.palette-sub {
  margin-top: 2px;
  color: var(--muted);
  font-size: 11px;
}

.palette-close {
  border: none;
  background: transparent;
  color: var(--muted);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  padding: 0 2px;
}

.palette-close:hover {
  color: var(--ink-2);
}

.palette-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 10px;
  overflow: auto;
}

.palette-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--panel-solid);
  cursor: grab;
  user-select: none;
  touch-action: none;
}

.palette-item:hover {
  border-color: rgba(30, 95, 208, 0.3);
}

.palette-item:active {
  cursor: grabbing;
}

.palette-item-active {
  border-color: rgba(30, 95, 208, 0.3);
  background: rgba(30, 95, 208, 0.06);
}

.palette-drag-preview {
  position: fixed;
  z-index: 3000;
  box-sizing: border-box;
  width: 200px;
  height: 64px;
  padding: 13px 20px 0;
  border: 1px solid #bbf7d0;
  border-radius: 10px;
  background: rgba(31, 157, 107, 0.08);
  box-shadow: 0 10px 24px rgba(15, 23, 42, 0.14);
  opacity: 0.9;
  pointer-events: none;
  transform: translate(-50%, -50%);
}

.palette-drag-preview.over-canvas {
  border-color: #86efac;
  box-shadow: 0 14px 30px rgba(22, 163, 74, 0.24);
  opacity: 1;
}

.palette-drag-preview b {
  display: block;
  overflow: hidden;
  color: var(--ink-2);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.25;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.palette-drag-preview span {
  display: block;
  overflow: hidden;
  margin-top: 4px;
  color: var(--muted);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10.5px;
  line-height: 1.25;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.palette-drag-preview i {
  position: absolute;
  top: 14px;
  right: 20px;
  color: var(--muted);
  font-size: 10px;
  font-style: normal;
}

.palette-item b {
  font-size: 12.5px;
  font-weight: 600;
}

.palette-item span {
  overflow: hidden;
  color: var(--muted);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.palette-empty {
  padding: 12px 4px;
  color: var(--muted);
  font-size: 11.5px;
  text-align: center;
}

.palette-slide-enter-active,
.palette-slide-leave-active {
  transition: transform 0.18s ease, opacity 0.18s ease;
}

.palette-slide-enter-from,
.palette-slide-leave-to {
  transform: translateX(12px);
  opacity: 0;
}
</style>
