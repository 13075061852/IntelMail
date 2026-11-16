import { test } from "node:test";
import assert from "node:assert/strict";
import { applyCommand, type Settings, emptyState } from "../shared/domain.js";
import { mailAccount } from "../shared/mail-accounts.js";
import { prepareMailAccount } from "../electron/mail-accounts.js";

function fixture() {
  const secrets = new Map<string, string>([["smtp", "alice-secret"]]);
  const store = {
    secret: (id: string) => secrets.get(id),
    setSecrets: (entries: [string, string][]) => {
      for (const [id, value] of entries) secrets.set(id, value);
    },
    deleteSecret: (id: string) => {
      secrets.delete(id);
    },
  };
  const alice: Settings = {
    ...emptyState().settings,
    smtpHost: "smtp.qq.com",
    smtpUser: "alice@qq.com",
    smtpPasswordSet: true,
  };
  return { secrets, store, alice };
}
test("new account never inherits another account's password; legacy account remains saved", () => {
  const { secrets, store, alice } = fixture();
  const bob = { ...alice, smtpUser: "bob@qq.com" };
  prepareMailAccount(store, alice, bob);
  assert.equal(bob.smtpPasswordSet, false);
  assert.equal(secrets.has("smtp"), false);
  assert.equal(
    secrets.get(`mail-account:${mailAccount(alice).id}`),
    "alice-secret",
  );
  assert.equal(bob.mailAccounts?.length, 2);
});
test("multiple accounts retain independent encrypted-vault entries and can switch back", () => {
  const { secrets, store, alice } = fixture();
  const bob = { ...alice, smtpUser: "bob@qq.com" };
  prepareMailAccount(store, alice, bob, "bob-secret");
  assert.equal(secrets.get("smtp"), "bob-secret");
  const selected = { ...bob, smtpUser: "alice@qq.com" };
  prepareMailAccount(store, bob, selected);
  assert.equal(secrets.get("smtp"), "alice-secret");
  assert.equal(selected.mailAccounts?.length, 2);
  assert.equal(selected.smtpPasswordSet, true);
  assert.ok(!JSON.stringify(selected).includes("secret"));
});
test("host, port, TLS, and provider isolate credentials, not just email", () => {
  const { store, alice } = fixture();
  for (const change of [
    { smtpHost: "smtp.example.com" },
    { smtpPort: 587 },
    { smtpSecure: false },
  ]) {
    const next = { ...alice, ...change };
    prepareMailAccount(store, alice, next);
    assert.equal(next.smtpPasswordSet, false);
  }
});
test("same-account general settings save retains the credential without duplicating profiles", () => {
  const { secrets, store, alice } = fixture();
  const next = { ...alice, intervalSeconds: 120 };
  prepareMailAccount(store, alice, next);
  const again = { ...next, dailyLimit: 20 };
  prepareMailAccount(store, next, again);
  assert.equal(secrets.get("smtp"), "alice-secret");
  assert.equal(again.mailAccounts?.length, 1);
});
test("deleting a saved account removes only that account and rejects the active one", () => {
  const state = emptyState();
  const active = {
    ...state.settings,
    smtpHost: "smtp.qq.com",
    smtpUser: "active@qq.com",
  };
  const saved = { ...active, smtpUser: "saved@qq.com" };
  state.settings = {
    ...active,
    mailAccounts: [mailAccount(active), mailAccount(saved)],
  };
  const next = applyCommand(state, {
    type: "mail-account-delete",
    id: mailAccount(saved).id,
  });
  assert.deepEqual(
    next.settings.mailAccounts?.map((account) => account.smtpUser),
    ["active@qq.com"],
  );
  assert.throws(
    () =>
      applyCommand(next, {
        type: "mail-account-delete",
        id: mailAccount(active).id,
      }),
    /切换到其他账户/,
  );
});
