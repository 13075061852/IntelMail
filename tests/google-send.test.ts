import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeGmailMessage } from "../electron/mail/google-send.js";
import { defaultCompany } from "../shared/domain.js";
import { outreachAttachment } from "../electron/mail/signature.js";

const decode = (raw: string) => Buffer.from(raw, "base64url").toString("utf8");

test("a reply keeps its threading headers and text body", async () => {
  const raw = await encodeGmailMessage({
    from: "dawson@dawnrisecamp.com",
    to: "jane@example.com",
    subject: "Re: tents",
    text: "Hello Jane,\n\nBest regards,\nDawson",
    messageId: "<abc@dawnrisecamp.com>",
    replyMessageId: "<orig@example.com>",
  });
  const message = decode(raw);
  assert.match(message, /^From: dawson@dawnrisecamp\.com$/m);
  assert.match(message, /^To: jane@example\.com$/m);
  assert.match(message, /^Subject: Re: tents$/m);
  assert.match(message, /^In-Reply-To: <orig@example\.com>$/m);
  assert.match(message, /^References: <orig@example\.com>$/m);
  assert.match(message, /Hello Jane,/);
  // base64url must never contain characters Gmail rejects.
  assert.ok(!/[+/=]/.test(raw));
});

test("HTML plus the inline business card travels as one message", async () => {
  const attachment = outreachAttachment(
    defaultCompany,
    "dawson@dawnrisecamp.com",
  );
  const raw = await encodeGmailMessage({
    from: "dawson@dawnrisecamp.com",
    to: "buyer@example.com",
    subject: "Camping gear",
    text: "Plain fallback",
    html: `<p>Plain fallback</p><img src="cid:${attachment.cid}">`,
    attachments: [attachment],
    messageId: "<def@dawnrisecamp.com>",
  });
  const message = decode(raw);
  assert.match(message, /multipart\/related/);
  assert.match(message, /Content-Type: text\/html/);
  assert.ok(
    message.includes(`Content-ID: <${attachment.cid}>`) ||
      message.includes(`cid:${attachment.cid}`),
  );
  assert.ok(message.length > 10_000, "the card image is embedded");
});
