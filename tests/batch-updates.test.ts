import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyState, applyCommand } from "../shared/domain.js";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../electron/store.js";

function ready(count: number) {
  return applyCommand(emptyState(), {
    type: "import",
    customers: Array.from({ length: count }, (_, i) => ({
      name: "Buyer " + i,
      email: "customer" + i + "@example.com",
      country: "",
      industry: "",
      contact: "",
      website: "",
    })),
  });
}
test("a bulk command preserves every entry and commits in the same order as separate actions", () => {
  const state = ready(3000);
  const ids = state.customers.map((c) => {
    c.status = "queued";
    return c.id;
  });
  const result = applyCommand(state, { type: "cancel", ids });
  assert.equal(result.audit.length, 3001);
  assert.deepEqual(
    result.audit.slice(0, -1).map((record) => record.customerId),
    [...ids].reverse(),
  );
  assert.ok(result.customers.every((c) => c.status === "approved"));
  assert.ok(state.customers.every((c) => c.status === "queued"));
  assert.strictEqual(result.audit.at(-1), state.audit[0]);
  state.customers.at(-1)!.status = "sent";
  assert.throws(() => applyCommand(state, { type: "cancel", ids }), /排队/);
  assert.equal(state.audit.length, 1);
  assert.equal(state.customers[0].status, "queued");
});
test("a duplicate selection cannot undo a contact rule inside one command", () => {
  const state = ready(2);
  const [one, two] = state.customers.map((c) => c.id);
  assert.throws(
    () => applyCommand(state, { type: "block", ids: [one, two, one] }),
    /重复/,
  );
  assert.equal(state.contactRules?.length ?? 0, 0);
});
test("an audit and contact-rule update preserves all other SQLite collection orders across restart", () => {
  const temp = mkdtempDisposableSync(join(tmpdir(), "intelmail-batch-"));
  let store = new Store(temp.path, () => {});
  try {
    store.save(ready(111));
    const batch = store
      .snapshot()
      .customers.slice(10, 30)
      .map((c) => c.id);
    store.save(applyCommand(store.snapshot(), { type: "block", ids: batch }));
    const before = store.get();
    store.close();
    store = new Store(temp.path, () => {});
    const after = store.snapshot();
    assert.deepEqual(
      after.customers.map((c) => c.id),
      before.customers.map((c) => c.id),
    );
    assert.deepEqual(after.audit, before.audit);
    assert.deepEqual(after.contactRules, before.contactRules);
    assert.equal(after.contactRules?.length, 20);
  } finally {
    store.close();
    temp.remove();
  }
});
