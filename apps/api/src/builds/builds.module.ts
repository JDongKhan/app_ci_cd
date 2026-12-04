import { Module } from "@nestjs/common";
import { DependenciesModule } from "../dependencies/dependencies.module";
import { GitService } from "../common/git.service";
import { BuildsController } from "./builds.controller";
import { BuildsService } from "./builds.service";

@Module({
  imports: [DependenciesModule],
  controllers: [BuildsController],
  providers: [BuildsService, GitService],
  exports: [BuildsService]
})
export class BuildsModule {}
