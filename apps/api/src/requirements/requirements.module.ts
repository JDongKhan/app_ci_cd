import { Module } from "@nestjs/common";
import { PipelinesModule } from "../pipelines/pipelines.module";
import {
  MyRequirementsController,
  RequirementsController
} from "./requirements.controller";
import { RequirementsService } from "./requirements.service";

@Module({
  imports: [PipelinesModule],
  controllers: [RequirementsController, MyRequirementsController],
  providers: [RequirementsService]
})
export class RequirementsModule {}
