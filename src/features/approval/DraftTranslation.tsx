import { useEffect, useState } from "react";
import type { Company, Draft, DraftTranslation } from "../../../shared/domain";
import { currentTranslation } from "../../../shared/mail/draft-translation";
import { outreachHtml } from "../../../shared/mail/outreach-html";
import { businessCardSource } from "../../../shared/mail/business-card";
import { MailHtml } from "../../components/MailHtml";

export function DraftTranslationView({
  draft,
  company,
  senderEmail,
}: {
  customerId: string;
  draft: Draft;
  company: Company;
  senderEmail: string;
}) {
  const [translation, setTranslation] = useState<DraftTranslation | undefined>(
    () => currentTranslation(draft),
  );
  useEffect(() => {
    setTranslation(currentTranslation(draft));
  }, [draft.version, draft.subject, draft.body, draft.translation]);
  return (
    <div className="draft-translation">
      {translation ? (
        <>
          <h3 className="translation-subject">{translation.subject}</h3>
          <MailHtml
            outgoing
            html={outreachHtml(
              translation.body,
              company,
              businessCardSource(company, senderEmail),
            )}
          />
        </>
      ) : (
        <div className="translation-empty">
          <p>此邮件生成时未同时保存中文版本。</p>
          <p>重新生成邮件后会自动生成中英文版本。</p>
        </div>
      )}
    </div>
  );
}
