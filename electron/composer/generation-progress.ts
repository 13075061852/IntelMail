import {
  generationConcurrency,
  type GenerationProgress,
  type GenerationStage,
  type GenerationCustomerProgress,
} from "../../shared/composer/generation-progress.js";
export class GenerationTracker {
  private value?: GenerationProgress;
  private revision = 0;
  constructor(private notify?: (progress: GenerationProgress) => void) {}
  snapshot() {
    return this.value ? structuredClone(this.value) : undefined;
  }
  private publish() {
    if (!this.value) return;
    this.value.revision = ++this.revision;
    try {
      this.notify?.(structuredClone(this.value));
    } catch {
      /* Closed windows cannot stop a batch. */
    }
  }
  start(
    total: number,
    concurrency = 1,
    plan: { id: string; name: string }[] = [],
  ) {
    const now = Date.now();
    this.value = {
      jobId: crypto.randomUUID(),
      revision: 0,
      running: true,
      total,
      processed: 0,
      succeeded: 0,
      failed: 0,
      currentIndex: 0,
      stage: "preparing",
      message: "正在初始化模型与独立智能体会话",
      startedAt: now,
      updatedAt: now,
      events: [],
      concurrency: generationConcurrency(concurrency),
      active: [],
      pending: plan.map((customer, index) => ({
        customerId: customer.id,
        customerName: customer.name,
        index,
      })),
      recent: [],
      retryIds: [],
    };
    this.record("preparing", this.value.message);
  }
  append(plan: { id: string; name: string }[]) {
    const p = this.value;
    if (!p?.running) return;
    p.pending.push(
      ...plan.map(({ id, name }, index) => ({
        customerId: id,
        customerName: name,
        index: p.total + index,
      })),
    );
    p.total += plan.length;
    p.updatedAt = Date.now();
    this.publish();
  }
  private record(
    stage: GenerationStage,
    message: string,
    task?: GenerationCustomerProgress,
  ) {
    const p = this.value;
    if (!p) return;
    p.stage = stage;
    p.message = message;
    p.updatedAt = Date.now();
    p.customerId = task?.customerId;
    p.customerName = task?.customerName;
    p.currentIndex = task?.index ?? 0;
    p.events.push({
      at: p.updatedAt,
      customerId: task?.customerId,
      customerName: task?.customerName,
      stage,
      message,
    });
    p.events = p.events.slice(-80);
    this.publish();
  }
  customer(id: string, name: string, index: number) {
    const p = this.value;
    if (!p || !p.running || p.active.some((t) => t.customerId === id)) return;
    const now = Date.now();
    p.pending = p.pending.filter((t) => t.customerId !== id);
    p.active.push({
      customerId: id,
      customerName: name,
      index,
      stage: "reading",
      message: "",
      startedAt: now,
      updatedAt: now,
    });
    this.update("reading", "整理公司、联系人、邮箱、职位及全部原始资料", id);
  }
  update(
    stage: GenerationStage,
    message: string,
    customerId = this.value?.customerId,
  ) {
    const p = this.value;
    if (!p) return;
    const task = p.active.find((t) => t.customerId === customerId);
    if (customerId && !task) return;
    if (task) {
      task.stage = stage;
      task.message = message;
      task.updatedAt = Date.now();
    }
    this.record(stage, message, task);
  }
  result(
    ok: boolean,
    message: string,
    skipped = false,
    customerId = this.value?.customerId,
  ) {
    const p = this.value;
    if (!p || p.processed >= p.total) return;
    const task = p.active.find((t) => t.customerId === customerId);
    if (customerId && !task) return;
    p.processed++;
    if (ok) {
      p.succeeded++;
      p.retryIds = p.retryIds?.filter((id) => id !== customerId);
    } else {
      p.failed++;
      if (customerId && !skipped) (p.retryIds ??= []).push(customerId);
    }
    const stage = ok ? "completed" : skipped ? "skipped" : "failed";
    if (task) {
      task.stage = stage;
      task.message = message;
      task.updatedAt = task.endedAt = Date.now();
      p.active = p.active.filter((t) => t !== task);
      p.recent = [task, ...p.recent].slice(0, 10);
    }
    this.record(stage, message, task);
  }
  finish(error?: string) {
    const p = this.value;
    if (!p) return;
    p.running = false;
    p.retryIds = [
      ...new Set([
        ...(p.retryIds ?? []),
        ...p.pending.map((t) => t.customerId),
      ]),
    ];
    p.pending = [];
    this.record(
      error || p.failed ? "failed" : "completed",
      error ??
        `任务结束：成功 ${p.succeeded}，失败或跳过 ${p.failed}；草稿需人工审批`,
    );
  }
}
