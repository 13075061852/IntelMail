import { load } from "cheerio";
import { cleanMailTemplateMarkers } from "../../shared/composer/mail-template.js";

export function cleanPlainMailText(value: string) {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/\[image:\s*[^\]]*\]/gi, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Presentational attributes and scoped CSS keep table-based mail layouts intact.
const mailAttributes = new Set([
  "href",
  "src",
  "title",
  "alt",
  "colspan",
  "rowspan",
  "dir",
  "lang",
  "style",
  "class",
  "id",
  "align",
  "valign",
  "width",
  "height",
  "bgcolor",
  "border",
  "cellpadding",
  "cellspacing",
  "color",
  "face",
  "size",
  "scope",
  "role",
  "aria-label",
  "aria-hidden",
]);

const blockedCss =
  /expression\s*\(|javascript\s*:|vbscript\s*:|behavior\s*:|-moz-binding|@import|position\s*:\s*fixed/i;

/** Keep mail CSS but drop anything that could fetch remote resources or execute. */
function cleanMailCss(value: string) {
  const css = value
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/url\s*\([^)]*\)/gi, "none")
    .replace(/@import[^;]*;?/gi, "")
    .trim();
  if (!css || blockedCss.test(css) || blockedCss.test(css.replace(/\s+/g, "")))
    return "";
  return css.slice(0, 20000);
}

export function sanitizeMailHtml(value: string) {
  const $ = load(cleanMailTemplateMarkers(value));
  const headCss = $("head style")
    .map((_, node) => String($(node).text()))
    .get()
    .join("\n");
  $(
    "script,iframe,object,embed,noscript,svg,head,meta,link,base,form,input,button,textarea,select,[hidden]",
  ).remove();
  $("*").each((_, node) => {
    if (!("attribs" in node)) return;
    for (const name of Object.keys(node.attribs ?? {})) {
      const key = name.toLowerCase();
      if (!mailAttributes.has(key)) {
        $(node).removeAttr(name);
        continue;
      }
      const raw = String($(node).attr(name) ?? "");
      if (key === "src") {
        // Only keep HTTPS images and supported inline raster images.
        if (
          !/^(https:\/\/|data:image\/(?:png|jpe?g|gif|webp);base64,)/i.test(
            raw.trim(),
          )
        )
          $(node).removeAttr(name);
      } else if (key === "style") {
        const css = cleanMailCss(raw);
        if (css) $(node).attr("style", css);
        else $(node).removeAttr(name);
      } else if (key === "width" || key === "height") {
        if (!/^\d{1,5}(?:px|%)?$/i.test(raw.trim())) $(node).removeAttr(name);
      }
    }
    const href = $(node).attr("href");
    if (href && !/^(https?:|mailto:)/i.test(href)) $(node).removeAttr("href");
    if (href) {
      $(node).attr("target", "_blank");
      $(node).attr("rel", "noopener noreferrer");
    }
  });
  $("style").each((_, node) => {
    const css = cleanMailCss(String($(node).text()));
    if (css) $(node).text(css);
    else $(node).remove();
  });
  const scoped = cleanMailCss(headCss);
  const body = $("body").html() || $.root().html() || "";
  return scoped ? `<style>${scoped}</style>${body}` : body;
}

export function cleanHtmlMailText(value: string) {
  const $ = load(cleanMailTemplateMarkers(value));
  $("script,style,iframe,object,noscript,svg,head,img,[hidden]").remove();
  $("a").each((_, node) => {
    const link = $(node).attr("href") || "";
    if (!$(node).text().trim() && /^https?:\/\//i.test(link))
      $(node).text(link);
  });
  $("br").replaceWith("\n");
  $("p,div,section,article,header,footer,li,tr,h1,h2,h3,h4,blockquote").append(
    "\n\n",
  );
  return $.root()
    .text()
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const skipTranslationTags = new Set([
  "style",
  "script",
  "noscript",
  "svg",
  "iframe",
  "object",
  "embed",
  "title",
  "head",
]);

function isHiddenHtmlElement(attribs?: Record<string, string>) {
  if (!attribs) return false;
  if ("hidden" in attribs) return true;
  const style = attribs.style ?? "";
  if (!style) return false;
  if (/(?:^|;)\s*display\s*:\s*none\b/i.test(style)) return true;
  if (/(?:^|;)\s*visibility\s*:\s*hidden\b/i.test(style)) return true;
  if (
    /(?:^|;)\s*opacity\s*:\s*0(?:\.0+)?(?:\s*!important)?\s*(?:;|$)/i.test(
      style,
    )
  )
    return true;
  if (
    /(?:^|;)\s*font-size\s*:\s*0(?:px|pt|em|rem|%)?(?:\s*!important)?\s*(?:;|$)/i.test(
      style,
    )
  )
    return true;
  const zeroMaxHeight =
    /(?:^|;)\s*max-height\s*:\s*0(?:px|pt|em|rem|%)?(?:\s*!important)?\s*(?:;|$)/i.test(
      style,
    );
  const zeroHeight =
    /(?:^|;)\s*height\s*:\s*0(?:px|pt|em|rem|%)?(?:\s*!important)?\s*(?:;|$)/i.test(
      style,
    );
  const hiddenOverflow =
    /(?:^|;)\s*overflow\s*:\s*hidden\b/i.test(style) ||
    /(?:^|;)\s*mso-hide\s*:\s*all\b/i.test(style);
  if ((zeroMaxHeight || zeroHeight) && hiddenOverflow) return true;
  return false;
}

function isTranslatableText(text: string) {
  if (!text) return false;
  // Skip invisible filler characters (&zwnj;, &nbsp;, soft hyphen, etc.)
  const cleaned = text
    .replace(/[\u00A0\u00AD\u034F\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, "")
    .trim();
  if (!cleaned) return false;
  // Must contain at least one letter (skips pure numbers, prices, dates, punctuation, emojis)
  if (!/\p{L}/u.test(cleaned)) return false;
  // Skip pure URLs and email addresses
  if (/^(?:https?:\/\/|www\.)\S+$/i.test(cleaned)) return false;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) return false;
  return true;
}

export type HtmlTranslationSegment = { id: string; text: string };
export type HtmlTranslationPlan = {
  segments: HtmlTranslationSegment[];
  apply(translated: Record<string, string>): string;
};

const MAX_HTML_SEGMENTS = 300;
const MAX_HTML_CHARS = 24_000;

export function prepareHtmlTranslation(html: string): HtmlTranslationPlan {
  const $ = load(cleanMailTemplateMarkers(html), null, false);
  const segments: HtmlTranslationSegment[] = [];
  const textToId = new Map<string, string>();
  const bindings: {
    node: { data: string };
    id: string;
    leading: string;
    trailing: string;
  }[] = [];
  let totalChars = 0;

  const root = $.root()[0];
  const visit = (
    nodes: typeof root.children | undefined,
    insidePre: boolean,
  ) => {
    if (!nodes) return;
    for (const node of nodes) {
      if (node.type === "text" && typeof node.data === "string") {
        const raw: string = node.data;
        const leading = raw.match(/^\s*/)?.[0] ?? "";
        const trailing = raw.slice(leading.length).match(/\s*$/)?.[0] ?? "";
        const core = raw.slice(leading.length, raw.length - trailing.length);
        if (!core) continue;
        const normalized = insidePre ? core : core.replace(/\s+/g, " ");
        if (!isTranslatableText(normalized)) continue;
        let id = textToId.get(normalized);
        if (id === undefined) {
          if (
            segments.length >= MAX_HTML_SEGMENTS ||
            totalChars + normalized.length > MAX_HTML_CHARS
          ) {
            continue;
          }
          id = String(segments.length);
          textToId.set(normalized, id);
          segments.push({ id, text: normalized });
          totalChars += normalized.length;
        }
        bindings.push({ node, id, leading, trailing });
      } else if (
        node.type === "tag" ||
        node.type === "style" ||
        node.type === "script"
      ) {
        const tag = String(node.name ?? "").toLowerCase();
        if (skipTranslationTags.has(tag)) continue;
        if (isHiddenHtmlElement(node.attribs)) continue;
        visit(node.children, insidePre || tag === "pre");
      } else if ("children" in node) {
        visit(node.children, insidePre);
      }
    }
  };

  visit(root?.children, false);

  return {
    segments,
    apply(translated) {
      for (const { node, id, leading, trailing } of bindings) {
        const next = translated[id];
        if (typeof next === "string" && next.trim()) {
          node.data = `${leading}${next.trim()}${trailing}`;
        }
      }
      return $.root().html() || html;
    },
  };
}

export function splitHtmlTranslationChunks(
  segments: HtmlTranslationSegment[],
  maxChars = 1600,
  maxItems = 30,
): HtmlTranslationSegment[][] {
  if (!segments.length) return [];
  const chunks: HtmlTranslationSegment[][] = [];
  let current: HtmlTranslationSegment[] = [];
  let chars = 0;
  for (const segment of segments) {
    if (
      current.length > 0 &&
      (current.length >= maxItems || chars + segment.text.length > maxChars)
    ) {
      chunks.push(current);
      current = [];
      chars = 0;
    }
    current.push(segment);
    chars += segment.text.length;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

export function splitPlainTextChunks(body: string, maxChars = 1800): string[] {
  if (body.length <= maxChars + 600) return [body];
  const paragraphs = body.split(/\n{2,}/);
  const chunks: string[] = [];
  let current: string[] = [];
  let chars = 0;
  for (const paragraph of paragraphs) {
    const extra = current.length ? paragraph.length + 2 : paragraph.length;
    if (current.length > 0 && chars + extra > maxChars) {
      chunks.push(current.join("\n\n"));
      current = [paragraph];
      chars = paragraph.length;
    } else {
      current.push(paragraph);
      chars += extra;
    }
  }
  if (current.length > 0) chunks.push(current.join("\n\n"));
  return chunks;
}
