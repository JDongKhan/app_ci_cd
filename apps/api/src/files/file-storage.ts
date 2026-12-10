import { createWriteStream, mkdirSync, unlink } from "node:fs";
import { randomUUID } from "node:crypto";
import * as path from "node:path";
import { filesRoot } from "../common/storage";

interface IncomingFile {
  originalname: string;
  stream: NodeJS.ReadableStream;
}

export interface StoredFileInfo {
  destination: string;
  filename: string;
  path: string;
  size: number;
}

type HandleFileCallback = (error: Error | null, info?: StoredFileInfo) => void;
type RemoveFileCallback = (error: Error | null) => void;

// 自定义 multer 磁盘存储：直接落到 storage/files，数据库只保存生成的存储名
export const fileStorage = {
  _handleFile(_req: unknown, file: IncomingFile, cb: HandleFileCallback): void {
    try {
      const root = filesRoot();
      mkdirSync(root, { recursive: true });

      const ext = path.extname(file.originalname).slice(0, 16).replace(/[^\w.]/g, "");
      const filename = `${randomUUID()}${ext}`;
      const fullPath = path.join(root, filename);
      const output = createWriteStream(fullPath);

      file.stream.pipe(output);
      output.on("error", (error) => cb(error));
      output.on("finish", () =>
        cb(null, {
          destination: root,
          filename,
          path: fullPath,
          size: output.bytesWritten
        })
      );
    } catch (error) {
      cb(error as Error);
    }
  },

  _removeFile(_req: unknown, file: { path?: string }, cb: RemoveFileCallback): void {
    if (!file.path) {
      cb(null);
      return;
    }
    unlink(file.path, () => cb(null));
  }
};
