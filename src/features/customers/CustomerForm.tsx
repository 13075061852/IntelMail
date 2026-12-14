import { useState } from "react";
import { type Customer, type CustomerInput } from "../../../shared/domain";
import {
  useDirtyForm,
  finishFormSave,
  navigateSafely,
} from "../../app/UnsavedChanges";

export function CustomerForm({
  customer,
  busy,
  save,
  close,
}: {
  customer?: Customer;
  busy: boolean;
  save: (customer: CustomerInput) => Promise<boolean>;
  close: () => void;
}) {
  const { ref } = useDirtyForm(customer?.id);
  const [saving, setSaving] = useState(false);
  return (
    <form
      ref={ref}
      onSubmit={async (e) => {
        e.preventDefault();
        if (saving || busy) {
          finishFormSave(e.currentTarget, false);
          return;
        }
        setSaving(true);
        const data = Object.fromEntries(
          new FormData(e.currentTarget),
        ) as unknown as CustomerInput;
        // Original imported columns are kept as they are.
        const form = e.currentTarget;
        let success = false;
        try {
          success = await save(
            customer ? { ...data, sourceRows: customer.sourceRows } : data,
          );
          if (success) close();
        } finally {
          finishFormSave(form, success);
          setSaving(false);
        }
      }}
    >
      <div className="form-grid">
        <label>
          公司名称
          <input
            name="name"
            required={!customer}
            defaultValue={customer?.name}
            maxLength={200}
          />
        </label>
        <label>
          联系人
          <input
            name="contact"
            defaultValue={customer?.contact}
            maxLength={100}
          />
        </label>
        <label className="full">
          邮箱
          <input
            name="email"
            type="email"
            required={!customer}
            defaultValue={customer?.email}
            placeholder="name@company.com"
          />
        </label>
        <label className="full">
          公司网站
          <input
            name="website"
            type="url"
            defaultValue={customer?.website}
            placeholder="https://"
          />
        </label>
        <label>
          国家
          <input
            name="country"
            defaultValue={customer?.country}
            maxLength={100}
          />
        </label>
        <label>
          行业
          <input
            name="industry"
            defaultValue={customer?.industry}
            maxLength={200}
          />
        </label>
      </div>
      <div className="dialog-footer">
        <button
          type="button"
          className="button"
          disabled={saving || busy}
          onClick={() => navigateSafely(close)}
        >
          取消
        </button>
        <button className="button primary" disabled={saving || busy}>
          {customer ? "保存修改" : "添加客户"}
        </button>
      </div>
    </form>
  );
}
