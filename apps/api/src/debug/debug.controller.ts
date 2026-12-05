import { Body, Controller, Get, Param, Post, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { AdminGuard } from "../common/admin.guard";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { DebugOperationType, DebugService } from "./debug.service";

@ApiTags("debug")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller("debug")
export class DebugController {
  constructor(private readonly debugService: DebugService) {}

  @Post("apps/:appId/operations")
  simulate(
    @Param("appId") appId: string,
    @Body() body: { type: DebugOperationType }
  ) {
    return this.debugService.simulate(appId, body.type);
  }

  @Get("operations/:id")
  operation(@Param("id") id: string) {
    return this.debugService.getOperation(id);
  }
}
