import { Injectable, NotFoundException } from "@nestjs/common";
import { AppOperationQueueService } from "../operations/app-operation-queue.service";
import { PrismaService } from "../prisma/prisma.service";

export type DebugOperationType = "merge" | "resolve" | "build";

const OPERATION_LABELS: Record<DebugOperationType, string> = {
  merge: "合并",
  resolve: "冲突解决合入",
  build: "打包"
};

@Injectable()
export class DebugService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly operationQueue: AppOperationQueueService
  ) {}

  async simulate(appId: string, type: DebugOperationType) {
    if (!OPERATION_LABELS[type]) {
      throw new NotFoundException("不支持的操作类型");
    }

    const app = await this.prisma.app.findUnique({
      where: { id: appId },
      select: { id: true, name: true }
    });

    if (!app) {
      throw new NotFoundException("应用不存在");
    }

    // 调试操作与真实合并/打包共用同一应用队列，模拟执行 5 秒
    const operation = this.operationQueue.enqueue(
      appId,
      { pipelineId: `debug:${appId}`, type },
      async (lease) => {
        try {
          await new Promise((resolve) => setTimeout(resolve, 5000));
          lease.succeed();
        } catch (error) {
          lease.fail(error);
        }
      }
    );

    return { waiting: true as const, operation, app };
  }

  getOperation(id: string) {
    const operation = this.operationQueue.getOperation(id);
    if (!operation) {
      throw new NotFoundException("操作不存在");
    }
    return operation;
  }
}
