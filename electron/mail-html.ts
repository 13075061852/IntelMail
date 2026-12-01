import { load } from "cheerio";
import { cleanMailTemplateMarkers } from "../shared/mail-template.js";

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
    .map((_, node: any) => String($(node).text()))
    .get()
    .join("\n");
  $(
    "script,iframe,object,embed,noscript,svg,head,meta,link,base,form,input,button,textarea,select,[hidden]",
  ).remove();
  $("*").each((_, node: any) => {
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
  $("style").each((_, node: any) => {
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
