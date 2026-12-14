import type { ImapFlow } from "imapflow";
import { GmailFailure } from "../mail/types.js";

// ImapFlow emulates MOVE via COPY + DELETE + EXPUNGE without the MOVE extension.
// Refuse that fallback: it can expunge unrelated mail marked by another client.
export async function trashFolder(client: ImapFlow) {
  if (!client.capabilities.has("MOVE"))
    throw new GmailFailure(
      "此邮箱不支持安全移动邮件，未删除任何邮件。请在邮箱网页端操作",
    );
  const boxes = await client.list();
  const trash = boxes.filter(
    (box) =>
      box.specialUse?.toLowerCase() === "\\trash" &&
      !box.flags?.has("\\Noselect"),
  );
  if (
    trash.length !== 1 ||
    !trash[0].path ||
    !client.mailbox ||
    client.mailbox.path === trash[0].path
  )
    throw new GmailFailure("无法确认此邮箱的回收站。请在邮箱网页端操作");
  return trash[0].path;
}
export async function moveToTrash(
  client: ImapFlow,
  uid: number,
  trash: string,
) {
  const current = await client.fetchOne(uid, { uid: true }, { uid: true });
  if (!current || current.uid !== uid) return false;
  const result = await client.messageMove(uid, trash, { uid: true });
  if (!result || result.destination !== trash) return false;
  // If the server returns COPYUID, require the exact source UID.
  if (result.uidMap) return result.uidMap.has(uid);
  const remaining = await client.fetchOne(uid, { uid: true }, { uid: true });
  return remaining === false;
}
