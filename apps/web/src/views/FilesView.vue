<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import type { UploadUserFile } from "element-plus";
import {
  Delete,
  Download,
  Folder,
  FolderAdd,
  Refresh,
  Upload
} from "@element-plus/icons-vue";
import QRCode from "qrcode";
import {
  createFileFolder,
  deleteFile,
  fileShareUrl,
  getFileShareBase,
  listFileFolders,
  listFiles,
  uploadFiles,
  type FileAssetItem,
  type FileFolderItem
} from "@/api/files";
import { getErrorMessage } from "@/api/http";

const ROOT_VALUE = "__root__";

interface FolderOption {
  value: string;
  label: string;
  children: FolderOption[];
}

const currentPath = ref("");
const folders = ref<FileFolderItem[]>([]);
const files = ref<FileAssetItem[]>([]);
const allFolders = ref<FileFolderItem[]>([]);
const loading = ref(false);

const uploadVisible = ref(false);
const uploadFolder = ref(ROOT_VALUE);
const uploadFileList = ref<UploadUserFile[]>([]);
const uploading = ref(false);
const uploadProgress = ref(0);

const folderVisible = ref(false);
const folderName = ref("");
const folderParent = ref(ROOT_VALUE);
const creatingFolder = ref(false);

const qrCodes = ref<Record<string, string>>({});
const shareBase = ref(__API_BASE_URL__);

const breadcrumbs = computed(() => {
  const items = [{ label: "根目录", path: "" }];
  if (!currentPath.value) return items;

  const segments = currentPath.value.split("/");
  let acc = "";
  for (const segment of segments) {
    acc = acc ? `${acc}/${segment}` : segment;
    items.push({ label: segment, path: acc });
  }
  return items;
});

const folderOptions = computed<FolderOption[]>(() => {
  const root: FolderOption = { value: ROOT_VALUE, label: "根目录", children: [] };
  const map = new Map<string, FolderOption>([["", root]]);

  for (const folder of allFolders.value) {
    let parentKey = "";
    for (const segment of folder.path.split("/")) {
      const nextPath = parentKey ? `${parentKey}/${segment}` : segment;
      let node = map.get(nextPath);
      if (!node) {
        node = { value: nextPath, label: segment, children: [] };
        map.get(parentKey)?.children.push(node);
        map.set(nextPath, node);
      }
      parentKey = nextPath;
    }
  }

  return [root];
});

function toDir(value: string): string {
  return value === ROOT_VALUE ? "" : value;
}

async function load(path = currentPath.value) {
  loading.value = true;
  try {
    const result = await listFiles(path);
    currentPath.value = result.path;
    folders.value = result.folders;
    files.value = result.files;
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "加载文件列表失败"));
  } finally {
    loading.value = false;
  }
}

async function loadFolders() {
  try {
    allFolders.value = await listFileFolders();
  } catch {
    allFolders.value = [];
  }
}

function openFolder(path: string) {
  load(path);
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatDateTime(value: string): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

function fileExtension(file: FileAssetItem): string {
  const dot = file.originalName.lastIndexOf(".");
  return dot > -1 ? file.originalName.slice(dot + 1).toUpperCase() : "文件";
}

function openUpload() {
  uploadFolder.value = currentPath.value || ROOT_VALUE;
  uploadFileList.value = [];
  uploadProgress.value = 0;
  uploadVisible.value = true;
}

function openCreateFolder() {
  folderName.value = "";
  folderParent.value = currentPath.value || ROOT_VALUE;
  folderVisible.value = true;
}

async function submitFolder() {
  const name = folderName.value.trim();
  if (!name) {
    ElMessage.warning("请输入目录名称");
    return;
  }

  creatingFolder.value = true;
  try {
    await createFileFolder(name, toDir(folderParent.value));
    ElMessage.success("目录已创建");
    folderVisible.value = false;
    await Promise.all([loadFolders(), load()]);
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "创建目录失败"));
  } finally {
    creatingFolder.value = false;
  }
}

async function submitUpload() {
  const rawFiles = uploadFileList.value
    .map((item) => item.raw)
    .filter((file): file is File => Boolean(file));

  if (!rawFiles.length) {
    ElMessage.warning("请选择要上传的文件");
    return;
  }

  const target = toDir(uploadFolder.value);
  uploading.value = true;
  uploadProgress.value = 0;
  try {
    await uploadFiles(rawFiles, target, (percent) => {
      uploadProgress.value = percent;
    });
    ElMessage.success(`已上传 ${rawFiles.length} 个文件`);
    uploadVisible.value = false;
    await loadFolders();
    await load(target);
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "上传文件失败"));
  } finally {
    uploading.value = false;
  }
}

async function removeFile(file: FileAssetItem) {
  try {
    await ElMessageBox.confirm(`确定删除文件「${file.originalName}」吗？`, "删除文件", {
      type: "warning",
      confirmButtonText: "删除",
      cancelButtonText: "取消"
    });
  } catch {
    return;
  }

  try {
    await deleteFile(file.id);
    ElMessage.success("文件已删除");
    await load();
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "删除文件失败"));
  }
}

function fileLink(file: FileAssetItem): string {
  return fileShareUrl(shareBase.value, file.id);
}

function downloadFile(file: FileAssetItem) {
  window.open(fileLink(file), "_blank");
}

async function ensureQrCode(file: FileAssetItem) {
  if (qrCodes.value[file.id]) return;

  try {
    const dataUrl = await QRCode.toDataURL(fileLink(file), { width: 180, margin: 1 });
    qrCodes.value = { ...qrCodes.value, [file.id]: dataUrl };
  } catch (error) {
    ElMessage.error(getErrorMessage(error, "生成二维码失败"));
  }
}

onMounted(async () => {
  try {
    shareBase.value = await getFileShareBase();
  } catch {
    shareBase.value = __API_BASE_URL__;
  }
  loadFolders();
  load("");
});
</script>

<template>
  <div class="page-stack">
    <section class="page-head">
      <div>
        <h1>文件上传</h1>
        <p class="sub">按目录管理文件，支持上传、下载、扫码下载与删除。</p>
      </div>
      <div class="head-actions">
        <el-button :icon="Refresh" @click="load()">刷新</el-button>
        <el-button :icon="FolderAdd" @click="openCreateFolder">新建文件夹</el-button>
        <el-button type="primary" :icon="Upload" @click="openUpload">上传文件</el-button>
      </div>
    </section>

    <section class="page-toolbar">
      <el-breadcrumb separator="/">
        <el-breadcrumb-item v-for="item in breadcrumbs" :key="item.path">
          <a class="crumb-link" @click.prevent="openFolder(item.path)">{{ item.label }}</a>
        </el-breadcrumb-item>
      </el-breadcrumb>
      <el-button v-if="currentPath" link type="primary" @click="openFolder('')">
        返回根目录
      </el-button>
      <span class="muted-text">{{ folders.length }} 个目录 · {{ files.length }} 个文件</span>
    </section>

    <section class="folder-bar">
      <button
        v-for="folder in folders"
        :key="folder.id"
        type="button"
        class="folder-card"
        @click="openFolder(folder.path)"
      >
        <el-icon class="folder-icon"><Folder /></el-icon>
        <span class="folder-name">{{ folder.name }}</span>
      </button>
      <div v-if="!folders.length" class="folder-empty">当前目录下暂无子目录</div>
    </section>

    <section v-loading="loading" class="table-card">
      <el-table v-if="files.length" :data="files" stripe empty-text="暂无文件">
        <el-table-column label="文件名" min-width="240">
          <template #default="{ row }">
            <span class="file-name">{{ row.originalName }}</span>
          </template>
        </el-table-column>

        <el-table-column label="类型" width="110">
          <template #default="{ row }">
            <el-tag size="small" type="info">{{ fileExtension(row) }}</el-tag>
          </template>
        </el-table-column>

        <el-table-column label="大小" width="110">
          <template #default="{ row }">{{ formatSize(row.sizeBytes) }}</template>
        </el-table-column>

        <el-table-column label="上传人" width="120">
          <template #default="{ row }">{{ row.uploaderName }}</template>
        </el-table-column>

        <el-table-column label="上传时间" width="180">
          <template #default="{ row }">{{ formatDateTime(row.createdAt) }}</template>
        </el-table-column>

        <el-table-column label="下载次数" width="100">
          <template #default="{ row }">{{ row.downloadCount }}</template>
        </el-table-column>

        <el-table-column label="操作" width="260" fixed="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button size="small" :icon="Download" @click="downloadFile(row)">
                下载
              </el-button>

              <el-popover
                placement="left"
                :width="200"
                trigger="click"
                @show="ensureQrCode(row)"
              >
                <template #reference>
                  <el-button size="small">二维码</el-button>
                </template>
                <div class="qr-box">
                  <img
                    v-if="qrCodes[row.id]"
                    :src="qrCodes[row.id]"
                    class="qr-img"
                    alt="文件下载二维码"
                  />
                  <span v-else class="muted-text">生成中…</span>
                  <p class="qr-hint">扫码下载文件</p>
                  <p class="qr-tip">手机需与电脑处于同一局域网</p>
                </div>
              </el-popover>

              <el-button size="small" type="danger" :icon="Delete" @click="removeFile(row)">
                删除
              </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>

      <div v-else class="empty-state">
        <div class="empty-title">当前目录下暂无文件</div>
        <p>点击右上角「上传文件」上传到当前目录。</p>
      </div>
    </section>

    <el-dialog v-model="uploadVisible" title="上传文件" width="560px">
      <el-form label-width="84px">
        <el-form-item label="上传到">
          <el-tree-select
            v-model="uploadFolder"
            :data="folderOptions"
            check-strictly
            default-expand-all
            :render-after-expand="false"
            class="folder-select"
          />
        </el-form-item>
        <el-form-item label="文件">
          <el-upload
            v-model:file-list="uploadFileList"
            drag
            multiple
            :auto-upload="false"
            class="upload-area"
          >
            <el-icon class="upload-icon"><Upload /></el-icon>
            <div class="el-upload__text">拖动文件到此处，或<em>点击选择</em></div>
          </el-upload>
        </el-form-item>
        <el-progress
          v-if="uploading"
          :percentage="uploadProgress"
          :stroke-width="10"
          class="upload-progress"
        />
      </el-form>
      <template #footer>
        <el-button @click="uploadVisible = false">取消</el-button>
        <el-button
          type="primary"
          :loading="uploading"
          :disabled="!uploadFileList.length"
          @click="submitUpload"
        >
          上传
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="folderVisible" title="新建文件夹" width="460px">
      <el-form label-width="84px">
        <el-form-item label="父目录">
          <el-tree-select
            v-model="folderParent"
            :data="folderOptions"
            check-strictly
            default-expand-all
            :render-after-expand="false"
            class="folder-select"
          />
        </el-form-item>
        <el-form-item label="目录名称">
          <el-input
            v-model="folderName"
            maxlength="80"
            placeholder="请输入目录名称"
            @keyup.enter="submitFolder"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="folderVisible = false">取消</el-button>
        <el-button type="primary" :loading="creatingFolder" @click="submitFolder">
          创建
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.crumb-link {
  cursor: pointer;
  color: var(--muted);
}

.crumb-link:hover {
  color: var(--blue);
}

.folder-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  padding: 4px 2px;
}

.folder-card {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #fff;
  color: var(--ink-2);
  cursor: pointer;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.folder-card:hover {
  border-color: var(--blue);
  box-shadow: 0 4px 12px rgba(15, 87, 255, 0.08);
}

.folder-icon {
  color: #f0b429;
}

.folder-name {
  font-size: 13px;
}

.folder-empty {
  color: var(--muted);
  font-size: 12.5px;
}

.file-name {
  font-weight: 500;
  word-break: break-all;
}

.row-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.qr-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}

.qr-img {
  width: 160px;
  height: 160px;
}

.qr-hint {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
}

.qr-tip {
  margin: 0;
  color: var(--muted);
  font-size: 11px;
  text-align: center;
}

.folder-select {
  width: 100%;
}

.upload-area {
  width: 100%;
}

.upload-icon {
  margin-bottom: 8px;
  color: var(--muted);
  font-size: 36px;
}

.upload-progress {
  margin-top: 4px;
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
</style>
