<script setup lang="ts">
import { onMounted, ref, watch } from "vue";

const props = withDefaults(
  defineProps<{
    modelValue: string;
    placeholder?: string;
  }>(),
  { placeholder: "请输入内容" }
);

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const editor = ref<HTMLDivElement | null>(null);

function setContent(value: string) {
  if (!editor.value) return;
  if (editor.value.innerHTML !== value) {
    editor.value.innerHTML = value || "";
  }
}

onMounted(() => setContent(props.modelValue));

watch(
  () => props.modelValue,
  (value) => {
    if (!editor.value || document.activeElement === editor.value) return;
    setContent(value);
  }
);

function emitValue() {
  if (!editor.value) return;

  if (!editor.value.textContent?.trim()) {
    editor.value.innerHTML = "";
    emit("update:modelValue", "");
    return;
  }

  emit("update:modelValue", editor.value.innerHTML);
}

function exec(command: string) {
  editor.value?.focus();
  document.execCommand(command);
  emitValue();
}

function onPaste(event: ClipboardEvent) {
  // 只接收纯文本，避免粘贴外部样式和脚本
  event.preventDefault();
  const text = event.clipboardData?.getData("text/plain") ?? "";
  document.execCommand("insertText", false, text);
  emitValue();
}
</script>

<template>
  <div class="rte">
    <div class="rte-toolbar">
      <button type="button" title="加粗" @mousedown.prevent @click="exec('bold')">
        <b>B</b>
      </button>
      <button type="button" title="斜体" @mousedown.prevent @click="exec('italic')">
        <i>I</i>
      </button>
      <button type="button" title="下划线" @mousedown.prevent @click="exec('underline')">
        <u>U</u>
      </button>
      <button type="button" title="无序列表" @mousedown.prevent @click="exec('insertUnorderedList')">
        • 列表
      </button>
      <button type="button" title="有序列表" @mousedown.prevent @click="exec('insertOrderedList')">
        1. 列表
      </button>
      <button type="button" title="清除格式" @mousedown.prevent @click="exec('removeFormat')">
        清除格式
      </button>
    </div>
    <div
      ref="editor"
      class="rte-body"
      contenteditable="true"
      role="textbox"
      aria-multiline="true"
      :data-placeholder="placeholder"
      @input="emitValue"
      @blur="emitValue"
      @paste="onPaste"
    ></div>
  </div>
</template>

<style scoped>
.rte {
  width: 100%;
  border: 1px solid var(--line);
  border-radius: 8px;
  overflow: hidden;
  background: var(--panel-solid);
}

.rte-toolbar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--line);
  background: #f8fafc;
}

.rte-toolbar button {
  padding: 2px 7px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--ink-2);
  font-size: 11.5px;
  cursor: pointer;
}

.rte-toolbar button:hover {
  background: #eef2f7;
}

.rte-body {
  min-height: 110px;
  max-height: 280px;
  overflow: auto;
  padding: 10px 12px;
  outline: none;
  color: var(--ink-2);
  font-size: 13px;
  line-height: 1.7;
}

.rte-body:empty::before {
  content: attr(data-placeholder);
  color: #9aa7b6;
}

.rte-body :deep(p) {
  margin: 0 0 6px;
}

.rte-body :deep(ul),
.rte-body :deep(ol) {
  margin: 4px 0 6px;
  padding-left: 20px;
}
</style>
