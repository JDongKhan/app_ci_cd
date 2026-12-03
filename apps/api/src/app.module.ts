import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { AppsModule } from "./apps/apps.module";
import { ArtifactsModule } from "./artifacts/artifacts.module";
import { AuthModule } from "./auth/auth.module";
import { BuildsModule } from "./builds/builds.module";
import { HealthController } from "./health/health.controller";
import { LogsModule } from "./logs/logs.module";
import { PipelinesModule } from "./pipelines/pipelines.module";
import { PrismaModule } from "./prisma/prisma.module";
import { RequirementsModule } from "./requirements/requirements.module";
import { RolesModule } from "./roles/roles.module";
import { TasksModule } from "./tasks/tasks.module";
import { TeamModule } from "./team/team.module";
import { UsersModule } from "./users/users.module";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ["../../.env", ".env"]
    }),
    PrismaModule,
    AuthModule,
    UsersModule,
    RolesModule,
    AppsModule,
    RequirementsModule,
    TasksModule,
    PipelinesModule,
    BuildsModule,
    ArtifactsModule,
    LogsModule,
    TeamModule
  ],
  controllers: [HealthController]
})
export class AppModule {}
