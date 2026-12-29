import { Marked, Renderer, type Token } from "marked";
import { websiteNewsImageUrl } from "../../../shared/website/news";

// Dawnrise's MarkdownContent only formats headings, lists, inline links,
// **bold** and standalone images. Keep richer formatting editable locally.
const unsupportedFormats = new Map([
  ["em", "斜体"],
  ["blockquote", "引用"],
  ["hr", "分隔线"],
  ["codespan", "代码"],
  ["code", "代码"],
  ["table", "表格"],
  ["del", "删除线"],
  ["checkbox", "任务列表"],
  ["html", "HTML"],
]);

export function renderNewsPreview(
  body: string,
  localImages?: ReadonlyMap<string, string>,
) {
  const formats = new Set<string>();
  const imageIndices = new Map<Token, number>();
  const imageLines = new Map<string, number>();
  for (const line of body.split(/\r?\n/)) {
    const value = line.trim();
    if (value.startsWith("![") && value.endsWith(")"))
      imageLines.set(value, (imageLines.get(value) ?? 0) + 1);
  }
  let unsupportedImage = false;
  const html = new Marked({
    breaks: true,
    walkTokens(token) {
      const format = unsupportedFormats.get(token.type);
      if (format) formats.add(format);
      if (token.type === "strong" && token.raw.startsWith("__"))
        formats.add("下划线加粗");
      if (token.type === "heading" && !/^ {0,3}#{1,4}\s/.test(token.raw))
        formats.add("特殊标题");
      if (token.type !== "image") return;
      // Match newsBodyImages even when a preceding image is hidden or invalid.
      imageIndices.set(token, imageIndices.size);
      const count = imageLines.get(token.raw) ?? 0;
      if (!count || token.title) unsupportedImage = true;
      if (count) imageLines.set(token.raw, count - 1);
    },
    renderer: {
      html: () => "",
      heading(token) {
        return Renderer.prototype.heading.call(this, {
          ...token,
          depth: Math.min(4, token.depth + 1),
        });
      },
      list(token) {
        return Renderer.prototype.list.call(this, { ...token, ordered: false });
      },
      link({ tokens }) {
        return this.parser.parseInline(tokens);
      },
      image(token) {
        const index = imageIndices.get(token);
        const url = websiteNewsImageUrl(token.href);
        if (index === undefined || !url) return "";
        const href = localImages?.get(url) ?? url;
        return Renderer.prototype.image
          .call(this, { ...token, href })
          .replace(/^<img\b/, `<img data-news-image-index="${index}"`);
      },
    },
  }).parse(body, { async: false });
  const names = [...formats].slice(0, 3).join("、");
  const formatNote = names
    ? `${names}${formats.size > 3 ? "等" : ""}格式在官网可能显示为原始标记。`
    : "";
  const imageNote = unsupportedImage
    ? "官网图片请单独占一行，使用 ![说明](图片地址)。"
    : "";
  return { html, notice: formatNote + imageNote };
}
