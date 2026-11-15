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
