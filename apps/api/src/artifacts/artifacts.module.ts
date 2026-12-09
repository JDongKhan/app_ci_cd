import { Module } from "@nestjs/common";
import { BuildsModule } from "../builds/builds.module";
import { ArtifactCleanupService } from "./artifact-cleanup.service";
import { ArtifactsController } from "./artifacts.controller";
import { MarketPublishService } from "./market-publish.service";

@Module({
  imports: [BuildsModule],
  controllers: [ArtifactsController],
  providers: [ArtifactCleanupService, MarketPublishService]
})
export class ArtifactsModule {}
