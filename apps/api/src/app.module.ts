import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { ScheduleModule } from "@nestjs/schedule";
import { AppsModule } from "./apps/apps.module";
import { ArtifactsModule } from "./artifacts/artifacts.module";
import { AuthModule } from "./auth/auth.module";
import { BuildsModule } from "./builds/builds.module";
import { DebugModule } from "./debug/debug.module";
import { FilesModule } from "./files/files.module";
import { HealthController } from "./health/health.controller";
import { LogsModule } from "./logs/logs.module";
import { OperationsModule } from "./operations/operations.module";
import { PipelinesModule } from "./pipelines/pipelines.module";
import { PrismaModule } from "./prisma/prisma.module";
import { RequirementsModule } from "./requirements/requirements.module";
import { RolesModule } from "./roles/roles.module";
import { TasksModule } from "./tasks/tasks.module";
import { TeamModule } from "./team/team.module";
import { UsersModule } from "./users/users.module";

// 调试接口只在非生产环境注册
const debugEnabled = process.env.NODE_ENV !== "production";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ["../../.env", ".env"]
    }),
    ScheduleModule.forRoot(),
    PrismaModule,
    OperationsModule,
    AuthModule,
    UsersModule,
    RolesModule,
    AppsModule,
    RequirementsModule,
    TasksModule,
    PipelinesModule,
    BuildsModule,
    ...(debugEnabled ? [DebugModule] : []),
    ArtifactsModule,
    FilesModule,
    LogsModule,
    TeamModule
  ],
  controllers: [HealthController]
})
export class AppModule {}
