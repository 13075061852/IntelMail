import { test } from "node:test";
import assert from "node:assert/strict";
import { applyCommand, emptyState } from "../shared/domain.js";
import {
  inferImportMapping,
  importCustomersFromRows,
  uniqueImportHeaders,
} from "../shared/import-analysis.js";

test("all columns survive import and duplicate-email merge, including conflicting values", () => {
  const rows = [
    {
      Company: "Acme",
      Email: "sales@example.com",
      Phone: "123",
      Address: "Original address",
      Title: "Director",
      Notes: "  Keep whitespace  ",
    },
    {
      Company: "Acme",
      Email: "sales@example.com",
      Phone: "456",
      Address: "Other address",
      Title: "Buyer",
      Notes: "Second contact",
    },
  ];
  const customers = importCustomersFromRows(
    rows,
    inferImportMapping(rows).mapping,
  );
  const state = applyCommand(emptyState(), { type: "import", customers });
  assert.equal(state.customers.length, 1);
  assert.deepEqual(state.customers[0].sourceRows, rows);
  assert.deepEqual(
    applyCommand(state, { type: "import", customers }).customers[0].sourceRows,
    rows,
  );
});
test("unknown-only and incomplete rows persist independently; blank rows do not", () => {
  const rows = [{ Phone: "123" }, { Phone: "456" }, { Phone: "" }];
  const customers = importCustomersFromRows(
    rows,
    inferImportMapping(rows).mapping,
  );
  const state = applyCommand(emptyState(), { type: "import", customers });
  assert.equal(state.customers.length, 2);
  assert.equal(
    applyCommand(state, { type: "import", customers }).customers.length,
    2,
  );
  assert.equal(state.customers[1].sourceRows?.[0].Phone, "456");
});
test("newly imported customers are listed before existing ones", () => {
  const first = applyCommand(emptyState(), {
    type: "import",
    customers: [
      {
        name: "Older Co",
        email: "older@example.com",
        website: "",
        contact: "",
        country: "",
        industry: "",
      },
    ],
  });
  const next = applyCommand(first, {
    type: "import",
    customers: [
      {
        name: "Fresh Co",
        email: "fresh@example.com",
        website: "",
        contact: "",
        country: "",
        industry: "",
      },
      {
        name: "Second Fresh Co",
        email: "fresh2@example.com",
        website: "",
        contact: "",
        country: "",
        industry: "",
      },
      {
        name: "Older Co",
        email: "older@example.com",
        website: "",
        contact: "",
        country: "",
        industry: "",
      },
    ],
  });
  assert.deepEqual(
    next.customers.map((customer) => customer.email),
    ["fresh@example.com", "fresh2@example.com", "older@example.com"],
  );
});
test("rows without valid email cannot enter sending queue", () => {
  const rows = [{ Company: "No email", Phone: "123" }];
  const state = applyCommand(emptyState(), {
    type: "import",
    customers: importCustomersFromRows(rows, inferImportMapping(rows).mapping),
  });
  state.customers[0].status = "approved";
  state.customers[0].drafts = [
    {
      subject: "Test",
      body: "Test",
      version: 1,
      approvedVersion: 1,
      createdAt: new Date().toISOString(),
    },
  ];
  assert.throws(
    () => applyCommand(state, { type: "queue", ids: [state.customers[0].id] }),
    /尚无有效邮箱/,
  );
});
test("long or invalid standard values remain complete in original data", () => {
  const rows = [
    {
      Company: "a".repeat(300),
      Email: "invalid",
      Website: "https://bad url",
      Description: "x".repeat(5000),
    },
  ];
  const customer = importCustomersFromRows(
    rows,
    inferImportMapping(rows).mapping,
  )[0];
  assert.deepEqual(customer.sourceRows, [rows[0]]);
  assert.equal(customer.email, "");
  assert.equal(customer.website, "");
});
test("duplicate and blank spreadsheet headers never overwrite other columns", () => {
  const headers = uniqueImportHeaders(["Phone", "Phone", "", "Phone (2)"]);
  assert.equal(new Set(headers).size, 4);
  assert.equal(
    Object.keys(Object.fromEntries(headers.map((h, i) => [h, String(i)])))
      .length,
    4,
  );
});
