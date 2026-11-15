import { test } from "node:test";
import assert from "node:assert/strict";
import { applyCommand, emptyState, latest } from "../shared/domain.js";
import { collectReplies, suppressed } from "../shared/workspace.js";
import { exportBusiness, restoreBusiness } from "../shared/backup.js";
import { gmailQuery, mailSearchSchema } from "../shared/mail-search.js";
import { GenerationTracker } from "../electron/generation-progress.js";

function seeded() {
  const state = applyCommand(emptyState(), {
    type: "import",
    customers: [
      {
        name: "Example",
        email: "buyer@example.com",
        website: "",
        country: "US",
        contact: "Buyer",
        industry: "Retail",
      },
    ],
  });
  const c = state.customers[0];
  c.status = "review";
  c.drafts = [
    {
      version: 1,
      subject: "Your range",
      body: "Hello",
      createdAt: new Date().toISOString(),
    },
  ];
  return state;
}
test("changing recipient invalidates an existing approval even after canceling queue", () => {
  let s = seeded();
  const c = s.customers[0];
  s.settings.mailTransport = "google-api";
  s = applyCommand(s, { type: "approve", ids: [c.id] });
  s = applyCommand(s, { type: "cancel", ids: [c.id] });
  s = applyCommand(s, {
    type: "customer-edit",
    id: c.id,
    customer: { ...c, email: "other@example.com" },
  });
  assert.equal(s.customers[0].status, "review");
  assert.equal(latest(s.customers[0])?.approvedVersion, undefined);
  assert.throws(() => applyCommand(s, { type: "queue", ids: [c.id] }));
});
test("suppression survives deleting and importing the same customer", () => {
  let s = seeded();
  const c = s.customers[0];
  s = applyCommand(s, {
    type: "contact-rule",
    email: c.email,
    reason: "unsubscribe",
    note: "Requested by email",
  });
  s = applyCommand(s, { type: "customer-delete", ids: [c.id] });
  s = applyCommand(s, { type: "import", customers: [c] });
  assert.ok(suppressed(s, c.email.toUpperCase()));
  assert.equal(s.customers[0].blocked, true);
});
test("send snapshots remain unchanged when profile changes and resolution requires evidence", () => {
  let s = seeded();
  const c = s.customers[0];
  c.status = "uncertain";
  s.sendRecords = [
    {
      id: "<m1@example.com>",
      customerId: c.id,
      to: c.email,
      from: "sales@example.com",
      version: 1,
      subject: "Your range",
      body: "Hello",
      submittedAt: "2026-11-01T10:00:00Z",
      status: "uncertain",
    },
  ];
  s = applyCommand(s, {
    type: "customer-edit",
    id: c.id,
    customer: { ...c, email: "new@example.com" },
  });
  assert.equal(s.sendRecords?.[0].to, "buyer@example.com");
  assert.throws(() =>
    applyCommand(s, {
      type: "resolve-send",
      id: c.id,
      outcome: "not-sent",
      note: "",
    }),
  );
  s = applyCommand(s, {
    type: "resolve-send",
    id: c.id,
    outcome: "not-sent",
    note: "Provider logs confirm rejection",
  });
  assert.equal(s.customers[0].status, "review");
  assert.equal(s.sendRecords?.[0].status, "failed");
  assert.equal(s.queuePaused, true);
});
test("reply references persist independently of inbox windows and stop queued followup", () => {
  const s = seeded(),
    c = s.customers[0];
  c.status = "queued";
  s.sendRecords = [
    {
      id: "<m1@example.com>",
      customerId: c.id,
      to: c.email,
      from: "sales@example.com",
      version: 1,
      subject: "Your range",
      body: "Hello",
      submittedAt: "2026-11-01T10:00:00Z",
      status: "sent",
    },
  ];
  const message = {
    id: "reply1",
    from: "Buyer <buyer@example.com>",
    subject: "Re: Your range",
    date: "2026-11-02T10:00:00Z",
    snippet: "Interested",
    unread: true,
    inReplyTo: "<m1@example.com>",
  };
  assert.equal(collectReplies(s, "other@example.com", [message]), false);
  assert.equal(
    collectReplies(s, "sales@example.com", [
      { ...message, subject: "Unrelated", inReplyTo: undefined },
    ]),
    false,
  );
  assert.equal(collectReplies(s, "sales@example.com", [message]), true);
  assert.equal(collectReplies(s, "sales@example.com", [message]), false);
  assert.equal(s.customers[0].status, "review");
  assert.equal(s.customers[0].workflow?.stage, "replied");
  collectReplies(s, "sales@example.com", []);
  assert.equal(s.customerReplies?.length, 1);
});
test("business backup excludes credentials and restore invalidates queued approvals", () => {
  const s = seeded();
  s.customers[0].status = "queued";
  latest(s.customers[0])!.approvedVersion = 1;
  s.settings.smtpUser = "sender@example.com";
  const backup = exportBusiness(s);
  assert.equal("settings" in backup.data, false);
  const current = emptyState();
  current.settings.smtpUser = "current@example.com";
  const restored = restoreBusiness(current, backup);
  assert.equal(restored.settings.smtpUser, "current@example.com");
  assert.equal(restored.customers[0].status, "review");
  assert.equal(latest(restored.customers[0])?.approvedVersion, undefined);
  assert.equal(restored.queuePaused, true);
  assert.throws(() => restoreBusiness(current, { ...backup, version: 99 }));
  assert.throws(() =>
    restoreBusiness(current, {
      ...backup,
      data: { ...backup.data, customers: [{ id: "broken" }] },
    }),
  );
});
test("stopped batch preserves every failed and pending ID for retry", () => {
  const tracker = new GenerationTracker();
  tracker.start(
    15,
    1,
    Array.from({ length: 15 }, (_, i) => ({ id: String(i), name: String(i) })),
  );
  for (let i = 0; i < 12; i++) {
    tracker.customer(String(i), String(i), i + 1);
    tracker.result(false, "failure", false, String(i));
  }
  tracker.finish("Stopped");
  assert.equal(tracker.snapshot()?.retryIds?.length, 15);
  assert.equal(tracker.snapshot()?.running, false);
});
test("mail search validates dates and treats search text as literal text", () => {
  const search = mailSearchSchema.parse({
    folder: "inbox",
    text: 'hello" from:other',
    from: "buyer@example.com",
    after: "2026-11-01",
  });
  assert.equal(
    gmailQuery(search),
    '"hello  from:other" from:"buyer@example.com" after:2026-11-01',
  );
  assert.throws(() => mailSearchSchema.parse({ folder: "other" }));
  assert.throws(() =>
    mailSearchSchema.parse({ folder: "inbox", before: "bad" }),
  );
});

test("approval freezes company presentation independently of later settings edits", () => {
  let state = seeded();
  const original = structuredClone(state.company);
  state = applyCommand(state, {
    type: "approve",
    ids: [state.customers[0].id],
  });
  state.company.name = "Changed later";
  assert.deepEqual(latest(state.customers[0])?.approvedCompany, original);
});

test("resolving a later pre-submission failure does not alter a previous successful send", () => {
  let state = seeded();
  const customer = state.customers[0];
  customer.status = "failed";
  latest(customer)!.version = 2;
  const record = {
    id: "first-round",
    customerId: customer.id,
    version: 1,
    to: customer.email,
    from: "sales@example.com",
    subject: "First round",
    body: "Original",
    submittedAt: "2026-11-01T10:00:00Z",
    status: "sent" as const,
  };
  state.sendRecords = [record];
  state = applyCommand(state, {
    type: "resolve-send",
    id: customer.id,
    outcome: "not-sent",
    note: "Connection failed before submission",
  });
  assert.deepEqual(state.sendRecords, [record]);
  assert.equal(state.customers[0].status, "review");
});
