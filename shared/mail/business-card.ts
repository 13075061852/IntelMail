import type { Company } from "../domain.js";
import { DEFAULT_CARD_IMAGE } from "./business-card-default.js";

export const BUSINESS_CARD_CID = "intelmail-dawnrisecamp-card";
export const BUSINESS_CARD_FILENAME = "dawnrisecamp-business-card.jpg";

/** The card artwork: the uploaded image, otherwise the bundled default. */
export function businessCardImage(company: Company) {
  return company.cardImage || DEFAULT_CARD_IMAGE;
}

/** Card image source for previews. */
export function businessCardDataUrl(company: Company, _from?: string) {
  return businessCardImage(company);
}

type CardImage = { filename: string; contentType: string; base64: string };

/** Split a `data:` image URL into the parts a mail attachment needs. */
function cardImage(company: Company): CardImage {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(
    businessCardImage(company),
  );
  if (!match) throw new Error("名片图片已损坏，请重新上传一张 PNG 或 JPG 图片");
  return {
    filename: BUSINESS_CARD_FILENAME.replace(
      /\.[a-z]+$/i,
      "." + match[1].split("/")[1].replace("jpeg", "jpg"),
    ),
    contentType: match[1],
    base64: match[2],
  };
}

/** The card as an inline mail part. */
export function businessCardFile(company: Company): CardImage {
  return cardImage(company);
}

/** Outreach mails carry the card unless the company turned it off. */
export function includeBusinessCard(company: Company) {
  return company.attachBusinessCard !== false;
}

/** Card image source for previews, or undefined when the card is switched off. */
export function businessCardSource(company: Company, from?: string) {
  return includeBusinessCard(company)
    ? businessCardDataUrl(company, from)
    : undefined;
}
