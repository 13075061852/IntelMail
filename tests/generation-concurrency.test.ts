import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Composer } from "../electron/agent.js";
import { emptyState, type Customer } from "../shared/domain.js";
import { settingsSchema } from "../shared/validation.js";
import {
  generationConcurrency,
  type GenerationProgress,
} from "../shared/composer/generation-progress.js";
import { GenerationTracker } from "../electron/composer/generation-progress.js";
import type { Store } from "../electron/store.js";
import type { ModelAuthService } from "../electron/auth/model-auth.js";
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
for (const concurrency of [1, 3, 5, 99])
  test(`independent agents execute concurrently with bounded capacity ${concurrency}`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "intelmail-parallel-agents-"));
    try {
      const state = emptyState();
      state.settings.generationConcurrency = concurrency;
      state.emailTemplates = ["Initial", "Appended"].map((name) => ({
        id: crypto.randomUUID(),
        name,
        subject: name,
        body: name,
        enabled: true,
        updatedAt: new Date().toISOString(),
      }));
      const [initialTemplate, appendedTemplate] = state.emailTemplates;
      state.customers = Array.from(
        { length: 8 },
        (_, i) =>
          ({
            id: `id${i}`,
            name: `Lead ${i}`,
            email: `lead${i}@example.com`,
            contact: "",
            country: "",
            industry: "",
            website: "",
            status: "new",
            blocked: false,
            sources: [],
            drafts: [],
            sourceRows: [{ Notes: `Unique clue ${i}` }],
          }) as Customer,
      );
      const store = {
        get: () => structuredClone(state),
        mutate: (fn: (s: typeof state) => void) => fn(state),
      } as unknown as Store;
      let active = 0,
        peak = 0,
        calls = 0,
        runtimes = 0;
      const managers = new Set(),
        settingsManagers = new Set();
      const progress: GenerationProgress[] = [];
      const auth = {
        withRuntime: async (
          _: unknown,
          work: (runtime: unknown) => Promise<unknown>,
        ) => {
          runtimes++;
          try {
            return await work({ getModel: () => ({}) });
          } finally {
            assert.equal(
              active,
              0,
              "runtime must remain locked until every agent exits",
            );
          }
        },
      } as unknown as ModelAuthService;
      const composer = new Composer(store, dir, auth, {
        onProgress: (p) => progress.push(p),
        collectResearch: async () => ({
          sources: [],
          attempts: [],
          limitations: ["No web evidence"],
        }),
        createSession: (async (options: any) => {
          assert.deepEqual(options.tools, []);
          assert.equal(options.noTools, "all");
          managers.add(options.sessionManager);
          settingsManagers.add(options.settingsManager);
          let payload: any;
          let prompted = false;
          return {
            session: {
              prompt: async (text: string) => {
                assert.equal(
                  prompted,
                  false,
                  "one customer per isolated agent session",
                );
                prompted = true;
                payload = JSON.parse(text);
                calls++;
                active++;
                peak = Math.max(peak, active);
                try {
                  const first = payload.customer.name === "Lead 0";
                  assert.equal(
                    payload.company.language,
                    first ? "日本語" : "Português",
                  );
                  assert.equal(
                    payload.referenceTemplates[0].name,
                    first ? "Initial" : "Appended",
                  );
                  if (first) {
                    assert.equal(
                      await composer.generate(
                        state.customers.map(({ id }) => id),
                        [appendedTemplate.id],
                        "pt",
                        ["Notes"],
                      ),
                      "queued",
                    );
                    assert.equal(composer.generationProgress()?.total, 8);
                    assert.ok(
                      composer
                        .generationProgress()
                        ?.pending.some(
                          ({ customerId }) => customerId === "id7",
                        ),
                    );
                  }
                  await delay(40);
                  if (payload.customer.name === "Lead 2")
                    throw new Error("isolated model failure");
                } finally {
                  active--;
                }
              },
              getLastAssistantText: () =>
                JSON.stringify({
                  research: `Facts about ${payload.customer.name}`,
                  subject: `Subject for ${payload.customer.name}`,
                  body: `Hello ${payload.customer.name}, ${payload.customer.originalSpreadsheetData[0].Notes}`,
                }),
              abort: async () => {},
              dispose: () => {},
            },
          };
        }) as any,
      });
      await assert.rejects(
        () =>
          composer.generate(["id0", "id0"], [initialTemplate.id], "ja", [
            "Notes",
          ]),
        /1 位客户未完成/,
      );
      assert.equal(peak, Math.min(concurrency, 5));
      assert.equal(calls, 8);
      assert.equal(runtimes, 1);
      assert.equal(managers.size, 8);
      assert.equal(settingsManagers.size, 8);
      for (const [index, customer] of state.customers.entries()) {
        if (index === 2) {
          assert.equal(customer.drafts.length, 0);
          assert.match(customer.error!, /isolated model failure/);
          continue;
        }
        assert.equal(customer.status, "review");
        assert.equal(customer.drafts.length, 1);
        assert.equal(customer.drafts[0].subject, `Subject for Lead ${index}`);
        assert.match(
          customer.drafts[0].body,
          new RegExp(`Unique clue ${index}`),
        );
        assert.equal(customer.drafts[0].approvedVersion, undefined);
        assert.equal(
          customer.drafts[0].company?.language,
          index === 0 ? "日本語" : "Português",
        );
      }
      const last = composer.generationProgress()!;
      assert.equal(last.processed, 8);
      assert.equal(last.succeeded, 7);
      assert.equal(last.failed, 1);
      assert.equal(last.active.length, 0);
      assert.equal(last.running, false);
      assert.equal(state.queuePaused, true);
      assert.ok(
        progress.every((p) => p.active.length <= Math.min(concurrency, 5)),
      );
      assert.ok(
        progress.some((p) => p.active.length === Math.min(concurrency, 5)),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
test("concurrency settings reject invalid values and legacy settings default safely", () => {
  for (const value of [0, 6, 100, 1.5, "5", null])
    assert.equal(
      settingsSchema.safeParse({
        ...emptyState().settings,
        generationConcurrency: value,
      }).success,
      false,
    );
  const legacy = { ...emptyState().settings };
  delete legacy.generationConcurrency;
  assert.equal(settingsSchema.parse(legacy).generationConcurrency, 3);
  assert.equal(generationConcurrency(undefined), 3);
  assert.equal(generationConcurrency(99), 5);
});
test("interleaved agent progress and completion never overwrite another customer's state", () => {
  const tracker = new GenerationTracker();
  tracker.start(3, 2);
  tracker.customer("a", "Alpha", 1);
  tracker.update("drafting", "Alpha model call", "a");
  tracker.customer("b", "Beta", 2);
  tracker.update("fetching", "Beta web fetch", "b");
  let p = tracker.snapshot()!;
  assert.equal(p.active.find((t) => t.customerId === "a")?.stage, "drafting");
  assert.equal(p.active.find((t) => t.customerId === "b")?.stage, "fetching");
  tracker.result(true, "Alpha saved", false, "a");
  tracker.update("drafting", "Beta model call", "b");
  tracker.update("fetching", "late Alpha callback", "a");
  tracker.result(true, "duplicate Alpha result", false, "a");
  p = tracker.snapshot()!;
  assert.equal(p.processed, 1);
  assert.equal(p.active.length, 1);
  assert.equal(p.active[0].customerId, "b");
  assert.equal(p.active[0].message, "Beta model call");
  assert.equal(p.recent[0].customerId, "a");
});
