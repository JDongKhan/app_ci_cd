import { http } from "./http";

export interface FileFolderItem {
  id: string;
  name: string;
  parentPath: string;
  path: string;
  createdAt: string;
}

export interface FileAssetItem {
  id: string;
  folderPath: string;
  originalName: string;
  storedName: string;
  mimeType: string;
  sizeBytes: number;
  uploaderName: string;
  downloadCount: number;
  lastDownloadedAt: string | null;
  createdAt: string;
}

export interface FileListResult {
  path: string;
  folders: FileFolderItem[];
  files: FileAssetItem[];
}

export async function listFiles(path?: string): Promise<FileListResult> {
  const { data } = await http.get<FileListResult>("/files", {
    params: path ? { path } : undefined
  });
  return data;
}

export async function listFileFolders(): Promise<FileFolderItem[]> {
  const { data } = await http.get<FileFolderItem[]>("/files/folders");
  return data;
}

export async function createFileFolder(
  name: string,
  parentPath?: string
): Promise<FileFolderItem> {
  const { data } = await http.post<FileFolderItem>("/files/folders", {
    name,
    path: parentPath || ""
  });
  return data;
}

export async function uploadFiles(
  files: File[],
  folderPath: string,
  onProgress?: (percent: number) => void
): Promise<FileAssetItem[]> {
  const form = new FormData();
  form.append("path", folderPath || "");
  for (const file of files) {
    form.append("files", file);
  }

  const { data } = await http.post<FileAssetItem[]>("/files/upload", form, {
    timeout: 0,
    onUploadProgress: (event) => {
      if (!onProgress || !event.total) return;
      onProgress(Math.round((event.loaded / event.total) * 100));
    }
  });
  return data;
}

export async function deleteFile(id: string): Promise<void> {
  await http.delete(`/files/${id}`);
}

export function fileDownloadUrl(id: string): string {
  return `${__API_BASE_URL__}/files/${id}/download`;
}

let shareBaseCache: string | null = null;

// 手机扫码需要完整且可达的地址：localhost 会指向手机自身，由后端回退到局域网 IP
export async function getFileShareBase(): Promise<string> {
  if (shareBaseCache) return shareBaseCache;

  const { data } = await http.get<{ baseUrl: string }>("/files/share-base");
  shareBaseCache = data.baseUrl.replace(/\/+$/, "");
  return shareBaseCache;
}

export function fileShareUrl(baseUrl: string, id: string): string {
  const base = /^https?:\/\//i.test(baseUrl)
    ? baseUrl
    : new URL(baseUrl, window.location.origin).href;
  return `${base.replace(/\/+$/, "")}/files/${id}/download`;
}
