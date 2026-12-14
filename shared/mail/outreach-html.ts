import type { Company } from "../domain.js";
import { personalCardHtml } from "./personal-card.js";

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
/** Single body layout used by both the approval preview and the outgoing message. */
export function outreachHtml(
  body: string,
  company: Company,
  imageSource?: string,
  personalImageSource?: string,
) {
  const paragraphs = body
    .trim()
    .split(/\n{2,}/)
    .map(
      (paragraph) =>
        `<p style="margin:0 0 18px">${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`,
    )
    .join("");
  const card = imageSource
    ? `<p style="margin:22px 0 0"><img src="${escapeHtml(imageSource)}" alt="${escapeHtml(company.name)} business card" width="620" style="display:block;width:620px;max-width:100%;height:auto;border:0"></p>`
    : "";
  const personal = company.attachPersonalCard
    ? personalCardHtml(company, personalImageSource)
    : "";
  return `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.65;color:#202124;max-width:760px">${paragraphs}${card}${personal}</div>`;
}
