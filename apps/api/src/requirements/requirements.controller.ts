import { Body, Controller, Get, Param, Post, Put, Query, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { CurrentUser } from "../common/current-user.decorator";
import { AuthUser } from "../common/auth-user.interface";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { RequirePermissions } from "../common/permissions.decorator";
import { PermissionsGuard } from "../common/permissions.guard";
import {
  CreateRequirementCommentDto,
  CreateRequirementDto,
  UpdateQaMembersDto,
  UpdateRequirementDelegatesDto,
  UpdateRequirementDto,
  UpdateRequirementScheduleDto
} from "./dto/requirement.dto";
import { RequirementsService } from "./requirements.service";

function parseDay(value: string | undefined, endOfDay = false): Date | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;

  const date = raw.includes("T")
    ? new Date(raw)
    : new Date(`${raw}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}`);

  return Number.isNaN(date.getTime()) ? undefined : date;
}

@ApiTags("requirements")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("requirements")
export class RequirementsController {
  constructor(private readonly requirementsService: RequirementsService) {}

  @Get()
  @RequirePermissions("reqs")
  list(
    @Query("keyword") keyword?: string,
    @Query("priority") priority?: string,
    @Query("devOwnerId") devOwnerId?: string,
    @Query("ownerId") ownerId?: string,
    @Query("dueStart") dueStart?: string,
    @Query("dueEnd") dueEnd?: string,
    @Query("status") status?: string
  ) {
    return this.requirementsService.list({
      keyword,
      priority,
      devOwnerId,
      ownerId,
      dueStart: parseDay(dueStart),
      dueEnd: parseDay(dueEnd, true),
      status
    });
  }

  @Get("owner-options")
  @RequirePermissions("home")
  ownerOptions() {
    return this.requirementsService.ownerOptions();
  }

  @Get("page")
  @RequirePermissions("reqs")
  page(
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
    @Query("keyword") keyword?: string,
    @Query("priority") priority?: string,
    @Query("devOwnerId") devOwnerId?: string,
    @Query("ownerId") ownerId?: string,
    @Query("dueStart") dueStart?: string,
    @Query("dueEnd") dueEnd?: string
  ) {
    const size = Math.min(Math.max(Number(pageSize) || 10, 1), 100);
    return this.requirementsService.page({
      keyword,
      priority,
      devOwnerId,
      ownerId,
      dueStart: parseDay(dueStart),
      dueEnd: parseDay(dueEnd, true),
      page: Math.max(Number(page) || 1, 1),
      pageSize: size
    });
  }

  @Get(":id")
  @RequirePermissions("home")
  detail(@Param("id") id: string, @CurrentUser() user: AuthUser) {
    return this.requirementsService.detail(id, user);
  }

  @Put(":id/schedule")
  @RequirePermissions("home")
  updateSchedule(
    @Param("id") id: string,
    @Body() dto: UpdateRequirementScheduleDto,
    @CurrentUser() user: AuthUser
  ) {
    return this.requirementsService.updateSchedule(id, dto, user);
  }

  @Put(":id/delegates")
  @RequirePermissions("home")
  updateDelegates(
    @Param("id") id: string,
    @Body() dto: UpdateRequirementDelegatesDto,
    @CurrentUser() user: AuthUser
  ) {
    return this.requirementsService.updateDelegates(id, dto, user);
  }

  @Post()
  @RequirePermissions("req_create")
  create(@Body() dto: CreateRequirementDto) {
    return this.requirementsService.create(dto);
  }

  @Put(":id")
  @RequirePermissions("req_create")
  update(@Param("id") id: string, @Body() dto: UpdateRequirementDto) {
    return this.requirementsService.update(id, dto);
  }

  @Put(":id/qa-members")
  @RequirePermissions("req_member")
  updateQaMembers(
    @Param("id") id: string,
    @Body() dto: UpdateQaMembersDto,
    @CurrentUser() user: AuthUser
  ) {
    return this.requirementsService.updateQaMembers(id, dto.userIds, user);
  }

  @Get(":id/comments")
  @RequirePermissions("home")
  comments(@Param("id") id: string) {
    return this.requirementsService.comments(id);
  }

  @Post(":id/comments")
  @RequirePermissions("home")
  addComment(
    @Param("id") id: string,
    @Body() dto: CreateRequirementCommentDto,
    @CurrentUser() user: AuthUser
  ) {
    return this.requirementsService.addComment(id, dto.content, user);
  }
}

@ApiTags("requirements")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("my-requirements")
export class MyRequirementsController {
  constructor(private readonly requirementsService: RequirementsService) {}

  @Get()
  @RequirePermissions("home")
  list(@CurrentUser() user: AuthUser) {
    return this.requirementsService.myRequirements(user);
  }
}
