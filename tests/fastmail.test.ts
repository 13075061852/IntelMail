import { test } from "node:test";
import assert from "node:assert/strict";
import { QQMailService } from "../electron/mailbox/qq-mail.js";
import { emptyState } from "../shared/domain.js";

test("Fastmail uses TLS IMAP endpoint and retains SMTP identity", async () => {
  const state = emptyState();
  Object.assign(state.settings, {
    smtpHost: "smtp.fastmail.com",
    smtpUser: "owner@fastmail.com",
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
  );
  await service.connect();
  assert.ok(options.length > 0);
  for (const option of options) {
    assert.equal(option.host, "imap.fastmail.com");
    assert.equal(option.port, 993);
    assert.equal(option.secure, true);
  }
  assert.equal(state.settings.smtpHost, "smtp.fastmail.com");
  assert.equal(service.status().provider, "fastmail");
  assert.equal(state.queuePaused, true);
  assert.ok(secrets.has("fastmail:account"));
  assert.equal(secrets.has("qq-mail:account"), false);
  service.disconnect();
});
