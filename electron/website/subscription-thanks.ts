import { z } from "zod";
import {
  defaultSubscriptionThanks,
  subscriptionThanksConfigSchema,
  type SubscriptionThanksConfig,
  type SubscriptionThanksStatus,
} from "../../shared/website/subscription-thanks.js";
import type { WebsiteSubscriptions } from "../../shared/website/inquiries.js";
import { suppressed } from "../../shared/workspace.js";
import type { Mailer } from "../mailer.js";
import type { MailDrafts } from "../mail/drafts.js";
import type { Store } from "../store.js";
import type { WebsiteInquiries } from "./inquiries.js";

const cacheKey = "website-subscription-thanks-v1";
const jobSchema = z.object({
  id: z.number().int().positive(),
  outcome: z.enum(["pending", "sent", "failed", "uncertain"]),
  draftId: z.string().optional(),
  draftVersion: z.number().int().positive().optional(),
  senderId: z.string().optional(),
});
const stateSchema = z.object({
  config: subscriptionThanksConfigSchema,
  cursor: z.number().int().nonnegative(),
  jobs: z.array(jobSchema),
});
type State = z.infer<typeof stateSchema>;
type Job = State["jobs"][number];
const highestId = (rows: WebsiteSubscriptions) =>
  rows.reduce((id, row) => Math.max(id, row.id), 0);

export class SubscriptionThanks {
  private state: State;
  private rows?: WebsiteSubscriptions;
  private syncedAt?: number;
  private error?: string;
  private revision = 0;
  private busy = false;
  private saving = false;
  private stopped = false;
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private website: Pick<WebsiteInquiries, "run" | "isConnected">,
    private store: Pick<
      Store,
      "runtimeCache" | "saveRuntimeCache" | "snapshot"
    >,
    private drafts: Pick<MailDrafts, "save" | "approve">,
    private mailer: Pick<
      Mailer,
      "senderAccounts" | "canSendAutomaticDraft" | "sendDraft"
    >,
    private changed: (status: SubscriptionThanksStatus) => void,
  ) {
    this.state = { config: defaultSubscriptionThanks, cursor: 0, jobs: [] };
    try {
      const stored = stateSchema.safeParse(
        JSON.parse(store.runtimeCache(cacheKey) ?? "null"),
      );
      if (stored.success) this.state = stored.data;
    } catch {
      // An unreadable local record requires explicit re-enabling and a new baseline.
    }
  }

  isBusy() {
    return this.busy || this.saving;
  }
  status(): SubscriptionThanksStatus {
    const connected = this.website.isConnected();
    return {
      config: this.state.config,
      connected,
      rows: connected ? this.rows : undefined,
      syncedAt: connected ? this.syncedAt : undefined,
      error: connected ? this.error : undefined,
      outcomes: Object.fromEntries(
        this.state.jobs.map((job) => [job.id, job.outcome]),
      ),
    };
  }

  start() {
    this.timer = setInterval(() => void this.poll(), 15000);
  }

  stop() {
    clearInterval(this.timer);
    this.stopped = true;
    this.revision++;
  }

  connectionChanged() {
    this.revision++;
    this.rows = undefined;
    this.syncedAt = undefined;
    this.error = undefined;
    this.changed(this.status());
    void this.poll();
  }

  async configure(config: SubscriptionThanksConfig) {
    if (this.saving) throw new Error("正在保存感谢信设置");
    this.saving = true;
    try {
      if (
        config.enabled &&
        (!config.subject ||
          !config.body ||
          !this.mailer
            .senderAccounts()
            .some((sender) => sender.id === config.senderId))
      )
        throw new Error("请填写邮件主题和正文，并选择可用的发件邮箱");
      const revision = ++this.revision;
      let cursor = this.state.cursor;
      if (config.enabled && !this.state.config.enabled) {
        const fresh = await this.website.run({ type: "subscriptions" });
        if (
          revision !== this.revision ||
          !fresh.connected ||
          !("subscriptions" in fresh)
        )
          throw new Error("请先连接网站后台，再开启自动感谢信");
        this.rows = fresh.subscriptions;
        this.syncedAt = Date.now();
        cursor = Math.max(cursor, highestId(fresh.subscriptions));
      }
      this.save({
        config,
        cursor,
        jobs: config.enabled
          ? this.state.jobs
          : this.state.jobs.filter((job) => job.outcome !== "pending"),
      });
      this.error = undefined;
      this.changed(this.status());
      return this.status();
    } finally {
      this.saving = false;
    }
  }

  async poll() {
    if (this.busy || this.saving || this.stopped || !this.website.isConnected())
      return;
    this.busy = true;
    const revision = this.revision;
    try {
      const result = await this.website.run({ type: "subscriptions" });
      if (revision !== this.revision) return;
      if (!result.connected || !("subscriptions" in result)) {
        this.rows = undefined;
        this.syncedAt = undefined;
        return;
      }
      const rows = result.subscriptions;
      this.rows = rows;
      this.syncedAt = Date.now();
      this.error = undefined;
      if (!this.state.config.enabled) return;
      const cursor = highestId(rows);
      if (cursor > this.state.cursor) {
        const seen = this.state.cursor;
        const jobs = rows
          .filter(
            (row) => row.id > seen && (!row.status || row.status === "待处理"),
          )
          .sort((a, b) => a.id - b.id)
          .map((row): Job => ({ id: row.id, outcome: "pending" }));
        this.save({
          ...this.state,
          cursor,
          jobs: [...this.state.jobs, ...jobs],
        });
      }
      const job = this.state.jobs.find((entry) => entry.outcome === "pending");
      if (
        job &&
        !this.store.snapshot().automaticMailPaused &&
        !this.store.snapshot().demo &&
        this.mailer.canSendAutomaticDraft()
      ) {
        this.changed(this.status());
        await this.send(job, rows, revision);
      }
    } catch (cause) {
      if (revision === this.revision)
        this.error =
          cause instanceof Error
            ? cause.message
            : "订阅同步失败，下次会自动重试";
    } finally {
      this.busy = false;
      if (!this.stopped) this.changed(this.status());
    }
  }

  private async send(job: Job, rows: WebsiteSubscriptions, revision: number) {
    const canSubmit = () =>
      !this.stopped &&
      revision === this.revision &&
      this.website.isConnected() &&
      this.state.config.enabled &&
      !this.store.snapshot().automaticMailPaused &&
      !this.store.snapshot().demo;
    const workspace = this.store.snapshot();
    let draft = workspace.mailDrafts?.find((entry) => entry.id === job.draftId);
    if (
      draft?.status === "sent" ||
      draft?.status === "failed" ||
      draft?.status === "uncertain" ||
      draft?.status === "sending"
    ) {
      this.update(job, draft.status === "sending" ? "uncertain" : draft.status);
      return;
    }
    if (job.draftId && !draft) {
      this.update(job, "uncertain");
      return;
    }
    const row = rows.find((item) => item.id === job.id);
    if (
      !row ||
      (row.status && row.status !== "待处理") ||
      suppressed(workspace, row.email)
    ) {
      this.update(job, "failed");
      return;
    }
    if (
      draft &&
      (draft.version !== job.draftVersion ||
        draft.to.toLowerCase() !== row.email.toLowerCase())
    ) {
      this.update(job, "failed");
      return;
    }
    if (!canSubmit() || !this.mailer.canSendAutomaticDraft()) return;

    const config = this.state.config;
    const sender = this.mailer
      .senderAccounts()
      .find((account) => account.id === (job.senderId ?? config.senderId));
    if (!sender) {
      this.error = "感谢信发件邮箱不可用，请重新选择发件邮箱";
      return;
    }
    try {
      if (!draft) {
        draft = this.drafts.save({
          type: "save",
          account: sender.email,
          to: row.email,
          subject: config.subject,
          body: config.body,
          attachPersonalCard: false,
        });
        job = {
          ...job,
          draftId: draft.id,
          draftVersion: draft.version,
          senderId: sender.id,
        };
        this.update(job, "pending");
      }
      if (draft.status !== "approved")
        this.drafts.approve(draft.id, draft.version);
      const sent = await this.mailer.sendDraft(draft.id, draft.version, {
        senderId: sender.id,
        canSubmit,
      });
      if (!this.stopped)
        this.update(
          job,
          sent.status === "sent"
            ? "sent"
            : sent.status === "uncertain"
              ? "uncertain"
              : "failed",
        );
    } catch {
      if (!this.stopped) {
        const current = this.store
          .snapshot()
          .mailDrafts?.find((entry) => entry.id === job.draftId);
        if (current?.status === "approved") return;
        this.update(
          job,
          current?.status === "sent"
            ? "sent"
            : current?.status === "sending" || current?.status === "uncertain"
              ? "uncertain"
              : "failed",
        );
      }
    }
  }

  private update(job: Job, outcome: Job["outcome"]) {
    this.save({
      ...this.state,
      jobs: this.state.jobs.map((entry) =>
        entry.id === job.id ? { ...job, outcome } : entry,
      ),
    });
  }

  private save(next: State) {
    const recentResults = next.jobs
      .filter((job) => job.outcome !== "pending")
      .slice(-400);
    const retained = {
      ...next,
      jobs: [
        ...recentResults,
        ...next.jobs.filter((job) => job.outcome === "pending"),
      ],
    };
    this.store.saveRuntimeCache(cacheKey, JSON.stringify(retained));
    this.state = retained;
  }
}
