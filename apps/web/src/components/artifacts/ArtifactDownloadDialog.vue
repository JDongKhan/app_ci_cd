<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import QRCode from "qrcode";
import { artifactDownloadUrl } from "@/api/artifacts";
import { getErrorMessage } from "@/api/http";
import type { ArtifactInfo } from "@/types";

const props = defineProps<{
  modelValue: boolean;
  artifacts: ArtifactInfo[];
  subtitle?: string;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
}>();

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value)
});

const selected = ref<string[]>([]);
const qrCodes = ref<Record<string, string>>({});

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      selected.value = props.artifacts
        .filter((item) => item.status !== "missing")
        .map((item) => item.id);
    }
  },
  { immediate: true }
);

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// 用隐藏 iframe 触发下载，避免多文件下载被浏览器的弹窗拦截
function triggerDownload(artifactId: string) {
  const iframe = document.createElement("iframe");
  iframe.style.display = "none";
  iframe.src = artifactDownloadUrl(artifactId);
  document.body.appendChild(iframe);
  // 大文件下载耗时较长，保留足够时间再移除隐藏节点
  window.setTimeout(() => iframe.remove(), 5 * 60 * 1000);
}

function download(ids: string[]) {
  if (!ids.length) {
    ElMessage.warning("请先选择要下载的文件");
    return;
  }

  ids.forEach((id, index) => {
    window.setTimeout(() => triggerDownload(id), index * 200);
  });
  ElMessage.success(`已开始下载 ${ids.length} 个文件`);
}

async function ensureQrCode(artifactId: string) {
  if (qrCodes.value[artifactId]) return;

  try {
    // 下载地址可能是相对路径（开发环境走代理），二维码需要完整链接才能被手机识别
    const link = new URL(artifactDownloadUrl(artifactId), window.location.origin).href;
    const dataUrl = await QRCode.toDataURL(link, { width: 180, margin: 1 });
    qrCodes.value = { ...qrCodes.value, [artifactId]: dataUrl };
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "生成二维码失败"));
  }
}
</script>

<template>
  <el-dialog v-model="visible" title="下载产物" width="620px" append-to-body destroy-on-close>
    <p v-if="subtitle" class="dlg-subtitle">{{ subtitle }}</p>
    <p class="dlg-tip">
      共 {{ artifacts.length }} 个文件，可勾选后批量下载，也可以单独下载或扫码下载。
    </p>

    <el-checkbox-group v-model="selected" class="artifact-list">
      <div v-for="item in artifacts" :key="item.id" class="artifact-row">
        <el-checkbox
          :value="item.id"
          :disabled="item.status === 'missing'"
          class="artifact-check"
        />
        <div class="artifact-main">
          <span class="artifact-name" :title="item.displayName">{{ item.displayName }}</span>
          <span class="artifact-meta">
            <span class="type-tag">{{ item.type.toUpperCase() }}</span>
            <span>{{ formatSize(item.sizeBytes) }}</span>
            <span v-if="item.status === 'missing'" class="missing-tag">文件已丢失</span>
          </span>
        </div>
        <el-button
          size="small"
          :disabled="item.status === 'missing'"
          @click="download([item.id])"
        >
          下载
        </el-button>
        <el-popover placement="left" :width="200" trigger="click" @show="ensureQrCode(item.id)">
          <template #reference>
            <el-button size="small" :disabled="item.status === 'missing'">二维码</el-button>
          </template>
          <div class="qr-box">
            <img v-if="qrCodes[item.id]" :src="qrCodes[item.id]" class="qr-img" alt="产物下载二维码" />
            <span v-else class="muted-text">生成中…</span>
            <p class="qr-hint">扫码下载该文件</p>
          </div>
        </el-popover>
      </div>
    </el-checkbox-group>

    <template #footer>
      <span class="foot-tip">已选 {{ selected.length }} / {{ artifacts.length }}</span>
      <el-button @click="visible = false">关闭</el-button>
      <el-button type="primary" :disabled="!selected.length" @click="download(selected)">
        下载选中
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.dlg-subtitle {
  margin: 0 0 6px;
  color: var(--ink-2);
  font-size: 12.5px;
}

.dlg-tip {
  margin: 0 0 12px;
  color: var(--muted);
  font-size: 12px;
}

.artifact-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 420px;
  overflow-y: auto;
}

.artifact-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
}

.artifact-check {
  flex: 0 0 auto;
}

.artifact-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.artifact-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ink-2);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
}

.artifact-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--muted);
  font-size: 11px;
}

.type-tag {
  padding: 0 5px;
  border-radius: 4px;
  background: #f1f5f9;
  color: var(--ink-2);
  font-size: 10px;
  font-weight: 600;
}

.missing-tag {
  color: #b91c1c;
}

.qr-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 4px 0;
}

.qr-img {
  width: 180px;
  height: 180px;
  border-radius: 6px;
  background: #fff;
}

.qr-hint {
  margin: 0;
  color: var(--muted);
  font-size: 11.5px;
}

.foot-tip {
  float: left;
  color: var(--muted);
  font-size: 12px;
  line-height: 32px;
}
</style>
