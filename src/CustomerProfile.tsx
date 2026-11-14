import type { Customer } from "../shared/domain";
import { customerProfileFields } from "../shared/customer-profile";

export function CustomerProfile({ customer }: { customer: Customer }) {
  const fields = customerProfileFields(customer);
  return (
    <div className="customer-profile">
      <section className="profile-section customer-original-data">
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
    </div>
  );
}
