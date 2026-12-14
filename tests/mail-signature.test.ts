import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultCompany } from "../shared/domain.js";
import { outreachHtml as previewHtml } from "../shared/mail/outreach-html.js";
import {
  businessCardDataUrl,
  businessCardFile,
  businessCardSource,
  includeBusinessCard,
} from "../shared/mail/business-card.js";
import { DEFAULT_CARD_IMAGE } from "../shared/mail/business-card-default.js";
import {
  outreachHtml,
  outreachAttachment,
  BUSINESS_CARD_CID,
} from "../electron/mail/signature.js";

test("preview and transport share one HTML renderer, without preview-only content", () => {
  assert.equal(previewHtml, outreachHtml);
  const image = businessCardDataUrl(defaultCompany, "sender@example.com");
  const preview = previewHtml("Hello\n\nSignature", defaultCompany, image);
  const sent = outreachHtml(
    "Hello\n\nSignature",
    defaultCompany,
    `cid:${BUSINESS_CARD_CID}`,
  );
  assert.equal(preview.replace(image, `cid:${BUSINESS_CARD_CID}`), sent);
  assert.ok(!preview.includes("正文末尾"));
  assert.ok(!preview.includes("随开发信发送"));
});
test("outreach puts the inline company image after body and signature", () => {
  const body = "Hello Jane,\n\nProduct information\n\nBest regards,\nDawson";
  const html = outreachHtml(body, defaultCompany, `cid:${BUSINESS_CARD_CID}`);
  const image = html.indexOf("<img");
  assert.ok(image > html.indexOf("Dawson"));
  assert.match(html, new RegExp(`src="cid:${BUSINESS_CARD_CID}"`));
  const attachment = outreachAttachment(defaultCompany, "sender@example.com");
  assert.equal(attachment.cid, BUSINESS_CARD_CID);
  assert.equal(attachment.contentDisposition, "inline");
  assert.equal(attachment.contentType, "image/jpeg");
  assert.equal(attachment.filename, "dawnrisecamp-business-card.jpg");
  const expected = Buffer.from(DEFAULT_CARD_IMAGE.split(",")[1], "base64");
  assert.deepEqual(attachment.content, expected);
  assert.ok(expected.subarray(0, 2).equals(Buffer.from([0xff, 0xd8])));
});
test("the built-in card is the bundled image, so nothing has to be uploaded", () => {
  assert.equal(businessCardDataUrl(defaultCompany), DEFAULT_CARD_IMAGE);
  assert.ok(DEFAULT_CARD_IMAGE.startsWith("data:image/jpeg;base64,"));
  // Company text no longer changes the artwork; only a new upload does.
  const renamed = { ...defaultCompany, contactName: "Alice", phone: "+123" };
  assert.equal(businessCardDataUrl(renamed), DEFAULT_CARD_IMAGE);
  const uploaded = `data:image/png;base64,${Buffer.from("mine").toString("base64")}`;
  assert.equal(
    businessCardDataUrl({ ...renamed, cardImage: uploaded }),
    uploaded,
  );
});
test("preview and send attachment use the same saved company and sender identity", () => {
  const company = {
    ...defaultCompany,
    name: "Edited Company",
    contactName: "Alice",
    phone: "+123",
  };
  const data = businessCardDataUrl(company, "alice@example.com");
  assert.ok(
    Buffer.from(data.split(",")[1], "base64").equals(
      outreachAttachment(company, "alice@example.com").content,
    ),
  );
});
test("outreach mail can drop the business card on request", () => {
  const body = "Hello Jane,\n\nBest regards,\nDawson";
  const plain = outreachHtml(body, defaultCompany);
  assert.ok(!plain.includes("<img"));
  assert.ok(plain.includes("Dawson"));
  assert.equal(includeBusinessCard(defaultCompany), true);
  assert.equal(
    includeBusinessCard({ ...defaultCompany, attachBusinessCard: false }),
    false,
  );
  assert.equal(
    businessCardSource(defaultCompany, "sender@example.com"),
    businessCardDataUrl(defaultCompany, "sender@example.com"),
  );
  assert.equal(
    businessCardSource(
      { ...defaultCompany, attachBusinessCard: false },
      "sender@example.com",
    ),
    undefined,
  );
});
test("an uploaded card image replaces the built-in one", () => {
  const image = `data:image/png;base64,${Buffer.from("card").toString("base64")}`;
  const company = { ...defaultCompany, cardImage: image };
  assert.equal(businessCardDataUrl(company, "sender@example.com"), image);
  const file = businessCardFile(company);
  assert.equal(file.contentType, "image/png");
  assert.equal(file.filename, "dawnrisecamp-business-card.png");
  const attachment = outreachAttachment(company, "sender@example.com");
  assert.equal(attachment.contentType, "image/png");
  assert.equal(attachment.cid, BUSINESS_CARD_CID);
  assert.equal(Buffer.from(attachment.content).toString(), "card");
  assert.throws(
    () => businessCardFile({ ...defaultCompany, cardImage: "not-an-image" }),
    /名片图片已损坏/,
  );
});
test("text and company labels are escaped", () => {
  const company = { ...defaultCompany, name: '<script>alert("x")</script>' };
  const html = outreachHtml(
    "Hello <script>bad</script>",
    company,
    `cid:${BUSINESS_CARD_CID}`,
  );
  assert.ok(!html.includes("<script>"));
});
