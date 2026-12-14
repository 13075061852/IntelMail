import { z } from "zod";
import { emailTemplateSchema } from "../composer/email-templates.js";
import { customerInput } from "../domain.js";
import { workflowSchema } from "../validation.js";

const text = z.string().max(2000000);
export const cardData = z
  .string()
  .max(2_000_000)
  .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/);
const card = z.union([z.string().regex(/^image:\d{1,9}$/), cardData]);
export const companySchema = z.object({
  name: text.default(""),
  website: text.default(""),
  contactName: text.default(""),
  phone: text.default(""),
  address: text.default(""),
  products: text.default(""),
  advantages: text.default(""),
  signature: text.default(""),
  language: z.string().max(100).default("English"),
  attachBusinessCard: z.boolean().optional(),
  attachPersonalCard: z.boolean().optional(),
  personalName: z.string().max(100).optional(),
  personalTitle: z.string().max(160).optional(),
  personalEmail: z.string().email().or(z.literal("")).optional(),
  personalWebsite: z.string().max(200).optional(),
  personalCardImage: card.optional(),
  cardImage: card.optional(),
});
const draftOrigin = z.object({
  kind: z.enum(["ai", "manual"]),
  previousVersion: z.number().int().positive().optional(),
  revisionFeedback: text.optional(),
  signOff: z.string().max(100).optional(),
  templates: z
    .array(z.object({ name: text, subject: text, body: text }))
    .optional(),
});
const draft = z.object({
  identityChanged: z.boolean().optional(),
  company: companySchema.optional(),
  subject: text,
  body: text,
  version: z.number().int().positive(),
  createdAt: z.string(),
  durationMs: z.number().optional(),
  feedback: text.optional(),
  origin: draftOrigin.optional(),
  approvedAt: text.optional(),
  rejectedAt: text.optional(),
  reviewHistory: z
    .array(
      z.object({
        at: text,
        action: z.enum(["approved", "rejected"]),
        feedback: text.optional(),
      }),
    )
    .optional(),
  translation: z
    .object({
      language: z.literal("zh-CN"),
      subject: text,
      body: text,
      sourceSubject: text,
      sourceBody: text,
    })
    .optional(),
});
const source = z.object({
  url: text,
  title: text,
  excerpt: text,
  fetchedAt: text,
});
const customer = customerInput.extend({
  researchHistory: z
    .array(
      z.object({
        name: text,
        email: text,
        website: text,
        contact: text,
        at: text,
        research: text.optional(),
        researchNotes: text.optional(),
        sources: z.array(source),
      }),
    )
    .optional(),
  sourceIdentityChanged: z.boolean().optional(),
  id: z.string().min(1),
  status: z.enum([
    "new",
    "review",
    "approved",
    "queued",
    "sending",
    "sent",
    "rejected",
    "failed",
    "uncertain",
  ]),
  sources: z.array(source),
  drafts: z.array(draft),
  archivedDrafts: z.array(draft).optional(),
  generationFailures: z
    .array(z.object({ at: text, reason: text, origin: draftOrigin.optional() }))
    .optional(),
  blocked: z.boolean(),
  workflow: workflowSchema.optional(),
  research: text.optional(),
  researchNotes: text.optional(),
  error: text.optional(),
  messageId: text.optional(),
  providerMessageId: text.optional(),
  sentAt: text.optional(),
  senderAccount: text.optional(),
  senderAccountId: text.optional(),
});
const sendRecord = z.object({
  legacy: z.boolean().optional(),
  mailboxSynced: z.boolean().optional(),
  internetMessageId: text.optional(),
  id: text,
  customerId: text,
  version: z.number().int(),
  to: text,
  from: text,
  senderAccountId: text.optional(),
  mailDraftId: text.optional(),
  subject: text,
  body: text,
  attachmentNames: z.array(text).optional(),
  failureReason: text.optional(),
  submittedAt: text,
  status: z.enum(["sending", "sent", "failed", "uncertain"]),
  company: companySchema.optional(),
  sentAt: text.optional(),
  providerMessageId: text.optional(),
  threadId: text.optional(),
  resolution: z
    .object({ outcome: z.enum(["sent", "not-sent"]), note: text, at: text })
    .optional(),
});
const mail = z.object({
  id: text,
  messageId: text.optional(),
  from: text,
  to: text.optional(),
  subject: text,
  date: text,
  snippet: text,
  uidValidity: text.optional(),
  unread: z.boolean(),
  body: text.optional(),
  htmlBody: text.optional(),
  attachmentNames: z.array(text).optional(),
  replyTo: text.optional(),
  inReplyTo: text.optional(),
  references: z.array(text).optional(),
  threadId: text.optional(),
});
export const backupSchema = z.object({
  format: z.literal("IntelMail-business"),
  version: z.union([z.literal(1), z.literal(2)]),
  images: z.array(cardData).optional(),
  createdAt: z.string(),
  data: z.object({
    emailTemplates: z.array(emailTemplateSchema).max(100).default([]),
    company: companySchema,
    companyProfiles: z.record(z.string().email(), companySchema).optional(),
    customers: z.array(customer),
    audit: z.array(
      z.object({
        id: text,
        at: text,
        action: text,
        detail: text,
        customerId: text.optional(),
      }),
    ),
    mailDrafts: z
      .array(
        z.object({
          id: text,
          account: text,
          to: text,
          subject: text,
          body: text,
          attachPersonalCard: z.boolean().optional(),
          personalCardImage: card.optional(),
          version: z.number().int().positive(),
          createdAt: text,
          updatedAt: text,
          status: z.enum([
            "draft",
            "approved",
            "sending",
            "sent",
            "failed",
            "uncertain",
          ]),
          replyMessageId: text.optional(),
          replyInternetMessageId: text.optional(),
          replyThreadId: text.optional(),
          customerId: text.optional(),
          senderAccountId: text.optional(),
          replySubject: text.optional(),
          followUpSendId: text.optional(),
          archivedAt: text.optional(),
          priorVersions: z
            .array(
              z.object({
                customerId: text.optional(),
                to: text.optional(),
                version: z.number().int().positive(),
                subject: text,
                body: text,
                savedAt: text,
              }),
            )
            .optional(),
          savedAt: text.optional(),
          sentAt: text.optional(),
          providerMessageId: text.optional(),
          error: text.optional(),
          resolutions: z
            .array(
              z.object({
                outcome: z.enum(["sent", "not-sent"]),
                note: text,
                at: text,
                version: z.number().int().positive(),
              }),
            )
            .optional(),
        }),
      )
      .optional(),
    sendRecords: z.array(sendRecord).optional(),
    customerReplies: z
      .array(
        z.object({
          customerId: text,
          account: text,
          mailboxId: text.optional(),
          senderAccountId: text.optional(),
          sendRecordId: text.optional(),
          message: mail,
        }),
      )
      .optional(),
    contactRules: z
      .array(
        z.object({
          email: z.string().email(),
          reason: z.enum(["manual", "unsubscribe", "bounce"]),
          note: text,
          at: text,
        }),
      )
      .optional(),
  }),
});
