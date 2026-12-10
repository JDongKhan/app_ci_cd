<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { updateRequirementSchedule } from "@/api/requirements";
import { getErrorMessage } from "@/api/http";
import type { Requirement } from "@/types";

const props = defineProps<{
  modelValue: boolean;
  requirement: Requirement;
  scope: "dev" | "qa";
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  saved: [requirement: Requirement];
}>();

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value)
});

const scopeLabel = computed(() => (props.scope === "dev" ? "研发" : "测试"));
const startAt = ref("");
const endAt = ref("");
const hours = ref<number | null>(null);
const submitting = ref(false);

function toDateInput(value: string | null): string {
  return value ? value.slice(0, 10) : "";
}

watch(
  () => props.modelValue,
  (value) => {
    if (!value) return;
    startAt.value = toDateInput(
      props.scope === "dev" ? props.requirement.devStartAt : props.requirement.qaStartAt
    );
    endAt.value = toDateInput(
      props.scope === "dev" ? props.requirement.devEndAt : props.requirement.qaEndAt
    );
    hours.value =
      props.scope === "dev" ? props.requirement.devHours : props.requirement.qaHours;
  }
);

async function submit() {
  if ((startAt.value && !endAt.value) || (!startAt.value && endAt.value)) {
    ElMessage.warning(`请同时填写${scopeLabel.value}开始和结束时间`);
    return;
  }

  if (startAt.value && endAt.value && endAt.value < startAt.value) {
    ElMessage.warning(`${scopeLabel.value}结束时间不能早于开始时间`);
    return;
  }

  const payload =
    props.scope === "dev"
      ? {
          devStartAt: startAt.value || null,
          devEndAt: endAt.value || null,
          devHours: hours.value ?? null
        }
      : {
          qaStartAt: startAt.value || null,
          qaEndAt: endAt.value || null,
          qaHours: hours.value ?? null
        };

  submitting.value = true;
  try {
    const result = await updateRequirementSchedule(props.requirement.id, payload);
    ElMessage.success(`${scopeLabel.value}排期已保存`);
    visible.value = false;
    emit("saved", result);
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "保存排期失败"));
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <el-dialog v-model="visible" :title="`填写${scopeLabel}排期`" width="480px" destroy-on-close>
    <p class="dialog-hint">
      由{{ scope === "dev" ? "开发负责人" : "测试负责人 / 测试人员" }}填写；两个时间都填写后才视为已排期，清空则取消排期。
    </p>

    <el-form label-position="top">
      <el-form-item :label="`${scopeLabel}开始时间`">
        <el-date-picker
          v-model="startAt"
          class="full-width"
          type="date"
          value-format="YYYY-MM-DD"
          placeholder="选择开始日期"
        />
      </el-form-item>

      <el-form-item :label="`${scopeLabel}结束时间`">
        <el-date-picker
          v-model="endAt"
          class="full-width"
          type="date"
          value-format="YYYY-MM-DD"
          placeholder="选择结束日期"
        />
      </el-form-item>

      <el-form-item :label="`${scopeLabel}工时`">
        <el-input-number
          v-model="hours"
          class="full-width"
          :min="0"
          :max="100000"
          :step="0.5"
          :precision="1"
          controls-position="right"
          placeholder="预计投入小时"
        />
        <span class="field-hint">单位：小时，支持 0.5 小时</span>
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
