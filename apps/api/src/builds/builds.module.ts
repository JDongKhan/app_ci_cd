import { Module } from "@nestjs/common";
import { DependenciesModule } from "../dependencies/dependencies.module";
import { GitService } from "../common/git.service";
import { BuildCallbackController } from "./build-callback.controller";
import { BuildsController } from "./builds.controller";
import { BuildsService } from "./builds.service";
import { BuildStrategyFactory } from "./strategies/build-strategy.factory";
import { JenkinsBuildStrategy } from "./strategies/jenkins-build.strategy";
import { LocalBuildStrategy } from "./strategies/local-build.strategy";

@Module({
  imports: [DependenciesModule],
  controllers: [BuildsController, BuildCallbackController],
  providers: [
    BuildsService,
    GitService,
    LocalBuildStrategy,
    JenkinsBuildStrategy,
    BuildStrategyFactory
  ],
  exports: [BuildsService]
})
export class BuildsModule {}
