import {
  createMailTransport,
  describeMailError,
  resolveMailRoute,
  type SystemProxyResolver,
} from "./mail/network.js";
import { readyForSubmission, sameProfile } from "../shared/mail/approval.js";
import { suppressed } from "../shared/workspace.js";
import { companyForSender, latest, log } from "../shared/domain.js";
import type { Store } from "./store.js";
import { GmailFailure, type GmailMail } from "./mail/types.js";
import type { GoogleGmailService } from "./mailbox/google-gmail.js";
import { validateReadyDraft } from "./mail/drafts.js";
import {
  BUSINESS_CARD_CID,
  outreachAttachment,
  outreachHtml,
  personalCardAttachment,
} from "./mail/signature.js";
import { includeBusinessCard } from "../shared/mail/business-card.js";
import {
  PERSONAL_CARD_CID,
  personalCardText,
} from "../shared/mail/personal-card.js";
import type { MailDraft } from "../shared/mail/outgoing.js";
import {
  isMailQueuePaused,
  submittedToday,
  type MailQueueStatus,
} from "../shared/mail/queue.js";
import {
  mailAccountColor,
  savedMailAccounts,
  defaultMailAccountColor,
} from "../shared/mail/accounts.js";
import type { AppState, SenderAccount, Settings } from "../shared/domain.js";
import { classifySendFailure } from "./mail/send-failure.js";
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
    private googleGmail?: GoogleGmailService,
    private onQueueComplete?: () => void,
  ) {
    const initialState = store.snapshot?.() ?? store.get();
    const last = initialState.audit.find((a) => a.action === "提交发送");
    if (last)
      this.nextAt =
        new Date(last.at).getTime() +
        (store.settings?.() ?? initialState.settings).intervalSeconds * 1000;
  }
  isBusy() {
    return this.running || this.testing;
  }
  private readState(): AppState {
    return this.store.snapshot?.() ?? this.store.get();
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
    return senders;
  }
  private settings() {
    return this.store.settings?.() ?? this.store.get().settings;
  }
  private activeSenderEmail(settings = this.settings()) {
    if (settings.mailTransport === "google-api")
      return this.googleGmail?.status().email;
    return settings.smtpUser;
  }
  private sender(id?: string, email?: string, senders = this.senderAccounts()) {
    const normalized = email?.toLowerCase();
    if (!id && !normalized) {
      const settings = this.settings();
      const activeEmail =
        settings.mailTransport === "google-api"
          ? this.googleGmail?.status().email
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
  private pauseSender(
    state: AppState,
    sender: SenderAccount,
    reason: string,
    temporary = false,
  ) {
    const senders = (state.pausedMailSenders ??= {});
    const attempts = (senders[sender.id]?.attempts ?? 0) + 1;
    senders[sender.id] = {
      email: sender.email,
      reason,
      ...(temporary ? { attempts, retryAt: this.retryTime(attempts) } : {}),
    };
  }
  private retryTime(attempts: number) {
    return (
      Date.now() +
      Math.min(15 * 60_000, 30_000 * 2 ** Math.min(attempts - 1, 5))
    );
  }
  private scheduledRows(state: AppState) {
    const senders = this.senderAccounts();
    const { firstSendAt, retryAt } = this.sendWindows(state);
    return state.customers
      .filter((row) => row.status === "queued")
      .flatMap((row) => {
        const sender = this.sender(
          row.senderAccountId,
          row.senderAccount,
          senders,
        );
        if (!sender) return [];
        const pause = state.pausedMailSenders?.[sender.id];
        if (pause && !pause.retryAt) return [];
        return [
          {
            row,
            sender,
            nextAt: Math.max(
              this.nextAt,
              pause?.retryAt ?? 0,
              row.sendRetry?.nextAt ?? 0,
              row.sendRetry ? retryAt : firstSendAt,
            ),
          },
        ];
      });
  }
  /** Live counters for 发送中心; read-only, never changes queue behaviour. */
  status(): MailQueueStatus {
    const state = this.readState();
    // Queues now retain their selected sender, so all scheduled accounts are
    // counted rather than only whichever inbox happens to be open.
    const pending = state.customers.filter(
      (customer) => customer.status === "queued",
    );
    const scheduled = this.scheduledRows(state);
    const nextAt =
      isMailQueuePaused(state) || this.running || !scheduled.length
        ? 0
        : scheduled.reduce(
            (earliest, row) => Math.min(earliest, row.nextAt),
            Infinity,
          );
    return {
      nextAt,
      intervalSeconds: state.settings.intervalSeconds,
      dailySent: submittedToday(state),
      dailyLimit: state.settings.dailyLimit,
      queued: pending.length,
      readyQueued: scheduled.length,
      retryQueued: pending.filter((row) => row.sendRetry).length,
      paused: isMailQueuePaused(state),
      sending: this.running,
    };
  }
  private sendWindows(state: AppState) {
    const now = new Date();
    const enabled = state.settings.sendScheduleEnabled;
    const [hours, minutes] = enabled
      ? (state.settings.sendScheduleTime || "20:00").split(":").map(Number)
      : [0, 0];
    const start = new Date(now);
    start.setHours(hours, minutes, 0, 0);
    const tomorrow = new Date(start);
    tomorrow.setDate(tomorrow.getDate() + 1);
    if (submittedToday(state, now) >= state.settings.dailyLimit) {
      return { firstSendAt: tomorrow.getTime(), retryAt: tomorrow.getTime() };
    }
    if (!enabled) return { firstSendAt: 0, retryAt: 0 };
    if (now < start)
      return { firstSendAt: start.getTime(), retryAt: start.getTime() };
    const today = start.toDateString();
    if (this.scheduleDay !== today) {
      this.scheduleDay = today;
      this.scheduleBatchTarget = 0;
    }
    const firstSendAt =
      this.scheduledSentToday(state, start) >= this.batchTarget(state)
        ? tomorrow.getTime()
        : 0;
    return { firstSendAt, retryAt: 0 };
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
        const directProbe = createMailTransport(
          s,
          directRoute,
          undefined,
          "test",
        );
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
  private async transportFor(
    sender: SenderAccount,
    mode: "send" | "test" = "send",
  ) {
    const state = this.readState();
    if (sender.transport === "smtp") {
      const accountId = sender.id.slice("smtp:".length);
      const account = savedMailAccounts(state.settings).find(
        (item) => item.id === accountId,
      );
      const password =
        account && this.store.secret(`mail-account:${account.id}`);
      if (!account || !password)
        throw new Error("该发件账号已被删除或缺少授权码");
      const settings: Settings = {
        ...state.settings,
        ...account,
        mailTransport: "smtp",
      };
      return this.transport(settings, mode, password);
    }
    if (sender.transport === "google-api") {
      const google = this.googleGmail;
      if (
        !google ||
        !google
          .senderAccounts()
          .some((email) => email.toLowerCase() === sender.email.toLowerCase())
      )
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
          settings.mailTransport === "google-api"
            ? `Google Gmail API · ${error instanceof GmailFailure ? error.message : "连接未完成，请重新连接 Google 邮箱"}`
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
    return (
      !state.demo &&
      !state.automaticMailPaused &&
      submittedToday(state) < state.settings.dailyLimit
    );
  }
  async sendDraft(
    id: string,
    version: number,
    automatic?: { senderId: string; canSubmit: () => boolean },
  ): Promise<MailDraft> {
    if (this.running) throw new Error("正在发送另一封邮件，请稍候");
    if (Date.now() < this.nextAt)
      throw new Error(
        `请遵守发信间隔，${Math.ceil((this.nextAt - Date.now()) / 1000)} 秒后再确认发送`,
      );
    const initial = this.readState();
    if (automatic && (initial.automaticMailPaused || !automatic.canSubmit()))
      throw new Error("自动发送已暂停");
    if (initial.demo) throw new Error("请退出示例工作区后再发送真实邮件");
    const draft = initial.mailDrafts?.find((d) => d.id === id);
    const sender =
      draft &&
      this.sender(draft.senderAccountId ?? automatic?.senderId, draft.account);
    if (!sender)
      throw new Error("此草稿的发件账号未保存或已断开，请重新选择账号后保存");
    const paused = initial.pausedMailSenders?.[sender.id];
    if (paused && (!paused.retryAt || paused.retryAt > Date.now()))
      throw new Error(`发件账号暂不可用：${paused.reason}`);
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
    let connected = false;
    const manualSendId = `<${crypto.randomUUID()}@intelmail.local>`;
    let transport:
      Awaited<ReturnType<Mailer["transport"]>>["transport"] | undefined;
    try {
      const resolved = await this.transportFor(sender, "send");
      transport = resolved.transport;
      await transport.verify();
      connected = true;
      const current = this.readState(),
        row = current.mailDrafts?.find((d) => d.id === id),
        currentSender = this.sender(sender.id);
      if (
        current.demo ||
        (automatic &&
          (current.automaticMailPaused || !automatic.canSubmit())) ||
        submittedToday(current) >= current.settings.dailyLimit ||
        suppressed(current, draft.to) ||
        !currentSender ||
        currentSender.email.toLowerCase() !== draft.account.toLowerCase() ||
        resolved.from.toLowerCase() !== draft.account.toLowerCase() ||
        !row ||
        row.archivedAt ||
        row.account !== draft.account ||
        row.to !== draft.to ||
        row.subject !== draft.subject ||
        row.body !== draft.body ||
        row.senderAccountId !== draft.senderAccountId ||
        row.attachPersonalCard !== draft.attachPersonalCard ||
        row.personalCardImage !== draft.personalCardImage ||
        row.replyInternetMessageId !== draft.replyInternetMessageId ||
        row.replyThreadId !== draft.replyThreadId ||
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
      const personalCompany = {
        ...companyForSender(initial, draft.account),
        attachPersonalCard: draft.attachPersonalCard === true,
        personalCardImage: draft.personalCardImage,
      };
      const submittedAt = new Date().toISOString();
      const message = {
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
                `cid:${PERSONAL_CARD_CID}`,
              ),
              attachments: [personalCardAttachment(personalCompany)],
            }
          : {}),
        messageId: manualSendId,
        ...(draft.replyMessageId
          ? { replyMessageId: draft.replyMessageId }
          : {}),
        ...(draft.replyInternetMessageId
          ? {
              replyInternetMessageId: draft.replyInternetMessageId,
              inReplyTo: draft.replyInternetMessageId,
              references: [draft.replyInternetMessageId],
            }
          : {}),
        ...(draft.replyThreadId ? { replyThreadId: draft.replyThreadId } : {}),
      };
      if (draft.customerId)
        this.store.mutate((s) => {
          (s.sendRecords ??= []).push({
            id: manualSendId,
            customerId: draft.customerId!,
            mailDraftId: draft.id,
            senderAccountId: sender.id,
            version,
            from: draft.account,
            to: draft.to,
            subject: message.subject,
            body: message.text,
            attachmentNames: message.attachments?.map((item) =>
              String(item.filename),
            ),
            submittedAt,
            status: "sending",
            company: personalCompany.attachPersonalCard
              ? {
                  ...personalCompany,
                  attachBusinessCard: false,
                  cardImage: undefined,
                }
              : undefined,
          });
        });
      submitted = true;
      const result = await transport.sendMail(message);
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
        const record = s.sendRecords?.find((row) => row.id === manualSendId);
        if (record)
          Object.assign(record, {
            status: "sent",
            sentAt: target.sentAt,
            providerMessageId: resultId,
            threadId:
              "threadId" in result && typeof result.threadId === "string"
                ? result.threadId
                : draft.replyThreadId,
          });
        if (s.pausedMailSenders) delete s.pausedMailSenders[sender.id];
        log(s, "手动邮件已发送", `${id} · 服务商邮件 ID ${resultId}`);
      });
    } catch (error) {
      // A deliberate stop during verification has not submitted anything. Retain
      // the approved draft and pending job so a later resume can continue safely.
      if (
        automatic &&
        !submitted &&
        (this.readState().automaticMailPaused || !automatic.canSubmit())
      )
        throw error;
      const failure = classifySendFailure(
        error,
        submitted,
        sender.transport === "smtp",
      );
      this.store.mutate((s) => {
        const target = s.mailDrafts?.find((d) => d.id === id);
        if (
          target &&
          target.version === version &&
          ["approved", "sending"].includes(target.status)
        ) {
          target.status = failure.uncertain ? "uncertain" : "failed";
          target.approvedVersion = undefined;
          target.error = failure.uncertain
            ? `${failure.reason}。请核查邮箱已发送记录，勿直接重发。`
            : `发送失败：${failure.reason}`;
          target.updatedAt = new Date().toISOString();
          const record = s.sendRecords?.find((row) => row.id === manualSendId);
          if (record)
            Object.assign(record, {
              status: target.status,
              failureReason: target.error,
            });
          else if (draft.customerId)
            (s.sendRecords ??= []).push({
              id: manualSendId,
              customerId: draft.customerId,
              mailDraftId: draft.id,
              senderAccountId: sender.id,
              version,
              from: draft.account,
              to: draft.to,
              subject: draft.subject,
              body: draft.body,
              submittedAt: target.updatedAt,
              status: target.status,
              failureReason: target.error,
            });
          log(s, "手动发送异常", `${id} · ${target.error}`);
        }
        if (!connected || failure.account)
          this.pauseSender(s, sender, failure.reason, failure.temporary);
      });
      if (!submitted) throw error;
    } finally {
      transport?.close();
      if (submitted)
        this.nextAt = Date.now() + initial.settings.intervalSeconds * 1000;
      this.running = false;
    }
    const result = this.readState().mailDrafts?.find((d) => d.id === id);
    if (!result) throw new Error("发送记录缺失，请核查邮箱已发送记录");
    return structuredClone(result);
  }
  async tick() {
    if (
      this.running ||
      Date.now() < this.nextAt ||
      this.store.queueIsPaused?.()
    )
      return;
    const state = this.readState();
    if (isMailQueuePaused(state) || state.demo) return;
    const now = Date.now();
    const eligible = this.scheduledRows(state).filter(
      (entry) => entry.nextAt <= now,
    );
    const next =
      eligible.find(({ row }) => !row.sendRetry) ??
      eligible.reduce<(typeof eligible)[number] | undefined>(
        (first, entry) =>
          !first || entry.nextAt < first.nextAt ? entry : first,
        undefined,
      );
    if (!next) return;
    const { row: c, sender } = next;
    const draft = latest(c);
    const approvedCompany = draft?.approvedCompany ?? state.company;
    if (
      c.blocked ||
      suppressed(state, c.email) ||
      !draft ||
      !readyForSubmission(c, draft, sender)
    ) {
      this.store.mutate((s) => {
        const row = s.customers.find((row) => row.id === c.id)!;
        row.status = "review";
        delete row.sendRetry;
        row.error = "审批版本失效或客户禁止联系";
      });
      return;
    }
    this.running = true;
    let submitted = false;
    let transportReady = false;
    let providerMessageId: string | undefined;
    let threadId: string | undefined;
    const messageId = `<${crypto.randomUUID()}@${sender.email.split("@")[1] || "intelmail.local"}>`;
    try {
      const { transport: t, from } = await this.transportFor(sender);
      transportReady = true;
      const current = this.readState();
      const pending = current.customers.find((row) => row.id === c.id);
      const senderPause = current.pausedMailSenders?.[sender.id];
      const currentSender = this.sender(sender.id);
      const reviewed = pending && latest(pending);
      if (
        current.demo ||
        isMailQueuePaused(current) ||
        submittedToday(current) >= current.settings.dailyLimit ||
        (senderPause &&
          (!senderPause.retryAt || senderPause.retryAt > Date.now())) ||
        !currentSender ||
        currentSender.transport !== sender.transport ||
        currentSender.email.toLowerCase() !== sender.email.toLowerCase() ||
        !pending ||
        !reviewed?.approvedCompany ||
        !sameProfile(reviewed.approvedCompany, approvedCompany) ||
        !readyForSubmission(pending, reviewed, currentSender) ||
        pending.email !== c.email ||
        reviewed.createdAt !== draft.createdAt ||
        reviewed.body !== draft.body ||
        reviewed.subject !== draft.subject ||
        pending.blocked ||
        suppressed(current, pending.email) ||
        sender.email.toLowerCase() !== from.toLowerCase() ||
        pending.status !== "queued" ||
        reviewed.version !== draft.version
      ) {
        t.close();
        return;
      }
      try {
        const card = includeBusinessCard(approvedCompany)
          ? `cid:${BUSINESS_CARD_CID}`
          : undefined;
        const html = outreachHtml(
          draft.body,
          approvedCompany,
          card,
          `cid:${PERSONAL_CARD_CID}`,
        );
        const message = {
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
          attachments: [
            ...(includeBusinessCard(approvedCompany)
              ? [outreachAttachment(approvedCompany, from)]
              : []),
            ...(approvedCompany.attachPersonalCard
              ? [personalCardAttachment(approvedCompany)]
              : []),
          ],
          messageId,
        };
        this.store.mutate((s) => {
          const row = s.customers.find((row) => row.id === c.id)!;
          row.status = "sending";
          row.error = undefined;
          row.messageId = messageId;
          delete row.providerMessageId;
          (s.sendRecords ??= []).push({
            id: messageId,
            customerId: c.id,
            version: draft.version,
            to: c.email,
            from,
            senderAccountId: sender.id,
            subject: draft.subject,
            body: message.text,
            attachmentNames: message.attachments?.map((item) =>
              String(item.filename),
            ),
            company: structuredClone(approvedCompany),
            submittedAt: new Date().toISOString(),
            status: "sending",
          });
          log(s, "提交发送", messageId, c.id);
        });
        submitted = true;
        const result: unknown = await t.sendMail(message);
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
        delete row.sendRetry;
        if (s.pausedMailSenders) delete s.pausedMailSenders[sender.id];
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
      const queueDrained = !this.readState().customers.some(
        (row) => row.status === "queued",
      );
      if (queueDrained) {
        try {
          this.onQueueComplete?.();
        } catch {
          /* Notification failures must never affect delivery. */
        }
      }
    } catch (error) {
      const failure = classifySendFailure(
        error,
        submitted,
        sender.transport === "smtp",
      );
      this.store.mutate((s) => {
        const accountUnavailable = !transportReady || failure.account;
        if (accountUnavailable)
          this.pauseSender(s, sender, failure.reason, failure.temporary);
        else if (s.pausedMailSenders?.[sender.id]?.retryAt)
          delete s.pausedMailSenders[sender.id];
        const row = s.customers.find((row) => row.id === c.id);
        if (
          !row ||
          !["queued", "sending"].includes(row.status) ||
          latest(row)?.version !== draft.version ||
          (row.status === "queued" &&
            (row.senderAccountId !== c.senderAccountId ||
              row.email !== c.email))
        )
          return;
        const record = s.sendRecords?.find((r) => r.id === messageId);
        if (record) {
          record.status = failure.uncertain ? "uncertain" : "failed";
          record.failureReason = failure.reason;
        } else
          (s.sendRecords ??= []).push({
            id: messageId,
            customerId: c.id,
            version: draft.version,
            from: sender.email,
            to: c.email,
            senderAccountId: sender.id,
            subject: draft.subject,
            body: draft.body,
            submittedAt: new Date().toISOString(),
            status: "failed",
            failureReason: failure.reason,
          });
        row.messageId = messageId;
        delete row.providerMessageId;
        row.status = failure.uncertain
          ? "uncertain"
          : accountUnavailable || failure.temporary
            ? "queued"
            : "failed";
        const detail = failure.uncertain
          ? `${failure.reason}。请核查邮箱已发送记录，勿直接重试。`
          : `发送失败：${failure.reason}`;
        if (row.status === "queued" && failure.temporary) {
          const attempts = (row.sendRetry?.attempts ?? 0) + 1;
          row.sendRetry = { attempts, nextAt: this.retryTime(attempts) };
        } else delete row.sendRetry;
        row.error =
          row.status !== "queued" || row.sendRetry ? detail : undefined;
        log(
          s,
          row.sendRetry ? "发送暂时失败，等待补发" : "发送异常",
          detail,
          c.id,
        );
      });
    } finally {
      this.nextAt = Date.now() + state.settings.intervalSeconds * 1000;
      this.running = false;
    }
  }
}
