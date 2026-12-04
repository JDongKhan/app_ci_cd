import { Body, Controller, Delete, Get, Param, Post, Put, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { RequirePermissions } from "../common/permissions.decorator";
import { PermissionsGuard } from "../common/permissions.guard";
import { AppsService } from "./apps.service";
import { CreateAppDto, UpdateAppDto } from "./dto/app.dto";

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

  @Delete(":id")
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions("app_edit")
  remove(@Param("id") id: string) {
    return this.appsService.remove(id);
  }
}
