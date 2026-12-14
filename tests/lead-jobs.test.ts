import assert from "node:assert/strict";
import { test } from "node:test";
import { LeadJobService } from "../electron/customers/lead-jobs.js";
import type { LeadProgress } from "../electron/customers/lead-discovery.js";
import type { LeadCandidate } from "../shared/customers/lead-jobs.js";
const config = { runtime: {}, registry: {}, model: {}, agentDir: "." };

test("reservation covers configuration and a cancelled setup cannot start discovery", async () => {
  let unblock!: () => void;
  const hold = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  let runs = 0;
  const service = new LeadJobService(
    async () => {
      await hold;
      return config;
    },
    () => {},
    async () => {
      runs++;
      return [];
    },
  );
  const starting = service.start({ need: "first" });
  await assert.rejects(service.start({ need: "second" }), /正在运行/);
  service.cancel();
  unblock();
  assert.equal((await starting).phase, "cancelled");
  assert.equal(runs, 0);
});

test("progress, errors and results from an older lead job cannot finish its replacement", async () => {
  const tasks: {
    report?: (event: LeadProgress) => void;
    finish: (results: LeadCandidate[]) => void;
    fail: (reason: Error) => void;
  }[] = [];
  const service = new LeadJobService(
    async () => config,
    () => {},
    async (_, __, ___, report) =>
      new Promise((finish, fail) => tasks.push({ report, finish, fail })),
  );
  const first = await service.start({ need: "first" });
  service.cancel();
  await service.start({ need: "second" });
  service.cancel();
  const third = await service.start({ need: "third" });
  service.cancel(first.jobId);
  tasks[0].report?.({ stage: "search", message: "old progress" });
  tasks[0].fail(new Error("old failure"));
  tasks[1].finish([]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(service.status(), third);
  tasks[2].finish([]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(service.status()?.phase, "done");
});

test("configuration failure releases the lead job slot", async () => {
  let attempt = 0;
  const service = new LeadJobService(
    async () => {
      if (!attempt++) throw new Error("invalid config");
      return config;
    },
    () => {},
    async () => [],
  );
  await assert.rejects(service.start({ need: "first" }), /invalid config/);
  assert.equal(service.status()?.phase, "error");
  assert.equal(
    (await service.start({ need: "second" })).request.need,
    "second",
  );
});
