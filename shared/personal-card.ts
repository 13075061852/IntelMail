import type { Company } from "./domain.js";
import { DEFAULT_PERSONAL_CARD_IMAGE } from "./personal-card-default.js";

export const PERSONAL_CARD_CID = "intelmail-personal-card";
export const PERSONAL_CARD_TEXT =
  "TOM ZHANG, Sales Manager, Outdoor Gear\ntom@dawnriseteam.com\ndawnrisecamp.com";
export function personalCardImage(company: Pick<Company, "personalCardImage">) {
  return company.personalCardImage || DEFAULT_PERSONAL_CARD_IMAGE;
}
export function personalCardHtml(
  company: Pick<Company, "personalCardImage">,
  source = personalCardImage(company),
) {
  const safeSource = source
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;");
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:22px;width:100%;max-width:620px;font-family:Arial,sans-serif;font-size:14px;line-height:1.6;color:#24334a"><tr><td style="padding:0 0 12px"><img src="${safeSource}" alt="DawnRiseCamp — Outdoor Products Supplier" width="326" style="display:block;width:326px;max-width:100%;height:auto;border:0"></td></tr><tr><td style="border-top:1px solid #a7a7a7;padding-top:10px"><strong>TOM ZHANG</strong>, Sales Manager, Outdoor Gear</td></tr><tr><td style="padding-top:4px"><a href="mailto:tom@dawnriseteam.com" style="color:#3973b9;text-decoration:underline">tom@dawnriseteam.com</a></td></tr><tr><td style="padding-top:4px"><a href="https://dawnrisecamp.com" style="color:#24334a;text-decoration:none">dawnrisecamp.com</a></td></tr></table>`;
}
