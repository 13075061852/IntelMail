import MailComposer from "nodemailer/lib/mail-composer/index.js";
import type { GmailMail } from "./types.js";

/**
 * Gmail accepts a base64url RFC 822 message, so the same composer that feeds
 * SMTP builds the payload. Attachments are kept because Gmail supports them.
 */
export async function encodeGmailMessage(mail: GmailMail): Promise<string> {
  const parent =
    mail.replyInternetMessageId ??
    (/^<?[^<>\s@]+@[^<>\s@]+>?$/.test(mail.replyMessageId ?? "")
      ? mail.replyMessageId
      : undefined);
  const composer = new MailComposer({
    from: mail.from,
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
    ...(mail.html ? { html: mail.html } : {}),
    messageId: mail.messageId,
    ...(parent
      ? {
          inReplyTo: parent,
          references: [parent],
        }
      : {}),
    ...(mail.attachments?.length
      ? {
          attachments: mail.attachments.map((attachment) => ({
            filename: attachment.filename,
            content: attachment.content,
            contentType: attachment.contentType,
            ...(attachment.contentDisposition === "inline"
              ? { cid: attachment.cid, contentDisposition: "inline" as const }
              : {}),
          })),
        }
      : {}),
  });
  const compiled = await composer.compile().build();
  return Buffer.from(compiled).toString("base64url");
}
