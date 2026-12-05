import { Injectable } from "@nestjs/common";
import type { BuildStrategy } from "./build-strategy.interface";
import { JenkinsBuildStrategy } from "./jenkins-build.strategy";
import { LocalBuildStrategy } from "./local-build.strategy";

@Injectable()
export class BuildStrategyFactory {
  constructor(
    private readonly localStrategy: LocalBuildStrategy,
    private readonly jenkinsStrategy: JenkinsBuildStrategy
  ) {}

  resolve(): BuildStrategy {
    const provider = (process.env.BUILD_PROVIDER ?? "local").toLowerCase();
    return provider === "jenkins" ? this.jenkinsStrategy : this.localStrategy;
  }
}
