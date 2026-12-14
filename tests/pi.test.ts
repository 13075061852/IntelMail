import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { publicAddress } from "../electron/customers/research";
test("research refuses local IPv4 and IPv6", async () => {
  await assert.rejects(() => publicAddress("127.0.0.1"), /公网/);
  await assert.rejects(() => publicAddress("::1"), /公网/);
  await assert.rejects(() => publicAddress("10.0.0.1"), /公网/);
});
test("Pi creates isolated session with no active tools", async () => {
  const {
    ModelRuntime,
    SettingsManager,
    DefaultResourceLoader,
    createAgentSession,
    SessionManager,
  } = await import("@earendil-works/pi-coding-agent");
  const dir = await mkdtemp(join(tmpdir(), "intelmail-pi-"));
  try {
    const runtime = await ModelRuntime.create({
      credentials: {
        read: async () => undefined,
        list: async () => [],
        modify: async (_p, fn) => fn(undefined),
        delete: async () => {},
      },
      modelsPath: null,
      refreshOnCreate: false,
    });
    runtime.registerProvider("intelmail-test", {
      baseUrl: "https://example.com/v1",
      api: "openai-completions",
      models: [
        {
          id: "test",
          name: "Test",
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 64000,
          maxTokens: 4000,
        },
      ],
    });
    await runtime.setRuntimeApiKey("intelmail-test", "test-only-never-sent");
    const settingsManager = SettingsManager.inMemory();
    const loader = new DefaultResourceLoader({
      cwd: dir,
      agentDir: dir,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noContextFiles: true,
      noPromptTemplates: true,
      noThemes: true,
      systemPrompt: "Write drafts only. Never send mail.",
    });
    await loader.reload();
    const { session } = await createAgentSession({
      cwd: dir,
      agentDir: dir,
      modelRuntime: runtime,
      model: runtime.getModel("intelmail-test", "test"),
      tools: [],
      noTools: "all",
      sessionManager: SessionManager.inMemory(),
      settingsManager,
      resourceLoader: loader,
    });
    try {
      assert.deepEqual(session.getActiveToolNames(), []);
      assert.ok(session.systemPrompt.includes("Never send mail"));
    } finally {
      session.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
