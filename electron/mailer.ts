import {
  createMailTransport,
  describeMailError,
  resolveMailRoute,
  type SystemProxyResolver,
} from "./mail-network.js";
import { suppressed } from "../shared/workspace.js";
import { companyForSender, latest, log } from "../shared/domain.js";
import type { Store } from "./store.js";
import { GmailFailure, type GmailMail } from "./mail-types.js";
import type { CodexGmailService } from "./codex-gmail.js";
import type { GoogleGmailService } from "./google-gmail.js";
import { validateReadyDraft } from "./mail-drafts.js";
import {
  BUSINESS_CARD_CID,
  businessCardDataUrl,
  outreachAttachment,
  outreachHtml,
  personalCardAttachment,
} from "./mail-signature.js";
import { includeBusinessCard } from "../shared/business-card.js";
import {
  PERSONAL_CARD_CID,
  personalCardImage,
  personalCardText,
} from "../shared/personal-card.js";
import type { MailDraft } from "../shared/outgoing.js";
import { submittedToday, type MailQueueStatus } from "../shared/mail-queue.js";
import { mailAccountColor, savedMailAccounts, defaultMailAccountColor } from "../shared/mail-accounts.js";
import type { SenderAccount, Settings } from "../shared/domain.js";
export class Mailer {
  private running = false;
  private nextAt = 0;
  private timer?: ReturnType<typeof setInterval>;
  private testing = false;
  private scheduleDay = "";
  private scheduleBatchTarget = 0;
  constructor(
    private store: Store,
    private resolveProxy: SystemProxyResolver,
    private codexGmail?: CodexGmailService,
    private googleGmail?: GoogleGmailService,
    private onQueueComplete?: () => void,
  ) {
    const last = store.get().audit.find((a) => a.action === "提交发送");
    if (last)
      this.nextAt =
        new Date(last.at).getTime() +
        (store.settings?.() ?? store.get().settings).intervalSeconds * 1000;
  }
  start() {
    this.timer = setInterval(() => {
      void this.tick().catch((e) => {
        console.error("Queue persistence error", e);
      });
    }, 1500);
  }
  stop() {
    clearInterval(this.timer);
  }
  /** Saved accounts that can send without changing the inbox's active identity. */
  senderAccounts(): SenderAccount[] {
    const settings = this.settings();
    const senders: SenderAccount[] = [];
    const active = this.activeSenderEmail(settings);
    for (const account of savedMailAccounts(settings)) {
      if (account.smtpUser && account.smtpPasswordSet)
        senders.push({
          id: `smtp:${account.id}`,
          email: account.smtpUser,
          transport: "smtp",
          label: `${account.smtpUser} · ${account.smtpHost}`,
          color: mailAccountColor(account),
          active: account.smtpUser.toLowerCase() === active?.toLowerCase(),
        });
    }
    for (const email of this.googleGmail?.senderAccounts() ?? [])
      senders.push({
        id: `google:${email.toLowerCase()}`,
        email,
        transport: "google-api",
        label: `${email} · Google Gmail`,
        color: defaultMailAccountColor(`google:${email.toLowerCase()}`),
        active: email.toLowerCase() === active?.toLowerCase(),
      });
    const codex = this.codexGmail?.status();
    if (codex?.connected && codex.email)
      senders.push({
        id: `codex:${codex.email.toLowerCase()}`,
        email: codex.email,
        transport: "codex-gmail",
        label: `${codex.email} · Codex Gmail`,
        color: defaultMailAccountColor(`codex:${codex.email.toLowerCase()}`),
        active: codex.email.toLowerCase() === active?.toLowerCase(),
      });
    return senders;
  }
  private settings() {
    return this.store.settings?.() ?? this.store.get().settings;
  }
  private activeSenderEmail(settings = this.settings()) {
    if (settings.mailTransport === "google-api")
      return this.googleGmail?.status().email;
    if (settings.mailTransport === "codex-gmail")
      return this.codexGmail?.status().email;
    return settings.smtpUser;
  }
  private sender(id?: string, email?: string) {
    const normalized = email?.toLowerCase();
    const senders = this.senderAccounts();
    if (!id && !normalized) {
      const settings = this.settings();
      const activeEmail =
        settings.mailTransport === "google-api"
          ? this.googleGmail?.status().email
          : settings.mailTransport === "codex-gmail"
            ? this.codexGmail?.status().email
            : settings.smtpUser;
      return (
        senders.find(
          (sender) => sender.email.toLowerCase() === activeEmail?.toLowerCase(),
        ) ?? senders[0]
      );
    }
    return senders.find(
      (sender) =>
        (id && sender.id === id) ||
        (!id && normalized && sender.email.toLowerCase() === normalized),
    );
  }
  /** Live counters for 发送中心; read-only, never changes queue behaviour. */
  status(): MailQueueStatus {
    const state = this.store.get();
    // Queues now retain their selected sender, so all scheduled accounts are
    // counted rather than only whichever inbox happens to be open.
    const queued = state.customers.filter(
      (customer) => customer.status === "queued",
    ).length;
    const nextAt =
      this.running || queued === 0
        ? 0
        : this.scheduleNextAt(state, this.nextAt);
    return {
      nextAt,
      intervalSeconds: state.settings.intervalSeconds,
      dailySent: submittedToday(state),
      dailyLimit: state.settings.dailyLimit,
      queued,
      paused: state.queuePaused,
      sending: this.running,
    };
  }
  private scheduleNextAt(state: ReturnType<Store["get"]>, fallback: number) {
    if (!state.settings.sendScheduleEnabled) return fallback;
    const now = new Date();
    const [hours, minutes] = (state.settings.sendScheduleTime || "20:00")
      .split(":")
      .map(Number);
    const start = new Date(now);
    start.setHours(hours || 0, minutes || 0, 0, 0);
    const today = start.toDateString();
    if (this.scheduleDay !== today) {
      this.scheduleDay = today;
      this.scheduleBatchTarget = 0;
    }
    const sent = this.scheduledSentToday(state, start);
    const target = this.batchTarget(state);
    if (now < start) return start.getTime();
    if (sent >= target) {
      const tomorrow = new Date(start);
      tomorrow.setDate(tomorrow.getDate() + 1);
      return tomorrow.getTime();
    }
    return fallback;
  }
  private scheduledSentToday(state: ReturnType<Store["get"]>, start: Date) {
    const day = start.toDateString();
    return state.audit.filter(
      (entry) =>
        entry.action === "提交发送" &&
        new Date(entry.at).toDateString() === day &&
        new Date(entry.at).getTime() >= start.getTime(),
    ).length;
  }
  private batchTarget(state: ReturnType<Store["get"]>) {
    if (this.scheduleBatchTarget > 0) return this.scheduleBatchTarget;
    const min = Math.max(1, state.settings.sendBatchMin ?? 10);
    const max = Math.max(min, state.settings.sendBatchMax ?? 20);
    this.scheduleBatchTarget =
      min + Math.floor(Math.random() * (max - min + 1));
    return this.scheduleBatchTarget;
  }
  private canSendScheduled(state: ReturnType<Store["get"]>) {
    if (!state.settings.sendScheduleEnabled) return true;
    const now = new Date();
    const [hours, minutes] = (state.settings.sendScheduleTime || "20:00")
      .split(":")
      .map(Number);
    const start = new Date(now);
    start.setHours(hours || 0, minutes || 0, 0, 0);
    const today = start.toDateString();
    if (this.scheduleDay !== today) {
      this.scheduleDay = today;
      this.scheduleBatchTarget = 0;
    }
    return now >= start && this.scheduledSentToday(state, start) < this.batchTarget(state);
  }
  private async transport(
    s = this.settings(),
    mode: "send" | "test" = "send",
    smtpPassword?: string,
  ) {
    if (s.mailTransport === "google-api") {
      const google = this.googleGmail;
      const email = google?.status().email;
      if (!google || !email || !google.status().connected)
        throw new Error("请先连接 Google 邮箱");
      return {
        transport: {
          verify: () => google.verify(),
          sendMail: (mail: GmailMail) => google.send(mail),
          close: () => {},
        },
        from: email,
        route: { kind: "direct" as const, label: "Google Gmail API" },
      };
    }
    if (s.mailTransport === "codex-gmail") {
      const gmail = this.codexGmail;
      const email = gmail?.status().email;
      if (!gmail || !email || !gmail.status().connected)
        throw new Error("请先连接 Gmail");
      const route = await resolveMailRoute(
        {
          smtpHost: "chatgpt.com",
          smtpPort: 443,
        },
        this.resolveProxy,
      );
      return {
        transport: {
          verify: () => gmail.verify(),
          sendMail: (mail: GmailMail) => gmail.send(mail),
          close: () => {},
        },
        from: email,
        route,
      };
    }
    const pass = smtpPassword ?? this.store.secret("smtp");
    if (!s.smtpHost || !s.smtpUser || !pass)
      throw new Error("请先配置发件邮箱");
    let route = await resolveMailRoute(s, this.resolveProxy);

    // Some local HTTP proxy listeners acknowledge CONNECT yet immediately reset
    // SMTPS traffic. Check the unauthenticated TLS session first so a Zoho
    // account does not fail only after a queued message is submitted.
    if (route.kind !== "direct") {
      const probe = createMailTransport(s, route, undefined, "test");
      try {
        await probe.verify();
      } catch {
        const directRoute = {
          kind: "direct" as const,
          label: `${route.label}（SMTP TLS 不可用，已改用直连）`,
        };
        const directProbe = createMailTransport(s, directRoute, undefined, "test");
        try {
          await directProbe.verify();
          route = directRoute;
        } finally {
          directProbe.close();
        }
      } finally {
        probe.close();
      }
    }
    return {
      transport: createMailTransport(
        s,
        route,
        { user: s.smtpUser, pass },
        mode,
      ),
      route,
      from: s.smtpUser,
    };
  }
  private async transportFor(sender: SenderAccount, mode: "send" | "test" = "send") {
    const state = this.store.get();
    if (sender.transport === "smtp") {
      const accountId = sender.id.slice("smtp:".length);
      const account = savedMailAccounts(state.settings).find(
        (item) => item.id === accountId,
      );
      const password = account && this.store.secret(`mail-account:${account.id}`);
      if (!account || !password) throw new Error("该发件账号已被删除或缺少授权码");
      const settings: Settings = {
        ...state.settings,
        ...account,
        mailTransport: "smtp",
      };
      return this.transport(settings, mode, password);
    }
    if (sender.transport === "google-api") {
      const google = this.googleGmail;
      if (!google || !google.senderAccounts().some((email) => email.toLowerCase() === sender.email.toLowerCase()))
        throw new Error("请先重新连接此 Google 邮箱");
      return {
        transport: {
          verify: () => google.verifyAccount(sender.email),
          sendMail: (mail: GmailMail) => google.sendFrom(sender.email, mail),
          close: () => {},
        },
        from: sender.email,
        route: { kind: "direct" as const, label: "Google Gmail API" },
      };
    }
    if (sender.transport === "codex-gmail") {
      const gmail = this.codexGmail;
      const status = gmail?.status();
      if (!gmail || !status?.connected || status.email?.toLowerCase() !== sender.email.toLowerCase())
        throw new Error("请先重新连接此 Codex Gmail 邮箱");
      return {
        transport: {
          verify: () => gmail.verify(),
          sendMail: (mail: GmailMail) => gmail.send(mail),
          close: () => {},
        },
        from: sender.email,
        route: { kind: "direct" as const, label: "Codex Gmail" },
      };
    }
    return this.transport(
      { ...state.settings, mailTransport: sender.transport },
      mode,
    );
  }
  async test() {
    if (this.testing) throw new Error("已有邮箱连接测试正在进行，请等待结果");
    this.testing = true;
    const started = Date.now();
    const settings = this.settings();
    try {
      const { transport: t, route } = await this.transport(settings, "test");
      try {
        await t.verify();
        return { route: route.label, elapsedMs: Date.now() - started };
      } catch (error) {
        const detail =
          settings.mailTransport === "codex-gmail"
            ? `Codex Gmail · ${route.label} · ${error instanceof GmailFailure ? error.message : "连接未完成，请重新连接 Gmail"}`
            : `${settings.smtpHost}:${settings.smtpPort} · ${describeMailError(error, route)}`;
        throw new Error(
          `${detail} · ${((Date.now() - started) / 1000).toFixed(1)} 秒`,
        );
      } finally {
        t.close();
      }
    } finally {
      this.testing = false;
    }
  }
  canSendAutomaticDraft() {
    if (this.running || Date.now() < this.nextAt) return false;
    const state = this.store.snapshot?.() ?? this.store.get();
    return !state.demo && submittedToday(state) < state.settings.dailyLimit;
  }
  async sendDraft(id: string, version: number, automatic?: { senderId: string; canSubmit: () => boolean }): Promise<MailDraft> {
    if (this.running) throw new Error("正在发送另一封邮件，请稍候");
    if (Date.now() < this.nextAt)
      throw new Error(
        `请遵守发信间隔，${Math.ceil((this.nextAt - Date.now()) / 1000)} 秒后再确认发送`,
      );
    const initial = this.store.get();
    if (initial.demo) throw new Error("请退出示例工作区后再发送真实邮件");
    const draft = initial.mailDrafts?.find((d) => d.id === id);
    const sender = draft && this.sender(automatic?.senderId, draft.account);
    if (!sender) throw new Error("此草稿的发件账号未保存或已断开，请重新选择账号后保存");
    const useCodex = sender.transport === "codex-gmail";
    if (!draft || draft.account.toLowerCase() !== sender.email.toLowerCase())
      throw new Error("草稿的发件账号无效，请重新选择账号后保存");
    if (
      !draft ||
      draft.version !== version ||
      draft.approvedVersion !== version ||
      draft.status !== "approved"
    )
      throw new Error("请先审核并批准当前版本的草稿");
    validateReadyDraft(draft);
    if (suppressed(initial, draft.to)) throw new Error("此邮箱已禁止联系");
    const dayStart = new Date();
    dayStart.setHours(0, 0, 0, 0);
    if (
      initial.audit.filter(
        (a) => a.action === "提交发送" && new Date(a.at) >= dayStart,
      ).length >= initial.settings.dailyLimit
    )
      throw new Error("已达到今日发送限额");
    this.running = true;
    let submitted = false;
    let transport:
      Awaited<ReturnType<Mailer["transport"]>>["transport"] | undefined;
    try {
      const resolved = useCodex
        ? {
            transport: {
              verify: () => this.codexGmail!.verify(),
              sendMail: (mail: GmailMail) => this.codexGmail!.send(mail),
              close: () => {},
            },
          }
        : await this.transportFor(sender, "send");
      transport = resolved.transport;
      await transport.verify();
      const current = this.store.get(),
        row = current.mailDrafts?.find((d) => d.id === id),
        currentSender = this.sender(sender.id);
      if (
        current.demo ||
        (automatic && !automatic.canSubmit()) ||
        suppressed(current, draft.to) ||
        !currentSender ||
        currentSender.email.toLowerCase() !== draft.account.toLowerCase() ||
        !row ||
        row.version !== version ||
        row.approvedVersion !== version ||
        row.status !== "approved"
      )
        throw new Error("草稿、账号或配置已变化，请重新审核");
      this.store.mutate((s) => {
        const target = s.mailDrafts!.find((d) => d.id === id)!;
        target.status = "sending";
        target.error = undefined;
        target.updatedAt = new Date().toISOString();
        log(s, "提交发送", `手动邮件 ${id} · 版本 ${version}`);
      });
      submitted = true;
      const personalCompany = {
        ...companyForSender(initial, draft.account),
        attachPersonalCard: draft.attachPersonalCard === true,
        personalCardImage: draft.personalCardImage,
      };
      const result = await transport.sendMail({
        from: draft.account,
        to: draft.to,
        subject: draft.subject,
        text:
          draft.body +
          (draft.attachPersonalCard
            ? `\n\n${personalCardText(personalCompany)}`
            : ""),
        ...(draft.attachPersonalCard
          ? {
              html: outreachHtml(
                draft.body,
                personalCompany,
                undefined,
                useCodex
                  ? personalCardImage(personalCompany)
                  : `cid:${PERSONAL_CARD_CID}`,
              ),
              attachments: useCodex
                ? undefined
                : [personalCardAttachment(personalCompany)],
            }
          : {}),
        messageId: `<${crypto.randomUUID()}@intelmail.local>`,
        ...(draft.replyMessageId
          ? { replyMessageId: draft.replyMessageId }
          : {}),
      });
      const resultId =
        result && typeof result === "object"
          ? "id" in result
            ? result.id
            : "messageId" in result
              ? result.messageId
              : undefined
          : undefined;
      if (typeof resultId !== "string" || !resultId)
        throw new GmailFailure("提交结果未获确认，请核查邮箱已发送记录");
      this.store.mutate((s) => {
        const target = s.mailDrafts!.find((d) => d.id === id)!;
        target.status = "sent";
        target.sentAt = new Date().toISOString();
        target.updatedAt = target.sentAt;
        target.providerMessageId = resultId;
        target.approvedVersion = undefined;
        log(s, "手动邮件已发送", `${id} · 服务商邮件 ID ${resultId}`);
      });
    } catch (error) {
      const failure = error as Error & { responseCode?: number; code?: string };
      const definite =
        !submitted ||
        !!(
          failure.responseCode &&
          failure.responseCode >= 400 &&
          failure.responseCode < 500
        ) ||
        ["EAUTH", "EENVELOPE"].includes(failure.code || "");
      this.store.mutate((s) => {
        const target = s.mailDrafts?.find((d) => d.id === id);
        if (
          target &&
          target.version === version &&
          ["approved", "sending"].includes(target.status)
        ) {
          target.status = definite ? "failed" : "uncertain";
          target.approvedVersion = undefined;
          target.error = definite
            ? `发送失败：${failure instanceof GmailFailure ? failure.message : submitted ? "请求未完成，请检查连接后重新审核" : failure.message}`
            : "提交结果不确定，请核查邮箱已发送记录，勿直接重发。";
          target.updatedAt = new Date().toISOString();
          log(s, "手动发送异常", `${id} · ${target.error}`);
        }
        if (submitted) s.queuePaused = true;
      });
      if (!submitted) throw error;
    } finally {
      transport?.close();
      if (submitted)
        this.nextAt = Date.now() + initial.settings.intervalSeconds * 1000;
      this.running = false;
    }
    const result = this.store.get().mailDrafts?.find((d) => d.id === id);
    if (!result) throw new Error("发送记录缺失，请核查邮箱已发送记录");
    return result;
  }
  async tick() {
    if (this.running || Date.now() < this.nextAt || this.store.queueIsPaused?.()) return;
    const state = this.store.get();
    if (state.queuePaused || state.demo) return;
    if (!this.canSendScheduled(state)) return;
    const dayStart = new Date();
    dayStart.setHours(0, 0, 0, 0);
    const submittedToday = state.audit.filter(
      (a) => a.action === "提交发送" && new Date(a.at) >= dayStart,
    ).length;
    if (submittedToday >= state.settings.dailyLimit) return;
    const queued = state.customers.filter((row) => row.status === "queued");
    const c = queued.find((row) =>
      !!this.sender(row.senderAccountId, row.senderAccount),
    );
    if (!c) return;
    const sender = this.sender(c.senderAccountId, c.senderAccount);
    if (!sender) return;
    const useCodex = sender.transport === "codex-gmail";
    const draft = latest(c);
    const approvedCompany = draft?.approvedCompany ?? state.company;
    if (
      c.blocked ||
      suppressed(state, c.email) ||
      !draft ||
      draft.approvedVersion !== draft.version ||
      (draft.approvedRecipient !== undefined &&
        draft.approvedRecipient !== c.email.toLowerCase())
    ) {
      this.store.mutate((s) => {
        const row = s.customers.find((row) => row.id === c.id)!;
        row.status = "review";
        row.error = "审批版本失效或客户禁止联系";
      });
      return;
    }
    this.running = true;
    let submitted = false;
    let providerMessageId: string | undefined;
    let threadId: string | undefined;
    const messageId = `<${crypto.randomUUID()}@${sender.email.split("@")[1] || "intelmail.local"}>`;
    try {
      const { transport: t, from } = await this.transportFor(sender);
      const current = this.store.get();
      const pending = current.customers.find((row) => row.id === c.id);
      if (
        current.queuePaused ||
        !this.sender(sender.id) ||
        !pending ||
        pending.blocked ||
        suppressed(current, pending.email) ||
        (pending.senderAccountId && pending.senderAccountId !== sender.id) ||
        (pending.senderAccount &&
          pending.senderAccount.toLowerCase() !== from.toLowerCase()) ||
        pending.status !== "queued" ||
        latest(pending)?.version !== draft.version ||
        latest(pending)?.approvedVersion !== draft.version
      ) {
        t.close();
        return;
      }
      this.store.mutate((s) => {
        const row = s.customers.find((row) => row.id === c.id)!;
        row.status = "sending";
        row.messageId = messageId;
        (s.sendRecords ??= []).push({
          id: messageId,
          customerId: c.id,
          version: draft.version,
          to: c.email,
          from,
          subject: draft.subject,
          body: draft.body,
          company: structuredClone(approvedCompany),
          submittedAt: new Date().toISOString(),
          status: "sending",
        });
        log(s, "提交发送", messageId, c.id);
      });
      submitted = true;
      try {
        const card = includeBusinessCard(approvedCompany)
          ? useCodex
            ? businessCardDataUrl(approvedCompany, from)
            : `cid:${BUSINESS_CARD_CID}`
          : undefined;
        const html = outreachHtml(
          draft.body,
          approvedCompany,
          card,
          useCodex
            ? personalCardImage(approvedCompany)
            : `cid:${PERSONAL_CARD_CID}`,
        );
        const result: unknown = await t.sendMail({
          from,
          to: c.email,
          envelope: { from, to: [c.email] },
          subject: draft.subject,
          text:
            draft.body +
            (approvedCompany.attachPersonalCard
              ? `\n\n${personalCardText(approvedCompany)}`
              : ""),
          html,
          attachments: useCodex
            ? undefined
            : [
                ...(includeBusinessCard(approvedCompany)
                  ? [outreachAttachment(approvedCompany, from)]
                  : []),
                ...(approvedCompany.attachPersonalCard
                  ? [personalCardAttachment(approvedCompany)]
                  : []),
              ],
          messageId,
        });
        if (
          result &&
          typeof result === "object" &&
          "id" in result &&
          typeof result.id === "string"
        )
          providerMessageId = result.id;
        if (
          result &&
          typeof result === "object" &&
          "threadId" in result &&
          typeof result.threadId === "string"
        )
          threadId = result.threadId;
      } finally {
        t.close();
      }
      this.store.mutate((s) => {
        const row = s.customers.find((row) => row.id === c.id)!;
        row.status = "sent";
        row.senderAccount = from;
        row.senderAccountId = sender.id;
        row.sentAt = new Date().toISOString();
        const record = s.sendRecords?.find((r) => r.id === messageId);
        if (record) {
          record.status = "sent";
          record.sentAt = row.sentAt;
          record.providerMessageId = providerMessageId;
          record.threadId = threadId;
        }
        row.workflow = {
          stage: "contacted",
          tags: [],
          owner: "",
          nextFollowUp: "",
          notes: "",
          ...row.workflow,
        };
        if (row.workflow.stage === "lead") row.workflow.stage = "contacted";
        if (providerMessageId) row.providerMessageId = providerMessageId;
        row.error = undefined;
        log(
          s,
          "已发送",
          providerMessageId
            ? `${messageId} · 服务商邮件 ID ${providerMessageId}`
            : messageId,
          c.id,
        );
      });
      // Notify only after all scheduled accounts have drained.
      const queueDrained = !this.store
        .get()
        .customers.some((row) => row.status === "queued");
      if (queueDrained) {
        try {
          this.onQueueComplete?.();
        } catch {
          /* Notification failures must never affect delivery. */
        }
      }
    } catch (error) {
      const e = error as Error & { responseCode?: number; code?: string };
      // Once DATA may have reached the provider, never auto-resubmit on a timeout.
      const definite =
        !submitted ||
        (e.responseCode && e.responseCode >= 400) ||
        ["EAUTH", "EENVELOPE"].includes(e.code ?? "");
      this.store.mutate((s) => {
        const row = s.customers.find((row) => row.id === c.id)!;
        row.status = definite ? "failed" : "uncertain";
        const record = s.sendRecords?.find((r) => r.id === messageId);
        if (record) record.status = row.status;
        row.error = definite
          ? `发送失败：${e.message}`
          : "提交结果不确定，请核查邮箱已发送记录，勿直接重试。";
        log(s, "发送异常", row.error, c.id);
        s.queuePaused = true;
      });
    } finally {
      this.nextAt = Date.now() + state.settings.intervalSeconds * 1000;
      this.running = false;
    }
  }
}
