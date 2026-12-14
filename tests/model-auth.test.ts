import { test } from "node:test";
import assert from "node:assert/strict";
import { AuthVault, type SecretStorage } from "../electron/auth/auth-vault";
import { ModelAuthService } from "../electron/auth/model-auth";
import { emptyState } from "../shared/domain";
import type { LoginFlow } from "../shared/auth";
import { authActionSchema, settingsSchema } from "../shared/validation";
function storage() {
  const data = new Map<string, string>();
  return {
    data,
    get: () => emptyState(),
    secret: (id: string) => data.get(id),
    setSecret: (id: string, value: string) => {
      data.set(id, value);
    },
    deleteSecret: (id: string) => {
      data.delete(id);
    },
    secretIds: (prefix: string) =>
      [...data.keys()].filter((key) => key.startsWith(prefix)),
  };
}
async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for auth state");
}
const oauth = (id = "one", expires = Date.now() + 3600000) => ({
  type: "oauth" as const,
  access: `header.${Buffer.from(JSON.stringify({ email: `${id}@example.com`, sub: id })).toString("base64url")}.signature`,
  refresh: `refresh-${id}`,
  expires,
  accountId: id,
});
test("vault serializes refresh writes and preserves account identity on rotation", async () => {
  const store = storage(),
    vault = new AuthVault(store);
  await vault.capture("test", () => vault.modify("test", async () => oauth()));
  const id = vault.accounts("test")[0].id;
  await Promise.all([
    vault.modify("test", async (current) => {
      await new Promise((r) => setTimeout(r, 15));
      return { ...current!, ...oauth("one"), refresh: "rotated-1" };
    }),
    vault.modify("test", async (current) => {
      assert.equal(current?.type === "oauth" && current.refresh, "rotated-1");
      return { ...oauth("one"), refresh: "rotated-2" };
    }),
  ]);
  assert.equal(vault.accounts("test").length, 1);
  assert.equal(vault.accounts("test")[0].id, id);
  assert.equal((await vault.read("test"))?.type, "oauth");
});
test("multi-account login, switch, logout and remove retain only explicit active identity", async () => {
  const vault = new AuthVault(storage());
  await vault.capture("test", () =>
    vault.modify("test", async () => oauth("one")),
  );
  await vault.capture("test", () =>
    vault.modify("test", async () => oauth("two")),
  );
  assert.equal(vault.accounts("test").length, 2);
  const first = vault.accounts("test")[0];
  await vault.switch("test", first.id);
  assert.equal(((await vault.read("test")) as any).accountId, "one");
  await vault.delete("test");
  assert.equal(await vault.read("test"), undefined);
  assert.equal(vault.accounts("test").length, 2);
  await vault.switch("test", first.id);
  await vault.remove("test", first.id);
  assert.equal(await vault.read("test"), undefined);
  assert.equal(vault.accounts("test").length, 1);
});
test("credential storage failure never reports a successful save", async () => {
  const store: SecretStorage = {
    ...storage(),
    setSecret() {
      throw new Error("Encryption unavailable");
    },
  };
  const vault = new AuthVault(store);
  await assert.rejects(
    () =>
      vault.modify("test", async () => ({
        type: "api_key",
        key: "test-secret",
      })),
    /Encryption/,
  );
  assert.equal(await vault.read("test"), undefined);
});
test("service discovers Pi auth methods, captures API Key and never returns secrets", async () => {
  const store = storage(),
    events: LoginFlow[] = [];
  const service = new ModelAuthService(
    store,
    (f) => events.push(f),
    async () => {},
  );
  const catalog = await service.snapshot();
  assert.ok(catalog.providers.find((p) => p.id === "openai-codex")?.canOAuth);
  for (const id of ["gpt-6.2-sol", "gpt-6.2-astra"]) {
    assert.ok(
      catalog.models.some(
        (model) => model.provider === "openai-codex" && model.id === id,
      ),
    );
  }
  assert.ok(catalog.providers.find((p) => p.id === "deepseek")?.canApiKey);
  assert.equal(
    catalog.providers.find((p) => p.id === "deepseek")?.canOAuth,
    false,
  );
  await service.action({
    type: "login",
    providerId: "deepseek",
    method: "api_key",
  });
  await until(() => !!events.at(-1)?.prompt);
  const flow = events.at(-1)!;
  assert.equal(flow.prompt!.type, "secret");
  await assert.rejects(
    () =>
      service.action({
        type: "respond",
        flowId: flow.id,
        promptId: crypto.randomUUID(),
        value: "wrong",
      }),
    /失效/,
  );
  await service.action({
    type: "respond",
    flowId: flow.id,
    promptId: flow.prompt!.id,
    value: "test-key-not-sent-to-provider",
  });
  await until(() => events.at(-1)?.phase === "done");
  const snapshot = await service.snapshot();
  assert.equal(
    snapshot.providers.find((p) => p.id === "deepseek")?.configured,
    true,
  );
  assert.ok(
    !JSON.stringify(snapshot).includes("test-key-not-sent-to-provider"),
  );
  await service.action({ type: "logout", providerId: "deepseek" });
  assert.equal(
    (await service.snapshot()).providers.find((p) => p.id === "deepseek")
      ?.configured,
    false,
  );
});
test("SDK OAuth interaction forwards auth URL and prompt; cancel rejects stale responses", async () => {
  const events: LoginFlow[] = [],
    opened: string[] = [];
  const service = new ModelAuthService(
    storage(),
    (f) => events.push(f),
    async (url) => {
      opened.push(url);
    },
  );
  const runtime = await service.runtime();
  runtime.registerProvider("test-oauth", {
    oauth: {
      name: "Test subscription",
      isSubscription: true,
      async login(cb) {
        cb.onAuth({
          url: "https://example.com/authorize",
          instructions: "Test only",
        });
        cb.onProgress?.("Waiting for authorization");
        const code = await cb.onPrompt({ message: "Paste test code" });
        return oauth(code);
      },
      async refreshToken(c) {
        return { ...c, expires: Date.now() + 3600000 };
      },
      getApiKey: (c) => c.access,
    },
  });
  await service.action({
    type: "login",
    providerId: "test-oauth",
    method: "oauth",
  });
  await until(() => !!events.at(-1)?.prompt);
  const flow = events.at(-1)!;
  await assert.rejects(
    () =>
      service.action({
        type: "open",
        flowId: flow.id,
        url: "https://attacker.example",
      }),
    /失效/,
  );
  await service.action({
    type: "open",
    flowId: flow.id,
    url: "https://example.com/authorize",
  });
  assert.deepEqual(opened, ["https://example.com/authorize"]);
  assert.equal(flow.authorization?.url, "https://example.com/authorize");
  await service.action({
    type: "respond",
    flowId: flow.id,
    promptId: flow.prompt!.id,
    value: "one",
  });
  await until(() => events.at(-1)?.phase === "done");
  assert.equal(
    (await service.snapshot()).providers.find((p) => p.id === "test-oauth")
      ?.configured,
    true,
  );
  await service.action({
    type: "login",
    providerId: "test-oauth",
    method: "oauth",
  });
  await until(() => !!events.at(-1)?.prompt);
  const second = events.at(-1)!;
  await service.action({ type: "cancel", flowId: second.id });
  await until(() => events.at(-1)?.phase === "cancelled");
  await assert.rejects(
    () =>
      service.action({
        type: "respond",
        flowId: second.id,
        promptId: second.prompt!.id,
        value: "late",
      }),
    /失效/,
  );
  assert.equal(
    ((await service.vault.read("test-oauth")) as any).accountId,
    "one",
  );
});
test("legacy keys migrate once; endpoint overrides cannot leak subscription tokens", async () => {
  const store = storage();
  store.setSecret("api:deepseek", "legacy-test-key");
  const service = new ModelAuthService(
    store,
    () => {},
    async () => {},
  );
  await service.snapshot();
  assert.equal(store.secret("api:deepseek"), undefined);
  assert.equal(
    ((await service.vault.read("deepseek")) as any).key,
    "legacy-test-key",
  );
  await service.action({ type: "logout", providerId: "deepseek" });
  const restarted = new ModelAuthService(
    store,
    () => {},
    async () => {},
  );
  await restarted.snapshot();
  assert.equal(await restarted.vault.read("deepseek"), undefined);
  await assert.rejects(
    () =>
      restarted.validateSettings({
        ...emptyState().settings,
        provider: "openai-codex",
        baseUrl: "https://attacker.example/v1",
      }),
    /订阅令牌/,
  );
});
test("SDK refresh rotates an expired token once and persists it for concurrent requests", async () => {
  const service = new ModelAuthService(
    storage(),
    () => {},
    async () => {},
  );
  const runtime = await service.runtime();
  let refreshed = 0;
  runtime.registerProvider("test-refresh", {
    oauth: {
      name: "Refresh test",
      async login() {
        return oauth("one");
      },
      async refreshToken(c) {
        refreshed++;
        await new Promise((r) => setTimeout(r, 10));
        return {
          ...c,
          refresh: "rotated-refresh",
          expires: Date.now() + 3600000,
        };
      },
      getApiKey: (c) => c.access,
    },
  });
  await service.vault.capture("test-refresh", () =>
    runtime.login("test-refresh", "oauth", {
      prompt: async () => "",
      notify: () => {},
    }),
  );
  await service.vault.modify("test-refresh", async (current) => ({
    ...current!,
    ...oauth("one", 1),
  }));
  const before = service.vault.accounts("test-refresh")[0].id;
  await Promise.all([
    runtime.getAuth("test-refresh"),
    runtime.getAuth("test-refresh"),
  ]);
  assert.equal(refreshed, 1);
  assert.equal(
    ((await service.vault.read("test-refresh")) as any).refresh,
    "rotated-refresh",
  );
  assert.equal(service.vault.accounts("test-refresh").length, 1);
  assert.equal(service.vault.accounts("test-refresh")[0].id, before);
});
test("account changes are rejected while a generation task uses its credentials", async () => {
  const service = new ModelAuthService(
    storage(),
    () => {},
    async () => {},
  );
  const catalog = await service.snapshot();
  const model = catalog.models.find((m) => m.provider === "deepseek")!;
  await service.vault.capture("deepseek", () =>
    service.vault.modify("deepseek", async () => ({
      type: "api_key",
      key: "test-key-not-used",
    })),
  );
  const result = await service.withRuntime(
    { ...emptyState().settings, provider: "deepseek", model: model.id },
    async () => {
      await assert.rejects(
        () => service.action({ type: "logout", providerId: "deepseek" }),
        /进行中/,
      );
      return "completed";
    },
  );
  assert.equal(result, "completed");
  await service.action({ type: "logout", providerId: "deepseek" });
});
test("news translation jobs can share the runtime and keep credentials locked until both finish", async () => {
  const service = new ModelAuthService(
    storage(),
    () => {},
    async () => {},
  );
  const catalog = await service.snapshot();
  const model = catalog.models.find((item) => item.provider === "deepseek")!;
  const settings = {
    ...emptyState().settings,
    provider: model.provider,
    model: model.id,
  };
  await service.vault.capture(model.provider, () =>
    service.vault.modify(model.provider, async () => ({
      type: "api_key",
      key: "fixture",
    })),
  );
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  };
  const first = deferred();
  const second = deferred();
  let started = 0;
  const run = (completion: Promise<void>) =>
    service.withRuntime(
      settings,
      async () => {
        started++;
        await completion;
      },
      "news-translation",
    );
  const a = run(first.promise);
  const b = run(second.promise);
  try {
    await until(() => started === 2);
    first.resolve();
    await a;
    await assert.rejects(
      () => service.action({ type: "logout", providerId: model.provider }),
      /进行中/,
    );
  } finally {
    first.resolve();
    second.resolve();
    await Promise.all([a, b]);
  }
  await service.action({ type: "logout", providerId: model.provider });
});

test("IPC validates dynamic provider IDs and login answers", () => {
  assert.equal(
    settingsSchema.safeParse({
      ...emptyState().settings,
      provider: "openai-codex",
    }).success,
    true,
  );
  assert.equal(
    authActionSchema.safeParse({
      type: "login",
      providerId: "../auth",
      method: "oauth",
    }).success,
    false,
  );
  assert.equal(
    authActionSchema.safeParse({
      type: "respond",
      flowId: "stale",
      promptId: "fake",
      value: "",
    }).success,
    false,
  );
});
