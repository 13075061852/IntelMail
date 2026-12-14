import type { Customer } from "../../../shared/domain";
import { customerProfileFields } from "../../../shared/customers/profile-view";

export function CustomerProfile({ customer }: { customer: Customer }) {
  const fields = customerProfileFields(customer);
  return (
    <div className="customer-profile">
      <section className="profile-section customer-original-data">
        {customer.sourceIdentityChanged && (
          <p className="profile-note">
            身份资料已变更。原始表格仅供对照，不会用于新的 AI 研究。
          </p>
        )}
        {fields.length ? (
          <dl className="customer-fields">
            {fields.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="profile-note">暂无客户资料</p>
        )}
      </section>
      {customer.researchHistory?.length ? (
        <details className="profile-section">
          <summary>
            历史研究（{customer.researchHistory.length}，仅供对照）
          </summary>
          {customer.researchHistory
            .slice()
            .reverse()
            .map((entry, index) => (
              <article key={entry.at + index}>
                <strong>
                  {[entry.name, entry.email, entry.website]
                    .filter(Boolean)
                    .join(" · ")}
                </strong>
                <p>{new Date(entry.at).toLocaleDateString()} 归档</p>
                <p style={{ whiteSpace: "pre-wrap" }}>{entry.research}</p>
                {entry.researchNotes && <p>{entry.researchNotes}</p>}
                {entry.sources.map((source) => (
                  <p key={source.url}>
                    {source.title} · {source.url}
                  </p>
                ))}
              </article>
            ))}
        </details>
      ) : null}
    </div>
  );
}
