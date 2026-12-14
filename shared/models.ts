import type { z } from "zod";
import type { Review } from "./mail/approval.js";
import type { customerInput, PastResearch } from "./customers/profile.js";
import type {
  CustomerWorkflow,
  SendRecord,
  ContactRule,
  CustomerReply,
} from "./workspace.js";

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
  signOff?: string;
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
  approvedSenderId?: string;
  identityChanged?: boolean;
  createdAt: string;
  /** How long this version took to produce, from agent start to saved draft. */
  durationMs?: number;
  feedback?: string;
  origin?: DraftOrigin;
  approvedAt?: string;
  rejectedAt?: string;
  reviewHistory?: {
    at: string;
    action: "approved" | "rejected";
    feedback?: string;
  }[];
};
export type Customer = CustomerInput & {
  id: string;
  workflow?: CustomerWorkflow;
  status: Status;
  research?: string;
  /** What the fetch actually returned; kept in data, never shown as research. */
  researchNotes?: string;
  researchHistory?: PastResearch[];
  sourceIdentityChanged?: boolean;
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
  transport: "smtp" | "google-api";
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
  mailTransport?: "smtp" | "google-api";
  inboxProvider?: "qq-imap" | "zoho-imap" | "google-api";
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
  emailTemplates?: import("./composer/email-templates.js").EmailTemplate[];
  sendRecords?: SendRecord[];
  customerReplies?: CustomerReply[];
  contactRules?: ContactRule[];
  approvalLessons?: import("./composer/approval-learning.js").ApprovalLesson[];
  mailDrafts?: import("./mail/outgoing.js").MailDraft[];
  customers: Customer[];
  company: Company;
  settings: Settings;
  audit: Audit[];
  queuePaused: boolean;
  manualQueuePaused?: boolean;
  /** User-wide stop for outreach, scheduled mail and subscription acknowledgements. */
  automaticMailPaused?: boolean;
  pausedMailSenders?: Record<
    string,
    { email: string; reason: string; retryAt?: number; attempts?: number }
  >;
  demo: boolean;
};
export type Command =
  | {
      type: "template-save";
      template: import("./composer/email-templates.js").EmailTemplate;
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
      attemptId?: string | null;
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
  | {
      type: "customer-edit";
      id: string;
      expected: string;
      customer: CustomerInput;
    }
  | { type: "customer-delete"; ids: string[]; expected: string[] }
  /** Removes generated outreach while retaining the customer record. */
  | { type: "draft-delete"; ids: string[]; expected: string[] }
  | { type: "mail-account-delete"; id: string }
  | {
      type: "edit";
      id: string;
      expectedVersion: number;
      subject: string;
      body: string;
    }
  | {
      type: "approve" | "queue";
      review?: Review;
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
  | { type: "pause-automatic"; paused: boolean }
  | { type: "resume-mail-sender"; id: string }
  | { type: "demo" }
  | { type: "clearDemo" };
