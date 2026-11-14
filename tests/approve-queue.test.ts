import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyCommand,
  emptyState,
  type AppState,
  type Customer,
} from "../shared/domain.js";

const senderReady = (s: AppState) => {
  s.settings.mailTransport = "smtp";
  s.settings.smtpHost = "smtp.example.com";
  s.settings.smtpUser = "sender@example.com";
  s.settings.smtpPasswordSet = true;
};

const withDraft = (s: AppState): Customer => {
  s.customers = [
    {
      id: "c1",
      name: "Acme",
      contact: "Jane",
      email: "jane@acme.example",
      website: "",
      country: "United States",
      industry: "",
      status: "review",
      sources: [],
      blocked: false,
      drafts: [
        {
          subject: "Hello",
          body: "Body",
          version: 1,
          createdAt: new Date().toISOString(),
        },
      ],
    },
  ];
  return s.customers[0];
};

test("approving a prepared outreach parks it in the send queue", () => {
  const s = emptyState();
  senderReady(s);
  withDraft(s);
  const next = applyCommand(s, { type: "approve", ids: ["c1"] });
  const customer = next.customers[0];
  assert.equal(customer.status, "queued");
  assert.equal(customer.drafts.at(-1)?.approvedVersion, 1);
});

test("approval stays approved when there is no way to send", () => {
  const demo = emptyState();
  demo.demo = true;
  withDraft(demo);
  assert.equal(
    applyCommand(demo, { type: "approve", ids: ["c1"] }).customers[0].status,
    "approved",
  );

  const unconfigured = emptyState();
  withDraft(unconfigured);
  assert.equal(
    applyCommand(unconfigured, { type: "approve", ids: ["c1"] }).customers[0]
      .status,
    "approved",
  );

  const noEmail = emptyState();
  senderReady(noEmail);
  withDraft(noEmail);
  noEmail.customers[0].email = "";
  assert.equal(
    applyCommand(noEmail, { type: "approve", ids: ["c1"] }).customers[0].status,
    "approved",
  );
});

test("a queued outreach can still be cancelled back to approved", () => {
  const s = emptyState();
  senderReady(s);
  withDraft(s);
  const queued = applyCommand(s, { type: "approve", ids: ["c1"] });
  const cancelled = applyCommand(queued, { type: "cancel", ids: ["c1"] });
  assert.equal(cancelled.customers[0].status, "approved");
});
