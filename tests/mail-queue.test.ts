import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyState, applyCommand } from "../shared/domain";
import {
  gmailActionSchema,
  gmailMessageIdSchema,
  settingsSchema,
} from "../shared/validation";
import { GmailFailure, type GmailMail } from "../electron/mail/types";
import {
  retireGoogleApi,
  retiredGoogleSecrets,
} from "../electron/mail/migration";
import type { GoogleGmailService } from "../electron/mailbox/google-gmail";
import type { Store } from "../electron/store";
import { Mailer } from "../electron/mailer";
import { classifySendFailure } from "../electron/mail/send-failure";

function queueFixture(failure = false) {
  const state = emptyState();
  state.demo = false;
  state.queuePaused = false;
  state.settings.mailTransport = "google-api";
  state.settings.intervalSeconds = 0;
  state.customers = [
    {
      id: "customer1",
      blocked: false,
      name: "Fixture",
      email: "recipient@example.com",
      website: "",
      country: "",
      contact: "",
      industry: "",
      status: "queued",
      senderAccount: "test@example.com",
      senderAccountId: "google:test@example.com",
      sources: [],
      drafts: [
        {
          version: 1,
          approvedVersion: 1,
          approvedRecipient: "recipient@example.com",
          approvedSenderId: "google:test@example.com",
          approvedCompany: state.company,
          createdAt: new Date().toISOString(),
          subject: "Approved subject",
          body: "Approved body",
        },
      ],
    },
  ];
  const sent: GmailMail[] = [];
  const gmail = {
    status: () => ({ connected: true, email: "test@example.com" }),
    senderAccounts: () => ["test@example.com"],
    verify: async () => true,
    verifyAccount: async () => true,
    send: async (mail: GmailMail) => {
      sent.push(mail);
      if (failure) throw new GmailFailure("upstream unavailable", 503);
      return { id: "fake-id" };
    },
    sendFrom: async (_account: string, mail: GmailMail) => gmail.send(mail),
  } as unknown as GoogleGmailService;
  const store = {
    get: () => structuredClone(state),
    secret: () => {
      throw new Error("Google Gmail must not read SMTP credentials");
    },
    mutate: (fn: (s: typeof state) => void) => fn(state),
  } as unknown as Store;
  return { state, sent, gmail, store };
}
test("Google Gmail queue uses connected identity, not SMTP credentials, and requires approval", async () => {
  const f = queueFixture();
  f.state.customers[0].status = "approved";
  assert.equal(
    applyCommand(f.state, {
      type: "queue",
      ids: ["customer1"],
      senderAccountId: "google:test@example.com",
    }).customers[0].status,
    "queued",
  );
  f.state.customers[0].status = "queued";
  await new Mailer(f.store, async () => "DIRECT", f.gmail).tick();
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].from, "test@example.com");
  assert.equal(f.state.customers[0].status, "sent");
  const unapproved = queueFixture();
  unapproved.state.customers[0].drafts[0].approvedVersion = undefined;
  await new Mailer(
    unapproved.store,
    async () => "DIRECT",
    unapproved.gmail,
  ).tick();
  assert.equal(unapproved.sent.length, 0);
  assert.equal(unapproved.state.customers[0].status, "review");
});
test("an uncertain send is never automatically resubmitted and another mail can send", async () => {
  const f = queueFixture(true),
    mailer = new Mailer(f.store, async () => "DIRECT", f.gmail);
  f.state.customers.push({
    ...structuredClone(f.state.customers[0]),
    id: "customer2",
    email: "next@example.com",
  });
  f.state.customers[1].drafts[0].approvedRecipient = f.state.customers[1].email;
  const send = f.gmail.send;
  f.gmail.send = async (mail) => {
    if (mail.to === "next@example.com") {
      f.sent.push(mail);
      return { id: "next-id", threadId: undefined };
    }
    return send(mail);
  };
  await mailer.tick();
  assert.equal(f.state.customers[0].status, "uncertain");
  assert.match(f.state.customers[0].error!, /upstream unavailable/);
  assert.equal(f.state.queuePaused, false);
  await mailer.tick();
  await mailer.tick();
  assert.equal(f.state.customers[1].status, "sent");
  assert.deepEqual(
    f.sent.map((mail) => mail.to),
    ["recipient@example.com", "next@example.com"],
  );
});

test("recipient failures skip one mail, while authentication failures pause only their account", async () => {
  const f = queueFixture();
  const a = {
    id: "smtp:a",
    email: "a@example.com",
    transport: "smtp" as const,
    label: "A",
    active: true,
  };
  const b = {
    ...a,
    id: "smtp:b",
    email: "b@example.com",
    label: "B",
    active: false,
  };
  const template = f.state.customers[0];
  f.state.customers = [a, a, a, b].map((sender, index) => ({
    ...structuredClone(template),
    id: `c${index}`,
    email: `recipient${index}@example.com`,
    senderAccount: sender.email,
    senderAccountId: sender.id,
    drafts: [
      {
        ...template.drafts[0],
        approvedSenderId: sender.id,
        approvedRecipient: `recipient${index}@example.com`,
      },
    ],
  }));
  const mailer = new Mailer(f.store, async () => "DIRECT");
  mailer.senderAccounts = () => [a, b];
  Object.assign(mailer, {
    transportFor: async (sender: typeof a) => ({
      from: sender.email,
      transport: {
        close() {},
        async sendMail(mail: GmailMail) {
          f.sent.push(mail);
          if (mail.to === "recipient0@example.com")
            throw Object.assign(new Error("550 mailbox unavailable"), {
              code: "EENVELOPE",
              command: "RCPT TO",
              responseCode: 550,
            });
          if (mail.to === "recipient1@example.com" && f.sent.length === 2)
            throw Object.assign(new Error("535 bad credentials"), {
              code: "EAUTH",
              command: "AUTH LOGIN",
              responseCode: 535,
            });
          return { messageId: "accepted" };
        },
      },
    }),
  });
  await mailer.tick();
  assert.equal(f.state.customers[0].status, "failed");
  assert.match(f.state.customers[0].error!, /550 mailbox unavailable/);
  assert.deepEqual(Object.keys(f.state.pausedMailSenders ?? {}), []);
  await mailer.tick();
  assert.equal(f.state.queuePaused, false);
  assert.match(
    f.state.pausedMailSenders?.[a.id]?.reason ?? "",
    /535 bad credentials/,
  );
  assert.equal(mailer.status().readyQueued, 1);
  await mailer.tick();
  assert.deepEqual(
    f.state.customers.map((row) => row.status),
    ["failed", "queued", "queued", "sent"],
  );
  assert.equal(mailer.status().readyQueued, 0);
  Object.assign(
    f.state,
    applyCommand(f.state, { type: "resume-mail-sender", id: a.id }),
  );
  await mailer.tick();
  await mailer.tick();
  assert.deepEqual(
    f.sent.map((mail) => mail.to),
    [
      "recipient0@example.com",
      "recipient1@example.com",
      "recipient3@example.com",
      "recipient1@example.com",
      "recipient2@example.com",
    ],
  );
});

test("SMTP socket errors can pause a sender without making an ambiguous delivery retryable", () => {
  const dropped = Object.assign(new Error("Connection closed unexpectedly"), {
    code: "ECONNECTION",
    command: "CONN",
  });
  assert.equal(classifySendFailure(dropped, true, true).uncertain, true);
  assert.equal(classifySendFailure(dropped, true, true).account, true);
  const timeout = Object.assign(new Error("Connection timeout"), {
    code: "ETIMEDOUT",
    timeoutType: "CONNECT_TIMEOUT",
  });
  assert.equal(classifySendFailure(timeout, true, true).uncertain, false);
  assert.equal(classifySendFailure(timeout, true, true).account, true);
  assert.equal(classifySendFailure(timeout, true, true).temporary, true);
  assert.equal(
    classifySendFailure(new GmailFailure("request timeout", 408), true, false)
      .uncertain,
    true,
  );
});

test("a scheduled queue starts at its configured time and honors a persisted manual pause", async (t) => {
  const morning = new Date(2026, 10, 24, 8);
  t.mock.timers.enable({ apis: ["Date"], now: morning });
  const f = queueFixture();
  f.state.settings.sendScheduleEnabled = true;
  f.state.settings.sendScheduleTime = "09:00";
  f.state.queuePaused = true;
  const mailer = new Mailer(f.store, async () => "DIRECT", f.gmail);
  await mailer.tick();
  assert.equal(f.sent.length, 0);
  assert.equal(mailer.status().nextAt, new Date(2026, 10, 24, 9).getTime());
  Object.assign(
    f.state,
    applyCommand(f.state, { type: "pause", paused: true }),
  );
  t.mock.timers.setTime(new Date(2026, 10, 24, 9).getTime());
  await new Mailer(f.store, async () => "DIRECT", f.gmail).tick();
  assert.equal(f.sent.length, 0);
  Object.assign(
    f.state,
    applyCommand(f.state, { type: "pause", paused: false }),
  );
  f.state.queuePaused = true; // An internal safety flag must not override the enabled schedule.
  await mailer.tick();
  assert.equal(f.sent.length, 1);
});

test("a confirmed temporary rejection is retried after fresh mail, with persisted backoff", async (t) => {
  const start = new Date(2026, 10, 24, 10).getTime();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const f = queueFixture();
  f.state.customers.push({
    ...structuredClone(f.state.customers[0]),
    id: "fresh",
    email: "fresh@example.com",
  });
  f.state.customers[1].drafts[0].approvedRecipient = f.state.customers[1].email;
  let attempts = 0;
  f.gmail.send = async (mail) => {
    f.sent.push(mail);
    if (mail.to === "recipient@example.com" && ++attempts < 3)
      throw new GmailFailure("temporarily rate limited", 429);
    return { id: "accepted", threadId: undefined };
  };
  const openQueue = () => new Mailer(f.store, async () => "DIRECT", f.gmail);
  await openQueue().tick();
  assert.equal(f.state.customers[0].sendRetry?.nextAt, start + 30_000);
  await openQueue().tick();
  assert.equal(
    f.sent.length,
    1,
    "account cooldown prevents another submission immediately",
  );
  t.mock.timers.setTime(start + 30_000);
  await openQueue().tick();
  assert.equal(f.sent[1].to, "fresh@example.com");
  await openQueue().tick();
  assert.equal(f.state.customers[0].sendRetry?.nextAt, start + 90_000);
  t.mock.timers.setTime(start + 89_999);
  await openQueue().tick();
  assert.equal(attempts, 2);
  t.mock.timers.setTime(start + 90_000);
  await openQueue().tick();
  assert.equal(attempts, 3);
  assert.equal(f.state.customers[0].status, "sent");
  assert.equal(f.state.customers[0].sendRetry, undefined);
});
test("queue rechecks approval after asynchronous route resolution", async () => {
  const f = queueFixture();
  let finish!: (r: string) => void;
  const route = new Promise<string>((r) => {
    finish = r;
  });
  const pending = new Mailer(f.store, () => route, f.gmail).tick();
  f.state.customers[0].drafts[0].version = 2;
  finish("DIRECT");
  await pending;
  assert.equal(f.sent.length, 0);
});
test("retired mail actions and transports are rejected by IPC schemas", () => {
  for (const type of ["connect", "connect-codex", "import-client", "send"])
    assert.equal(gmailActionSchema.safeParse({ type }).success, false);
  assert.equal(
    gmailActionSchema.safeParse({ type: "connect-google-account" }).success,
    true,
  );
  for (const transport of ["gmail", "codex-gmail"])
    assert.equal(
      settingsSchema.safeParse({
        ...emptyState().settings,
        mailTransport: transport,
      }).success,
      false,
    );
  assert.equal(gmailMessageIdSchema.safeParse("../tokens").success, false);
});
test("legacy mail transport selections migrate paused without rewriting drafts or model settings", () => {
  for (const legacy of ["gmail", "codex-gmail"]) {
    const f = queueFixture();
    (f.state.settings as any).mailTransport = legacy;
    (f.state.settings as any).inboxProvider = "codex-gmail";
    const before = structuredClone(f.state);
    retireGoogleApi(f.state);
    assert.equal(f.state.settings.mailTransport, "google-api");
    assert.equal(f.state.settings.inboxProvider, "google-api");
    assert.equal(f.state.queuePaused, true);
    assert.deepEqual(f.state.customers, before.customers);
    assert.equal(f.state.settings.provider, before.settings.provider);
    assert.equal(f.state.settings.model, before.settings.model);
  }
  assert.deepEqual(retiredGoogleSecrets, [
    "gmail:client",
    "gmail:tokens",
    "gmail:account",
    "codex-gmail:account",
  ]);
});
test("retiring legacy transports leaves existing Google API and SMTP selections intact", () => {
  for (const transport of ["smtp", "google-api"] as const) {
    const s = emptyState();
    s.settings.mailTransport = transport;
    const before = structuredClone(s);
    retireGoogleApi(s);
    assert.deepEqual(s, before);
  }
});

test("global stop overrides a schedule without erasing the separate outreach pause", async () => {
  const f = queueFixture();
  f.state.settings.sendScheduleEnabled = true;
  f.state.settings.sendScheduleTime = "00:00";
  const mailer = new Mailer(f.store, async () => "DIRECT", f.gmail);
  const pause = (paused: boolean) =>
    Object.assign(
      f.state,
      applyCommand(f.state, { type: "pause-automatic", paused }),
    );
  pause(true);
  assert.equal(mailer.canSendAutomaticDraft(), false);
  assert.equal(mailer.status().paused, true);
  assert.equal(mailer.status().nextAt, 0);
  await mailer.tick();
  assert.equal(f.sent.length, 0);
  f.state.manualQueuePaused = true;
  pause(false);
  await mailer.tick();
  assert.equal(mailer.canSendAutomaticDraft(), true);
  assert.equal(f.sent.length, 0);
  f.state.manualQueuePaused = false;
  await mailer.tick();
  assert.equal(f.sent.length, 1);
});

test("incomplete approvals cannot silently use the active mailbox", async () => {
  for (const field of [
    "approvedSenderId",
    "approvedCompany",
    "approvedRecipient",
  ] as const) {
    const f = queueFixture();
    delete f.state.customers[0].drafts[0][field];
    await new Mailer(f.store, async () => "DIRECT", f.gmail).tick();
    assert.equal(f.sent.length, 0);
    assert.equal(f.state.customers[0].status, "review");
  }
});

test("queue rechecks the exact company snapshot while preparing the transport", async () => {
  const f = queueFixture();
  const sending = new Mailer(f.store, async () => "DIRECT", f.gmail).tick();
  f.state.customers[0].drafts[0].approvedCompany = {
    ...f.state.company,
    signature: "Unexpected new signature",
  };
  await sending;
  assert.equal(f.sent.length, 0);
  assert.equal(f.state.customers[0].status, "queued");
});
