import type { Company } from "./domain.js";
import { DEFAULT_PERSONAL_CARD_IMAGE } from "./personal-card-default.js";

export const PERSONAL_CARD_CID = "intelmail-personal-card";
type PersonalCardCompany = Pick<
  Company,
  "personalCardImage" | "personalName" | "personalTitle" | "personalEmail" | "personalWebsite"
>;

export function personalCardDetails(company: PersonalCardCompany) {
  return {
    name: company.personalName?.trim() || "TOM ZHANG",
    title: company.personalTitle?.trim() || "Sales Manager, Outdoor Gear",
    email: company.personalEmail?.trim() || "tom@dawnriseteam.com",
    website: company.personalWebsite?.trim() || "dawnrisecamp.com",
  };
}

export function personalCardText(company: PersonalCardCompany) {
  const { name, title, email, website } = personalCardDetails(company);
  return `${name}, ${title}\n${email}\n${website}`;
}

export function personalCardImage(company: Pick<Company, "personalCardImage">) {
  return company.personalCardImage || DEFAULT_PERSONAL_CARD_IMAGE;
}

export function personalCardHtml(
  company: PersonalCardCompany,
  source = personalCardImage(company),
) {
  const safe = (value: string) =>
    value
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;");
  const { name, title, email, website } = personalCardDetails(company);
  const safeSource = safe(source);
  const safeEmail = safe(email);
  const safeWebsite = safe(website);
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:22px;width:100%;max-width:620px;font-family:Arial,sans-serif;font-size:14px;line-height:1.6;color:#24334a"><tr><td style="padding:0 0 12px"><img src="${safeSource}" alt="Personal business card" width="326" style="display:block;width:326px;max-width:100%;height:auto;border:0"></td></tr><tr><td style="border-top:1px solid #a7a7a7;padding-top:10px"><strong>${safe(name)}</strong>, ${safe(title)}</td></tr><tr><td style="padding-top:4px"><a href="mailto:${safeEmail}" style="color:#3973b9;text-decoration:underline">${safeEmail}</a></td></tr><tr><td style="padding-top:4px"><a href="https://${safeWebsite.replace(/^https?:\/\//, "")}" style="color:#24334a;text-decoration:none">${safeWebsite}</a></td></tr></table>`;
}
