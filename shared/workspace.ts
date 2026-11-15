import type { AppState, Customer } from "./domain.js";
import type { InboxMessage } from "./gmail.js";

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
  id: string;
  customerId: string;
  version: number;
  to: string;
  from: string;
  subject: string;
  body: string;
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
  message: InboxMessage;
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
/** Match a real reply reference first; subject fallback also requires both identities and date. */
export function collectReplies(
  state: AppState,
  account: string,
  messages: InboxMessage[],
) {
  let changed = false;
  const normalized = (s: string) =>
    s
      .replace(/^(?:(?:re|fw|fwd|回复|答复)\s*[:：]\s*)+/i, "")
      .trim()
      .toLowerCase();
  for (const message of messages) {
    if (
      state.customerReplies?.some(
        (r) => r.account === account && r.message.id === message.id,
      )
    )
      continue;
    const record = state.sendRecords?.findLast((r) => {
      if (
        emailAddress(r.from) !== emailAddress(account) ||
        emailAddress(r.to) !== emailAddress(message.from)
      )
        return false;
      if (
        r.legacy ||
        r.status !== "sent" ||
        !Number.isFinite(Date.parse(message.date)) ||
        !Number.isFinite(Date.parse(r.submittedAt)) ||
        Date.parse(message.date) < Date.parse(r.submittedAt)
      )
        return false;
      const refs = `${message.inReplyTo ?? ""} ${(message.references ?? []).join(" ")}`;
      return (
        refs.includes(r.id) ||
        (!!message.threadId && message.threadId === r.threadId) ||
        (/^(re|回复|答复)\s*[:：]/i.test(message.subject) &&
          normalized(message.subject) === normalized(r.subject))
      );
    });
    if (!record) continue;
    (state.customerReplies ??= []).push({
      customerId: record.customerId,
      account,
      message,
    });
    const customer = state.customers.find((c) => c.id === record.customerId);
    if (customer) {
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
