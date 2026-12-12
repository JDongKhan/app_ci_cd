import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { AuthUser } from "../common/auth-user.interface";
import { filesRoot } from "../common/storage";
import { PrismaService } from "../prisma/prisma.service";

export interface UploadedFileInfo {
  originalname: string;
  mimetype: string;
  size: number;
  filename: string;
}

// busboy 默认按 latin1 解析 multipart 文件名，中文文件名会乱码，这里还原为 UTF-8
export function decodeUploadFileName(name: string): string {
  // 已正确解码的名字一定会包含 > 0xFF 的字符（中文、日文等），无需处理
  if ([...name].some((char) => char.charCodeAt(0) > 0xff)) return name;
  if (!/[\u0080-\u00ff]/.test(name)) return name;

  const decoded = Buffer.from(name, "latin1").toString("utf8");
  return decoded.includes("\ufffd") ? name : decoded;
}

// 统一使用 POSIX 形式的相对目录，根目录用空串表示
export function normalizeDir(value?: string | null): string {
  const raw = (value ?? "").trim().replace(/\\/g, "/");
  if (!raw || raw === "/") return "";

  const segments = raw.split("/").filter((segment) => segment && segment !== ".");
  if (segments.some((segment) => segment === "..")) {
    throw new BadRequestException("目录路径不合法");
  }
  return segments.join("/");
}

@Injectable()
export class FilesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(dir?: string) {
    const folderPath = normalizeDir(dir);

    const [folders, files] = await Promise.all([
      this.prisma.fileFolder.findMany({
        where: { parentPath: folderPath },
        orderBy: { name: "asc" }
      }),
      this.prisma.fileAsset.findMany({
        where: { folderPath },
        orderBy: { createdAt: "desc" }
      })
    ]);

    return { path: folderPath, folders, files };
  }

  async folders() {
    const folders = await this.prisma.fileFolder.findMany({
      orderBy: { path: "asc" }
    });
    return folders;
  }

  async createFolder(name: string, parent?: string, user?: AuthUser) {
    const folderName = name.trim();

    if (!folderName) throw new BadRequestException("请输入目录名称");
    if (folderName.includes("/") || folderName.includes("\\") || folderName === "..") {
      throw new BadRequestException("目录名称不能包含斜杠");
    }

    const parentPath = normalizeDir(parent);
    if (parentPath) {
      await this.assertFolder(parentPath);
    }

    const folderPath = parentPath ? `${parentPath}/${folderName}` : folderName;
    const existing = await this.prisma.fileFolder.findUnique({ where: { path: folderPath } });
    if (existing) throw new ConflictException("目录已存在");

    return this.prisma.fileFolder.create({
      data: {
        name: folderName,
        parentPath,
        path: folderPath,
        createdBy: user?.id ?? null
      }
    });
  }

  async upload(files: UploadedFileInfo[], dir: string | undefined, user: AuthUser) {
    const folderPath = normalizeDir(dir);
    if (folderPath) {
      await this.assertFolder(folderPath);
    }

    if (!files.length) throw new BadRequestException("请选择要上传的文件");

    const created = [];
    for (const file of files) {
      created.push(
        await this.prisma.fileAsset.create({
          data: {
            folderPath,
            originalName: decodeUploadFileName(path.basename(file.originalname)),
            storedName: file.filename,
            mimeType: file.mimetype || "application/octet-stream",
            sizeBytes: file.size,
            uploaderId: user.id,
            uploaderName: user.name
          }
        })
      );
    }

    return created;
  }

  async remove(id: string) {
    const file = await this.prisma.fileAsset.findUnique({ where: { id } });
    if (!file) throw new NotFoundException("文件不存在");

    await this.prisma.fileAsset.delete({ where: { id } });

    const fullPath = path.join(filesRoot(), file.storedName);
    await fs.unlink(fullPath).catch(() => undefined);

    return { id };
  }

  async findForDownload(id: string) {
    const file = await this.prisma.fileAsset.findUnique({ where: { id } });
    if (!file) throw new NotFoundException("文件不存在");

    const root = path.resolve(filesRoot());
    const fullPath = path.resolve(root, file.storedName);
    if (!fullPath.startsWith(`${root}${path.sep}`)) {
      throw new NotFoundException("文件路径不合法");
    }

    return { file, fullPath };
  }

  async recordDownload(id: string) {
    await this.prisma.fileAsset.update({
      where: { id },
      data: {
        downloadCount: { increment: 1 },
        lastDownloadedAt: new Date()
      }
    });
  }

  private async assertFolder(folderPath: string) {
    const folder = await this.prisma.fileFolder.findUnique({ where: { path: folderPath } });
    if (!folder) throw new NotFoundException("上传目录不存在");
  }
}
