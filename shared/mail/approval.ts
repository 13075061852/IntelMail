import { z } from "zod";
import {
  applicationSignature,
  draftSignOff,
  hasSignature,
} from "./signature.js";
import type {
  AppState,
  Command,
  Company,
  Customer,
  Draft,
  SenderAccount,
} from "../domain.js";
import { suppressionIndex } from "../workspace.js";

const address = z.string().email();
export function validRecipient(value: string) {
  return address.safeParse(value).success;
}
export const reviewSchema = z.object({
  senderId: z.string().min(1).max(1000),
  senderEmail: z.string().email(),
  profile: z.string().min(1).max(5_000_000),
  targets: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        version: z.number().int().positive(),
        createdAt: z.string().max(100),
        subject: z.string().min(1),
        body: z.string().min(1),
        recipient: z.string().email(),
        status: z.enum(["review", "approved"]),
      }),
    )
    .min(1),
  identityConfirmed: z.boolean(),
});
export type Review = z.infer<typeof reviewSchema>;
export type DeliveryCommand = Extract<Command, { type: "approve" | "queue" }>;

export function profileKey(profile: Company) {
  return JSON.stringify(profile, Object.keys(profile).sort());
}

export function sameProfile(before: Company, after: Company) {
  // Company fields are primitive. Compare long shared image strings without serializing them for each recipient.
  const keys = new Set([
    ...Object.keys(before),
    ...Object.keys(after),
  ] as (keyof Company)[]);
  for (const key of keys) if (before[key] !== after[key]) return false;
  return true;
}

export function captureReview(
  customers: readonly Customer[],
  sender: SenderAccount,
  company: Company,
  identityConfirmed = false,
): Review {
  return {
    senderId: sender.id,
    senderEmail: sender.email.toLowerCase(),
    profile: profileKey(company),
    identityConfirmed,
    targets: customers.map((c) => {
      const draft = c.drafts.at(-1);
      if (!draft || (c.status !== "review" && c.status !== "approved"))
        throw new Error("草稿状态已变化，请重新预览");
      return {
        id: c.id,
        version: draft.version,
        createdAt: draft.createdAt,
        subject: draft.subject,
        body: draft.body,
        recipient: c.email.toLowerCase(),
        status: c.status,
      };
    }),
  };
}

export function senderChanged(
  c: Customer,
  d: Draft,
  senderId: string,
  company: Company,
) {
  const previous = d.approvedCompany ?? d.company;
  return !!(
    d.identityChanged ||
    (d.approvedSenderId && d.approvedSenderId !== senderId) ||
    (c.status === "approved" &&
      c.senderAccountId &&
      c.senderAccountId !== senderId) ||
    (previous && !sameProfile(previous, company))
  );
}

/** Only change an exact, trailing application signature. Never rewrite free-form prose. */
export function reviewedBody(draft: Draft, company: Company) {
  const saved = (draft.company ?? draft.approvedCompany)?.signature?.trim();
  if (!saved || saved === company.signature.trim()) return draft.body;
  const body = draft.body.trimEnd();
  const closing = draftSignOff(draft);
  const previous = applicationSignature(saved, closing);
  if (!hasSignature(body, previous)) return draft.body;
  return [
    body.slice(0, -previous.length).trimEnd(),
    applicationSignature(company.signature, closing),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Validate every row before changing the first one. The renderer and IPC both use this check. */
export function validateReview(
  state: AppState,
  command: DeliveryCommand,
  sender: SenderAccount,
  company: Company,
  isWriting: (id: string) => boolean = () => false,
) {
  const { ids, review } = command;
  if (state.demo) throw new Error("示例客户不能发送真实邮件");
  if (
    !review ||
    !ids.length ||
    review.targets.length !== ids.length ||
    new Set(ids).size !== ids.length
  )
    throw new Error("审批清单不完整，请重新预览");
  if (
    sender.id !== command.senderAccountId ||
    review.senderId !== sender.id ||
    review.senderEmail !== sender.email.toLowerCase() ||
    review.profile !== profileKey(company)
  )
    throw new Error("发件账号或公司资料已变化，请重新预览");
  const blocked = suppressionIndex(state);
  const rows = new Map(state.customers.map((c) => [c.id, c]));
  for (const [index, target] of review.targets.entries()) {
    const c = rows.get(target.id),
      d = c?.drafts.at(-1);
    if (
      !c ||
      !d ||
      ids[index] !== target.id ||
      target.status !== c.status ||
      d.version !== target.version ||
      d.subject !== target.subject ||
      d.body !== target.body ||
      d.createdAt !== target.createdAt ||
      target.recipient !== c.email.toLowerCase()
    )
      throw new Error("客户、收件地址或邮件版本已变化，请重新预览");
    if (isWriting(c.id))
      throw new Error(c.name + " 正在写信，请等待完成再审批");
    if (!validRecipient(c.email))
      throw new Error((c.name || "该客户") + " 尚无有效邮箱，请先补充");
    if (c.blocked || blocked(c.email))
      throw new Error((c.name || c.email) + " 已禁止联系");
    if (
      senderChanged(c, d, sender.id, company) &&
      (command.type === "queue" || !review.identityConfirmed)
    )
      throw new Error("客户或发件身份已变化，请核对最终内容并重新审批");
  }
}

export function hasBoundApproval(c: Customer, d = c.drafts.at(-1)) {
  return !!(
    d &&
    validRecipient(c.email) &&
    !c.id.startsWith("demo-") &&
    d.approvedVersion === d.version &&
    !d.identityChanged &&
    d.approvedCompany &&
    d.approvedSenderId &&
    d.approvedSenderId === c.senderAccountId &&
    c.senderAccount &&
    d.approvedRecipient === c.email.toLowerCase()
  );
}

export function readyForSubmission(
  c: Customer,
  d: Draft | undefined,
  sender: SenderAccount,
) {
  return (
    !!d &&
    hasBoundApproval(c, d) &&
    c.senderAccountId === sender.id &&
    c.senderAccount?.toLowerCase() === sender.email.toLowerCase()
  );
}
