<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import {
  EDITABLE_ROLES,
  LEVEL_META,
  PERMISSION_GROUPS,
  ROLE_LEVELS,
  ROLE_META,
  roleLevelKey
} from "@/config/permissions";
import type { PermissionItem } from "@/config/permissions";
import type { EditableRole, Level } from "@/types";

type Matrix = Record<string, Record<string, boolean>>;

interface RoleNode {
  key: string;
  role: EditableRole;
  level: Level;
  label: string;
  x: number;
  count: number;
}

interface PermNode {
  key: string;
  permission: PermissionItem;
  groupKey: string;
  x: number;
  y: number;
}

interface GroupColumn {
  key: string;
  label: string;
  x: number;
  headerY: number;
  items: PermNode[];
}

interface Edge {
  id: string;
  roleKey: string;
  permissionKey: string;
  path: string;
  midX: number;
  midY: number;
  role: EditableRole;
  dim: boolean;
}

const props = defineProps<{
  matrix: Matrix;
  search: string;
}>();

const emit = defineEmits<{
  grant: [columnKey: string, permissionKey: string];
  revoke: [columnKey: string, permissionKey: string];
}>();

const ROLE_Y = 14;
const ROLE_W = 108;
const ROLE_H = 44;
const ROLE_GAP_X = 8;
const ROLE_GAP_Y = 16;
const ROLE_PER_ROW = 5;
const ROLE_X0 = 16;

const GROUP_W = 156;
const GROUP_GAP = 8;
const GROUP_X0 = 16;
const GROUP_HEADER_Y = 214;
const PERM_H = 22;
const PERM_GAP = 24;
const PERM_TOP_OFFSET = 20;

const HOVER_NONE = "";
const hoveredEdgeId = ref(HOVER_NONE);
const selectedRoleKey = ref(HOVER_NONE);
const hoveredRoleKey = ref(HOVER_NONE);
const selectedPermissionKey = ref(HOVER_NONE);
const hoveredPermissionKey = ref(HOVER_NONE);
let edgeHoverTimer: ReturnType<typeof setTimeout> | null = null;

const drag = ref<{
  permission: PermissionItem;
  x: number;
  y: number;
  overRoleKey: string;
} | null>(null);

const columns = computed(() =>
  EDITABLE_ROLES.flatMap((role) =>
    ROLE_LEVELS[role].map((level) => ({
      key: roleLevelKey(role, level),
      role,
      level,
      label: `${ROLE_META[role].label} ${LEVEL_META[level]}`
    }))
  )
);

const keyword = computed(() => props.search.trim().toLowerCase());

function matches(permission: PermissionItem): boolean {
  if (!keyword.value) return true;
  return (
    permission.label.toLowerCase().includes(keyword.value) ||
    permission.key.toLowerCase().includes(keyword.value)
  );
}

function granted(roleKey: string, permissionKey: string): boolean {
  return Boolean(props.matrix[roleKey]?.[permissionKey]);
}

function roleCount(roleKey: string): number {
  return PERMISSION_GROUPS.flatMap((group) => group.permissions).filter(
    (permission) => !permission.adminOnly && granted(roleKey, permission.key)
  ).length;
}

const groupContentWidth = computed(
  () =>
    PERMISSION_GROUPS.length * GROUP_W +
    (PERMISSION_GROUPS.length - 1) * GROUP_GAP
);

const roleContentWidth = computed(() => {
  const count = Math.min(columns.value.length, ROLE_PER_ROW);
  return count * ROLE_W + Math.max(0, count - 1) * ROLE_GAP_X;
});

const canvasWidth = computed(() =>
  Math.max(groupContentWidth.value, roleContentWidth.value, 780) + 24
);

const groupStartX = computed(() =>
  Math.max(GROUP_X0, (canvasWidth.value - groupContentWidth.value) / 2)
);

const roleNodes = computed<RoleNode[]>(() =>
  columns.value.map((column, index) => {
    const row = Math.floor(index / ROLE_PER_ROW);
    const columnIndex = index % ROLE_PER_ROW;
    const rowCount = Math.min(
      ROLE_PER_ROW,
      columns.value.length - row * ROLE_PER_ROW
    );
    const rowWidth =
      rowCount * ROLE_W + Math.max(0, rowCount - 1) * ROLE_GAP_X;
    const rowStart = Math.max(ROLE_X0, (canvasWidth.value - rowWidth) / 2);

    return {
      ...column,
      x: rowStart + columnIndex * (ROLE_W + ROLE_GAP_X),
      y: ROLE_Y + row * (ROLE_H + ROLE_GAP_Y),
      count: roleCount(column.key)
    };
  })
);

const groupColumns = computed<GroupColumn[]>(() =>
  PERMISSION_GROUPS.map((group, groupIndex) => {
    const x = groupStartX.value + groupIndex * (GROUP_W + GROUP_GAP);
    return {
      key: group.key,
      label: group.label,
      x,
      headerY: GROUP_HEADER_Y,
      items: group.permissions.map((permission, index) => ({
        key: permission.key,
        permission,
        groupKey: group.key,
        x,
        y: GROUP_HEADER_Y + PERM_TOP_OFFSET + index * PERM_GAP
      }))
    };
  })
);

const permNodes = computed(() => groupColumns.value.flatMap((group) => group.items));

const canvasHeight = computed(() => {
  const maxItems = Math.max(
    1,
    ...groupColumns.value.map((group) => group.items.length)
  );
  return Math.max(
    380,
    GROUP_HEADER_Y + PERM_TOP_OFFSET + maxItems * PERM_GAP + 24
  );
});

const edges = computed<Edge[]>(() => {
  const result: Edge[] = [];
  const focusRole = selectedRoleKey.value || hoveredRoleKey.value;
  const focusPermission = selectedPermissionKey.value || hoveredPermissionKey.value;

  // 默认不画线，聚焦角色或权限项时才显示关系
  if (!focusRole && !focusPermission) return result;

  for (const role of roleNodes.value) {
    if (focusRole && role.key !== focusRole) continue;

    for (const node of permNodes.value) {
      if (node.permission.adminOnly) continue;
      if (!focusRole && focusPermission && node.permission.key !== focusPermission) {
        continue;
      }
      if (!granted(role.key, node.permission.key)) continue;

      const sx = role.x + ROLE_W / 2;
      const sy = role.y + ROLE_H;
      const laneY = GROUP_HEADER_Y - 26;
      const gutterX = node.x - GROUP_GAP / 2;
      const ex = node.x;
      const ey = node.y + PERM_H / 2;
      const dim = keyword.value !== "" && !matches(node.permission);

      result.push({
        id: `${role.key}-${node.permission.key}`,
        roleKey: role.key,
        permissionKey: node.permission.key,
        role: role.role,
        dim,
        midX: (sx + gutterX) / 2,
        midY: laneY,
        // 先下到角色下方的横向通道，再沿权限列之间的空隙下到目标卡片，避免线被卡片挡住
        path: `M ${sx} ${sy} V ${laneY} H ${gutterX} V ${ey} H ${ex}`
      });
    }
  }

  return result;
});

function enterEdge(id: string) {
  if (edgeHoverTimer) {
    clearTimeout(edgeHoverTimer);
    edgeHoverTimer = null;
  }
  hoveredEdgeId.value = id;
}

function leaveEdge() {
  if (edgeHoverTimer) clearTimeout(edgeHoverTimer);
  edgeHoverTimer = setTimeout(() => {
    hoveredEdgeId.value = HOVER_NONE;
    edgeHoverTimer = null;
  }, 160);
}

function revoke(edge: Edge) {
  emit("revoke", edge.roleKey, edge.permissionKey);
}

function toggleRole(roleKey: string) {
  selectedRoleKey.value = selectedRoleKey.value === roleKey ? HOVER_NONE : roleKey;
  selectedPermissionKey.value = HOVER_NONE;
}

function togglePermission(permission: PermissionItem) {
  if (permission.adminOnly) return;
  selectedPermissionKey.value =
    selectedPermissionKey.value === permission.key ? HOVER_NONE : permission.key;
  selectedRoleKey.value = HOVER_NONE;
}

function onPermissionPointerDown(event: PointerEvent, permission: PermissionItem) {
  if (permission.adminOnly || event.button !== 0) return;
  event.preventDefault();
  hoveredPermissionKey.value = permission.key;
  drag.value = {
    permission,
    x: event.clientX,
    y: event.clientY,
    overRoleKey: HOVER_NONE
  };
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onPointerCancel);
}

function roleKeyAtPoint(x: number, y: number): string {
  const element = document
    .elementFromPoint(x, y)
    ?.closest("[data-role-key]") as HTMLElement | null;
  return element?.dataset.roleKey ?? HOVER_NONE;
}

function onPointerMove(event: PointerEvent) {
  if (!drag.value) return;
  drag.value = {
    ...drag.value,
    x: event.clientX,
    y: event.clientY,
    overRoleKey: roleKeyAtPoint(event.clientX, event.clientY)
  };
}

function stopDrag() {
  window.removeEventListener("pointermove", onPointerMove);
  window.removeEventListener("pointerup", onPointerUp);
  window.removeEventListener("pointercancel", onPointerCancel);
  drag.value = null;
}

function onPointerUp(event: PointerEvent) {
  const current = drag.value;
  if (!current) return;

  const roleKey = roleKeyAtPoint(event.clientX, event.clientY);
  stopDrag();
  hoveredPermissionKey.value = HOVER_NONE;

  if (!roleKey) return;
  if (granted(roleKey, current.permission.key)) return;
  emit("grant", roleKey, current.permission.key);
}

function onPointerCancel() {
  stopDrag();
  hoveredPermissionKey.value = HOVER_NONE;
}

onBeforeUnmount(() => {
  stopDrag();
  if (edgeHoverTimer) clearTimeout(edgeHoverTimer);
});
</script>

<template>
  <div class="perm-graph">
    <div class="perm-graph-hint">
      上下布局：上方角色、下方按分组列出具体权限。默认不显示连线，悬停或点击角色 / 权限项才展示关系；
      拖动权限项到上方角色可授权，点击连线取消授权。带「管理员」标记的权限固定全量、不可编辑。
    </div>

    <div class="perm-graph-scroll">
      <div
        class="perm-graph-canvas"
        :style="{ width: `${canvasWidth}px`, height: `${canvasHeight}px` }"
      >
        <svg class="perm-edges" :width="canvasWidth" :height="canvasHeight">
          <g v-for="edge in edges" :key="edge.id">
            <path
              :d="edge.path"
              class="perm-edge"
              :class="[`role-${edge.role}`, { dim: edge.dim }]"
            />
            <path
              :d="edge.path"
              class="perm-edge-hit"
              @pointerenter="enterEdge(edge.id)"
              @pointerleave="leaveEdge()"
              @click="revoke(edge)"
            >
              <title>点击取消该权限</title>
            </path>
            <g
              v-if="hoveredEdgeId === edge.id"
              class="edge-remove"
              :transform="`translate(${edge.midX} ${edge.midY})`"
              @pointerenter="enterEdge(edge.id)"
              @pointerleave="leaveEdge()"
              @click="revoke(edge)"
            >
              <circle r="8" />
              <path d="M -3 -3 L 3 3 M 3 -3 L -3 3" />
            </g>
          </g>
        </svg>

        <button
          v-for="role in roleNodes"
          :key="role.key"
          type="button"
          class="role-node"
          :class="[
            `role-${role.role}`,
            {
              selected: selectedRoleKey === role.key,
              target: drag?.overRoleKey === role.key
            }
          ]"
          :style="{ left: `${role.x}px`, top: `${role.y}px` }"
          :data-role-key="role.key"
          @click="toggleRole(role.key)"
          @pointerenter="hoveredRoleKey = role.key"
          @pointerleave="hoveredRoleKey = HOVER_NONE"
        >
          <span class="role-node-main">
            <b>{{ role.label }}</b>
            <small>{{ role.count }} 项权限</small>
          </span>
          <span class="role-node-dot" />
        </button>

        <div
          v-for="group in groupColumns"
          :key="group.key"
          class="perm-group"
          :style="{ left: `${group.x}px`, top: `${group.headerY}px` }"
        >
          {{ group.label }}
        </div>

        <button
          v-for="node in permNodes"
          :key="node.key"
          type="button"
          class="perm-node"
          :class="{
            dim: keyword !== '' && !matches(node.permission),
            selected: selectedPermissionKey === node.permission.key,
            locked: node.permission.adminOnly
          }"
          :style="{ left: `${node.x}px`, top: `${node.y}px`, width: `${GROUP_W}px` }"
          @pointerdown="onPermissionPointerDown($event, node.permission)"
          @pointerenter="hoveredPermissionKey = node.permission.key"
          @pointerleave="hoveredPermissionKey = HOVER_NONE"
          @click="togglePermission(node.permission)"
        >
          <span class="perm-node-label">{{ node.permission.label }}</span>
          <span v-if="node.permission.adminOnly" class="perm-node-lock">管理员</span>
          <span v-else class="perm-node-kind">
            {{ node.permission.menu ? "菜单" : "操作" }}
          </span>
        </button>

        <Teleport to="body">
          <div
            v-if="drag"
            class="perm-drag-preview"
            :class="{ 'over-role': Boolean(drag.overRoleKey) }"
            :style="{ left: `${drag.x}px`, top: `${drag.y}px` }"
          >
            <b>{{ drag.permission.label }}</b>
            <span>{{ drag.permission.key }}</span>
          </div>
        </Teleport>
      </div>
    </div>
  </div>
</template>

<style scoped>
.perm-graph {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
}

.perm-graph-hint {
  color: var(--muted);
  font-size: 11px;
}

.perm-graph-scroll {
  overflow-x: auto;
  overflow-y: hidden;
  border-radius: 10px;
  background: #fbfcfe;
}

.perm-graph-canvas {
  position: relative;
}

.perm-edges {
  position: absolute;
  inset: 0;
  overflow: visible;
}

.perm-edge {
  fill: none;
  stroke-width: 1.6;
  stroke-linejoin: round;
  opacity: 0.38;
}

.perm-edge.role-dev {
  stroke: #1e5fd0;
}

.perm-edge.role-qa {
  stroke: #1f9d6b;
}

.perm-edge.role-pm {
  stroke: #b7791f;
}

.perm-edge.dim {
  opacity: 0.06;
}

.perm-edge-hit {
  fill: none;
  stroke: transparent;
  stroke-width: 12;
  cursor: pointer;
}

.edge-remove {
  fill: #d94f4f;
  stroke: #ffffff;
  stroke-width: 1.5;
  cursor: pointer;
}

.edge-remove path {
  fill: none;
  stroke: #ffffff;
  stroke-width: 1.6;
  stroke-linecap: round;
}

.role-node {
  position: absolute;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  width: 108px;
  height: 44px;
  padding: 5px 8px;
  border: 1px solid var(--line);
  border-bottom-width: 3px;
  border-radius: 8px;
  background: var(--panel-solid);
  box-shadow: 0 3px 10px rgba(15, 23, 42, 0.05);
  text-align: left;
  cursor: pointer;
  transition: box-shadow 0.15s ease, transform 0.15s ease;
}

.role-node.role-dev {
  border-bottom-color: #1e5fd0;
}

.role-node.role-qa {
  border-bottom-color: #1f9d6b;
}

.role-node.role-pm {
  border-bottom-color: #b7791f;
}

.role-node:hover,
.role-node.selected {
  border-color: #1e5fd0;
  box-shadow: 0 8px 20px rgba(37, 99, 235, 0.18);
}

.role-node.target {
  border-color: #1f9d6b;
  background: rgba(31, 157, 107, 0.08);
  transform: scale(1.02);
}

.role-node-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.role-node-main b {
  overflow: hidden;
  color: var(--ink);
  font-size: 10px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.role-node-main small {
  color: var(--muted);
  font-size: 8.5px;
}

.role-node-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #cbd5e1;
}

.role-node.role-dev .role-node-dot {
  background: #1e5fd0;
}

.role-node.role-qa .role-node-dot {
  background: #1f9d6b;
}

.role-node.role-pm .role-node-dot {
  background: #b7791f;
}

.perm-group {
  position: absolute;
  width: 156px;
  padding-bottom: 2px;
  border-bottom: 1px solid var(--line);
  color: var(--muted);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.03em;
}

.perm-node {
  position: absolute;
  display: flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 6px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--panel-solid);
  cursor: grab;
  user-select: none;
  touch-action: none;
}

.perm-node:hover,
.perm-node.selected {
  border-color: rgba(30, 95, 208, 0.3);
  background: rgba(30, 95, 208, 0.06);
}

.perm-node:active {
  cursor: grabbing;
}

.perm-node.dim {
  opacity: 0.25;
}

.perm-node.locked {
  background: #f7f9fc;
  cursor: not-allowed;
}

.perm-node-label {
  overflow: hidden;
  color: var(--ink);
  font-size: 9.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.perm-node-kind,
.perm-node-lock {
  flex: 0 0 auto;
  margin-left: auto;
  padding: 0 4px;
  border-radius: 999px;
  background: #eef2f7;
  color: #8a95a9;
  font-size: 8px;
}

.perm-node-lock {
  background: rgba(30, 95, 208, 0.1);
  color: #1a52b8;
}

.perm-drag-preview {
  position: fixed;
  z-index: 3000;
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 210px;
  padding: 8px 12px;
  border: 1px solid rgba(30, 95, 208, 0.3);
  border-radius: 8px;
  background: var(--panel-solid);
  box-shadow: 0 12px 28px rgba(15, 23, 42, 0.18);
  opacity: 0.95;
  pointer-events: none;
  transform: translate(-50%, -50%);
}

.perm-drag-preview.over-role {
  border-color: #1f9d6b;
  background: rgba(31, 157, 107, 0.08);
  box-shadow: 0 12px 28px rgba(22, 163, 74, 0.24);
}

.perm-drag-preview b {
  color: var(--ink);
  font-size: 12px;
  font-weight: 600;
}

.perm-drag-preview span {
  color: var(--muted);
  font-size: 10px;
}
</style>
