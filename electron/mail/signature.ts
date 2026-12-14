import type { Company } from "../../shared/domain.js";
import {
  personalCardImage,
  PERSONAL_CARD_CID,
} from "../../shared/mail/personal-card.js";
import {
  BUSINESS_CARD_CID,
  BUSINESS_CARD_FILENAME,
  businessCardDataUrl,
  businessCardFile,
} from "../../shared/mail/business-card.js";

export { BUSINESS_CARD_CID, BUSINESS_CARD_FILENAME, businessCardDataUrl };

export { outreachHtml } from "../../shared/mail/outreach-html.js";

export function outreachAttachment(company: Company, _from?: string) {
  const file = businessCardFile(company);
  return {
    filename: file.filename,
    content: Buffer.from(file.base64, "base64"),
    contentType: file.contentType,
    contentDisposition: "inline" as const,
    cid: BUSINESS_CARD_CID,
  };
}

export function personalCardAttachment(
  company: Pick<Company, "personalCardImage">,
) {
  const match =
    /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(
      personalCardImage(company),
    );
  if (!match) throw new Error("个人名片图片无效，请重新上传");
  return {
    filename: `personal-card.${match[1].slice(6).replace("jpeg", "jpg")}`,
    content: Buffer.from(match[2], "base64"),
    contentType: match[1],
    contentDisposition: "inline" as const,
    cid: PERSONAL_CARD_CID,
  };
}
