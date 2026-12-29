import test from "node:test";
import assert from "node:assert/strict";
import { renderNewsPreview } from "../src/features/website/news-preview";
import { websiteNewsImageUrl } from "../shared/website/news";
import { replaceNewsBodyImage } from "../shared/website/news-editor";

test("news preview follows site heading levels, bullets and line breaks without link actions", () => {
  const { html, notice } = renderNewsPreview(
    [
      "# Details",
      "## Material",
      "#### Size",
      "1. First",
      "2. Second",
      "",
      "**Weight**",
      "[Guide](/news/guide)",
      "",
      "![Tent](/media/cms/tent.webp)",
    ].join("\n"),
  );
  assert.equal(notice, "");
  assert.match(html, /<h2>Details<\/h2>\s*<h3>Material<\/h3>\s*<h4>Size<\/h4>/);
  assert.match(html, /<ul>\s*<li>First<\/li>/);
  assert.match(html, /<strong>Weight<\/strong><br>Guide/);
  assert.doesNotMatch(html, /<a\b|href=/);
  assert.match(html, /data-news-image-index="0"/);
});

test("news preview flags unsupported formats without losing editor formatting", () => {
  const { html, notice } = renderNewsPreview(
    "*A* and *B*\n\n> Quote\n\n---\n\n`sample`",
  );
  assert.match(notice, /斜体、引用、分隔线等格式/);
  assert.match(html, /<em>A<\/em>/);
  assert.match(html, /<blockquote>/);
  assert.match(html, /<hr>/);
  assert.match(html, /<code>sample<\/code>/);
  assert.match(renderNewsPreview("`item`").notice, /代码/);
  assert.match(renderNewsPreview("|A|B|\n|-|-|\n|1|2|").notice, /表格/);
});

test("news preview keeps source image indices through rejected and nested images", () => {
  const image = "![tent](/media/cms/tent.webp)";
  const body = [
    "![bad](javascript:invalid)",
    "![outer ![nested](/inner.webp)](/outer.webp)",
    "> " + image,
    image,
  ].join("\n\n");
  const local = new Map([
    [websiteNewsImageUrl("/media/cms/tent.webp")!, "blob:local-preview"],
  ]);
  const { html, notice } = renderNewsPreview(body, local);
  assert.match(notice, /单独占一行/);
  assert.deepEqual(
    [...html.matchAll(/data-news-image-index="(\d+)"/g)].map((m) => m[1]),
    ["1", "3", "4"],
  );
  assert.equal(html.match(/src="blob:local-preview"/g)?.length, 2);
  assert.equal(
    replaceNewsBodyImage(body, 4, "/media/cms/new.webp"),
    body.slice(0, -image.length) + "![tent](/media/cms/new.webp)",
  );
  assert.doesNotMatch(html, /javascript:/);
});

test("news preview rejects raw HTML and non-HTTPS image sources", () => {
  const { html, notice } = renderNewsPreview(
    '<script>alert(1)</script>\n\n<img src="https://example.com/raw.png">\n\n[click](javascript:invalid) ![bad](data:text/html,hello)',
  );
  assert.match(notice, /HTML/);
  assert.match(html, /click/);
  assert.doesNotMatch(html, /<(?:a|img|script)\b|javascript:|data:/);
});
