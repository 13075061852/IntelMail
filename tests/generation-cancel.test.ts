import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Composer } from "../electron/agent.js";
import { applyCommand, emptyState } from "../shared/domain.js";
import type { Store } from "../electron/store.js";
import type { ModelAuthService } from "../electron/auth/model-auth.js";

for (const action of ["cancel", "stop-pending"] as const)
  test(`${action} drains running workers without starting remaining customers`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "intelmail-cancel-"));
    try {
      const state = applyCommand(emptyState(), {
        type: "import",
        customers: Array.from({ length: 4 }, (_, i) => ({
          name: `Lead ${i}`,
          email: `c${i}@example.com`,
          website: "",
          country: "",
          contact: "",
          industry: "",
        })),
      });
      state.settings.generationConcurrency = 1;
      const store = {
        get: () => structuredClone(state),
        mutate: (fn: (s: typeof state) => void) => fn(state),
      } as unknown as Store;
      const auth = {
        withRuntime: async (
          _: unknown,
          work: (runtime: unknown) => Promise<unknown>,
        ) => work({ getModel: () => ({}) }),
      } as unknown as ModelAuthService;
      let prompts = 0,
        aborts = 0;
      const composer = new Composer(store, dir, auth, {
        collectResearch: async () => ({
          sources: [],
          attempts: [],
          limitations: [],
        }),
        createSession: (async () => ({
          session: {
            prompt: async () => {
              prompts++;
              composer.control(action);
            },
            abort: async () => {
              aborts++;
            },
            dispose: () => {},
            getLastAssistantText: () =>
              JSON.stringify({
                research: "已有资料足以起草",
                subject: "Hello",
                body: "Hello buyer",
              }),
          },
        })) as any,
      });
      await composer.generate(state.customers.map((c) => c.id));
      assert.equal(prompts, 1);
      assert.equal(aborts, action === "cancel" ? 1 : 0);
      assert.equal(
        state.customers.filter((c) => c.drafts.length).length,
        action === "cancel" ? 0 : 1,
      );
      assert.equal(composer.generationProgress()?.running, false);
      assert.equal(
        composer.generationProgress()?.retryIds?.length,
        action === "cancel" ? 4 : 3,
      );
      assert.equal(composer.isRunning(), false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
