import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ProviderBalanceService,
  parseProviderBalance,
} from "../electron/provider-balance.js";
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
  assert.equal((await service.get("openai-codex")).status, "subscription");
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
