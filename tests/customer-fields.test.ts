import { test } from "node:test";
import assert from "node:assert/strict";
import { pickCustomerListColumns } from "../shared/customers/fields.js";
import type { Customer } from "../shared/domain.js";

const customer = (
  id: string,
  extra: Partial<Customer> & { rows?: Record<string, string> },
): Customer => {
  const { rows, ...rest } = extra;
  return {
    id,
    name: `Company ${id}`,
    contact: "",
    email: `${id}@example.com`,
    website: "",
    country: "",
    industry: "",
    status: "new",
    sourceRows: rows ? [rows] : [],
    drafts: [],
    ...rest,
  } as Customer;
};

test("list columns show populated title and phone, not an empty industry", () => {
  const rows = [
    customer("a", { rows: { Title: "Founder", "Company Phone": "+1 954" } }),
    customer("b", { rows: { Title: "Buyer", "Company Phone": "+1 305" } }),
    customer("c", { rows: { Title: "Director" } }),
  ];
  const columns = pickCustomerListColumns(rows);
  assert.deepEqual(
    columns.map((c) => c.label),
    ["职位", "公司电话"],
  );
  assert.equal(columns[0].values.get("a"), "Founder");
  assert.equal(columns[1].values.get("a"), "+1 954");
});

test("empty and constant columns are dropped", () => {
  const rows = [
    customer("a", { country: "United States", industry: "" }),
    customer("b", { country: "United States", industry: "" }),
  ];
  // Country is filled but identical everywhere, so it adds no information.
  assert.deepEqual(pickCustomerListColumns(rows), []);
});

test("sparse fields fall below the coverage bar and stay hidden", () => {
  const rows = [
    customer("a", { rows: { Title: "Owner" } }),
    customer("b", {}),
    customer("c", {}),
    customer("d", {}),
  ];
  assert.deepEqual(
    pickCustomerListColumns(rows).map((c) => c.label),
    [],
  );
});

test("typed industry and country still qualify when they vary", () => {
  const rows = [
    customer("a", { industry: "Outdoor Gear", country: "United States" }),
    customer("b", { industry: "Camping Gear", country: "Germany" }),
  ];
  assert.deepEqual(
    pickCustomerListColumns(rows).map((c) => c.label),
    ["行业", "国家 / 地区"],
  );
});
