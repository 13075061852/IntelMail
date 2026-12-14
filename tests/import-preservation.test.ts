import { test } from "node:test";
import assert from "node:assert/strict";
import { applyCommand, emptyState } from "../shared/domain.js";
import {
  inferImportMapping,
  importCustomersFromRows,
  uniqueImportHeaders,
} from "../shared/customers/import-analysis.js";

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

test("sync of an unchanged sheet preserves the list and approved draft references", () => {
  const rows = [{ Company: "Same", Email: "same@example.com", Title: "buyer" }];
  const customers = importCustomersFromRows(
    rows,
    inferImportMapping(rows).mapping,
  );
  const first = applyCommand(emptyState(), { type: "import", customers });
  const original = first.customers[0];
  original.status = "approved";
  original.drafts = [
    {
      subject: "Original",
      body: "Text",
      approvedVersion: 1,
      version: 1,
      createdAt: "now",
    },
  ];
  const next = applyCommand(first, {
    type: "import",
    customers: [
      {
        ...customers[0],
        sourceRows: [
          { Title: "buyer", Email: "same@example.com", Company: "Same" },
        ],
      },
    ],
  });
  assert.equal(next.customers, first.customers);
  assert.equal(next.customers[0].drafts, original.drafts);
  assert.equal(next.customers[0].drafts[0].approvedVersion, 1);
});
test("merging new evidence and new rows together never mutates the previous snapshot", () => {
  const row = { Company: "Before", Email: "hello@example.com", Note: "old" };
  const mapping = inferImportMapping([row]).mapping;
  const first = applyCommand(emptyState(), {
    type: "import",
    customers: importCustomersFromRows([row], mapping),
  });
  const original = first.customers[0];
  original.status = "approved";
  original.research = "Archived evidence";
  original.drafts = [
    {
      subject: "Hello",
      body: "Hi",
      approvedVersion: 1,
      version: 1,
      createdAt: "now",
    },
  ];
  const prior = structuredClone(first);
  const changes = [
    { ...row, Company: "After", Note: "new" },
    { ...row, Company: "After", Note: "new" },
    { ...row, Company: "After", Note: "other" },
    { ...row, Company: "Second", Email: "b@example.com" },
  ];
  const next = applyCommand(first, {
    type: "import",
    customers: importCustomersFromRows(changes, mapping),
    overwrite: ["name"],
  });
  assert.deepEqual(first, prior);
  assert.equal(next.customers.length, 2);
  assert.equal(next.customers[0].name, "Second");
  const updated = next.customers[1];
  assert.equal(updated.name, "After");
  assert.equal(updated.status, "review");
  assert.equal(updated.drafts[0].approvedVersion, undefined);
  assert.equal(updated.researchHistory?.length, 1);
  assert.equal(updated.researchHistory?.[0].research, "Archived evidence");
  assert.deepEqual(updated.sourceRows, [row, changes[0], changes[2]]);
});
test("a queued profile stays fixed when monitoring appends fresh evidence", () => {
  const row = { Company: "Original", Email: "buyer@example.com" };
  const mapping = inferImportMapping([row]).mapping;
  const previous = applyCommand(emptyState(), {
    type: "import",
    customers: importCustomersFromRows([row], mapping),
  });
  previous.customers[0].status = "queued";
  const nextRow = { ...row, Company: "New", Title: "Lead" };
  const after = applyCommand(previous, {
    type: "import",
    customers: importCustomersFromRows([nextRow, nextRow], mapping),
    overwrite: ["name"],
  });
  assert.equal(after.customers[0].name, "Original");
  assert.equal(after.customers[0].status, "queued");
  assert.deepEqual(previous.customers[0].sourceRows, [row]);
  assert.deepEqual(after.customers[0].sourceRows, [row, nextRow]);
});

test("an invalid later row leaves even an updated duplicate in an unchanged business snapshot", () => {
  const row = { Company: "Existing", Email: "current@example.com" };
  const customers = importCustomersFromRows(
    [row],
    inferImportMapping([row]).mapping,
  );
  const state = applyCommand(emptyState(), { type: "import", customers });
  const original = structuredClone(state);
  assert.throws(() =>
    applyCommand(state, {
      type: "import",
      overwrite: ["name"],
      customers: [
        { ...customers[0], name: "Should roll back" },
        { ...customers[0], email: "bad" },
      ],
    }),
  );
  assert.deepEqual(state, original);
  const mixed = { ...state, demo: true };
  const imported = applyCommand(mixed, {
    type: "import",
    overwrite: ["name"],
    customers: [{ ...customers[0], name: "Updated" }],
  });
  assert.equal(imported.demo, false);
  assert.equal(imported.customers[0].name, "Updated");
  assert.deepEqual(state, original);
});
