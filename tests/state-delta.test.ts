import { packStateDelta } from "../shared/state-cards.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyCommand, emptyState } from "../shared/domain.js";
import { StateFeed, mergeState } from "../shared/state-delta.js";

test("state updates transfer only changed entities and retain list ordering", () => {
  const feed = new StateFeed();
  let state = applyCommand(emptyState(), {
    type: "import",
    customers: Array.from({ length: 200 }, (_, i) => ({
      name: `Customer ${i}`,
      email: `c${i}@example.com`,
      website: "",
      contact: "",
      country: "",
      industry: "",
    })),
  });
  const first = feed.read(state, 0);
  let view = mergeState(undefined, first);
  const unchanged = view.customers[1];
  state = structuredClone(state);
  state.customers[0].name = "Changed";
  const patch = feed.read(state, first.version);
  assert.equal(patch.full, undefined);
  assert.equal(patch.lists?.customers?.values.length, 1);
  assert.equal(patch.lists?.customers?.order, undefined);
  assert.deepEqual(patch.lists?.customers?.positions, [0]);
  view = mergeState(view, patch);
  assert.equal(view.customers[0].name, "Changed");
  assert.equal(view.customers[1], unchanged);
  state = structuredClone(state);
  state.customers = state.customers.slice(1).reverse();
  const removed = feed.read(state, patch.version);
  view = mergeState(view, removed);
  assert.equal(view.customers.length, 199);
  assert.equal(view.customers[0].id, state.customers[0].id);
  assert.ok(feed.read(state, 0).full);
});

test("delta distinguishes removed fields, empty arrays, and explicit undefined across switches", () => {
  const feed = new StateFeed();
  const initial = emptyState();
  initial.emailTemplates = [];
  initial.contactRules = [];
  initial.manualQueuePaused = true;
  const first = feed.read(initial, 0);
  let view = mergeState(undefined, first),
    version = first.version;
  const update = (next: typeof initial) => {
    const patch = feed.read(next, version);
    version = patch.version;
    view = mergeState(view, structuredClone(patch));
    assert.deepStrictEqual(view, next);
    return patch;
  };
  const next = structuredClone(initial);
  delete next.emailTemplates;
  delete next.contactRules;
  delete next.manualQueuePaused;
  assert.equal(update(next).removed?.length, 3);
  update({ ...next, contactRules: [], manualQueuePaused: undefined });
  update({ ...next, contactRules: undefined });
  const demo = applyCommand(next, { type: "demo" });
  assert.ok(update(demo).full);
  assert.ok(update(next).full);
});

test("merging a mixed sequence of edits, inserts, removals and reordering matches a full snapshot", () => {
  const feed = new StateFeed();
  let source = emptyState();
  let partial = feed.read(source, 0);
  let view = mergeState(undefined, structuredClone(partial));
  for (let cycle = 0; cycle < 60; cycle++) {
    source = applyCommand(source, {
      type: "import",
      customers: [
        {
          name: "Name " + cycle,
          email: "user" + cycle + "@example.com",
          contact: "",
          country: "",
          website: "",
          industry: "",
        },
      ],
    });
    if (cycle % 2)
      source = applyCommand(source, {
        type: "block",
        ids: [source.customers.at(-1)!.id],
      });
    if (cycle % 3 === 2)
      source = { ...source, customers: source.customers.slice(1).reverse() };
    partial = feed.read(source, partial.version);
    view = mergeState(view, structuredClone(partial));
    assert.deepEqual(view, source);
  }
});

test("inserting history rows sends only new values to the renderer", () => {
  const feed = new StateFeed();
  const initial = emptyState();
  const entries = Array.from({ length: 4000 }, (_, i) => ({
    id: "audit" + i,
    action: "prior",
    detail: "",
    at: "",
  }));
  initial.audit = entries;
  const first = feed.read(initial, 0);
  const next = applyCommand(initial, { type: "pause-automatic", paused: true });
  const patch = feed.read(next, first.version);
  assert.equal(patch.lists?.audit?.insert, "start");
  assert.equal(patch.lists?.audit?.order, undefined);
  assert.ok(JSON.stringify(patch).length < 500);
  const rendered = mergeState(initial, structuredClone(patch));
  assert.deepEqual(rendered, next);
  const last = {
    ...next,
    audit: [
      ...next.audit,
      { id: "after", action: "after", detail: "", at: "" },
    ],
  };
  const append = feed.read(last, patch.version);
  assert.equal(append.lists?.audit?.insert, "end");
  assert.deepEqual(mergeState(rendered, structuredClone(append)), last);
});

test("repeated images cross IPC once with approvals and literal spreadsheet cells intact", () => {
  const feed = new StateFeed();
  const image = "data:image/png;base64," + "a".repeat(64 * 1024);
  const s = applyCommand(emptyState(), {
    type: "import",
    customers: Array.from({ length: 50 }, (_, i) => ({
      name: "Company",
      email: i + "@example.com",
      country: "",
      website: "",
      industry: "",
      contact: "",
      sourceRows: [{ cardImage: "image:0" }],
    })),
  });
  s.company.cardImage = image;
  const customer = s.customers[0];
  for (const row of s.customers) {
    row.drafts = [
      {
        version: 1,
        subject: "Hello",
        body: "image:0",
        createdAt: "2026",
        approvedVersion: 1,
        company: s.company,
        approvedCompany: s.company,
        approvedSenderId: "test",
        approvedRecipient: row.email,
      },
    ];
    row.archivedDrafts = row.drafts.slice();
  }
  s.companyProfiles = { "sender@example.com": s.company };
  s.mailDrafts = [
    {
      id: "draft",
      to: customer.email,
      subject: "test",
      version: 1,
      body: "hello",
      account: "sender@example.com",
      updatedAt: "2026",
      createdAt: "2026",
      status: "draft",
      personalCardImage: image,
    },
  ];
  s.sendRecords = [
    {
      id: "record",
      customerId: customer.id,
      from: "sender@example.com",
      to: customer.email,
      version: 1,
      company: s.company,
      subject: "test",
      body: "hello",
      status: "sent",
      submittedAt: "2026",
    },
  ];
  const first = feed.read(s, 0);
  const message = packStateDelta(first);
  assert.deepEqual(message.images, [image]);
  assert.ok(JSON.stringify(message).length < JSON.stringify(first).length / 20);
  assert.equal(customer.drafts[0].approvedCompany?.cardImage, image);
  assert.throws(
    () => mergeState(undefined, { ...message, images: [] }),
    /图片缺失/,
  );
  const view = mergeState(undefined, structuredClone(message));
  assert.deepEqual(view, s);
  const next = applyCommand(s, {
    type: "customer-workflow",
    id: customer.id,
    workflow: {
      stage: "interested",
      owner: "A",
      tags: [],
      nextFollowUp: "",
      notes: "B",
    },
  });
  const change = packStateDelta(feed.read(next, message.version));
  assert.deepEqual(change.images, [image]);
  assert.deepEqual(mergeState(view, structuredClone(change)), next);
});
