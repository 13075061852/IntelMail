import { test } from "node:test";
import assert from "node:assert/strict";
import { QQMailService } from "../electron/mailbox/qq-mail.js";
import { emptyState } from "../shared/domain.js";

for (const [responseText, expected] of [
  [
    "You are yet to enable IMAP for your account. Please contact your administrator (Failure)",
    /未启用 IMAP.*管理员/,
  ],
  ["Invalid credentials", /认证失败/],
] as const) {
  test(`Zoho surfaces server authentication rejection: ${responseText}`, async () => {
    const state = emptyState();
    Object.assign(state.settings, {
      smtpHost: "smtp.zoho.com",
      smtpUser: "mail@example.com",
      smtpPasswordSet: true,
    });
    const service = new QQMailService(
      { get: () => state, secret: () => "private-password" } as any,
      () => {},
      undefined,
      () =>
        ({
          connect: async () => {
            throw Object.assign(new Error("Command failed"), {
              responseText,
              authenticationFailed: true,
            });
          },
          logout: async () => {},
          close() {},
          on() {},
        }) as any,
    );
    await assert.rejects(service.connect(), expected);
    assert.equal(service.status().connected, false);
    assert.match(service.status().error!, expected);
    assert.ok(!service.status().error!.includes("private-password"));
  });
}

test("Zoho Mail uses its IMAP endpoint and becomes the active inbox provider", async () => {
  const state = emptyState();
  Object.assign(state.settings, {
    smtpHost: "smtp.zoho.com",
    smtpUser: "mail@example.com",
    smtpPasswordSet: true,
  });
  const secrets = new Map<string, string>([["smtp", "app-password"]]);
  const options: any[] = [];
  const store = {
    get: () => state,
    mutate: (fn: any) => fn(state),
    secret: (id: string) => secrets.get(id),
    setSecret: (id: string, value: string) => secrets.set(id, value),
    deleteSecret: (id: string) => secrets.delete(id),
  };
  const service = new QQMailService(
    store as any,
    () => {},
    undefined,
    (opts) => {
      options.push(opts);
      return {
        usable: true,
        connect: async () => {},
        getMailboxLock: async () => ({ release() {} }),
        mailbox: { path: "INBOX" },
        mailboxOpen: async () => {},
        logout: async () => {},
        close() {},
        on() {},
        idle: async () => {},
      } as any;
    },
    async () => "PROXY 127.0.0.1:17890",
  );

  await service.connect();
  await Promise.all([service.verify(), service.verify()]);

  // The command socket handles all three commands, alongside one IDLE socket.
  assert.equal(options.length, 2);
  for (const option of options) {
    assert.equal(option.host, "imap.zoho.com");
    assert.equal(option.port, 993);
    assert.equal(option.secure, true);
    assert.equal(option.proxy, "http://127.0.0.1:17890/");
  }
  assert.equal(state.settings.inboxProvider, "zoho-imap");
  assert.equal(state.settings.smtpHost, "smtp.zoho.com");
  assert.equal(service.status().provider, "zoho");
  assert.ok(secrets.has("zoho-mail:account"));
  service.disconnect();
});
