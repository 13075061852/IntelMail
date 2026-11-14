import type { Company } from "../shared/domain.js";
import {
  BUSINESS_CARD_CID,
  BUSINESS_CARD_FILENAME,
  businessCardDataUrl,
  businessCardFile,
} from "../shared/business-card.js";

export { BUSINESS_CARD_CID, BUSINESS_CARD_FILENAME, businessCardDataUrl };

export { outreachHtml } from "../shared/outreach-html.js";

export function outreachAttachment(company: Company, from: string) {
  const file = businessCardFile(company);
  return {
    filename: file.filename,
    content: Buffer.from(file.base64, "base64"),
    contentType: file.contentType,
    contentDisposition: "inline" as const,
    cid: BUSINESS_CARD_CID,
  };
}
