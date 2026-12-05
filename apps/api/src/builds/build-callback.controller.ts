import {
  Body,
  Controller,
  ForbiddenException,
  Headers,
  Param,
  Post
} from "@nestjs/common";
import { BuildsService } from "./builds.service";

type JenkinsCallbackBody = {
  success: boolean;
  exitCode?: number;
  failReason?: string;
  logTail?: string;
};

/**
 * Jenkins 构建结束回调。使用共享令牌鉴权，不走登录 JWT。
 */
@Controller("builds")
export class BuildCallbackController {
  constructor(private readonly buildsService: BuildsService) {}

  @Post(":id/jenkins-callback")
  callback(
    @Param("id") id: string,
    @Body() body: JenkinsCallbackBody,
    @Headers("x-jenkins-token") token?: string
  ) {
    const expected = process.env.JENKINS_CALLBACK_TOKEN;
    if (!expected || token !== expected) {
      throw new ForbiddenException("回调令牌无效");
    }

    return this.buildsService.completeFromJenkins(id, {
      success: Boolean(body.success),
      exitCode:
        typeof body.exitCode === "number" ? body.exitCode : undefined,
      failReason: body.failReason,
      logTail: body.logTail
    });
  }
}
