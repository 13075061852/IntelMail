import { test } from "node:test";
import assert from "node:assert/strict";
import type { Customer } from "../shared/domain.js";
import { customerProfileFields } from "../shared/customers/profile-view.js";
const customer: Customer = {
  id: "test",
  name: "Wildebeest",
  email: "jane@wildebeest.co",
  website: "",
  contact: "Jane Lee",
  country: "United States",
  industry: "Founder / Designer",
  status: "review",
  blocked: false,
  sources: [],
  drafts: [],
  sourceRows: [
    {
      "First Name": "Jane",
      "Last Name": "Lee",
      Title: "Founder / Designer",
      "Company Name": "Wildebeest",
      Email: "jane@wildebeest.co",
      Address: "San Francisco, United States",
      "Company Address": "744 Alabama St, San Francisco, United States",
      "Company Phone": "+1 415-390-2584",
      Empty: "",
    },
  ],
};
test("profile merges normalized and imported fields without repeating contact, email or company", () => {
  const fields = customerProfileFields(customer);
  const values = fields.map(([, value]) => value);
  for (const value of [
    customer.contact,
    customer.email,
    customer.name,
    customer.industry,
  ])
    assert.equal(values.filter((v) => v === value).length, 1);
  assert.ok(!fields.some(([label]) => ["名", "姓", "Empty"].includes(label)));
  assert.ok(
    fields.some(
      ([label, value]) => label === "职位" && value === customer.industry,
    ),
  );
});
test("different addresses and conflicting source values survive, duplicate records do not repeat fields", () => {
  const repeated = {
    ...customer,
    sourceRows: [
      ...customer.sourceRows!,
      { ...customer.sourceRows![0], "Company Phone": "+1 999-999-9999" },
    ],
  };
  const fields = customerProfileFields(repeated);
  assert.equal(fields.filter(([label]) => label === "邮箱").length, 1);
  assert.equal(fields.filter(([label]) => label === "公司电话").length, 1);
  assert.equal(
    fields.find(([label]) => label === "公司电话")?.[1],
    "+1 415-390-2584\n+1 999-999-9999",
  );
  assert.ok(fields.some(([label]) => label === "地址"));
  assert.ok(fields.some(([label]) => label === "公司地址"));
});
test("display deduplication never mutates original customer records", () => {
  const before = JSON.stringify(customer);
  customerProfileFields(customer);
  assert.equal(JSON.stringify(customer), before);
});
test("website variants, mixed-case emails, manual mappings and blank fields display once", () => {
  const fields = customerProfileFields({
    ...customer,
    website: "https://example.com/",
    sourceRows: [
      {
        Website: "example.com",
        Email: "JANE@WILDEBEEST.CO",
        "Custom Contact": "Jane Lee",
        Notes: "Keep this note",
      },
    ],
  });
  assert.equal(fields.filter(([label]) => label === "官网").length, 1);
  assert.equal(fields.filter(([label]) => label === "邮箱").length, 1);
  assert.equal(fields.filter(([, value]) => value === "Jane Lee").length, 1);
  assert.ok(fields.some(([, value]) => value === "Keep this note"));
});
