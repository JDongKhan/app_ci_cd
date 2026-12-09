import { Injectable, OnModuleDestroy } from "@nestjs/common";

export type AppOperationType = "merge" | "resolve" | "build";
export type AppOperationStatus = "queued" | "running" | "success" | "failed" | "canceled";

export interface AppOperation {
  id: string;
  appId: string;
  pipelineId: string;
  type: AppOperationType;
  stage?: string;
  status: AppOperationStatus;
  message?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface AppOperationMeta {
  pipelineId: string;
  type: AppOperationType;
  stage?: string;
}

type OperationRunner = (lease: AppOperationLease) => Promise<void>;

type LeaseControls = {
  succeed: () => void;
  fail: (error: unknown) => void;
  release: () => void;
};

type QueuedTask = {
  record: AppOperation;
  runner: OperationRunner;
};

type AppState = {
  active: boolean;
  tasks: QueuedTask[];
};

/**
 * 同一应用下的合并、解决冲突、打包串行执行；不同应用互不影响。
 * 无竞争时由调用方直接 acquire 后同步执行；有竞争时 enqueue 排队。
 */
@Injectable()
export class AppOperationQueueService implements OnModuleDestroy {
  private readonly states = new Map<string, AppState>();
  private readonly operations = new Map<string, AppOperation>();
  private readonly activeByPipeline = new Map<string, string>();
  private readonly cleanupTimers = new Set<NodeJS.Timeout>();

  // 失败记录保留一段时间，供前端轮询拿到失败原因
  private readonly keepFailedMs = 2 * 60 * 1000;
  private readonly keepFinishedMs = 5 * 60 * 1000;

  acquire(appId: string, meta: AppOperationMeta): AppOperationLease | null {
    const state = this.state(appId);
    if (state.active || state.tasks.length > 0) {
      return null;
    }

    state.active = true;
    const record = this.createRecord(appId, meta, "running");
    this.activeByPipeline.set(record.pipelineId, record.id);
    return this.createLease(appId, record);
  }

  enqueue(
    appId: string,
    meta: AppOperationMeta,
    runner: OperationRunner
  ): AppOperation {
    const state = this.state(appId);
    const record = this.createRecord(appId, meta, "queued");
    state.tasks.push({ record, runner });
    this.drain(appId);
    return { ...record };
  }

  /**
   * 取消排队中的操作；已开始执行的操作需要走各自的取消逻辑。
   */
  cancelQueued(
    pipelineId: string,
    type?: AppOperationType
  ): AppOperation | null {
    for (const state of this.states.values()) {
      const index = state.tasks.findIndex(
        (task) =>
          task.record.pipelineId === pipelineId &&
          (!type || task.record.type === type)
      );
      if (index < 0) continue;

      const [task] = state.tasks.splice(index, 1);
      task.record.status = "canceled";
      task.record.message = "已取消";
      task.record.finishedAt = new Date().toISOString();
      this.scheduleCleanup(task.record.id);
      return { ...task.record };
    }

    return null;
  }

  /**
   * 流水当前的活跃操作；若刚失败且仍在保留期内，也会返回失败记录。
   */
  getForPipeline(pipelineId: string): AppOperation | null {
    const activeId = this.activeByPipeline.get(pipelineId);
    if (activeId) {
      const active = this.operations.get(activeId);
      if (active) return { ...active };
    }

    // 排队中的操作还没有进入 running，也需要让前端拿到
    for (const state of this.states.values()) {
      const queued = state.tasks.find(
        (task) => task.record.pipelineId === pipelineId
      );
      if (queued) return { ...queued.record };
    }

    let recentFailed: AppOperation | null = null;
    for (const operation of this.operations.values()) {
      if (operation.pipelineId !== pipelineId || operation.status !== "failed") {
        continue;
      }
      if (
        !recentFailed ||
        (operation.finishedAt ?? "") > (recentFailed.finishedAt ?? "")
      ) {
        recentFailed = operation;
      }
    }

    if (!recentFailed?.finishedAt) return null;
    if (Date.now() - Date.parse(recentFailed.finishedAt) > this.keepFailedMs) {
      return null;
    }
    return { ...recentFailed };
  }

  isBusy(appId: string): boolean {
    const state = this.state(appId);
    return state.active || state.tasks.length > 0;
  }

  getOperation(id: string): AppOperation | null {
    const operation = this.operations.get(id);
    return operation ? { ...operation } : null;
  }

  onModuleDestroy() {
    for (const timer of this.cleanupTimers) {
      clearTimeout(timer);
    }
    this.cleanupTimers.clear();
  }

  private drain(appId: string) {
    const state = this.state(appId);
    if (state.active) return;

    const task = state.tasks.shift();
    if (!task) return;

    state.active = true;
    task.record.status = "running";
    task.record.startedAt = new Date().toISOString();
    this.activeByPipeline.set(task.record.pipelineId, task.record.id);

    const lease = this.createLease(appId, task.record);
    void Promise.resolve()
      .then(() => task.runner(lease))
      .catch((error) => lease.fail(error))
      .finally(() => lease.release());
  }

  private createLease(appId: string, record: AppOperation): AppOperationLease {
    let released = false;

    const controls: LeaseControls = {
      succeed: () => {
        if (record.status === "running") {
          record.status = "success";
        }
      },
      fail: (error: unknown) => {
        record.status = "failed";
        record.message = this.errorMessage(error);
      },
      release: () => {
        if (released) return;
        released = true;

        if (record.status === "running") {
          record.status = "failed";
          record.message = "操作未正常结束";
        }
        record.finishedAt = new Date().toISOString();

        if (this.activeByPipeline.get(record.pipelineId) === record.id) {
          this.activeByPipeline.delete(record.pipelineId);
        }

        const state = this.state(appId);
        state.active = false;
        this.scheduleCleanup(record.id);
        queueMicrotask(() => this.drain(appId));
      }
    };

    return new AppOperationLease(record, controls);
  }

  private createRecord(
    appId: string,
    meta: AppOperationMeta,
    status: AppOperationStatus
  ): AppOperation {
    const record: AppOperation = {
      id: `op_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      appId,
      pipelineId: meta.pipelineId,
      type: meta.type,
      stage: meta.stage,
      status,
      createdAt: new Date().toISOString()
    };
    this.operations.set(record.id, record);
    return record;
  }

  private scheduleCleanup(id: string) {
    const timer = setTimeout(() => {
      this.operations.delete(id);
      this.cleanupTimers.delete(timer);
    }, this.keepFinishedMs);
    this.cleanupTimers.add(timer);
  }

  private state(appId: string): AppState {
    let state = this.states.get(appId);
    if (!state) {
      state = { active: false, tasks: [] };
      this.states.set(appId, state);
    }
    return state;
  }

  private errorMessage(error: unknown): string {
    if (error instanceof Error) return error.message;
    if (typeof error === "string") return error;
    return "操作执行失败";
  }
}

export class AppOperationLease {
  constructor(
    public readonly operation: AppOperation,
    private readonly controls: LeaseControls
  ) {}

  succeed() {
    this.controls.succeed();
  }

  fail(error: unknown) {
    this.controls.fail(error);
  }

  release() {
    this.controls.release();
  }
}
