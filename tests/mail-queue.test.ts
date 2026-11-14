import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyState, applyCommand } from "../shared/domain";
import {
  gmailActionSchema,
  gmailMessageIdSchema,
  settingsSchema,
} from "../shared/validation";
import { GmailFailure, type GmailMail } from "../electron/mail-types";
import {
  retireGoogleApi,
  retiredGoogleSecrets,
} from "../electron/mail-migration";
import type { CodexGmailService } from "../electron/codex-gmail";
import type { Store } from "../electron/store";
import { Mailer } from "../electron/mailer";

function queueFixture(failure = false) {
  const state = emptyState();
  state.demo = false;
  state.queuePaused = false;
  state.settings.mailTransport = "codex-gmail";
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
      sources: [],
      drafts: [
        {
          version: 1,
          approvedVersion: 1,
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
    verify: async () => true,
    send: async (mail: GmailMail) => {
      sent.push(mail);
      if (failure) throw new GmailFailure("upstream unavailable", 503);
      return { id: "fake-id" };
    },
  } as unknown as CodexGmailService;
  const store = {
    get: () => structuredClone(state),
    secret: () => {
      throw new Error("Codex must not read SMTP credentials");
    },
    mutate: (fn: (s: typeof state) => void) => fn(state),
  } as unknown as Store;
  return { state, sent, gmail, store };
}
test("Codex queue uses connected identity, not SMTP credentials, and requires approval", async () => {
  const f = queueFixture();
  f.state.customers[0].status = "approved";
  assert.equal(
    applyCommand(f.state, { type: "queue", ids: ["customer1"] }).customers[0]
      .status,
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
test("Codex uncertain send pauses the queue and is never automatically resubmitted", async () => {
  const f = queueFixture(true),
    mailer = new Mailer(f.store, async () => "DIRECT", f.gmail);
  await mailer.tick();
  assert.equal(f.state.customers[0].status, "uncertain");
  assert.equal(f.state.queuePaused, true);
  await mailer.tick();
  assert.equal(f.sent.length, 1);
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
test("retired Google API actions and transport are rejected by IPC schemas", () => {
  for (const type of ["connect", "import-client", "send"])
    assert.equal(gmailActionSchema.safeParse({ type }).success, false);
  assert.equal(
    gmailActionSchema.safeParse({ type: "connect-codex" }).success,
    true,
  );
  assert.equal(
    settingsSchema.safeParse({
      ...emptyState().settings,
      mailTransport: "gmail",
    }).success,
    false,
  );
  assert.equal(gmailMessageIdSchema.safeParse("../tokens").success, false);
});
test("legacy Google API selection migrates paused without rewriting drafts or model settings", () => {
  const f = queueFixture();
  (f.state.settings as any).mailTransport = "gmail";
  const before = structuredClone(f.state);
  retireGoogleApi(f.state);
  assert.equal(f.state.settings.mailTransport, "codex-gmail");
  assert.equal(f.state.queuePaused, true);
  assert.deepEqual(f.state.customers, before.customers);
  assert.equal(f.state.settings.provider, before.settings.provider);
  assert.equal(f.state.settings.model, before.settings.model);
  assert.deepEqual(retiredGoogleSecrets, [
    "gmail:client",
    "gmail:tokens",
    "gmail:account",
  ]);
});
test("retiring Google API leaves existing Codex and SMTP selections intact", () => {
  for (const transport of ["smtp", "codex-gmail"] as const) {
    const s = emptyState();
    s.settings.mailTransport = transport;
    const before = structuredClone(s);
    retireGoogleApi(s);
    assert.deepEqual(s, before);
  }
});
