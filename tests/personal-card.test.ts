import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultCompany } from "../shared/domain.js";
import { outreachHtml } from "../shared/mail/outreach-html.js";
import {
  personalCardImage,
  PERSONAL_CARD_CID,
} from "../shared/mail/personal-card.js";
import { personalCardAttachment } from "../electron/mail/signature.js";
import { commandSchema, mailDraftActionSchema } from "../shared/validation.js";

test("personal signature is optional and independent from company artwork", () => {
  assert.ok(!outreachHtml("Hello", defaultCompany).includes("TOM ZHANG"));
  const company = {
    ...defaultCompany,
    attachBusinessCard: false,
    attachPersonalCard: true,
  };
  const html = outreachHtml(
    "Hello <friend>",
    company,
    undefined,
    `cid:${PERSONAL_CARD_CID}`,
  );
  assert.ok(html.includes("Hello &lt;friend&gt;"));
  assert.ok(html.indexOf("TOM ZHANG") > html.indexOf("Hello"));
  assert.ok(html.includes("mailto:tom@dawnriseteam.com"));
  assert.ok(html.includes(`src="cid:${PERSONAL_CARD_CID}"`));
  const attachment = personalCardAttachment(company);
  assert.equal(attachment.cid, PERSONAL_CARD_CID);
  assert.equal(attachment.contentType, "image/png");
  assert.equal(attachment.filename, "personal-card.png");
  assert.deepEqual(
    attachment.content,
    Buffer.from(personalCardImage(company).split(",")[1], "base64"),
  );
});

test("company settings and manual draft validation retain the personal-card selection", () => {
  const company = {
    ...defaultCompany,
    attachPersonalCard: true,
    personalCardImage: personalCardImage({}),
  };
  const parsed = commandSchema.parse({ type: "company", company });
  assert.deepEqual(parsed, { type: "company", company });
  for (const type of ["save", "send-now"]) {
    const result = mailDraftActionSchema.parse({
      type,
      account: "test@example.com",
      to: "recipient@example.com",
      subject: "Hello",
      body: "Hello",
      attachPersonalCard: true,
    });
    assert.equal(
      "attachPersonalCard" in result && result.attachPersonalCard,
      true,
    );
  }
});
