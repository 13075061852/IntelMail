import { z } from "zod";
import { mailAccount } from "./mail-accounts.js";
import {
  defaultWorkflow,
  suppressed,
  type CustomerWorkflow,
  type SendRecord,
  type ContactRule,
  type CustomerReply,
} from "./workspace.js";

export const customerInput = z.object({
  name: z.string().trim().max(200),
  email: z.string().trim().email().or(z.literal("")),
  sourceRows: z.array(z.record(z.string(), z.string())).optional(),
  website: z.string().trim().url().or(z.literal("")),
  country: z.string().max(100),
  contact: z.string().max(100),
  industry: z.string().max(200),
});
export type CustomerInput = z.infer<typeof customerInput>;
export type ImportAnalysis = {
  mapping: {
    name: string | null;
    email: string | null;
    website: string | null;
    country: string | null;
    contact: string | null;
    industry: string | null;
  };
  notes: string[];
};
export type Source = {
  url: string;
  title: string;
  excerpt: string;
  fetchedAt: string;
};
export type Status =
  | "new"
  | "review"
  | "approved"
  | "queued"
  | "sending"
  | "sent"
  | "rejected"
  | "failed"
  | "uncertain";
export type DraftTranslation = {
  language: "zh-CN";
  subject: string;
  body: string;
  sourceSubject: string;
  sourceBody: string;
};
export type DraftOrigin = {
  kind: "ai" | "manual";
  previousVersion?: number;
  revisionFeedback?: string;
  templates?: { name: string; subject: string; body: string }[];
};
export type Draft = {
  /** Company identity used when this outreach was generated. */
  company?: Company;
  translation?: DraftTranslation;
  subject: string;
  body: string;
  version: number;
  approvedVersion?: number;
  approvedRecipient?: string;
  approvedCompany?: Company;
  createdAt: string;
  /** How long this version took to produce, from agent start to saved draft. */
  durationMs?: number;
  feedback?: string;
  origin?: DraftOrigin;
  approvedAt?: string;
  rejectedAt?: string;
  reviewHistory?: { at: string; action: "approved" | "rejected"; feedback?: string }[];
};
export type Customer = CustomerInput & {
  id: string;
  workflow?: CustomerWorkflow;
  status: Status;
  research?: string;
  /** What the fetch actually returned; kept in data, never shown as research. */
  researchNotes?: string;
  sources: Source[];
  drafts: Draft[];
  archivedDrafts?: Draft[];
  generationFailures?: { at: string; reason: string; origin?: DraftOrigin }[];
  error?: string;
  messageId?: string;
  providerMessageId?: string;
  sentAt?: string;
  /** Email address shown in the queue and stored with sending history. */
  senderAccount?: string;
  /** Saved sending-account identifier used to deliver even when it is not active. */
  senderAccountId?: string;
  sendRetry?: { attempts: number; nextAt: number };
  blocked: boolean;
};
export type Company = {
  name: string;
  website: string;
  contactName: string;
  phone: string;
  address: string;
  products: string;
  advantages: string;
  signature: string;
  language: string;
  /** Outreach mails append the company card unless this is explicitly false. */
  attachBusinessCard?: boolean;
  /** Uploaded card artwork (data URL) that replaces the built-in template. */
  cardImage?: string;
  attachPersonalCard?: boolean;
  personalCardImage?: string;
  personalName?: string;
  personalTitle?: string;
  personalEmail?: string;
  personalWebsite?: string;
};
export type SenderAccount = {
  /** Opaque local ID; never contains a password or OAuth token. */
  id: string;
  email: string;
  transport: "smtp" | "codex-gmail" | "google-api";
  label: string;
  /** Accent used to distinguish this sender in account-aware lists. */
  color?: string;
  active?: boolean;
};
export type MailAccount = {
  id: string;
  kind: "qq" | "smtp";
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpSecure: boolean;
  smtpPasswordSet: boolean;
  /** Optional user-selected accent color for this mailbox. */
  color?: string;
};
export type Settings = {
  mailAccounts?: MailAccount[];
  mailTransport?: "smtp" | "codex-gmail" | "google-api";
  inboxProvider?: "codex-gmail" | "qq-imap" | "zoho-imap" | "google-api";
  provider: string;
  model: string;
  baseUrl: string;
  apiKeySet: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpSecure: boolean;
  smtpPasswordSet: boolean;
  generationConcurrency?: number;
  intervalSeconds: number;
  dailyLimit: number;
  /** When enabled, the automated queue may start once per day at this local time. */
  sendScheduleEnabled?: boolean;
  sendScheduleTime?: string;
  /** Number of queued messages allowed in the scheduled daily batch. */
  sendBatchMin?: number;
  sendBatchMax?: number;
  customerImportPath?: string;
  customerImportPaused?: boolean;
  /** Outbound customer discovery needs a real search API; scraping is blocked. */
};
export type Audit = {
  id: string;
  at: string;
  action: string;
  customerId?: string;
  detail: string;
};
export type AppState = {
  /** Per-sender company identity and card artwork. The legacy company is the fallback. */
  companyProfiles?: Record<string, Company>;
  emailTemplates?: import("./email-templates.js").EmailTemplate[];
  sendRecords?: SendRecord[];
  customerReplies?: CustomerReply[];
  contactRules?: ContactRule[];
  approvalLessons?: import("./approval-learning.js").ApprovalLesson[];
  mailDrafts?: import("./outgoing.js").MailDraft[];
  customers: Customer[];
  company: Company;
  settings: Settings;
  audit: Audit[];
  queuePaused: boolean;
  manualQueuePaused?: boolean;
  pausedMailSenders?: Record<string, { email: string; reason: string; retryAt?: number; attempts?: number }>;
  demo: boolean;
};
export type Command =
  | {
      type: "template-save";
      template: import("./email-templates.js").EmailTemplate;
    }
  | { type: "template-delete"; id: string }
  | {
      type: "import";
      customers: CustomerInput[];
      overwrite?: ("name" | "website" | "country" | "contact" | "industry")[];
    }
  | { type: "customer-workflow"; id: string; workflow: CustomerWorkflow }
  | {
      type: "resolve-send";
      id: string;
      outcome: "sent" | "not-sent";
      note: string;
    }
  | { type: "follow-up"; id: string }
  | {
      type: "contact-rule";
      email: string;
      reason: "manual" | "unsubscribe" | "bounce";
      note: string;
      remove?: boolean;
    }
  | { type: "customer-edit"; id: string; customer: CustomerInput }
  | { type: "customer-delete"; ids: string[] }
  /** Removes generated outreach while retaining the customer record. */
  | { type: "draft-delete"; ids: string[] }
  | { type: "mail-account-delete"; id: string }
  | { type: "edit"; id: string; subject: string; body: string }
  | {
      type: "approve" | "queue";
      ids: string[];
      /** The saved account which owns this queued mail. */
      senderAccountId?: string;
    }
  | { type: "cancel" | "block"; ids: string[] }
  | { type: "reject"; ids: string[]; feedback: string }
  | { type: "company"; company: Company; account?: string }
  | {
      type: "settings";
      settings: Settings;
      apiKey?: string;
      smtpPassword?: string;
    }
  | { type: "pause"; paused: boolean }
  | { type: "resume-mail-sender"; id: string }
  | { type: "demo" }
  | { type: "clearDemo" };
export interface Bridge {
  writeWebsiteNews(request: import("./website-news.js").WebsiteNewsWrite): Promise<import("./website-news.js").WebsiteNewsWritten>;
  translateWebsiteNews(request: import("./website-news.js").WebsiteNewsTranslate): Promise<import("./website-news.js").WebsiteNewsTranslation>;
  translateWebsiteNewsBatch(request: import("./website-news.js").WebsiteNewsTranslateBatch): Promise<import("./website-news.js").WebsiteNewsTranslationBatch>;
  translateWebsiteProduct(request: import("./website-product-languages.js").WebsiteProductTranslate): Promise<import("./website-product-languages.js").WebsiteProductTranslationBatch>;
  translateWebsiteCategory(request: import("./website-product-languages.js").WebsiteCategoryTranslate): Promise<import("./website-product-languages.js").WebsiteCategoryNames>;
  onWebsiteNewsProgress(callback: (progress: import("./website-news.js").WebsiteNewsProgress) => void): () => void;
  illustrateWebsiteNews(request: import("./website-news.js").WebsiteNewsIllustrate): Promise<string>;
  uploadWebsiteNewsImage(dataUrl: string): Promise<string>;
  getSubscriptionThanks(): Promise<import("./subscription-thanks.js").SubscriptionThanksStatus>;
  saveSubscriptionThanks(config: import("./subscription-thanks.js").SubscriptionThanksConfig): Promise<import("./subscription-thanks.js").SubscriptionThanksStatus>;
  onSubscriptionThanks(callback: (status: import("./subscription-thanks.js").SubscriptionThanksStatus) => void): () => void;
  suggestWebsiteReply(
    request: import("./website-reply-assistant.js").WebsiteReplyRequest,
  ): Promise<import("./website-reply-assistant.js").WebsiteReplySuggestion>;
  suggestWebsiteChat(request: import("./website-reply-assistant.js").WebsiteChatSuggestionRequest): Promise<string>;
  identifyWebsiteChatRegions(samples: string[]): Promise<(string | null)[]>;
  websiteInquiries(
    action: import("./website-inquiries.js").WebsiteInquiriesRequest,
  ): Promise<import("./website-inquiries.js").WebsiteInquiriesResult>;
  getAppUpdate(): Promise<import("./app-update.js").AppUpdateState>;
  appUpdateAction(
    action: import("./app-update.js").AppUpdateAction,
  ): Promise<import("./app-update.js").AppUpdateState>;
  onAppUpdate(
    callback: (state: import("./app-update.js").AppUpdateState) => void,
  ): () => void;
  setWindowCloseGuard?(enabled: boolean): Promise<void>;
  closeWindow?(): Promise<void>;
  onWindowClose?(callback: () => void): () => void;
  getStateDelta?(
    version: number,
  ): Promise<import("./state-delta.js").StateDelta>;
  searchMail(
    request: import("./mail-search.js").MailSearch,
  ): Promise<import("./mail-search.js").MailSearchResult>;
  workspace(
    request: import("./workspace-api.js").WorkspaceRequest,
  ): Promise<import("./workspace-api.js").WorkspaceResult>;
  getMailDrafts(): Promise<import("./outgoing.js").MailDraft[]>;
  mailDraftAction(
    action: import("./outgoing.js").MailDraftAction,
  ): Promise<import("./outgoing.js").MailDraft>;
  readCustomerReply(request: {
    customerId: string;
    account: string;
    messageId: string;
  }): Promise<import("./gmail.js").InboxMessage>;
  linkCustomerMail(request: { customerId: string; account: string; messageId: string }): Promise<void>;
  readTimelineSent(request: { customerId: string; sendRecordId: string }): Promise<string>;
  getGmail(): Promise<import("./gmail.js").GmailStatus>;
  /** Import or manually save Google OAuth client / Pub/Sub / unified bundle credentials locally. */
  googleCredential(
    kind: "bundle" | "oauth" | "pubsub",
    text?: string,
  ): Promise<{
    canceled: boolean;
    imported?: { oauth: boolean; pubsub: boolean };
    status?: import("./gmail.js").GmailStatus;
  }>;
  getMailbox(): Promise<import("./gmail.js").MailboxSnapshot>;
  syncMailbox(): Promise<import("./gmail.js").MailboxSnapshot>;
  loadMoreMail(): Promise<import("./gmail.js").MailboxSnapshot>;
  /** Sender hostname -> cached data URL, resolved by the main process only. */
  senderIcons(domains: string[]): Promise<Record<string, string | null>>;
  dismissNewMail(): Promise<void>;
  gmailSetUnread(
    id: string,
    unread: boolean,
  ): Promise<{ id: string; unread: boolean }>;
  gmailSetUnreadMany(
    ids: string[],
    unread: boolean,
  ): Promise<{ ids: string[]; unread: boolean }>;
  onMailbox(
    callback: (snapshot: import("./gmail.js").MailboxSnapshot) => void,
  ): () => void;
  onMailboxOpen(callback: () => void): () => void;
  gmailAction(action: import("./gmail.js").GmailAction): Promise<void>;
  gmailInbox(): Promise<import("./gmail.js").InboxMessage[]>;
  getCachedSentMail(): Promise<import("./gmail.js").InboxMessage[]>;
  gmailSent(): Promise<import("./gmail.js").InboxMessage[]>;
  gmailRead(id: string): Promise<import("./gmail.js").InboxMessage>;
  gmailDelete(id: string): Promise<{ id: string }>;
  gmailDeleteMany(ids: string[]): Promise<{ ids: string[] }>;
  getAuth(): Promise<import("./auth.js").AuthSnapshot>;
  getProviderBalance(
    providerId: string,
    refresh?: boolean,
  ): Promise<import("./provider-balance.js").ProviderBalance>;
  authAction(action: import("./auth.js").AuthAction): Promise<void>;
  onAuth(callback: (flow: import("./auth.js").LoginFlow) => void): () => void;
  setWindowModal(active: boolean): Promise<void>;
  getState(): Promise<AppState>;
  getMailQueue(): Promise<import("./mail-queue.js").MailQueueStatus>;
  getSenderAccounts(): Promise<SenderAccount[]>;
  startLeadDiscovery(request: {
    need: string;
    country?: string;
    industry?: string;
    limit?: number;
  }): Promise<import("./lead-jobs.js").LeadJob>;
  getLeadJob(): Promise<import("./lead-jobs.js").LeadJob | undefined>;
  cancelLeadDiscovery(): Promise<void>;
  onLeadJob(
    callback: (job: import("./lead-jobs.js").LeadJob) => void,
  ): () => void;
  leadSearchStatus(): Promise<{
    provider: string;
    model: string;
    label: string;
  }>;
  onLeadProgress?(
    callback: (progress: {
      phase: string;
      current: number;
      total: number;
      message: string;
    }) => void,
  ): () => void;
  getCachedProductCatalog(): Promise<Awaited<ReturnType<Bridge["getProductCatalog"]>> | undefined>;
  getProductCatalog(): Promise<import("./product-catalog.js").ProductCatalog>;
  command(command: Command): Promise<AppState>;
  generate(ids: string[], templateIds?: string[], targetLanguage?: import("./content-languages.js").ContentLanguage): Promise<void | "queued">;
  translateDraft(
    customerId: string,
    version: number,
  ): Promise<DraftTranslation>;
  translateReply(
    subject: string,
    body: string,
    targetLanguage?: import("./content-languages.js").ContentLanguage,
  ): Promise<{ subject: string; body: string }>;
  getGenerationProgress(): Promise<
    import("./generation-progress.js").GenerationProgress | undefined
  >;
  onGenerationProgress(
    callback: (
      progress: import("./generation-progress.js").GenerationProgress,
    ) => void,
  ): () => void;
  analyzeImport(rows: Record<string, string>[]): Promise<ImportAnalysis>;
  recognizeTemplateImage(request: {
    dataUrl: string;
  }): Promise<import("./template-image.js").TemplateRecognition>;
  selectCustomerImportFile(): Promise<{ path: string; imported: number }>;
  testMail(): Promise<{ route: string; elapsedMs: number }>;
  onChange(callback: () => void): () => void;
}
export const defaultCompany: Company = {
  name: "DawnriseCamp",
  website: "https://www.dawnrisecamp.com",
  contactName: "Dawson",
  phone: "+86 155 8898 3078",
  address: "Qingdao, Shandong, China",
  products:
    "Durable outdoor backpacks, trekking poles, compact camping chairs, insulated cooler boxes, and collapsible utility wagons. OEM/ODM, private labeling, custom materials, colors, packaging, sample testing, and secondary quality inspections.",
  advantages:
    "China-based outdoor products sourcing and OEM/ODM supplier. Write concise, factual outreach messages that connect the customer’s verified needs with suitable outdoor products, without inventing claims.",
  signature:
    "Best regards,\n\nDawson\nFounder, DawnriseCamp\nwww.dawnrisecamp.com",
  language: "English",
  personalName: "TOM ZHANG",
  personalTitle: "Sales Manager, Outdoor Gear",
  personalEmail: "tom@dawnriseteam.com",
  personalWebsite: "dawnrisecamp.com",
};
export const emptyState = (): AppState => ({
  customers: [],
  company: { ...defaultCompany },
  settings: {
    mailTransport: "smtp",
    inboxProvider: "codex-gmail",
    provider: "openai",
    model: "gpt-4.1-mini",
    baseUrl: "",
    apiKeySet: false,
    smtpHost: "",
    smtpPort: 465,
    smtpUser: "",
    smtpSecure: true,
    smtpPasswordSet: false,
    generationConcurrency: 3,
    intervalSeconds: 60,
    dailyLimit: 100,
    sendScheduleEnabled: false,
    sendScheduleTime: "20:00",
    sendBatchMin: 10,
    sendBatchMax: 20,
    customerImportPath: "",
  },
  audit: [],
  queuePaused: true,
  demo: false,
});
export const latest = (c: Customer) => c.drafts.at(-1);
export const nextDraftVersion = (c: Customer) =>
  Math.max(latest(c)?.version ?? 0, c.archivedDrafts?.at(-1)?.version ?? 0) + 1;
/** Sender-specific company identity, with the original global profile as fallback. */
export const companyForSender = (state: AppState, account?: string) =>
  (account && state.companyProfiles?.[account.toLowerCase()]) || state.company;
/** Give each sender its own initial copy before the profile is ever edited. */
export function seedCompanyProfiles(state: AppState, accounts: readonly string[]) {
  let changed = false;
  const profiles = { ...(state.companyProfiles ?? {}) };
  for (const email of accounts) {
    const key = email.trim().toLowerCase();
    if (!key || profiles[key]) continue;
    profiles[key] = structuredClone(state.company);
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
export function queueable(state: AppState, c: Customer, d?: Draft) {
  if (
    state.demo ||
    c.blocked ||
    suppressed(state, c.email) ||
    !d ||
    d.approvedVersion !== d.version
  )
    return false;
  if (!z.string().email().safeParse(c.email).success) return false;
  const s = state.settings;
  return (
    s.mailTransport === "codex-gmail" ||
    s.mailTransport === "google-api" ||
    (!!s.smtpHost && !!s.smtpUser && !!s.smtpPasswordSet)
  );
}
const editable = (c: Customer) =>
  !["queued", "sending", "sent", "uncertain"].includes(c.status);
export function log(
  state: AppState,
  action: string,
  detail: string,
  customerId?: string,
) {
  state.audit.unshift({
    id: crypto.randomUUID(),
    at: now(),
    action,
    detail,
    customerId,
  });
}
export function applySettings(
  previous: Settings,
  command: Extract<Command, { type: "settings" }>,
): Settings {
  if (
    command.settings.intervalSeconds < 10 ||
    command.settings.dailyLimit < 1
  )
    throw new Error("发送间隔至少 10 秒，每日限额至少 1 封");
  const concurrency = command.settings.generationConcurrency ?? 3;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 5)
    throw new Error("同时分析客户数必须为 1–5");
  const scheduleTime = command.settings.sendScheduleTime ?? "20:00";
  const batchMin = command.settings.sendBatchMin ?? 10;
  const batchMax = command.settings.sendBatchMax ?? 20;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(scheduleTime))
    throw new Error("定时发送时间格式应为 HH:MM");
  if (!Number.isInteger(batchMin) || !Number.isInteger(batchMax) || batchMin < 1 || batchMax < batchMin || batchMax > 1000)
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
  const s = structuredClone(original);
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
    const c = s.customers.find((c) => c.id === command.id);
    if (!c) throw new Error("客户不存在");
    c.workflow = command.workflow;
    log(s, "客户跟进更新", c.name, c.id);
    return s;
  }
  if (command.type === "resolve-send") {
    const c = s.customers.find((c) => c.id === command.id);
    if (!c || !["uncertain", "failed"].includes(c.status))
      throw new Error("仅可核查异常邮件");
    if (!command.note.trim()) throw new Error("请填写核查依据");
    const record = s.sendRecords?.findLast(
      (r) =>
        r.customerId === c.id &&
        r.version === latest(c)?.version &&
        ["failed", "uncertain"].includes(r.status),
    );
    if (record) {
      record.resolution = {
        outcome: command.outcome,
        note: command.note.trim(),
        at: now(),
      };
      record.status = command.outcome === "sent" ? "sent" : "failed";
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
    const c = s.customers.find((c) => c.id === command.id);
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
    return {
      ...emptyState(),
      mailDrafts: s.mailDrafts,
      ...(s.mailDrafts?.length ? { audit: s.audit } : {}),
    };
  }
  if (command.type === "demo") {
    if (s.customers.length) throw new Error("请在空工作区载入示例");
    return {
      ...demoState(),
      mailDrafts: s.mailDrafts,
      ...(s.mailDrafts?.length ? { audit: s.audit } : {}),
    };
  }
  if (command.type === "company") {
    if (command.account)
      (s.companyProfiles ??= {})[command.account.toLowerCase()] = structuredClone(
        command.company,
      );
    else s.company = command.company;
    return s;
  }
  if (command.type === "settings") {
    s.settings = applySettings(s.settings, command);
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
  if (command.type === "import") {
    // A real customer list means the workspace is no longer a demo: drop the samples.
    if (s.demo) {
      s.demo = false;
      s.customers = s.customers.filter((c) => !c.id.startsWith("demo-"));
      log(s, "退出示例工作区", "导入真实名单后自动退出示例空间");
    }
    const seen = new Map(
      s.customers.filter((c) => c.email).map((c) => [c.email.toLowerCase(), c]),
    );
    let count = 0;
    // New rows go to the top of the list, in the order the file lists them.
    const added: Customer[] = [];
    for (const row of command.customers) {
      const c = customerInput.parse(row);
      const existing = c.email ? seen.get(c.email.toLowerCase()) : undefined;
      if (existing) {
        for (const key of [
          "name",
          "website",
          "country",
          "contact",
          "industry",
        ] as const)
          if (
            (!existing[key] || command.overwrite?.includes(key)) &&
            c[key] &&
            !["queued", "sending"].includes(existing.status)
          )
            existing[key] = c[key];
        const signature = (row: Record<string, string>) =>
          JSON.stringify(
            Object.entries(row).sort(([a], [b]) => a.localeCompare(b)),
          );
        const known = new Set((existing.sourceRows ?? []).map(signature));
        for (const source of c.sourceRows ?? []) {
          if (!known.has(signature(source))) {
            (existing.sourceRows ??= []).push(source);
            known.add(signature(source));
          }
        }
        continue;
      }
      // Rows without email are independent leads, never deduplicate them by an empty string.
      if (
        !c.email &&
        c.sourceRows?.length &&
        [...s.customers, ...added].some(
          (customer) =>
            !customer.email &&
            JSON.stringify(customer.sourceRows) ===
              JSON.stringify(c.sourceRows),
        )
      )
        continue;
      count++;
      const customer: Customer = {
        ...c,
        id: crypto.randomUUID(),
        status: "new",
        sources: [],
        drafts: [],
        blocked: suppressed(s, c.email),
      };
      added.push(customer);
      if (customer.email) seen.set(customer.email.toLowerCase(), customer);
    }
    if (added.length) s.customers = [...added, ...s.customers];
    log(s, "导入", `${count} 位新客户，重复邮箱的已有资料已补充保留`);
    return s;
  }
  if (command.type === "customer-edit") {
    const c = s.customers.find((row) => row.id === command.id);
    if (!c) throw new Error("客户不存在或已被删除");
    if (["queued", "sending"].includes(c.status))
      throw new Error("这封邮件正在排队或发送中，请先取消再修改资料");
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
      s.customers.some(
        (row) =>
          row.id !== c.id && row.email && row.email.toLowerCase() === email,
      )
    )
      throw new Error("这个邮箱已被其他客户使用");
    if (c.email.toLowerCase() !== email) {
      const draft = latest(c);
      if (draft) {
        draft.approvedVersion = undefined;
        draft.approvedRecipient = undefined;
      }
      if (["approved", "review"].includes(c.status)) c.status = "review";
      c.blocked = c.blocked || suppressed(s, next.email);
    }
    c.name = next.name;
    c.email = next.email;
    c.website = next.website;
    c.country = next.country;
    c.contact = next.contact;
    c.industry = next.industry;
    log(s, "编辑客户", `${c.name || c.email || c.id} 的资料已更新`, c.id);
    return s;
  }
  if (command.type === "customer-delete") {
    const ids = new Set(command.ids);
    const busyRows = s.customers.filter(
      (c) => ids.has(c.id) && ["queued", "sending"].includes(c.status),
    );
    if (busyRows.length)
      throw new Error("有客户正在排队或发送中，请先取消发送后再删除");
    const before = s.customers.length;
    s.customers = s.customers.filter((c) => !ids.has(c.id));
    const removed = before - s.customers.length;
    if (!removed) throw new Error("这些客户已不存在，请刷新后重试");
    log(s, "删除客户", `已删除 ${removed} 位客户`);
    return s;
  }
  if (command.type === "draft-delete") {
    for (const id of command.ids) {
      const c = s.customers.find((customer) => customer.id === id);
      if (!c) throw new Error("客户不存在");
      if (!['review', 'approved'].includes(c.status) || !c.drafts.length)
        throw new Error(`${c.name} 当前没有可删除的开发信`);
      (c.archivedDrafts ??= []).push(...c.drafts);
      c.drafts = [];
      c.status = "new";
      log(s, "删除开发信", c.name, c.id);
    }
    return s;
  }
  if (command.type === "edit") {
    const c = s.customers.find((c) => c.id === command.id);
    if (!c || !editable(c)) throw new Error("当前邮件不可编辑，请先取消排队");
    if (!command.subject.trim() || !command.body.trim())
      throw new Error("主题和正文不能为空");
    c.drafts.push({
      origin: { kind: "manual", previousVersion: latest(c)?.version },
      company: latest(c)?.company
        ? structuredClone(latest(c)!.company)
        : undefined,
      subject: command.subject,
      body: command.body,
      version: nextDraftVersion(c),
      createdAt: now(),
    });
    c.status = "review";
    log(s, "编辑", `版本 ${latest(c)!.version}`, c.id);
    return s;
  }
  for (const id of command.ids) {
    const c = s.customers.find((c) => c.id === id);
    if (!c) throw new Error("客户不存在");
    const d = latest(c);
    if (command.type === "approve") {
      if (c.status !== "review" || !d || c.blocked)
        throw new Error(`${c.name} 无法审批`);
      d.approvedVersion = d.version;
      d.approvedAt = now();
      (d.reviewHistory ??= []).push({ at: d.approvedAt, action: "approved" });
      d.approvedRecipient = c.email.toLowerCase();
      d.approvedCompany = structuredClone(s.company);
      delete c.sendRetry;
      c.status = "approved";
      // A chosen saved sender can queue immediately even when it is not the
      // account currently open in the inbox.
      if (command.senderAccountId || queueable(s, c, d)) c.status = "queued";
    } else if (command.type === "queue") {
      if (s.demo) throw new Error("示例客户不能发送真实邮件");
      if (!z.string().email().safeParse(c.email).success)
        throw new Error("该客户尚无有效邮箱，资料已保留，但不能发送邮件");
      if (
        c.blocked ||
        suppressed(s, c.email) ||
        (d?.approvedRecipient !== undefined &&
          d.approvedRecipient !== c.email.toLowerCase()) ||
        c.status !== "approved" ||
        !d ||
        d.approvedVersion !== d.version
      )
        throw new Error(`${c.name} 尚未批准`);
      if (
        s.settings.mailTransport !== "codex-gmail" &&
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
      (d.reviewHistory ??= []).push({ at: d.rejectedAt, action: "rejected", feedback: command.feedback });
      // Rejected drafts return directly to the rewrite queue; there is no
      // intermediate "待重写" status for the user to manage.
      c.status = "new";
    } else if (command.type === "cancel") {
      if (c.status !== "queued") throw new Error("仅可取消尚未发送的排队邮件");
      c.status = "approved";
      delete c.sendRetry;
    } else if (command.type === "block") {
      if (c.status === "sending") throw new Error("邮件正在提交，暂时不能更改");
      c.blocked = !c.blocked;
      const email = c.email.toLowerCase();
      s.contactRules = (s.contactRules ?? []).filter((r) => r.email !== email);
      if (c.blocked && email)
        s.contactRules.push({
          email,
          reason: "manual",
          note: "客户禁止联系",
          at: now(),
        });
      if (c.blocked && c.status === "queued") c.status = "approved";
    }
    log(s, command.type, c.name, c.id);
  }
  return s;
}
export function demoState(): AppState {
  const s = emptyState();
  s.demo = true;
  // Demo data follows the bundled DawnriseCamp postcard so the company form,
  // preview and attached card describe the same business by default.
  s.company = { ...defaultCompany };
  const rows = [
    ["Northline Studio", "Emma Wilson", "英国", "建筑设计", "review"],
    ["Forma Living", "Lucas Martin", "法国", "家居零售", "review"],
    ["Atelier & Co.", "Sophie Laurent", "法国", "室内设计", "review"],
    ["Arc Spaces", "James Parker", "澳大利亚", "商业空间", "approved"],
    ["Nordic Habitat", "Oliver Jensen", "丹麦", "家具设计", "new"],
    ["Vela Hospitality", "Isabella Rossi", "意大利", "酒店管理", "new"],
    ["Fieldwork Design", "Noah Williams", "美国", "建筑设计", "new"],
  ];
  s.customers = rows.map(([name, contact, country, industry, status], i) => ({
    id: `demo-${i}`,
    name,
    contact,
    country,
    industry,
    email: `hello${i}@example.com`,
    website: "https://example.com",
    status: status as Status,
    blocked: false,
    research:
      status === "new"
        ? undefined
        : "示例研究：客户关注商业空间的设计品质与照明灵活性。这里仅展示审批流程，未进行真实网络研究。",
    sources: [],
    drafts:
      status === "new"
        ? []
        : [
            {
              version: 1,
              approvedVersion: status === "approved" ? 1 : undefined,
              subject: `Outdoor gear sourcing for ${name}`,
              body: `Hi ${contact.split(" ")[0]},\n\nI’m Dawson from DawnriseCamp. We supply outdoor gear and camping equipment for brands and retailers, with OEM/ODM support for private-label projects.\n\nI’d love to learn how your team approaches upcoming outdoor product ranges. We can support custom materials, colors, packaging, sampling, and quality inspections.\n\nWould you be open to a short introduction? I’d be happy to share our product catalogue.\n\nBest regards,\n\nDawson\nFounder, DawnriseCamp\nwww.dawnrisecamp.com`,
              createdAt: now(),
              feedback:
                name === "Vela Hospitality"
                  ? "开头再简短一些，避免泛泛而谈。"
                  : undefined,
            },
          ],
  }));
  return s;
}
