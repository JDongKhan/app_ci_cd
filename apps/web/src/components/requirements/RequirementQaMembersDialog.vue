<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { getOwnerOptions, updateRequirementQaMembers } from "@/api/requirements";
import { getErrorMessage } from "@/api/http";
import type { Requirement, RequirementOwnerOptions } from "@/types";

const props = defineProps<{
  modelValue: boolean;
  requirement: Requirement;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  saved: [requirement: Requirement];
}>();

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value)
});

const loading = ref(false);
const submitting = ref(false);
const options = ref<RequirementOwnerOptions>({ dev: [], qa: [], pm: [] });
const memberIds = ref<string[]>([]);

const qaOptions = computed(() =>
  options.value.qa.filter((person) => person.id !== props.requirement.qaOwner.id)
);

watch(
  () => props.modelValue,
  async (value) => {
    if (!value) return;

    memberIds.value = props.requirement.qaMembers
      .filter((member) => member.id !== props.requirement.qaOwner.id)
      .map((member) => member.id);

    loading.value = true;
    try {
      options.value = await getOwnerOptions();
    } catch (error) {
      ElMessage.error(getErrorMessage(error, "加载测试人员失败"));
    } finally {
      loading.value = false;
    }
  }
);

async function submit() {
  submitting.value = true;
  try {
    const result = await updateRequirementQaMembers(props.requirement.id, memberIds.value);
    ElMessage.success("测试人员已更新");
    visible.value = false;
    emit("saved", result);
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "保存测试人员失败"));
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <el-dialog v-model="visible" title="分配测试人员" width="520px" destroy-on-close>
    <p class="dialog-hint">
      测试负责人自动包含在内，可以再加入其他参与本需求的测试人员。
    </p>

    <el-form v-loading="loading" label-position="top">
      <el-form-item label="测试人员">
        <el-select
          v-model="memberIds"
          class="full-width"
          multiple
          filterable
          clearable
          collapse-tags
          collapse-tags-tooltip
          placeholder="选择参与本需求的测试人员"
        >
          <el-option
            v-for="person in qaOptions"
            :key="person.id"
            :label="`${person.name}${person.team ? ` · ${person.team}` : ''}`"
            :value="person.id"
          />
        </el-select>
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
</style>
