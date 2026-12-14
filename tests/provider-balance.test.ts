import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ProviderBalanceService,
  parseProviderBalance,
  parseCodexQuota,
} from "../electron/auth/provider-balance.js";
import { balanceAmount } from "../shared/provider-balance.js";
import { providerBalanceRequestSchema } from "../shared/validation.js";
const account = (id = "account-a", key = "test-secret-a") => ({
  accountId: id,
  credential: { type: "api_key" as const, key },
});
const response = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });

test("official parsers preserve zero, small balances, multiple currencies and regional currencies", () => {
  assert.deepEqual(
    parseProviderBalance("deepseek", {
      is_available: false,
      balance_infos: [
        { currency: "CNY", total_balance: "0.00" },
        { currency: "USD", total_balance: "0.0000000001" },
      ],
    }),
    [
      { currency: "CNY", amount: "0.00" },
      { currency: "USD", amount: "0.0000000001" },
    ],
  );
  for (const [providerId, currency] of [
    ["moonshotai", "USD"],
    ["moonshotai-cn", "CNY"],
  ])
    assert.deepEqual(
      parseProviderBalance(providerId, {
        code: 0,
        data: { available_balance: 1.234567 },
      }),
      [{ currency, amount: "1.234567" }],
    );
  assert.deepEqual(
    parseProviderBalance("openrouter", {
      data: { total_credits: 0.3, total_usage: 0.2 },
    }),
    [{ currency: "USD", amount: "0.1" }],
  );
  assert.equal(
    parseProviderBalance("openrouter", {
      data: { total_credits: 1e-12, total_usage: 0 },
    })[0].amount,
    "0.000000000001",
  );
  assert.equal(balanceAmount("CNY", "0.00"), "¥0.00");
  assert.equal(balanceAmount("USD", "0.0000000001"), "$0.0000000001");
});
test("malformed, empty or missing balances are never turned into zero", () => {
  for (const total_balance of [null, "", true, "Infinity", "NaN", {}, "bad"])
    assert.throws(() =>
      parseProviderBalance("deepseek", {
        balance_infos: [{ currency: "CNY", total_balance }],
      }),
    );
  assert.throws(() => parseProviderBalance("deepseek", { balance_infos: [] }));
  assert.throws(() =>
    parseProviderBalance("moonshotai", {
      code: 1,
      data: { available_balance: 20 },
    }),
  );
  assert.throws(() =>
    parseProviderBalance("openrouter", { data: { total_credits: 100 } }),
  );
});
test("balance fetch sends secrets only to fixed vendor endpoint, caches, forces refresh and never returns credentials", async () => {
  let calls = 0;
  let time = 1000;
  const service = new ProviderBalanceService(
    { activeAccount: () => account() },
    (async (url, options) => {
      calls++;
      assert.equal(url, "https://api.deepseek.com/user/balance");
      assert.equal(options?.redirect, "error");
      assert.equal(options?.credentials, "omit");
      assert.equal(
        (options?.headers as any).Authorization,
        "Bearer test-secret-a",
      );
      return response({
        balance_infos: [{ currency: "CNY", total_balance: String(calls) }],
      });
    }) as typeof fetch,
    () => time,
  );
  const first = await service.get("deepseek");
  assert.equal(first.accountId, "account-a");
  assert.equal(first.status, "ok");
  assert.ok(!JSON.stringify(first).includes("test-secret"));
  first.amounts![0].amount = "mutated";
  assert.equal((await service.get("deepseek")).amounts![0].amount, "1");
  assert.equal(calls, 1);
  assert.equal((await service.get("deepseek", true)).amounts![0].amount, "2");
  time += 60001;
  await service.get("deepseek");
  assert.equal(calls, 3);
});
test("concurrent requests coalesce and late responses do not overwrite a switched account's balance", async () => {
  let current = account();
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const service = new ProviderBalanceService(
    { activeAccount: () => current },
    (async (_url, options) => {
      calls++;
      const a = (options?.headers as any).Authorization.endsWith("-a");
      if (a) await gate;
      return response({
        balance_infos: [
          { currency: "CNY", total_balance: a ? "10.00" : "99.00" },
        ],
      });
    }) as typeof fetch,
  );
  const a = service.get("deepseek");
  const a2 = service.get("deepseek", true);
  current = account("account-b", "test-secret-b");
  const b = await service.get("deepseek");
  assert.equal(b.amounts![0].amount, "99.00");
  release();
  assert.equal((await a).accountId, "account-a");
  await a2;
  assert.equal((await service.get("deepseek")).amounts![0].amount, "99.00");
  assert.equal(calls, 2);
  current = account("account-b", "rotated-key");
  await service.get("deepseek");
  assert.equal(
    calls,
    3,
    "same account ID with a changed key must not reuse a credential's cache",
  );
});
test("subscriptions, unsupported vendors, demo spaces and logged out accounts make no requests", async () => {
  let active: any = account();
  const service = new ProviderBalanceService(
    { activeAccount: () => active },
    (async () => {
      throw new Error("Network must not be called");
    }) as typeof fetch,
  );
  assert.equal((await service.get("anthropic")).status, "unsupported");
  assert.equal((await service.get("custom")).status, "unsupported");
  assert.equal((await service.get("constructor")).status, "unsupported");
  assert.equal((await service.get("deepseek", true, true)).status, "preview");
  active = {
    accountId: "subscription",
    credential: {
      type: "oauth",
      access: "private",
      refresh: "private",
      expires: 1,
    },
  };
  assert.equal((await service.get("anthropic")).status, "subscription");
  active = undefined;
  assert.equal((await service.get("deepseek")).status, "unconfigured");
});
test("vendor failures, lack of permissions and malformed responses show errors without cached or fake money", async () => {
  for (const status of [401, 403, 429, 500]) {
    const service = new ProviderBalanceService(
      { activeAccount: () => account() },
      (async () =>
        response({ secret: "should-not-leak" }, status)) as typeof fetch,
    );
    const balance = await service.get("openrouter");
    assert.equal(balance.status, "error");
    assert.equal(balance.amounts, undefined);
    assert.ok(!JSON.stringify(balance).includes("should-not-leak"));
    if (status === 403) assert.match(balance.message!, /管理密钥/);
  }
  for (const request of [
    async () => {
      throw new Error("contains secret!");
    },
    async () => new Response("not-json"),
    async () => new Response("x".repeat(70000)),
  ]) {
    const service = new ProviderBalanceService(
      { activeAccount: () => account() },
      request as typeof fetch,
    );
    const balance = await service.get("deepseek");
    assert.equal(balance.status, "error");
    assert.ok(!JSON.stringify(balance).includes("contains secret"));
  }
  assert.equal(
    providerBalanceRequestSchema.safeParse({
      providerId: "deepseek",
      refresh: "yes",
    }).success,
    false,
  );
  assert.equal(
    providerBalanceRequestSchema.safeParse({
      providerId: "https://evil.example",
    }).success,
    false,
  );
});

const codexUsage = {
  rate_limit: {
    primary_window: {
      used_percent: 20,
      limit_window_seconds: 18000,
      reset_at: 1900000000,
    },
    secondary_window: {
      used_percent: 35,
      limit_window_seconds: 604800,
      reset_at: 1900500000,
    },
  },
};
const codexAccount = (id = "local-a", access = "secret-access-a") => ({
  accountId: id,
  credential: {
    type: "oauth" as const,
    access,
    refresh: "secret-refresh",
    expires: 9999999999999,
    accountId: `remote-${id}`,
  },
});
test("Codex quota parses real windows, zero remaining, overage and credits without inventing missing limits", () => {
  const quota = parseCodexQuota(codexUsage);
  assert.deepEqual(quota.windows, [
    { label: "5 小时", remainingPercent: 80, resetsAt: 1900000000000 },
    { label: "每周", remainingPercent: 65, resetsAt: 1900500000000 },
  ]);
  for (const used of [100, 120]) {
    assert.equal(
      parseCodexQuota({
        rate_limit: {
          primary_window: { used_percent: used, limit_window_seconds: 3600 },
        },
      }).windows[0].remainingPercent,
      0,
    );
  }
  for (const value of [
    {},
    { rate_limit: null },
    { rate_limit: { primary_window: {} } },
    {
      rate_limit: {
        primary_window: { used_percent: "20", limit_window_seconds: 18000 },
      },
    },
  ]) {
    assert.throws(() => parseCodexQuota(value));
  }
  assert.equal(
    parseCodexQuota({ credits: { unlimited: false, balance: "0" } }).credits,
    "0",
  );
  assert.equal(
    parseCodexQuota({ credits: { unlimited: true } }).unlimitedCredits,
    true,
  );
});
test("Codex uses refreshed OAuth token and remote account ID only at fixed usage endpoint and caches safely", async () => {
  let current = codexAccount();
  let calls = 0;
  let prepares = 0;
  const service = new ProviderBalanceService(
    { activeAccount: () => current },
    async (url, options) => {
      calls++;
      assert.equal(url, "https://chatgpt.com/backend-api/wham/usage");
      const headers = new Headers(options?.headers);
      assert.equal(headers.get("Authorization"), "Bearer refreshed-secret");
      assert.equal(headers.get("ChatGPT-Account-Id"), "remote-local-a");
      assert.equal(options?.redirect, "error");
      return response(codexUsage);
    },
    () => 1000,
    async () => {
      prepares++;
      current = codexAccount("local-a", "refreshed-secret");
    },
  );
  const result = await service.get("openai-codex");
  assert.equal(result.status, "ok");
  assert.equal(result.accountId, "local-a");
  assert.equal(result.quota?.windows[0].remainingPercent, 80);
  assert.equal(result.amounts, undefined);
  assert.ok(!JSON.stringify(result).includes("secret"));
  // A token rotation intentionally changes the cache key.
  await service.get("openai-codex");
  await service.get("openai-codex");
  assert.equal(calls, 2);
  assert.equal(prepares, 2);
  await service.get("openai-codex", true);
  assert.equal(calls, 3);
});
test("Codex refuses changed accounts during token refresh and reports unavailable quota without fake percentages", async () => {
  let current = codexAccount();
  let calls = 0;
  const service = new ProviderBalanceService(
    { activeAccount: () => current },
    async () => {
      calls++;
      return response(codexUsage);
    },
    () => 1000,
    async () => {
      current = codexAccount("local-b");
    },
  );
  assert.equal((await service.get("openai-codex")).status, "error");
  assert.equal(calls, 0);
  for (const status of [401, 403, 429, 500]) {
    const failing = new ProviderBalanceService(
      { activeAccount: () => codexAccount() },
      async () => response({ secret: "hidden" }, status),
    );
    const result = await failing.get("openai-codex");
    assert.equal(result.status, "error");
    assert.equal(result.quota, undefined);
    assert.ok(!JSON.stringify(result).includes("hidden"));
  }
  const missing = new ProviderBalanceService(
    { activeAccount: () => codexAccount() },
    async () => response({}),
  );
  assert.equal((await missing.get("openai-codex")).status, "error");
});

test("Codex derives missing account ID from token claims and does not query expired credentials or demo accounts", async () => {
  const claims = Buffer.from(
    JSON.stringify({
      "https://api.openai.com/auth": { chatgpt_account_id: "jwt-account" },
    }),
  ).toString("base64url");
  const active = codexAccount();
  active.credential.access = `header.${claims}.signature`;
  delete (active.credential as { accountId?: string }).accountId;
  let calls = 0;
  const service = new ProviderBalanceService(
    { activeAccount: () => active },
    async (_url, options) => {
      calls++;
      assert.equal(
        new Headers(options?.headers).get("ChatGPT-Account-Id"),
        "jwt-account",
      );
      return response(codexUsage);
    },
    () => 1000,
  );
  assert.equal(
    (await service.get("openai-codex", false, true)).status,
    "preview",
  );
  assert.equal(calls, 0);
  assert.equal((await service.get("openai-codex")).status, "ok");
  active.credential.expires = 500;
  assert.equal((await service.get("openai-codex", true)).status, "error");
  assert.equal(calls, 1);
});
