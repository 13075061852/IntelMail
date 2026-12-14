import { deliveryForCustomer } from "../shared/mail/resolution.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyCommand,
  emptyState,
  latest,
  type SenderAccount,
} from "../shared/domain.js";
import {
  captureReview,
  type DeliveryCommand,
  readyForSubmission,
  reviewedBody,
} from "../shared/mail/approval.js";
import { commandSchema } from "../shared/validation.js";
import { approveDelivery } from "../electron/workspace/approval.js";
import { collectReplies } from "../shared/workspace.js";

const sender: SenderAccount = {
  id: "smtp:a",
  email: "a@example.com",
  transport: "smtp",
  label: "A",
};
const other = { ...sender, id: "smtp:b", email: "b@example.com" };
function setup() {
  const s = applyCommand(emptyState(), {
    type: "import",
    customers: ["one", "two"].map((name) => ({
      name,
      email: name + "@example.com",
      website: "",
      contact: "",
      country: "",
      industry: "",
    })),
  });
  s.company.signature = "Signed A";
  s.companyProfiles = {
    [other.email]: { ...s.company, signature: "Signed B", name: "B" },
  };
  for (const c of s.customers) {
    c.status = "review";
    c.drafts = [
      {
        version: 1,
        subject: "Before",
        body: "Hello\n\nSigned A",
        createdAt: "now",
        company: structuredClone(s.company),
      },
    ];
  }
  const command: DeliveryCommand = {
    type: "approve",
    ids: s.customers.map((c) => c.id),
    senderAccountId: sender.id,
    review: captureReview(s.customers, sender, s.company),
  };
  return { s, command, ids: command.ids };
}
const idle = () => false;
test("IPC rejects missing, stale, duplicated and currently generating approvals without partial commits", () => {
  const { s, command, ids } = setup();
  assert.ok(commandSchema.safeParse(command).success);
  assert.throws(
    () => approveDelivery(s, { ...command, review: undefined }, [sender], idle),
    /清单/,
  );
  assert.throws(
    () =>
      approveDelivery(s, { ...command, ids: [ids[0], ids[0]] }, [sender], idle),
    /清单/,
  );
  assert.throws(
    () => approveDelivery(s, command, [sender], (id) => id === ids[1]),
    /正在写信/,
  );
  const next = applyCommand(s, {
    type: "edit",
    id: ids[1],
    expectedVersion: 1,
    subject: "After",
    body: "Not approved",
  });
  assert.throws(
    () => approveDelivery(next, command, [sender], idle),
    /版本已变化/,
  );
  assert.ok(
    next.customers.every(
      (c) => c.status === "review" && !latest(c)?.approvedVersion,
    ),
  );
  const altered = structuredClone(s);
  latest(altered.customers[0])!.body = "Other body with unchanged metadata";
  assert.throws(
    () => approveDelivery(altered, command, [sender], idle),
    /版本已变化/,
  );
  s.customers[0].email = "other@example.com";
  assert.throws(() => approveDelivery(s, command, [sender], idle), /收件地址/);
  s.company.signature = "Changed signature";
  assert.throws(() => approveDelivery(s, command, [sender], idle), /发件账号/);
});
test("a saved sender never makes a blank recipient, a suppressed customer or a sample eligible", () => {
  const { s, ids, command } = setup();
  s.customers[0].email = "";
  const first = applyCommand(s, command).customers[0];
  assert.notEqual(first.status, "queued");
  assert.equal(readyForSubmission(first, latest(first), sender), false);
  assert.throws(() => approveDelivery(s, command, [sender], idle));
  s.demo = true;
  assert.throws(() => approveDelivery(s, command, [sender], idle), /示例/);
  s.demo = false;
  const blocked = applyCommand(s, {
    type: "contact-rule",
    email: s.customers[1].email,
    reason: "unsubscribe",
    note: "no",
  });
  assert.throws(() =>
    applyCommand(blocked, {
      type: "approve",
      ids: [ids[1]],
      senderAccountId: sender.id,
    }),
  );
});
test("switching senders requires an explicit new review and snapshots the final signature", () => {
  const { s, command, ids } = setup();
  const pending = approveDelivery(s, command, [sender], idle);
  const canceled = applyCommand(pending, { type: "cancel", ids });
  const b = canceled.companyProfiles![other.email];
  const changed: DeliveryCommand = {
    type: "queue",
    ids,
    senderAccountId: other.id,
    review: captureReview(canceled.customers, other, b),
  };
  assert.throws(
    () => approveDelivery(canceled, changed, [other], idle),
    /重新审批/,
  );
  assert.throws(() => applyCommand(canceled, changed), /重新审批/);
  changed.type = "approve";
  changed.review!.identityConfirmed = true;
  const result = approveDelivery(canceled, changed, [other], idle);
  for (const c of result.customers) {
    const d = latest(c)!;
    assert.equal(c.status, "queued");
    assert.equal(d.body, "Hello\n\nSigned B");
    assert.equal(d.approvedCompany?.name, "B");
    assert.equal(d.version, 2);
    assert.equal(readyForSubmission(c, d, other), true);
    assert.equal(readyForSubmission(c, d, sender), false);
  }
});
test("manual and outreach attempts with the same version never share a resolution", () => {
  const { s } = setup(),
    c = s.customers[0];
  const record = {
    id: "attempt",
    customerId: c.id,
    version: 1,
    to: c.email,
    from: sender.email,
    subject: "X",
    body: "Y",
    submittedAt: "2026-01-01",
    status: "uncertain" as const,
  };
  s.sendRecords = [
    record,
    { ...record, id: "other", mailDraftId: "manual", status: "failed" },
  ];
  c.status = "uncertain";
  const resolution = {
    type: "resolve-send" as const,
    id: c.id,
    outcome: "sent" as const,
    note: "verified",
    attemptId: record.id,
  };
  assert.throws(
    () => applyCommand(s, { ...resolution, attemptId: "other" }),
    /重新核查/,
  );
  const updated = applyCommand(s, resolution);
  assert.deepEqual(
    updated.sendRecords?.map((r) => r.status),
    ["sent", "failed"],
  );
});
test("conflicting thread or reply references cannot withdraw a queued follow-up by subject", () => {
  const { s } = setup(),
    c = s.customers[0];
  s.sendRecords = [
    {
      id: "attempt",
      customerId: c.id,
      version: 1,
      to: c.email,
      from: sender.email,
      subject: "Catalog",
      body: "Y",
      submittedAt: "2026-01-01",
      status: "sent",
      threadId: "correct",
    },
  ];
  c.status = "queued";
  const msg = {
    id: "mail",
    from: c.email,
    subject: "Re: Catalog",
    date: "2026-01-02",
    snippet: "",
    unread: true,
  };
  assert.equal(
    collectReplies(s, sender.email, [
      { ...msg, inReplyTo: "other", threadId: "correct" },
    ]),
    false,
  );
  assert.equal(
    collectReplies(s, sender.email, [{ ...msg, threadId: "other" }]),
    false,
  );
  assert.equal(c.status, "queued");
  assert.equal(collectReplies(s, sender.email, [msg]), true);
});

test("a preflight failure is not attributed to an older failed retry of the same version", () => {
  const { s } = setup(),
    c = s.customers[0];
  c.messageId = "earlier";
  c.status = "failed";
  const record = {
    id: "earlier",
    customerId: c.id,
    version: 1,
    to: c.email,
    from: sender.email,
    subject: "Catalog",
    body: "Hi",
    submittedAt: "2026-01-01",
    status: "failed" as const,
  };
  s.sendRecords = [
    record,
    { ...record, id: "last", submittedAt: "2026-01-02" },
  ];
  const resolved = applyCommand(s, {
    type: "resolve-send",
    id: c.id,
    attemptId: "last",
    outcome: "not-sent",
    note: "Rejected before sending",
  });
  assert.equal(resolved.sendRecords?.[0].resolution, undefined);
  assert.equal(resolved.sendRecords?.[1].resolution?.outcome, "not-sent");
});

test("the sent preview displays the reviewed delivery even after mailbox imports", () => {
  const { s } = setup(),
    c = s.customers[0];
  c.status = "sent";
  const record = {
    id: "sent",
    customerId: c.id,
    version: 1,
    to: c.email,
    from: sender.email,
    subject: "Approved",
    body: "Approved",
    submittedAt: "2026-01-01",
    status: "sent" as const,
  };
  s.sendRecords = [
    record,
    { ...record, id: "unrelated", subject: "Unrelated", mailboxSynced: true },
  ];
  assert.equal(deliveryForCustomer(s, c), record);
  c.status = "uncertain";
  assert.equal(deliveryForCustomer(s, c), undefined);
});

test("editing a stale draft preserves both revisions and requires a version on IPC", () => {
  const { s, ids } = setup();
  const edit = {
    type: "edit" as const,
    id: ids[0],
    subject: "My edit",
    body: "Hello",
  };
  assert.equal(commandSchema.safeParse(edit).success, false);
  const next = applyCommand(s, { ...edit, expectedVersion: 1 });
  assert.throws(
    () => applyCommand(next, { ...edit, body: "Outdated", expectedVersion: 1 }),
    /版本已变化/,
  );
  assert.deepEqual(
    next.customers[0].drafts.map((d) => d.subject),
    ["Before", "My edit"],
  );
});

test("only a complete, unchanged signature is replaced, with the template closing preserved after edits", () => {
  const { s, ids } = setup();
  const d = s.customers[0].drafts[0];
  const after = { ...s.company, signature: "Warm regards,\n\nNew contact" };
  d.company!.signature = "A";
  d.body = "Sent to the USA";
  assert.equal(reviewedBody(d, after), d.body);
  d.company!.signature = "Best regards,\n\nA";
  d.origin = {
    kind: "ai",
    templates: [{ name: "t", subject: "s", body: "Closing: Sincerely," }],
  };
  d.body = "Hello\n\nSincerely,\n\nA";
  assert.equal(reviewedBody(d, after), "Hello\n\nSincerely,\n\nNew contact");
  const edited = applyCommand(s, {
    type: "edit",
    id: ids[0],
    expectedVersion: 1,
    subject: "Change",
    body: "Revised\n\nSincerely,\n\nA",
  });
  const updated = latest(edited.customers[0])!;
  assert.equal(
    reviewedBody(updated, after),
    "Revised\n\nSincerely,\n\nNew contact",
  );
  assert.equal(
    reviewedBody({ ...updated, body: "My own\n\nA" }, after),
    "My own\n\nA",
  );
});
