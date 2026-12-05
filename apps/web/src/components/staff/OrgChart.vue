<script setup lang="ts">
import { computed } from "vue";
import OrgChartNode from "./OrgChartNode.vue";
import type { OrgNode } from "./org-chart.types";
import type { User } from "@/types";

const props = defineProps<{
  users: User[];
}>();

const emit = defineEmits<{
  edit: [user: User];
}>();

const roots = computed<OrgNode[]>(() => {
  const knownIds = new Set(props.users.map((user) => user.id));
  const children = new Map<string, User[]>();
  const topLevel: User[] = [];

  for (const user of props.users) {
    if (user.reportsToId && knownIds.has(user.reportsToId)) {
      const list = children.get(user.reportsToId) ?? [];
      list.push(user);
      children.set(user.reportsToId, list);
    } else {
      topLevel.push(user);
    }
  }

  const seen = new Set<string>();
  const build = (user: User): OrgNode => {
    seen.add(user.id);
    const childUsers = children.get(user.id) ?? [];
    return {
      user,
      children: childUsers
        .filter((child) => !seen.has(child.id))
        .map((child) => build(child))
    };
  };

  const tree = topLevel.map((user) => build(user));
  // 兜底：数据成环时把未遍历到的人放到顶层，避免页面丢人
  props.users.forEach((user) => {
    if (!seen.has(user.id)) tree.push(build(user));
  });

  return tree;
});
</script>

<template>
  <div class="org-chart">
    <div class="org-chart-hint">点击成员卡片可编辑；纵向为汇报关系，同层按直属上级展开。</div>
    <div class="org-canvas">
      <ul v-if="roots.length" class="org-roots">
        <OrgChartNode
          v-for="node in roots"
          :key="node.user.id"
          :node="node"
          @edit="emit('edit', $event)"
        />
      </ul>
      <p v-else class="org-empty">暂无人员</p>
    </div>
  </div>
</template>

<style scoped>
.org-chart {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
}

.org-chart-hint {
  color: var(--muted);
  font-size: 11px;
}

.org-canvas {
  overflow: auto;
  padding: 14px 18px 30px;
  border-radius: 10px;
  background: #fbfcfe;
}

.org-roots {
  display: flex;
  align-items: flex-start;
  justify-content: center;
  gap: 28px;
  width: max-content;
  min-width: 100%;
  margin: 0;
  padding: 0;
  list-style: none;
}

.org-empty {
  margin: 30px 0;
  color: var(--muted);
  font-size: 12px;
  text-align: center;
}
</style>
