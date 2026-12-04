import { Module } from "@nestjs/common";
import { BuildsModule } from "../builds/builds.module";
import { DependenciesModule } from "../dependencies/dependencies.module";
import { GitService } from "../common/git.service";
import { PipelinesController } from "./pipelines.controller";
import { PipelinesService } from "./pipelines.service";

@Module({
  imports: [BuildsModule, DependenciesModule],
  controllers: [PipelinesController],
  providers: [PipelinesService, GitService],
  exports: [PipelinesService]
})
export class PipelinesModule {}
