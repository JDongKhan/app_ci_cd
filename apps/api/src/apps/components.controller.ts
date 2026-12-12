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
import { CurrentUser } from "../common/current-user.decorator";
import { AuthUser } from "../common/auth-user.interface";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { RequirePermissions } from "../common/permissions.decorator";
import { PermissionsGuard } from "../common/permissions.guard";
import { ComponentsService } from "./components.service";
import {
  AddComponentWithDependenciesDto,
  AddComponentsDto,
  RegisterAppsDto,
  SaveComponentGraphDto,
  SyncComponentDependenciesDto,
  UpdateComponentDependenciesDto,
  UpdateComponentVersionDto
} from "./dto/component.dto";

@ApiTags("components")
@Controller("components")
export class PublicComponentsController {
  constructor(private readonly componentsService: ComponentsService) {}

  @Get("apps")
  @UseGuards(JwtAuthGuard)
  componentApps(@Query("appId") appId?: string) {
    return this.componentsService.componentApps(appId);
  }

  @Get()
  byCode(@Query("appCode") appCode: string) {
    return this.componentsService.byCode(appCode);
  }

  @Post("version")
  updateVersion(@Body() dto: UpdateComponentVersionDto) {
    return this.componentsService.updateVersion(dto);
  }

  @Post("register")
  register(@Body() dto: RegisterAppsDto) {
    return this.componentsService.registerApps(dto);
  }

  @Post("dependencies")
  syncDependencies(@Body() dto: SyncComponentDependenciesDto) {
    return this.componentsService.syncDependencies(dto);
  }
}

@ApiTags("components")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("apps/:appId/components")
export class AppComponentsController {
  constructor(private readonly componentsService: ComponentsService) {}

  @Get()
  @RequirePermissions("components")
  list(@Param("appId") appId: string, @Query("direct") direct?: string) {
    return this.componentsService.list(
      appId,
      direct === "true" || direct === "1"
    );
  }

  @Get("graph")
  @RequirePermissions("components")
  graph(@Param("appId") appId: string) {
    return this.componentsService.graph(appId);
  }

  @Put("graph")
  @RequirePermissions("component_edit")
  saveGraph(
    @Param("appId") appId: string,
    @Body() dto: SaveComponentGraphDto,
    @CurrentUser() user: AuthUser
  ) {
    return this.componentsService.saveGraph(appId, dto, user);
  }

  @Post()
  @RequirePermissions("component_edit")
  add(
    @Param("appId") appId: string,
    @Body() dto: AddComponentsDto,
    @CurrentUser() user: AuthUser
  ) {
    return this.componentsService.add(appId, dto, user);
  }

  @Post("with-dependencies")
  @RequirePermissions("component_edit")
  addWithDependencies(
    @Param("appId") appId: string,
    @Body() dto: AddComponentWithDependenciesDto,
    @CurrentUser() user: AuthUser
  ) {
    return this.componentsService.addWithDependencies(appId, dto, user);
  }

  @Put(":componentAppId/dependencies")
  @RequirePermissions("component_edit")
  updateDependencies(
    @Param("appId") appId: string,
    @Param("componentAppId") componentAppId: string,
    @Body() dto: UpdateComponentDependenciesDto,
    @CurrentUser() user: AuthUser
  ) {
    return this.componentsService.updateDependencies(
      appId,
      componentAppId,
      dto.dependencyAppIds,
      user
    );
  }

  @Delete(":componentAppId")
  @RequirePermissions("component_edit")
  remove(
    @Param("appId") appId: string,
    @Param("componentAppId") componentAppId: string
  ) {
    return this.componentsService.remove(appId, componentAppId);
  }
}
