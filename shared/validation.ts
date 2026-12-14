import { z } from "zod";
import { emailTemplateSchema } from "./composer/email-templates.js";
import {
  canShareColumn,
  extraColumnLimit,
} from "./customers/research-fields.js";
import { reviewSchema } from "./mail/approval.js";
import { customerInput } from "./domain.js";
import { contentLanguage } from "./content-languages.js";
const text = z.string().max(30000);
export const importRowsSchema = z
  .array(z.record(z.string().max(300), z.string().max(30000)))
  .min(1);
const ids = z.array(z.string().max(100)).min(1);
export const generateRequestSchema = z
  .object({
    ids,
    templateIds: z.array(z.string().uuid()).min(1).max(100),
    targetLanguage: contentLanguage.optional(),
    extraFields: z
      .array(z.string().refine(canShareColumn))
      .max(extraColumnLimit)
      .optional(),
  })
  .strict();
export const settingsSchema = z.object({
  mailTransport: z.enum(["smtp", "google-api"]).optional(),
  inboxProvider: z.enum(["qq-imap", "zoho-imap", "google-api"]).optional(),
  provider: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9-]+$/),
  model: z.string().trim().min(1).max(200),
  baseUrl: z.string().url().or(z.literal("")),
  apiKeySet: z.boolean(),
  smtpHost: z
    .string()
    .max(253)
    .regex(/^[a-zA-Z0-9.-]*$/),
  smtpPort: z.number().int().min(1).max(65535),
  smtpUser: z.string().email().or(z.literal("")),
  smtpSecure: z.boolean(),
  smtpPasswordSet: z.boolean(),
  generationConcurrency: z.number().int().min(1).max(5).default(3),
  intervalSeconds: z.number().int().min(10).max(86400),
  dailyLimit: z.number().int().min(1).max(100000),
  sendScheduleEnabled: z.boolean().optional(),
  sendScheduleTime: z
    .string()
    .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
    .optional(),
  sendBatchMin: z.number().int().min(1).max(1000).optional(),
  sendBatchMax: z.number().int().min(1).max(1000).optional(),
  customerImportPaused: z.boolean().optional(),
  customerImportPath: z.string().max(1000).optional(),
});
export const workflowSchema = z.object({
  stage: z.enum([
    "lead",
    "contacted",
    "replied",
    "interested",
    "won",
    "closed",
  ]),
  tags: z.array(z.string().trim().min(1).max(50)).max(30),
  owner: z.string().max(100),
  nextFollowUp: z.string().regex(/^$|^\d{4}-\d{2}-\d{2}$/),
  notes: z.string().max(10000),
});
export const commandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("template-save"), template: emailTemplateSchema }),
  z.object({ type: z.literal("template-delete"), id: z.string().uuid() }),
  z.object({
    type: z.literal("customer-workflow"),
    id: z.string().min(1),
    workflow: workflowSchema,
  }),
  z.object({
    type: z.literal("resolve-send"),
    attemptId: z.string().min(1).max(2000).nullable().optional(),
    id: z.string().min(1),
    outcome: z.enum(["sent", "not-sent"]),
    note: z.string().trim().min(1).max(2000),
  }),
  z.object({ type: z.literal("follow-up"), id: z.string().min(1) }),
  z.object({
    type: z.literal("contact-rule"),
    email: z.string().email(),
    reason: z.enum(["manual", "unsubscribe", "bounce"]),
    note: z.string().max(2000),
    remove: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("import"),
    customers: z.array(customerInput).min(1),
    overwrite: z
      .array(z.enum(["name", "website", "country", "contact", "industry"]))
      .optional(),
  }),
  z.object({
    type: z.literal("customer-edit"),
    expected: z.string().min(1),
    id: z.string().min(1).max(100),
    customer: customerInput,
  }),
  z.object({
    type: z.literal("customer-delete"),
    ids,
    expected: z.array(z.string().min(1)).min(1),
  }),
  z.object({
    type: z.literal("draft-delete"),
    ids,
    expected: z.array(z.string().min(1)).min(1),
  }),
  z.object({
    type: z.literal("mail-account-delete"),
    id: z.string().min(1).max(1000),
  }),
  z.object({
    type: z.literal("edit"),
    id: z.string(),
    expectedVersion: z.number().int().nonnegative(),
    subject: z.string().trim().min(1).max(300),
    body: text.min(1),
  }),
  z.object({
    type: z.literal("approve"),
    ids,
    review: reviewSchema.optional(),
    senderAccountId: z.string().min(1).max(1000).optional(),
  }),
  z.object({
    type: z.literal("queue"),
    ids,
    review: reviewSchema.optional(),
    senderAccountId: z.string().min(1).max(1000).optional(),
  }),
  z.object({ type: z.literal("cancel"), ids }),
  z.object({ type: z.literal("block"), ids }),
  z.object({ type: z.literal("reject"), ids, feedback: text.trim().min(1) }),
  z.object({
    type: z.literal("company"),
    account: z.string().email().max(320).optional(),
    company: z.object({
      name: z.string().trim().min(1).max(200),
      website: z.string().url().or(z.literal("")),
      contactName: z.string().trim().min(1).max(100),
      phone: z.string().max(100),
      address: z.string().max(200),
      products: text.min(1),
      advantages: text,
      signature: text,
      language: z.string().max(100),
      attachBusinessCard: z.boolean().optional(),
      attachPersonalCard: z.boolean().optional(),
      personalName: z.string().trim().max(100).optional(),
      personalTitle: z.string().trim().max(160).optional(),
      personalEmail: z.string().trim().email().or(z.literal("")).optional(),
      personalWebsite: z.string().trim().max(200).optional(),
      personalCardImage: z
        .string()
        .max(2_000_000)
        .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/)
        .optional(),
      cardImage: z
        .string()
        .max(2_000_000)
        .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/)
        .optional(),
    }),
  }),
  z.object({
    type: z.literal("settings"),
    settings: settingsSchema,
    apiKey: z.string().max(10000).optional(),
    smtpPassword: z.string().max(10000).optional(),
  }),
  z.object({ type: z.literal("pause"), paused: z.boolean() }),
  z
    .object({ type: z.literal("pause-automatic"), paused: z.boolean() })
    .strict(),
  z.object({
    type: z.literal("resume-mail-sender"),
    id: z.string().min(1).max(512),
  }),
  z.object({ type: z.literal("demo") }),
  z.object({ type: z.literal("clearDemo") }),
]);
export const gmailActionSchema = z.object({
  type: z.enum([
    "cancel",
    "disconnect",
    "verify",
    "connect-qq",
    "connect-zoho",
    "connect-google",
    "connect-google-account",
    "switch-google-account",
    "switch-mailbox",
    "disconnect-google-account",
  ]),
  email: z.string().email().max(200).optional(),
  accountId: z.string().min(1).max(500).optional(),
});
export const gmailMessageIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/);
/** Sender hostnames only: never addresses, subjects or mail content. */
export const senderIconRequestSchema = z
  .array(z.string().trim().min(3).max(253))
  .max(40);
export const gmailReadStateSchema = z
  .object({ id: gmailMessageIdSchema, unread: z.boolean() })
  .strict();
export const gmailDeleteBatchSchema = z
  .array(gmailMessageIdSchema)
  .min(1)
  .max(200);
export const gmailReadStateBatchSchema = z
  .object({
    ids: z.array(gmailMessageIdSchema).min(1).max(200),
    unread: z.boolean(),
  })
  .strict();
export const mailDraftActionSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("archive"),
      id: z.string().uuid(),
      version: z.number().int().positive(),
      archive: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal("follow-up"),
      customerId: z.string().min(1).max(100),
      sendRecordId: z.string().min(1).max(500),
    })
    .strict(),
  z
    .object({
      type: z.literal("resolve"),
      id: z.string().uuid(),
      version: z.number().int().positive(),
      outcome: z.enum(["sent", "not-sent"]),
      note: z.string().trim().min(1).max(2000),
    })
    .strict(),
  z
    .object({
      type: z.literal("save"),
      attachPersonalCard: z.boolean().optional(),
      account: z.string().email(),
      id: z.string().uuid().optional(),
      version: z.number().int().positive().optional(),
      to: z
        .string()
        .trim()
        .max(320)
        .refine((v) => !/[\r\n]/.test(v)),
      subject: z
        .string()
        .max(300)
        .refine((v) => !/[\r\n]/.test(v)),
      body: z.string().max(30000),
    })
    .strict(),
  z
    .object({
      type: z.literal("forward"),
      account: z.string().email(),
      messageId: gmailMessageIdSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("reply"),
      account: z.string().email(),
      messageId: gmailMessageIdSchema,
      customerId: z.string().min(1).max(100).optional(),
    })
    .strict(),
  z
    .object({
      type: z.enum(["approve", "send"]),
      id: z.string().uuid(),
      version: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      // Manual replies and new mails go out in one step; only AI drafts
      // wait for the approval queue.
      type: z.literal("send-now"),
      attachPersonalCard: z.boolean().optional(),
      account: z.string().email(),
      id: z.string().uuid().optional(),
      version: z.number().int().positive().optional(),
      to: z
        .string()
        .trim()
        .max(320)
        .refine((v) => !/[\r\n]/.test(v)),
      subject: z
        .string()
        .max(300)
        .refine((v) => !/[\r\n]/.test(v)),
      body: z.string().max(30000),
    })
    .strict(),
]);
export const customerReplyRequestSchema = z
  .object({
    customerId: z.string().min(1).max(100),
    account: z.string().email(),
    messageId: gmailMessageIdSchema,
  })
  .strict();
export const idsSchema = ids;
export const translationRequestSchema = z.object({
  customerId: z.string().min(1).max(100),
  version: z.number().int().min(1),
});
const providerId = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9-]+$/);
export const providerBalanceRequestSchema = z.object({
  providerId,
  refresh: z.boolean().default(false),
});
export const authActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("login"),
    providerId,
    method: z.enum(["oauth", "api_key"]),
  }),
  z.object({
    type: z.literal("respond"),
    flowId: z.string().uuid(),
    promptId: z.string().uuid(),
    value: z.string().max(16000),
  }),
  z.object({ type: z.literal("cancel"), flowId: z.string().uuid() }),
  z.object({ type: z.literal("logout"), providerId }),
  z.object({
    type: z.literal("switch"),
    providerId,
    accountId: z.string().uuid(),
  }),
  z.object({
    type: z.literal("remove"),
    providerId,
    accountId: z.string().uuid(),
  }),
  z.object({
    type: z.literal("open"),
    flowId: z.string().uuid(),
    url: z.string().url().max(16000),
  }),
]);
