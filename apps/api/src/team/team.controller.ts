import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { CurrentUser } from "../common/current-user.decorator";
import { AuthUser } from "../common/auth-user.interface";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { RequirePermissions } from "../common/permissions.decorator";
import { PermissionsGuard } from "../common/permissions.guard";
import { TeamService } from "./team.service";

@ApiTags("team")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller("team")
export class TeamController {
  constructor(private readonly teamService: TeamService) {}

  @Get("overview")
  @RequirePermissions("team")
  overview(
    @CurrentUser() user: AuthUser,
    @Query("weekStart") weekStart?: string,
    @Query("statsRange") statsRange?: string
  ) {
    return this.teamService.overview(user, weekStart, statsRange);
  }
}
