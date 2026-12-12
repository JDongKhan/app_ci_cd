import {
  Body,
  Controller,
  Delete,
  Get,
  GoneException,
  Param,
  Post,
  Query,
  Req,
  Res,
  UploadedFiles,
  UseGuards,
  UseInterceptors
} from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import type { Request, Response } from "express";
import { createReadStream, promises as fs } from "node:fs";
import { AuthUser } from "../common/auth-user.interface";
import { CurrentUser } from "../common/current-user.decorator";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { RequirePermissions } from "../common/permissions.decorator";
import { PermissionsGuard } from "../common/permissions.guard";
import { CreateFolderDto } from "./dto/create-folder.dto";
import { fileStorage } from "./file-storage";
import { resolveApiBaseUrl } from "./share-base";
import { FilesService, type UploadedFileInfo } from "./files.service";

@ApiTags("files")
@Controller("files")
export class FilesController {
  constructor(private readonly filesService: FilesService) {}

  @Get()
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions("files")
  list(@Query("path") dir?: string) {
    return this.filesService.list(dir);
  }

  @Get("folders")
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions("files")
  folders() {
    return this.filesService.folders();
  }

  @Get("share-base")
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions("files")
  shareBase(@Req() req: Request) {
    return { baseUrl: resolveApiBaseUrl(req) };
  }

  @Post("folders")
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions("files")
  createFolder(@Body() dto: CreateFolderDto, @CurrentUser() user: AuthUser) {
    return this.filesService.createFolder(dto.name, dto.path, user);
  }

  @Post("upload")
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions("files")
  @UseInterceptors(
    FilesInterceptor("files", 20, {
      storage: fileStorage,
      limits: { fileSize: 500 * 1024 * 1024 }
    })
  )
  upload(
    @UploadedFiles() files: UploadedFileInfo[],
    @Body("path") dir: string | undefined,
    @CurrentUser() user: AuthUser
  ) {
    return this.filesService.upload(files ?? [], dir, user);
  }

  @Delete(":id")
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions("files")
  remove(@Param("id") id: string) {
    return this.filesService.remove(id);
  }

  // 下载不做鉴权，二维码扫码即可直接下载（文件 ID 为随机 UUID）
  @Get(":id/download")
  async download(@Param("id") id: string, @Res() res: Response) {
    const { file, fullPath } = await this.filesService.findForDownload(id);

    let stat;
    try {
      stat = await fs.stat(fullPath);
    } catch {
      throw new GoneException("文件已不存在");
    }

    await this.filesService.recordDownload(id);

    res.setHeader("Content-Type", file.mimeType);
    res.setHeader("Content-Length", stat.size);
    res.setHeader("Content-Disposition", contentDisposition(file.originalName));

    createReadStream(fullPath).pipe(res);
  }
}

// 中文文件名按 RFC 5987 输出，避免手机浏览器下载后文件名乱码
function contentDisposition(fileName: string): string {
  const fallback = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(fileName).replace(
    /['()!*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
