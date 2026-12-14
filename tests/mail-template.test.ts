import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanMailTemplateMarkers } from "../shared/composer/mail-template";
import { sanitizeMailHtml, cleanHtmlMailText } from "../electron/mail/html";

test("removes revealed conditional markers, retaining body", () => {
  const input = "<!--[if !mso]><!--><p>正文</p><!--<![endif]-->";
  assert.equal(cleanMailTemplateMarkers(input), "<p>正文</p>");
});
test("cleans escaped leaked markers like LinkedIn mail without decoding HTML", () => {
  const input =
    "&lt;!--[if !mso]&gt;&lt;!--&gt;<p>正文</p>&lt;!--[if false]&gt;&lt;!--&gt;";
  assert.equal(cleanMailTemplateMarkers(input), "<p>正文</p>");
  assert.equal(
    cleanMailTemplateMarkers("&lt;script&gt; &amp; 1 < 2"),
    "&lt;script&gt; &amp; 1 < 2",
  );
  assert.equal(cleanHtmlMailText(input), "正文");
  assert.ok(!sanitizeMailHtml(input).includes("[if"));
});
test("omits hidden Outlook-only layout and preserves normal table and CSS", () => {
  const input =
    "<!--[if mso]><table><tr><td>duplicate</td></tr></table><![endif]--><table><tr><td>正文</td></tr></table>";
  const result = sanitizeMailHtml(input);
  assert.ok(!result.includes("duplicate"));
  assert.ok(result.includes("<table>"));
  assert.ok(result.includes("正文"));
});
