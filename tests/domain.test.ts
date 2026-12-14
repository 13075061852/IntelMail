import { deletionRequest } from "../shared/customers/review.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyCommand,
  emptyState,
  latest,
  seedCompanyProfiles,
  type AppState,
} from "../shared/domain";
import { commandSchema } from "../shared/validation";
function draft(): AppState {
  let s = emptyState();
  s = applyCommand(s, {
    type: "import",
    customers: [
      {
        name: "Acme",
        email: "buyer@example.com",
        website: "https://example.com",
        contact: "Buyer",
        country: "UK",
        industry: "Design",
      },
    ],
  });
  return applyCommand(s, {
    type: "edit",
    expectedVersion: 0,
    id: s.customers[0].id,
    subject: "Hello",
    body: "A factual introduction.",
  });
}
function configured(): AppState {
  const s = draft();
  s.settings.smtpHost = "smtp.example.com";
  s.settings.smtpUser = "sender@example.com";
  s.settings.smtpPasswordSet = true;
  return s;
}
test("import validates all rows atomically", () => {
  const s = emptyState();
  assert.throws(() =>
    applyCommand(s, {
      type: "import",
      customers: [
        {
          name: "",
          email: "bad",
          website: "",
          contact: "",
          country: "",
          industry: "",
        },
      ],
    }),
  );
  assert.equal(s.customers.length, 0);
});
test("import deduplicates email case-insensitively", () => {
  const s = draft();
  const row = { ...s.customers[0], email: "BUYER@example.com" };
  const next = applyCommand(s, { type: "import", customers: [row, row] });
  assert.equal(next.customers.length, 1);
});
test("unapproved draft cannot be queued", () => {
  const s = configured();
  assert.throws(
    () => applyCommand(s, { type: "queue", ids: [s.customers[0].id] }),
    /尚未批准/,
  );
});
test("approval without a sender only approves and never sends", () => {
  const s = draft();
  const next = applyCommand(s, { type: "approve", ids: [s.customers[0].id] });
  assert.equal(next.customers[0].status, "approved");
  assert.equal(latest(next.customers[0])?.approvedVersion, 1);
  assert.equal(s.customers[0].status, "review");
});
test("editing invalidates approval and preserves history", () => {
  let s = configured();
  const id = s.customers[0].id;
  s = applyCommand(s, { type: "approve", ids: [id] });
  // Approval puts the mail in the queue, so it must be taken back out first.
  s = applyCommand(s, { type: "cancel", ids: [id] });
  s = applyCommand(s, {
    type: "edit",
    expectedVersion: 1,
    id,
    subject: "New",
    body: "Updated body",
  });
  assert.equal(s.customers[0].status, "review");
  assert.equal(s.customers[0].drafts.length, 2);
  assert.equal(latest(s.customers[0])?.approvedVersion, undefined);
  assert.throws(() => applyCommand(s, { type: "queue", ids: [id] }));
});
test("approved queue can be cancelled without losing approval", () => {
  let s = configured();
  const id = s.customers[0].id;
  s = applyCommand(s, { type: "approve", ids: [id] });
  // Approving queues directly when a sender is configured.
  assert.equal(s.customers[0].status, "queued");
  assert.throws(() =>
    applyCommand(s, {
      type: "edit",
      id,
      expectedVersion: 1,
      subject: "No",
      body: "No",
    }),
  );
  s = applyCommand(s, { type: "cancel", ids: [id] });
  assert.equal(s.customers[0].status, "approved");
});
test("blocked customers cannot be queued", () => {
  let s = configured();
  const id = s.customers[0].id;
  s = applyCommand(s, { type: "approve", ids: [id] });
  s = applyCommand(s, { type: "block", ids: [id] });
  assert.throws(() => applyCommand(s, { type: "queue", ids: [id] }));
});
test("batch approval rolls back if any item is invalid", () => {
  const s = draft();
  assert.throws(() =>
    applyCommand(s, { type: "approve", ids: [s.customers[0].id, "missing"] }),
  );
  assert.equal(s.customers[0].status, "review");
});
test("reject preserves feedback, clears approval and returns to the rewrite queue", () => {
  let s = draft();
  const id = s.customers[0].id;
  s = applyCommand(s, { type: "approve", ids: [id] });
  s = applyCommand(s, {
    type: "reject",
    ids: [id],
    feedback: "Shorter opening",
  });
  assert.equal(s.customers[0].status, "new");
  assert.equal(latest(s.customers[0])?.feedback, "Shorter opening");
  assert.equal(latest(s.customers[0])?.approvedVersion, undefined);
});
test("sender profiles are seeded and saved as independent company identities", () => {
  let state = emptyState();
  seedCompanyProfiles(state, ["one@example.com", "two@example.com"]);
  state = applyCommand(state, {
    type: "company",
    account: "one@example.com",
    company: {
      ...state.companyProfiles!["one@example.com"],
      personalName: "One",
    },
  });
  state = applyCommand(state, {
    type: "company",
    account: "two@example.com",
    company: {
      ...state.companyProfiles!["two@example.com"],
      personalName: "Two",
    },
  });
  assert.equal(state.companyProfiles!["one@example.com"].personalName, "One");
  assert.equal(state.companyProfiles!["two@example.com"].personalName, "Two");
  assert.notEqual(
    state.companyProfiles!["one@example.com"],
    state.companyProfiles!["two@example.com"],
  );
});
test("deleting outreach retains the customer record", () => {
  const s = draft();
  const id = s.customers[0].id;
  const next = applyCommand(s, deletionRequest("draft-delete", s.customers));
  assert.equal(next.customers.length, 1);
  assert.equal(next.customers[0].id, id);
  assert.equal(next.customers[0].status, "new");
  assert.deepEqual(next.customers[0].drafts, []);
});
test("demo data is never sent", () => {
  const s = applyCommand(emptyState(), { type: "demo" });
  const c = s.customers.find((c) => c.status === "approved")!;
  assert.throws(() => applyCommand(s, { type: "queue", ids: [c.id] }), /示例/);
});
test("sent or uncertain mail cannot be rewritten or requeued", () => {
  for (const status of ["sent", "uncertain", "sending"] as const) {
    const s = configured();
    s.customers[0].status = status;
    const id = s.customers[0].id;
    assert.throws(() =>
      applyCommand(s, {
        type: "edit",
        id,
        expectedVersion: 1,
        subject: "Again",
        body: "Again",
      }),
    );
    assert.throws(() => applyCommand(s, { type: "queue", ids: [id] }));
  }
});
test("IPC schemas reject malformed data and low intervals", () => {
  assert.equal(
    commandSchema.safeParse({ type: "queue", ids: [] }).success,
    false,
  );
  assert.equal(
    commandSchema.safeParse({
      type: "settings",
      settings: { ...emptyState().settings, intervalSeconds: 0 },
    }).success,
    false,
  );
});
