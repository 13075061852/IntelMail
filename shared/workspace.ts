import type { AppState, Customer } from "./domain.js";
import type { InboxMessage } from "./gmail.js";
import { mailTimestamp } from "./gmail.js";

export type CustomerWorkflow = {
  stage: "lead" | "contacted" | "replied" | "interested" | "won" | "closed";
  tags: string[];
  owner: string;
  nextFollowUp: string;
  notes: string;
};
export const defaultWorkflow: CustomerWorkflow = {
  stage: "lead",
  tags: [],
  owner: "",
  nextFollowUp: "",
  notes: "",
};
export type SendRecord = {
  legacy?: boolean;
  mailboxSynced?: boolean;
  internetMessageId?: string;
  id: string;
  customerId: string;
  version: number;
  to: string;
  from: string;
  senderAccountId?: string;
  mailDraftId?: string;
  subject: string;
  body: string;
  attachmentNames?: string[];
  failureReason?: string;
  company?: AppState["company"];
  submittedAt: string;
  sentAt?: string;
  providerMessageId?: string;
  threadId?: string;
  status: "sending" | "sent" | "failed" | "uncertain";
  resolution?: { outcome: "sent" | "not-sent"; note: string; at: string };
};
export type CustomerReply = {
  customerId: string;
  account: string;
  mailboxId?: string;
  senderAccountId?: string;
  message: InboxMessage;
  sendRecordId?: string;
};
export type ContactRule = {
  email: string;
  reason: "manual" | "unsubscribe" | "bounce";
  note: string;
  at: string;
};
export const emailAddress = (value: string) =>
  (value.match(/<([^<>]+)>/)?.[1] ?? value).trim().toLowerCase();
export function suppressed(state: AppState, email: string) {
  return !!state.contactRules?.some((r) => r.email === emailAddress(email));
}
export function lastSend(state: AppState, customer: Customer) {
  return state.sendRecords?.findLast((r) => r.customerId === customer.id);
}
export function collectSentMail(state: AppState, account: string, messages: InboxMessage[]) {
  const sender = emailAddress(account);
  const records = state.sendRecords ?? [];
  const customers = new Map<string, Customer | undefined>();
  for (const customer of state.customers) {
    const address = emailAddress(customer.email);
    if (address) customers.set(address, customers.has(address) ? undefined : customer);
  }
  let changed = false;
  for (const message of messages) {
    const timestamp = mailTimestamp(message.date);
    if (!timestamp || emailAddress(message.from) !== sender) continue;
    const recipients = new Set(message.to?.toLowerCase().match(/[\w.!#$%&'*+/=?^`{|}~-]+@[\w.-]+\.[a-z]{2,}/g));
    for (const to of recipients) {
      const customer = customers.get(to);
      if (!customer) continue;
      const internetId = message.messageId?.replace(/^<|>$/g, "");
      if (records.some(record => record.customerId === customer.id && emailAddress(record.from) === sender &&
        (record.providerMessageId === message.id || (internetId && [record.id, record.internetMessageId].some(id => id?.replace(/^<|>$/g, "") === internetId))))) continue;
      const at = new Date(timestamp).toISOString();
      records.push({ id: `mailbox:${sender}:${message.id}:${customer.id}`, customerId: customer.id, mailboxSynced: true,
        version: 0, from: sender, to, subject: message.subject, body: message.body ?? "", attachmentNames: message.attachmentNames, submittedAt: at, sentAt: at,
        status: "sent", providerMessageId: message.id, internetMessageId: message.messageId, threadId: message.threadId });
      changed = true;
    }
  }
  if (changed) state.sendRecords = records;
  return changed;
}
/** Match a real reply reference first; subject fallback also requires both identities and date. */
export function collectReplies(
  state: AppState,
  account: string,
  messages: InboxMessage[],
  mailboxId?: string,
) {
  let changed = false;
  const mailbox = emailAddress(account);
  const sends = (state.sendRecords ?? []).filter((record) =>
    !record.legacy && record.status === "sent" && emailAddress(record.from) === mailbox,
  );
  const replies = new Map((state.customerReplies ?? [])
    .filter((reply) => emailAddress(reply.account) === mailbox)
    .map((reply) => [reply.message.id, reply]));
  const customersByEmail = new Map<string, Customer | null>();
  for (const customer of state.customers) {
    const address = emailAddress(customer.email);
    if (address) customersByEmail.set(address, customersByEmail.has(address) ? null : customer);
  }
  const normalized = (s: string) =>
    s
      .replace(/^(?:(?:re|aw|sv|res|fw|fwd|回复|答复)\s*[:：]\s*)+/i, "")
      .trim()
      .toLowerCase();
  for (const message of messages) {
    const existing = replies.get(message.id);
    if (existing) {
      if (mailboxId && !existing.mailboxId) {
        existing.mailboxId = mailboxId;
        changed = true;
      }
      if (existing.message.unread !== message.unread) {
        existing.message.unread = message.unread;
        changed = true;
      }
      continue;
    }
    const from = emailAddress(message.from);
    const date = mailTimestamp(message.date);
    const matches = sends.filter((record) =>
      emailAddress(record.to) === from && !!date && date >= Date.parse(record.submittedAt),
    );
    const refs = new Set([message.inReplyTo, ...(message.references ?? [])]
      .flatMap((value) => value?.split(/\s+/) ?? [])
      .map((value) => value.replace(/^<|>$/g, "")));
    const record = matches.findLast((record) =>
      [record.id, record.internetMessageId].some(id => id && refs.has(id.replace(/^<|>$/g, ""))),
    ) ?? matches.findLast((record) =>
      !!message.threadId && message.threadId === record.threadId,
    ) ?? matches.findLast((record) =>
      /^(re|aw|sv|res|回复|答复)\s*[:：]/i.test(message.subject) &&
      normalized(message.subject) === normalized(record.subject),
    );
    const customer = record
      ? state.customers.find((row) => row.id === record.customerId)
      : !refs.size && !/^(re|aw|sv|res|回复|答复)\s*[:：]/i.test(message.subject)
        ? customersByEmail.get(from)
        : undefined;
    if (!customer) continue;
    const reply = {
      customerId: customer.id,
      account: mailbox,
      mailboxId,
      senderAccountId: record?.senderAccountId,
      sendRecordId: record?.id,
      message,
    };
    (state.customerReplies ??= []).push(reply);
    replies.set(message.id, reply);
    if (record) {
      customer.workflow = {
        ...defaultWorkflow,
        ...customer.workflow,
        nextFollowUp: "",
      };
      if (["lead", "contacted"].includes(customer.workflow.stage))
        customer.workflow.stage = "replied";
      if (customer.status === "queued") {
        customer.status = "review";
        const draft = customer.drafts.at(-1);
        if (draft) draft.approvedVersion = undefined;
      }
    }
    changed = true;
  }
  return changed;
}
