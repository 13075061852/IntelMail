import { cloneValue, editWorkspace, plain, findRow } from "./state-edit.js";
import { draftSignOff } from "./mail/signature.js";
import { reviewedBody, validRecipient } from "./mail/approval.js";
import { pendingOutreach } from "./mail/resolution.js";
import { mailAccount } from "./mail/accounts.js";
import { log, auditBatch } from "./audit.js";
import { defaultWorkflow, suppressed, suppressionIndex } from "./workspace.js";
import { changeProfile, customerInput } from "./customers/profile.js";
import { mergeCustomers } from "./customers/import.js";
import {
  customerRevision,
  submitting,
  validateDeletion,
} from "./customers/review.js";
import type { Draft, Customer, Settings, AppState, Command } from "./models.js";
import { demoState } from "./defaults.js";

export { customerInput };
export { defaultCompany, emptyState, demoState } from "./defaults.js";
export type * from "./models.js";
export type { Bridge } from "./bridge.js";

export const latest = (c: Customer) => c.drafts.at(-1);
export const nextDraftVersion = (c: Customer) =>
  Math.max(latest(c)?.version ?? 0, c.archivedDrafts?.at(-1)?.version ?? 0) + 1;
/** Sender-specific company identity, with the original global profile as fallback. */
export const companyForSender = (state: AppState, account?: string) =>
  (account && state.companyProfiles?.[account.toLowerCase()]) || state.company;
/** Give each sender its own initial copy before the profile is ever edited. */
export function seedCompanyProfiles(
  state: AppState,
  accounts: readonly string[],
) {
  let changed = false;
  const profiles = { ...(state.companyProfiles ?? {}) };
  for (const email of accounts) {
    const key = email.trim().toLowerCase();
    if (!key || profiles[key]) continue;
    profiles[key] = cloneValue(state.company);
    changed = true;
  }
  if (changed) state.companyProfiles = profiles;
  return changed;
}
const now = () => new Date().toISOString();
/**
 * Whether an approved outreach can wait in the send queue right away.
 * Demo workspaces, blocked customers, missing addresses and unconfigured
 * senders stay out of the queue instead of failing the approval.
 */
export function queueable(
  state: AppState,
  c: Customer,
  d?: Draft,
  selectedSenderId?: string,
  isBlocked = (email: string) => suppressed(state, email),
) {
  if (
    state.demo ||
    c.blocked ||
    isBlocked(c.email) ||
    !d ||
    d.approvedVersion !== d.version
  )
    return false;
  if (!validRecipient(c.email) || c.id.startsWith("demo-") || d.identityChanged)
    return false;
  if (selectedSenderId) return true;
  const s = state.settings;
  return (
    s.mailTransport === "google-api" ||
    (!!s.smtpHost && !!s.smtpUser && !!s.smtpPasswordSet)
  );
}
const editable = (c: Customer) =>
  !["queued", "sending", "sent", "uncertain"].includes(c.status);
export { log };
export function applySettings(
  previous: Settings,
  command: Extract<Command, { type: "settings" }>,
): Settings {
  if (command.settings.intervalSeconds < 10 || command.settings.dailyLimit < 1)
    throw new Error("发送间隔至少 10 秒，每日限额至少 1 封");
  const concurrency = command.settings.generationConcurrency ?? 3;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 5)
    throw new Error("同时分析客户数必须为 1–5");
  const scheduleTime = command.settings.sendScheduleTime ?? "20:00";
  const batchMin = command.settings.sendBatchMin ?? 10;
  const batchMax = command.settings.sendBatchMax ?? 20;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(scheduleTime))
    throw new Error("定时发送时间格式应为 HH:MM");
  if (
    !Number.isInteger(batchMin) ||
    !Number.isInteger(batchMax) ||
    batchMin < 1 ||
    batchMax < batchMin ||
    batchMax > 1000
  )
    throw new Error("批量发送范围应为 1–1000，且上限不能小于下限");
  return {
    ...command.settings,
    generationConcurrency: concurrency,
    sendScheduleEnabled: command.settings.sendScheduleEnabled === true,
    sendScheduleTime: scheduleTime,
    sendBatchMin: batchMin,
    sendBatchMax: batchMax,
    apiKeySet: previous.apiKeySet || !!command.apiKey,
    smtpPasswordSet: previous.smtpPasswordSet || !!command.smtpPassword,
  };
}

export function applyCommand(original: AppState, command: Command): AppState {
  if (command.type === "import") return mergeCustomers(original, command);
  return editWorkspace(original, (s) => {
    executeCommand(s, command);
  });
}
function selectedCustomers(s: AppState, ids: string[]) {
  const wanted = new Set(ids);
  if (wanted.size !== ids.length)
    throw new Error("所选客户有重复，请刷新后重试");
  const selected = new Map<string, Customer>();
  const rows = plain(s.customers);
  for (let i = 0; i < rows.length && selected.size < wanted.size; i++)
    if (wanted.has(rows[i].id)) selected.set(rows[i].id, s.customers[i]);
  return selected;
}
function executeCommand(
  s: AppState,
  command: Exclude<Command, { type: "import" }>,
) {
  if (command.type === "template-save") {
    const rows = s.emailTemplates ?? [];
    const index = rows.findIndex((t) => t.id === command.template.id);
    if (index < 0 && rows.length >= 100)
      throw new Error("最多保存 100 个邮件模板");
    const template = { ...command.template, updatedAt: now() };
    if (index < 0) rows.unshift(template);
    else rows[index] = template;
    s.emailTemplates = rows;
    return s;
  }
  if (command.type === "template-delete") {
    s.emailTemplates = (s.emailTemplates ?? []).filter(
      (t) => t.id !== command.id,
    );
    return s;
  }
  if (command.type === "mail-account-delete") {
    if (mailAccount(s.settings).id === command.id)
      throw new Error("请先切换到其他账户，再删除当前账户");
    const before = s.settings.mailAccounts?.length ?? 0;
    s.settings.mailAccounts = (s.settings.mailAccounts ?? []).filter(
      (account) => account.id !== command.id,
    );
    if (s.settings.mailAccounts.length === before)
      throw new Error("邮箱账户不存在或已删除");
    if (s.pausedMailSenders) delete s.pausedMailSenders[`smtp:${command.id}`];
    log(s, "删除邮箱账户", command.id);
    return s;
  }
  if (command.type === "contact-rule") {
    const email = command.email.trim().toLowerCase();
    s.contactRules = (s.contactRules ?? []).filter((r) => r.email !== email);
    if (!command.remove)
      s.contactRules.push({
        email,
        reason: command.reason,
        note: command.note,
        at: now(),
      });
    for (const c of s.customers.filter(
      (c) => c.email.toLowerCase() === email,
    )) {
      if (c.status === "sending") throw new Error("邮件正在提交，请稍后修改");
      c.blocked = !command.remove;
      if (c.blocked && c.status === "queued") c.status = "approved";
    }
    log(
      s,
      command.remove ? "解除联系限制" : "禁止联系",
      `${email} · ${command.reason} · ${command.note}`,
    );
    return s;
  }
  if (command.type === "customer-workflow") {
    const c = findRow(s.customers, (c) => c.id === command.id);
    if (!c) throw new Error("客户不存在");
    c.workflow = command.workflow;
    log(s, "客户跟进更新", c.name, c.id);
    return s;
  }
  if (command.type === "resolve-send") {
    const c = findRow(s.customers, (c) => c.id === command.id);
    if (!c || !["uncertain", "failed"].includes(c.status))
      throw new Error("仅可核查异常邮件");
    if (!command.note.trim()) throw new Error("请填写核查依据");
    const record = pendingOutreach(s, c);
    if (
      command.attemptId !== undefined &&
      command.attemptId !== (record?.id ?? null)
    )
      throw new Error("发送记录已更新，请重新核查");
    if (record) {
      record.resolution = {
        outcome: command.outcome,
        note: command.note.trim(),
        at: now(),
      };
      record.status = command.outcome === "sent" ? "sent" : "failed";
      if (command.outcome === "sent") {
        record.sentAt ??= record.submittedAt || now();
        delete record.failureReason;
      }
    }
    c.status = command.outcome === "sent" ? "sent" : "review";
    if (command.outcome === "sent") c.sentAt ??= record?.submittedAt ?? now();
    c.error = undefined;
    if (latest(c)) latest(c)!.approvedVersion = undefined;
    log(
      s,
      "人工核查",
      `${command.outcome === "sent" ? "确认已发送" : "确认未发送，重新审批"} · ${command.note}`,
      c.id,
    );
    return s;
  }
  if (command.type === "follow-up") {
    const c = findRow(s.customers, (c) => c.id === command.id);
    if (!c || c.status !== "sent" || c.blocked || suppressed(s, c.email))
      throw new Error("当前客户不能创建跟进");
    c.status = "new";
    c.workflow = { ...defaultWorkflow, ...c.workflow, nextFollowUp: "" };
    c.error = undefined;
    log(s, "创建跟进", "下一轮邮件需要重新生成和审批", c.id);
    return s;
  }
  if (command.type === "clearDemo") {
    if (!s.demo) throw new Error("真实工作区不可通过此操作清空");
    s.customers = s.customers.filter((c) => !c.id.startsWith("demo-"));
    s.demo = false;
    return s;
  }
  if (command.type === "demo") {
    if (s.customers.length) throw new Error("请在空工作区载入示例");
    s.customers = demoState().customers;
    s.demo = true;
    return s;
  }
  if (command.type === "company") {
    if (command.account)
      (s.companyProfiles ??= {})[command.account.toLowerCase()] = cloneValue(
        command.company,
      );
    else s.company = command.company;
    return s;
  }
  if (command.type === "settings") {
    s.settings = applySettings(s.settings, command);
    return s;
  }
  if (command.type === "pause-automatic") {
    s.automaticMailPaused = command.paused;
    log(
      s,
      command.paused ? "暂停全部自动发送" : "恢复自动发送",
      "开发信队列和订阅感谢信仍遵循各自设置",
    );
    return s;
  }
  if (command.type === "pause") {
    s.queuePaused = command.paused;
    s.manualQueuePaused = command.paused;
    return s;
  }
  if (command.type === "resume-mail-sender") {
    if (s.pausedMailSenders) delete s.pausedMailSenders[command.id];
    return s;
  }
  if (command.type === "customer-edit") {
    const c = findRow(s.customers, (row) => row.id === command.id);
    if (!c) throw new Error("客户不存在或已被删除");
    if (submitting(c.status))
      throw new Error("这封邮件正在排队或发送中，请先取消再修改资料");
    if (customerRevision(plain(c)) !== command.expected)
      throw new Error("客户资料已经变化，请关闭后重新编辑");
    const next = customerInput.parse(command.customer);
    if (
      ["sent", "uncertain"].includes(c.status) &&
      latest(c) &&
      !s.sendRecords?.some((r) => r.customerId === c.id)
    ) {
      const draft = latest(c)!;
      (s.sendRecords ??= []).push({
        legacy: true,
        id: c.messageId || `legacy-${c.id}`,
        customerId: c.id,
        version: draft.version,
        to: c.email,
        from: c.senderAccount || "",
        subject: draft.subject,
        body: draft.body,
        submittedAt: c.sentAt || "",
        sentAt: c.sentAt,
        status: c.status as "sent" | "uncertain",
        providerMessageId: c.providerMessageId,
      });
    }
    const email = next.email.toLowerCase();
    if (
      email &&
      plain(s.customers).some(
        (row) =>
          row.id !== c.id && row.email && row.email.toLowerCase() === email,
      )
    )
      throw new Error("这个邮箱已被其他客户使用");
    if (c.email.toLowerCase() !== email)
      c.blocked = c.blocked || suppressed(s, next.email);
    changeProfile(c, next);
    log(s, "编辑客户", `${c.name || c.email || c.id} 的资料已更新`, c.id);
    return s;
  }
  if (command.type === "customer-delete" || command.type === "draft-delete") {
    const rows = plain(s.customers);
    const indices = validateDeletion(rows, command.ids, command.expected);
    if (command.type === "customer-delete") {
      s.customers = rows.filter((row) => !indices.has(row.id));
      log(s, "删除客户", `已删除 ${indices.size} 位客户`);
      return s;
    }
    const audit = auditBatch();
    const byId = selectedCustomers(s, command.ids);
    for (const id of command.ids) {
      const c = byId.get(id);
      if (!c) throw new Error("客户不存在");
      if (!["review", "approved"].includes(c.status) || !c.drafts.length)
        throw new Error(`${c.name} 当前没有可删除的开发信`);
      (c.archivedDrafts ??= []).push(...c.drafts);
      c.drafts = [];
      c.status = "new";
      audit.record("删除开发信", c.name, c.id);
    }
    audit.commit(s);
    return s;
  }
  if (command.type === "edit") {
    const c = findRow(s.customers, (c) => c.id === command.id);
    if (!c || !editable(c)) throw new Error("当前邮件不可编辑，请先取消排队");
    if ((latest(c)?.version ?? 0) !== command.expectedVersion)
      throw new Error("邮件版本已变化，请保留你的修改并核对最新版本");
    if (!command.subject.trim() || !command.body.trim())
      throw new Error("主题和正文不能为空");
    c.drafts.push({
      origin: {
        kind: "manual",
        previousVersion: latest(c)?.version,
        signOff: draftSignOff(latest(c)),
      },
      ...(latest(c)?.identityChanged ? { identityChanged: true } : {}),
      company: latest(c)?.company ? cloneValue(latest(c)!.company) : undefined,
      subject: command.subject,
      body: command.body,
      version: nextDraftVersion(c),
      createdAt: now(),
    });
    c.status = "review";
    log(s, "编辑", `版本 ${latest(c)!.version}`, c.id);
    return s;
  }
  const audit = auditBatch();
  const byId = selectedCustomers(s, command.ids);
  const isBlocked =
    command.type === "approve" || command.type === "queue"
      ? suppressionIndex(s)
      : () => false;
  const rules =
    command.type === "block"
      ? new Map(
          plain(s.contactRules)?.map((rule) => [
            rule.email.toLowerCase(),
            rule,
          ]),
        )
      : undefined;
  for (const id of command.ids) {
    const c = byId.get(id);
    if (!c) throw new Error("客户不存在");
    let d = latest(c);
    if (command.type === "approve") {
      const renewed =
        !!command.review?.identityConfirmed && c.status === "approved";
      if (
        (c.status !== "review" && !renewed) ||
        !d ||
        c.blocked ||
        isBlocked(c.email)
      )
        throw new Error(`${c.name} 无法审批`);
      if (d.identityChanged && !command.review?.identityConfirmed)
        throw new Error("客户身份已变化，请重新核对正文");
      const body = reviewedBody(d, s.company);
      if (
        command.review?.identityConfirmed &&
        (body !== d.body || renewed || d.identityChanged)
      ) {
        d = {
          subject: d.subject,
          body,
          origin: {
            kind: "manual",
            previousVersion: d.version,
            signOff: draftSignOff(d),
          },
          version: nextDraftVersion(c),
          company: { ...plain(s.company) },
          createdAt: now(),
        };
        c.drafts.push(d);
      }
      d.approvedSenderId = command.senderAccountId;
      d.approvedVersion = d.version;
      d.approvedAt = now();
      (d.reviewHistory ??= []).push({ at: d.approvedAt, action: "approved" });
      d.approvedRecipient = c.email.toLowerCase();
      d.approvedCompany = { ...plain(s.company) };
      delete c.sendRetry;
      c.status = "approved";
      // A chosen saved sender can queue immediately even when it is not the
      // account currently open in the inbox.
      if (queueable(s, c, d, command.senderAccountId, isBlocked))
        c.status = "queued";
    } else if (command.type === "queue") {
      if (s.demo || c.id.startsWith("demo-"))
        throw new Error("示例客户不能发送真实邮件");
      if (
        (d?.approvedSenderId &&
          d.approvedSenderId !== command.senderAccountId) ||
        (command.senderAccountId &&
          c.senderAccountId &&
          command.senderAccountId !== c.senderAccountId) ||
        d?.identityChanged
      )
        throw new Error("发件身份或客户已变化，请重新审批");
      if (!validRecipient(c.email))
        throw new Error("该客户尚无有效邮箱，资料已保留，但不能发送邮件");
      if (
        c.blocked ||
        isBlocked(c.email) ||
        (d?.approvedRecipient !== undefined &&
          d.approvedRecipient !== c.email.toLowerCase()) ||
        c.status !== "approved" ||
        !d ||
        d.approvedVersion !== d.version
      )
        throw new Error(`${c.name} 尚未批准`);
      if (
        !command.senderAccountId &&
        s.settings.mailTransport !== "google-api" &&
        (!s.settings.smtpHost ||
          !s.settings.smtpUser ||
          !s.settings.smtpPasswordSet)
      )
        throw new Error("请先配置发件邮箱");
      c.status = "queued";
    } else if (command.type === "reject") {
      if (!editable(c) || !d) throw new Error(`${c.name} 当前不可驳回`);
      if (!command.feedback.trim()) throw new Error("请填写重写意见");
      d.approvedVersion = undefined;
      d.feedback = command.feedback;
      d.rejectedAt = now();
      (d.reviewHistory ??= []).push({
        at: d.rejectedAt,
        action: "rejected",
        feedback: command.feedback,
      });
      // Rejected drafts return directly to the rewrite queue; there is no
      // intermediate "待重写" status for the user to manage.
      c.status = "new";
    } else if (command.type === "cancel") {
      if (c.status !== "queued") throw new Error("仅可取消尚未发送的排队邮件");
      c.status = "approved";
      delete c.sendRetry;
    } else if (command.type === "block" && rules) {
      if (c.status === "sending") throw new Error("邮件正在提交，暂时不能更改");
      c.blocked = !c.blocked;
      const email = c.email.toLowerCase();
      rules.delete(email);
      if (c.blocked && email)
        rules.set(email, {
          email,
          reason: "manual",
          note: "客户禁止联系",
          at: now(),
        });
      if (c.blocked && c.status === "queued") c.status = "approved";
    }
    audit.record(command.type, c.name, c.id);
  }
  if (rules) s.contactRules = [...rules.values()];
  audit.commit(s);
  return s;
}
