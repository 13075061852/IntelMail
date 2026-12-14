import { businessCardSource } from "../../../shared/mail/business-card";
import type { Company } from "../../../shared/domain";
import { outreachHtml } from "../../../shared/mail/outreach-html";
import { MailHtml } from "../../components/MailHtml";

export default function ApprovalPreview({
  company,
  body,
  email,
}: {
  company: Company;
  body: string;
  email?: string;
}) {
  return (
    <MailHtml
      outgoing
      html={outreachHtml(body, company, businessCardSource(company, email))}
    />
  );
}
