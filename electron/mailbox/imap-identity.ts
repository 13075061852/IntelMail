import { createHash } from "node:crypto";
import type { ImapFlow } from "imapflow";
import { GmailFailure } from "../mail/types.js";

export type ImapFolder = "inbox" | "sent";
const idPattern =
  /^(qq|zoho|fastmail)-(inbox|sent)-([1-9]\d{0,9})-([a-f0-9]{24})$/;

/** A UID is valid only for one account, selected folder and UIDVALIDITY. */
export function imapId(
  provider: string,
  user: string,
  folder: ImapFolder,
  uid: number,
  mailbox: ImapFlow["mailbox"],
) {
  if (
    !mailbox ||
    !mailbox.uidValidity ||
    !mailbox.path ||
    !user ||
    !Number.isSafeInteger(uid) ||
    uid < 1 ||
    uid > 0xffffffff
  )
    throw new GmailFailure("邮箱未提供有效的邮件标识，请刷新邮箱后重试");
  const key = JSON.stringify([
    provider,
    user.trim().toLowerCase(),
    mailbox.path,
    String(mailbox.uidValidity),
  ]);
  const scope = createHash("sha256").update(key).digest("hex").slice(0, 24);
  return `${provider}-${folder}-${uid}-${scope}`;
}
export function parseImapId(id: string, provider: string) {
  const parts = idPattern.exec(id);
  if (!parts || parts[1] !== provider || Number(parts[3]) > 0xffffffff)
    throw new GmailFailure("邮件标识已失效，请刷新邮箱后重试");
  return { id, folder: parts[2] as ImapFolder, uid: Number(parts[3]) };
}
export function checkImapId(
  id: string,
  provider: string,
  user: string,
  mailbox: ImapFlow["mailbox"],
) {
  const target = parseImapId(id, provider);
  if (imapId(provider, user, target.folder, target.uid, mailbox) !== id)
    throw new GmailFailure("邮箱或文件夹已变化，请刷新邮箱后重新选择邮件");
  return target.uid;
}
