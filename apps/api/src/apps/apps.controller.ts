import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  UseGuards
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { RequirePermissions } from "../common/permissions.decorator";
import { PermissionsGuard } from "../common/permissions.guard";
import { AppsService } from "./apps.service";
import { CreateAppDto, UpdateAppDto, UpdateAppStatusDto } from "./dto/app.dto";

@ApiTags("apps")
@ApiBearerAuth()
@Controller("apps")
export class AppsController {
  constructor(private readonly appsService: AppsService) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  list() {
    return this.appsService.list();
  }

  @Get("page")
  @UseGuards(JwtAuthGuard)
  page(@Query("page") page?: string, @Query("pageSize") pageSize?: string) {
    const size = Math.min(Math.max(Number(pageSize) || 10, 1), 100);
    return this.appsService.page(Math.max(Number(page) || 1, 1), size);
  }

  @Get(":id/children")
  @UseGuards(JwtAuthGuard)
  children(@Param("id") id: string) {
    return this.appsService.children(id);
  }

  @Get(":id/branches")
  @UseGuards(JwtAuthGuard)
  branches(@Param("id") id: string) {
    return this.appsService.listBranches(id);
  }

  @Post()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions("app_edit")
  create(@Body() dto: CreateAppDto) {
    return this.appsService.create(dto);
  }

  @Put(":id")
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions("app_edit")
  update(@Param("id") id: string, @Body() dto: UpdateAppDto) {
    return this.appsService.update(id, dto);
  }

  @Put(":id/status")
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions("app_edit")
  updateStatus(@Param("id") id: string, @Body() dto: UpdateAppStatusDto) {
    return this.appsService.updateStatus(id, dto.status);
  }

  @Delete(":id")
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions("app_edit")
  remove(@Param("id") id: string) {
    return this.appsService.remove(id);
  }
}
