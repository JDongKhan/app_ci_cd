<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { getOwnerOptions, updateRequirementDelegates } from "@/api/requirements";
import { getErrorMessage } from "@/api/http";
import { useAuthStore } from "@/stores/auth";
import type { Requirement, RequirementOwnerOptions } from "@/types";

const props = defineProps<{
  modelValue: boolean;
  requirement: Requirement;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  saved: [requirement: Requirement];
}>();

const auth = useAuthStore();

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value)
});

const loading = ref(false);
const submitting = ref(false);
const options = ref<RequirementOwnerOptions>({ dev: [], qa: [], pm: [] });
const devUserIds = ref<string[]>([]);
const qaUserIds = ref<string[]>([]);

const canManageDev = computed(
  () => auth.isAdmin || auth.user?.id === props.requirement.devOwner.id
);
const canManageQa = computed(() => {
  const userId = auth.user?.id;
  return (
    auth.isAdmin ||
    userId === props.requirement.qaOwner.id ||
    props.requirement.qaMembers.some((member) => member.id === userId)
  );
});

const devOptions = computed(() =>
  options.value.dev.filter((person) => person.id !== props.requirement.devOwner.id)
);
const qaOptions = computed(() =>
  options.value.qa.filter((person) => person.id !== props.requirement.qaOwner.id)
);

watch(
  () => props.modelValue,
  async (value) => {
    if (!value) return;

    devUserIds.value = props.requirement.delegates
      .filter((delegate) => delegate.scope === "dev")
      .map((delegate) => delegate.user.id);
    qaUserIds.value = props.requirement.delegates
      .filter((delegate) => delegate.scope === "qa")
      .map((delegate) => delegate.user.id);

    loading.value = true;
    try {
      options.value = await getOwnerOptions();
    } catch (error) {
      ElMessage.error(getErrorMessage(error, "加载人员列表失败"));
    } finally {
      loading.value = false;
    }
  }
);

async function submit() {
  submitting.value = true;
  try {
    const payload: { devUserIds?: string[]; qaUserIds?: string[] } = {};
    if (canManageDev.value) payload.devUserIds = devUserIds.value;
    if (canManageQa.value) payload.qaUserIds = qaUserIds.value;

    const result = await updateRequirementDelegates(props.requirement.id, payload);
    ElMessage.success("代理设置已更新");
    visible.value = false;
    emit("saved", result);
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "保存代理设置失败"));
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <el-dialog v-model="visible" title="设置代理" width="560px" destroy-on-close>
    <p class="dialog-hint">
      代理后，被代理人可以在这个需求下处理对应角色的任务与状态推进；同角色启用成员才能被代理。
    </p>

    <el-form v-loading="loading" label-position="top">
      <el-form-item label="开发代理">
        <el-select
          v-model="devUserIds"
          class="full-width"
          multiple
          filterable
          clearable
          :disabled="!canManageDev"
          placeholder="选择可以代理开发的成员"
        >
          <el-option
            v-for="person in devOptions"
            :key="person.id"
            :label="`${person.name}${person.team ? ` · ${person.team}` : ''}`"
            :value="person.id"
          />
        </el-select>
        <span class="field-hint">
          {{ canManageDev ? "只有你能看到并修改这一项。" : "只有开发负责人可以设置开发代理。" }}
        </span>
      </el-form-item>

      <el-form-item label="测试代理">
        <el-select
          v-model="qaUserIds"
          class="full-width"
          multiple
          filterable
          clearable
          :disabled="!canManageQa"
          placeholder="选择可以代理测试的成员"
        >
          <el-option
            v-for="person in qaOptions"
            :key="person.id"
            :label="`${person.name}${person.team ? ` · ${person.team}` : ''}`"
            :value="person.id"
          />
        </el-select>
        <span class="field-hint">
          {{ canManageQa ? "测试负责人和测试人员都可以设置测试代理。" : "只有测试负责人或测试人员可以设置测试代理。" }}
        </span>
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="submitting" @click="submit">保存</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.dialog-hint {
  margin: 0 0 14px;
  padding: 8px 10px;
  border-radius: 8px;
  background: #f7f9fc;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}

.full-width {
  width: 100%;
}

.field-hint {
  margin-top: 4px;
  color: var(--muted);
  font-size: 11px;
}
</style>
