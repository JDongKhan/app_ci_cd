<script setup lang="ts">
import { computed } from "vue";
import { LEVEL_META, ROLE_META } from "@/config/permissions";
import type { OrgNode } from "./org-chart.types";
import type { Role } from "@/types";

const props = defineProps<{
  node: OrgNode;
}>();

const emit = defineEmits<{
  edit: [user: OrgNode["user"]];
}>();

const roleLabel = computed(
  () => ROLE_META[props.node.user.role as Role]?.label ?? props.node.user.role
);
const levelLabel = computed(() => {
  const { role, level } = props.node.user;
  if (role === "admin" || !level) return "管理员";
  return LEVEL_META[level] ?? level;
});
</script>

<template>
  <li class="org-node">
    <button
      type="button"
      class="org-card"
      :class="{ inactive: !node.user.active }"
      @click="emit('edit', node.user)"
    >
      <span class="org-avatar" :class="`role-${node.user.role}`">
        {{ node.user.name.slice(0, 1) }}
      </span>
      <span class="org-info">
        <b>{{ node.user.name }}</b>
        <small>{{ roleLabel }} · {{ levelLabel }}</small>
        <small class="org-team">{{ node.user.team || "未分配团队" }}</small>
      </span>
      <span v-if="!node.user.active" class="org-off">停用</span>
    </button>

    <ul v-if="node.children.length" class="org-children">
      <OrgChartNode
        v-for="child in node.children"
        :key="child.user.id"
        :node="child"
        @edit="emit('edit', $event)"
      />
    </ul>
  </li>
</template>

<style scoped>
.org-node {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 0 10px;
  list-style: none;
}

.org-card {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 188px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--panel-solid);
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.05);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, box-shadow 0.15s ease, transform 0.15s ease;
}

.org-card:hover {
  border-color: rgba(30, 95, 208, 0.3);
  box-shadow: 0 8px 20px rgba(37, 99, 235, 0.12);
  transform: translateY(-1px);
}

.org-card.inactive {
  opacity: 0.6;
}

.org-avatar {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  flex: 0 0 32px;
  border-radius: 50%;
  background: #eef2f7;
  color: var(--ink);
  font-size: 13px;
  font-weight: 600;
}

.org-avatar.role-dev {
  background: #e0edff;
  color: #1a52b8;
}

.org-avatar.role-qa {
  background: #dcfce7;
  color: #15803d;
}

.org-avatar.role-pm {
  background: rgba(183, 121, 31, 0.12);
  color: #b45309;
}

.org-avatar.role-admin {
  background: rgba(30, 95, 208, 0.1);
  color: #1a52b8;
}

.org-info {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.org-info b {
  overflow: hidden;
  color: var(--ink);
  font-size: 12.5px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.org-info small {
  overflow: hidden;
  color: var(--muted);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.org-team {
  color: #8a97a8 !important;
}

.org-off {
  margin-left: auto;
  color: #b91c1c;
  font-size: 10px;
}

.org-children {
  position: relative;
  display: flex;
  justify-content: center;
  margin: 0;
  padding: 26px 0 0;
  list-style: none;
}

/* 父节点到子节点组的竖线 */
.org-children::before {
  content: "";
  position: absolute;
  top: 0;
  left: 50%;
  width: 2px;
  height: 26px;
  background: #dbe3ee;
}

.org-children > .org-node {
  padding-top: 26px;
}

/* 子节点上方的横线 */
.org-children > .org-node::before {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 2px;
  background: #dbe3ee;
}

.org-children > .org-node:first-child::before {
  left: 50%;
  width: 50%;
}

.org-children > .org-node:last-child::before {
  width: 50%;
}

.org-children > .org-node:only-child::before {
  display: none;
}

/* 横线到子节点的竖线 */
.org-children > .org-node::after {
  content: "";
  position: absolute;
  top: 0;
  left: 50%;
  width: 2px;
  height: 26px;
  background: #dbe3ee;
}
</style>
