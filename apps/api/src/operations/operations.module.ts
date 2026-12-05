import { Global, Module } from "@nestjs/common";
import { AppOperationQueueService } from "./app-operation-queue.service";

@Global()
@Module({
  providers: [AppOperationQueueService],
  exports: [AppOperationQueueService]
})
export class OperationsModule {}
