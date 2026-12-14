import { test } from "node:test";
import assert from "node:assert/strict";
import { GenerationTracker } from "../electron/composer/generation-progress.js";
import type { GenerationProgress } from "../shared/composer/generation-progress.js";

test("generation progress reports real lifecycle, batch counters and independent snapshots", () => {
  const emitted: GenerationProgress[] = [];
  const tracker = new GenerationTracker((p) => emitted.push(p));
  assert.equal(tracker.snapshot(), undefined);
  tracker.start(2);
  tracker.customer("1", "Buyer", 1);
  tracker.update("fetching", "Reading website");
  tracker.update("drafting", "Waiting for AI");
  tracker.update("saving", "Saving reviewed output");
  tracker.result(true, "Saved");
  tracker.customer("2", "Designer", 2);
  tracker.result(false, "Model error");
  tracker.finish("1 customer failed");
  const snapshot = tracker.snapshot()!;
  assert.equal(snapshot.running, false);
  assert.equal(snapshot.processed, 2);
  assert.equal(snapshot.succeeded, 1);
  assert.equal(snapshot.failed, 1);
  assert.equal(snapshot.stage, "failed");
  assert.equal(snapshot.customerId, undefined);
  assert.equal(emitted[0].processed, 0);
  assert.ok(
    emitted.every((p, i) => !i || p.revision > emitted[i - 1].revision),
  );
  snapshot.events.length = 0;
  assert.ok(tracker.snapshot()!.events.length > 0);
});
test("initialization failure, skipped customer and new tasks remain distinguishable", () => {
  const tracker = new GenerationTracker();
  tracker.start(3);
  tracker.finish("Model unavailable");
  assert.equal(tracker.snapshot()!.processed, 0);
  assert.equal(tracker.snapshot()!.stage, "failed");
  const previous = tracker.snapshot()!;
  tracker.start(1);
  tracker.customer("blocked", "Blocked", 1);
  tracker.result(false, "Skipped", true);
  tracker.finish();
  assert.notEqual(tracker.snapshot()!.jobId, previous.jobId);
  assert.equal(tracker.snapshot()!.processed, 1);
  assert.equal(tracker.snapshot()!.failed, 1);
  assert.ok(tracker.snapshot()!.events.some((e) => e.stage === "skipped"));
});
test("pending customers are listed until they start, then cleared on finish", () => {
  const tracker = new GenerationTracker();
  tracker.start(3, 2, [
    { id: "a", name: "Alpha" },
    { id: "b", name: "Beta" },
    { id: "c", name: "Gamma" },
  ]);
  assert.deepEqual(
    tracker.snapshot()!.pending.map((p) => p.customerName),
    ["Alpha", "Beta", "Gamma"],
  );
  tracker.customer("a", "Alpha", 0);
  tracker.customer("b", "Beta", 1);
  assert.deepEqual(
    tracker.snapshot()!.pending.map((p) => p.customerName),
    ["Gamma"],
  );
  assert.deepEqual(
    tracker.snapshot()!.active.map((p) => p.customerName),
    ["Alpha", "Beta"],
  );
  tracker.result(true, "Saved", false, "a");
  tracker.customer("c", "Gamma", 2);
  assert.equal(tracker.snapshot()!.pending.length, 0);
  tracker.finish();
  assert.equal(tracker.snapshot()!.pending.length, 0);
});
test("long event histories are bounded and a broken subscriber never stops the task", () => {
  const tracker = new GenerationTracker(() => {
    throw new Error("UI closed");
  });
  tracker.start(1);
  for (let i = 0; i < 120; i++) tracker.update("drafting", String(i));
  assert.equal(tracker.snapshot()!.events.length, 80);
  tracker.result(true, "Saved");
  tracker.finish();
  assert.equal(tracker.snapshot()!.stage, "completed");
});
