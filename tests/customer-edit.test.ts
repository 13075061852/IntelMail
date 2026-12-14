import {
  customerRevision,
  deletionRequest,
} from "../shared/customers/review.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyCommand, emptyState } from "../shared/domain.js";

const customer = (over: Record<string, string> = {}) => ({
  name: "Acme",
  email: "buyer@acme.example",
  website: "https://acme.example",
  contact: "Jane",
  country: "US",
  industry: "Retail",
  sourceRows: [{ Company: "Acme", Phone: "123" }],
  ...over,
});

function seeded() {
  return applyCommand(emptyState(), {
    type: "import",
    customers: [
      customer(),
      customer({ name: "Other", email: "hi@other.example" }),
    ],
  });
}

test("editing a customer updates only the profile fields", () => {
  const state = seeded();
  const id = state.customers[0].id;
  state.customers[0].status = "sent";
  const next = applyCommand(state, {
    type: "customer-edit",
    expected: customerRevision(state.customers[0]),
    id,
    customer: customer({
      name: "Acme Updated",
      contact: "John",
      country: "DE",
      industry: "Wholesale",
      email: "sales@acme.example",
    }),
  });
  const updated = next.customers.find((c) => c.id === id)!;
  assert.equal(updated.name, "Acme Updated");
  assert.equal(updated.contact, "John");
  assert.equal(updated.email, "sales@acme.example");
  assert.equal(updated.country, "DE");
  assert.equal(updated.industry, "Wholesale");
  // Sending history and original spreadsheet columns survive the edit.
  assert.equal(updated.status, "sent");
  assert.deepEqual(updated.sourceRows, [{ Company: "Acme", Phone: "123" }]);
  assert.ok(next.audit.some((entry) => entry.action === "编辑客户"));
});

test("editing rejects a duplicate email and missing customers", () => {
  const state = seeded();
  assert.throws(
    () =>
      applyCommand(state, {
        type: "customer-edit",
        expected: customerRevision(state.customers[0]),
        id: state.customers[0].id,
        customer: customer({ email: "hi@other.example" }),
      }),
    /这个邮箱已被其他客户使用/,
  );
  // Same customer keeping its own address is fine.
  applyCommand(state, {
    type: "customer-edit",
    expected: customerRevision(state.customers[0]),
    id: state.customers[0].id,
    customer: customer({ email: "BUYER@acme.example" }),
  });
  assert.throws(
    () =>
      applyCommand(state, {
        type: "customer-edit",
        expected: customerRevision(state.customers[0]),
        id: "missing",
        customer: customer(),
      }),
    /客户不存在/,
  );
});

test("editing is blocked while the mail is queued or sending", () => {
  const state = seeded();
  state.customers[0].status = "queued";
  assert.throws(
    () =>
      applyCommand(state, {
        type: "customer-edit",
        expected: customerRevision(state.customers[0]),
        id: state.customers[0].id,
        customer: customer({ name: "Blocked" }),
      }),
    /排队或发送中/,
  );
});

test("deleting removes only the requested customers", () => {
  const state = seeded();
  const keep = state.customers[1].id;
  const next = applyCommand(
    state,
    deletionRequest("customer-delete", [state.customers[0]]),
  );
  assert.deepEqual(
    next.customers.map((c) => c.id),
    [keep],
  );
  assert.ok(next.audit.some((entry) => entry.action === "删除客户"));
  assert.throws(
    () =>
      applyCommand(next, {
        type: "customer-delete",
        ids: ["missing"],
        expected: ["missing"],
      }),
    /这些客户已不存在/,
  );
});

test("deleting is blocked while a selected mail is in flight", () => {
  const state = seeded();
  state.customers[0].status = "sending";
  assert.throws(
    () =>
      applyCommand(state, deletionRequest("customer-delete", state.customers)),
    /排队或发送中/,
  );
  assert.equal(state.customers.length, 2);
});

test("bulk deleting removes every selected customer at once", () => {
  const state = applyCommand(emptyState(), {
    type: "import",
    customers: [
      customer(),
      customer({ name: "Other", email: "hi@other.example" }),
      customer({ name: "Third", email: "hi@third.example" }),
    ],
  });
  const keep = state.customers[1].id;
  const next = applyCommand(
    state,
    deletionRequest("customer-delete", [
      state.customers[0],
      state.customers[2],
    ]),
  );
  assert.deepEqual(
    next.customers.map((c) => c.id),
    [keep],
  );
  // One in-flight customer cancels the whole batch instead of deleting the rest.
  const blocked = structuredClone(state);
  blocked.customers[2].status = "queued";
  assert.throws(
    () =>
      applyCommand(
        blocked,
        deletionRequest("customer-delete", blocked.customers),
      ),
    /排队或发送中/,
  );
  assert.equal(blocked.customers.length, 3);
});

test("bulk removal checks every target before deleting, including stale and unresolved records", () => {
  const state = seeded();
  const request = deletionRequest("customer-delete", state.customers);
  const changed = structuredClone(state);
  changed.customers[1].contact = "New name";
  assert.throws(() => applyCommand(changed, request), /已变化/);
  assert.equal(changed.customers.length, 2);
  assert.throws(
    () => applyCommand(state, { ...request, ids: [request.ids[0], "gone"] }),
    /不存在/,
  );
  assert.throws(
    () =>
      applyCommand(state, {
        ...request,
        ids: [request.ids[0], request.ids[0]],
      }),
    /重复/,
  );
  changed.customers[1].status = "uncertain";
  assert.throws(
    () =>
      applyCommand(
        changed,
        deletionRequest("customer-delete", changed.customers),
      ),
    /先核查/,
  );
  changed.customers[1].status = "sent";
  assert.equal(
    applyCommand(changed, deletionRequest("customer-delete", changed.customers))
      .customers.length,
    0,
  );
});
test("a stale profile edit and a stale draft removal cannot replace newer work", () => {
  const state = seeded(),
    c = state.customers[0];
  const expected = customerRevision(c);
  c.contact = "New name";
  assert.throws(
    () =>
      applyCommand(state, {
        type: "customer-edit",
        id: c.id,
        expected,
        customer: customer(),
      }),
    /已经变化/,
  );
  c.status = "review";
  c.drafts = [{ version: 1, subject: "Mail", body: "Body", createdAt: "now" }];
  const remove = deletionRequest("draft-delete", [c]);
  const next = applyCommand(state, {
    type: "edit",
    id: c.id,
    expectedVersion: 1,
    subject: "New",
    body: "New body",
  });
  assert.throws(() => applyCommand(next, remove), /已变化/);
  assert.equal(next.customers[0].drafts.length, 2);
});
