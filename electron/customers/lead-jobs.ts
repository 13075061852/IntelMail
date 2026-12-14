import { randomUUID } from "node:crypto";
import { discoverLeads, type LeadProgress } from "./lead-discovery.js";
import type { LeadSearchContext } from "./lead-search.js";
import type {
  LeadJob,
  LeadRequest,
  LeadSite,
  LeadStage,
} from "../../shared/customers/lead-jobs.js";

/**
 * Customer discovery keeps running in the main process so the dialog can be
 * closed without losing the crawl, mirroring how draft generation behaves.
 * Progress is structured (stage, sites, log) so the UI can show each website
 * being read instead of a single moving bar.
 */
export class LeadJobService {
  private job?: LeadJob;
  private controller?: AbortController;

  constructor(
    private resolveConfig: () => Promise<LeadSearchContext>,
    private onChange: (job: LeadJob) => void,
    private discover: typeof discoverLeads = discoverLeads,
  ) {}

  isRunning() {
    return !!this.job?.running;
  }
  status() {
    return this.job ? structuredClone(this.job) : undefined;
  }

  cancel(jobId?: string) {
    const live = this.job;
    if (!live?.running || (jobId && live.jobId !== jobId)) return;
    this.controller?.abort();
    live.running = false;
    live.phase = "cancelled";
    live.message = "已停止";
    live.finishedAt = new Date().toISOString();
    this.publish((job) => {
      job.log.push({ at: Date.now(), text: "任务已手动停止" });
    });
  }

  private publish(extra?: (job: LeadJob) => void) {
    const live = this.job;
    if (!live) return;
    extra?.(live);
    live.revision += 1;
    live.updatedAt = Date.now();
    this.onChange(structuredClone(live));
  }

  async start(request: LeadRequest): Promise<LeadJob> {
    if (this.job?.running) throw new Error("已有客户开发任务正在运行");
    if (!request.need?.trim()) throw new Error("请填写开发需求");
    const controller = new AbortController();
    this.controller = controller;
    const now = Date.now();
    this.job = {
      jobId: randomUUID(),
      running: true,
      stage: "search",
      phase: "search",
      message: "准备开始客户开发…",
      current: 0,
      total: 0,
      startedAt: new Date(now).toISOString(),
      updatedAt: now,
      revision: 1,
      request: { ...request, need: request.need.trim() },
      query: "",
      found: 0,
      sites: [],
      log: [{ at: now, text: "已启动客户开发" }],
      results: [],
    };
    const active = this.job;
    this.publish();
    let context: LeadSearchContext;
    try {
      context = await this.resolveConfig();
    } catch (error) {
      if (active !== this.job || !active.running)
        return structuredClone(active);
      active.running = false;
      active.phase = "error";
      active.message = active.error =
        error instanceof Error ? error.message : "无法加载客户开发配置";
      active.finishedAt = new Date().toISOString();
      this.publish();
      throw error;
    }
    if (active !== this.job || !active.running) return structuredClone(active);
    const report = (progress: LeadProgress) => {
      const live = this.job;
      if (live !== active || !live.running) return;
      live.stage = progress.stage as LeadStage;
      live.phase = progress.stage === "search" ? "search" : "crawl";
      live.message = progress.message;
      if (progress.query) live.query = progress.query;
      if (typeof progress.found === "number") live.found = progress.found;
      if (progress.sites)
        live.sites = progress.sites.map((site) => ({ ...site }));
      if (progress.stage === "crawl" || progress.stage === "finish") {
        live.total = live.sites.length;
        live.current = live.sites.filter(
          (site) => site.status === "done" || site.status === "skipped",
        ).length;
      }
      if (progress.log && live.log.at(-1)?.text !== progress.log)
        live.log.push({ at: Date.now(), text: progress.log });
      this.publish();
    };
    void this.discover(request, context, controller.signal, report)
      .then((results) => {
        const live = this.job;
        if (live !== active || !live.running) return;
        live.results = results;
        live.running = false;
        live.stage = "finish";
        live.phase = "done";
        live.finishedAt = new Date().toISOString();
        live.message = `完成，获得 ${results.length} 个候选客户`;
        if (!results.length)
          live.error = "没有找到可读取的候选公司，请调整需求或稍后重试。";
        this.publish((job) => {
          job.log.push({
            at: Date.now(),
            text: results.length
              ? `任务完成，新增 ${results.length} 个候选客户`
              : "任务完成，但没有可用的候选客户",
          });
        });
      })
      .catch((error: unknown) => {
        const live = this.job;
        if (live !== active || !live.running) return;
        const stopped = controller.signal.aborted;
        live.running = false;
        live.phase = stopped ? "cancelled" : "error";
        live.message = stopped
          ? "已停止"
          : error instanceof Error
            ? error.message
            : "客户开发失败";
        if (!stopped) live.error = live.message;
        live.finishedAt = new Date().toISOString();
        this.publish((job) => {
          job.log.push({
            at: Date.now(),
            text: stopped ? "任务已停止" : `任务失败：${job.message}`,
          });
        });
      });
    return structuredClone(active);
  }
}

export type { LeadSite };
