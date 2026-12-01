import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppLogger, redactLogText } from "../electron/logger.js";
import { Composer } from "../electron/agent.js";
import { QQMailService } from "../electron/qq-mail.js";
import { emptyState, type Customer } from "../shared/domain.js";
import { leadRequestSchema } from "../shared/lead-jobs.js";
import { DEFAULT_PERSONAL_CARD_IMAGE } from "../shared/personal-card-default.js";
import type { Store } from "../electron/store.js";
import type { ModelAuthService } from "../electron/model-auth.js";

test("AppLogger writes redacted JSONL logs and prunes files older than 14 days", async () => {
  const dir = await mkdtemp(join(tmpdir(), "intelmail-logger-"));
  try {
    const logger = new AppLogger(dir);
    logger.info("auth", "Bearer secret-token-1234567890", {
      key: "sk-1234567890abcdef",
      pem: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
    });
    await logger.flush();
    const logsDir = join(dir, "logs");
    const files = await readdir(logsDir);
    assert.equal(files.length, 1);
    const content = await readFile(join(logsDir, files[0]), "utf8");
    const parsed = JSON.parse(content.trim());
    assert.equal(parsed.scope, "auth");
    assert.ok(!content.includes("secret-token-1234567890"));
    assert.ok(!content.includes("sk-1234567890abcdef"));
    assert.ok(!content.includes("BEGIN PRIVATE KEY"));
    assert.equal(
      redactLogText("client GOCSPX-abcdef1234567890"),
      "client [REDACTED_TOKEN]",
    );

    // Stale log file should be pruned on a subsequent day check.
    await writeFile(join(logsDir, "app-2020-01-01.log"), "old\n", "utf8");
    const logger2 = new AppLogger(dir);
    logger2.warn("app", "fresh entry");
    await logger2.flush();
    const remaining = await readdir(logsDir);
    assert.ok(!remaining.includes("app-2020-01-01.log"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("leadRequestSchema validates bounds and rejects unknown fields", () => {
  assert.deepEqual(
    leadRequestSchema.parse({ need: "  camping tent buyers  ", limit: 10 }),
    { need: "camping tent buyers", limit: 10 },
  );
  assert.throws(() => leadRequestSchema.parse({ need: "   " }));
  assert.throws(() => leadRequestSchema.parse({ need: "tents", limit: 100 }));
  assert.throws(() =>
    leadRequestSchema.parse({ need: "tents", extra: "bad" }),
  );
});

test("foreground AI translation runs concurrently while batch generation is active", async () => {
  const dir = await mkdtemp(join(tmpdir(), "intelmail-ai-concurrent-"));
  try {
    const state = emptyState();
    state.customers.push({
      id: "c1",
      name: "Acme Outdoor",
      email: "buyer@acme.example",
      website: "",
      contact: "Alice",
      country: "US",
      industry: "Outdoor",
      status: "new",
      blocked: false,
      sources: [],
      drafts: [],
    } as Customer);
    const store = {
      snapshot: () => state,
      get: () => structuredClone(state),
      mutate: (fn: (s: typeof state) => void) => fn(state),
    } as unknown as Store;
    const auth = {
      withRuntime: async (
        _settings: unknown,
        work: (runtime: unknown) => Promise<unknown>,
      ) => work({ getModel: () => ({ id: "mock-model" }) }),
    } as unknown as ModelAuthService;

    let releaseGeneration!: () => void;
    const generationStarted = new Promise<void>((resolve) => {
      const gate = new Promise<void>((done) => {
        releaseGeneration = done;
      });
      (globalThis as Record<string, unknown>).__testGate = { resolve, gate };
    });
    const { resolve: markStarted, gate } = (globalThis as Record<string, unknown>)
      .__testGate as { resolve: () => void; gate: Promise<void> };
    delete (globalThis as Record<string, unknown>).__testGate;

    const composer = new Composer(store, dir, auth, {
      collectResearch: async () => ({
        sources: [],
        attempts: [],
        limitations: ["No web evidence"],
      }),
      createSession: (async () => {
        let lastText = "";
        return {
          session: {
            prompt: async (raw: string) => {
              const payload = JSON.parse(raw);
              if (payload.customer) {
                markStarted();
                await gate;
                lastText = JSON.stringify({
                  research: "Verified profile",
                  subject: "Hello Acme",
                  body: "Hi Alice,\n\nWould you like our catalog?",
                });
              } else {
                lastText = JSON.stringify({
                  subject: "你好",
                  body: "这是翻译正文",
                });
              }
            },
            getLastAssistantText: () => lastText,
            abort: async () => {},
            dispose: () => {},
          },
        };
      }) as any,
    });

    const batch = composer.generate(["c1"]);
    await generationStarted;
    assert.equal(composer.isRunning(), true);

    const translated = await composer.translateReply(
      "Hello",
      "Thanks for reaching out.",
      "zh",
    );
    assert.equal(translated.subject, "你好");
    assert.equal(translated.body, "这是翻译正文");
    assert.equal(composer.isRunning(), true);

    releaseGeneration();
    await batch;
    assert.equal(composer.isRunning(), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("default personal card stays a compact retina PNG", () => {
  assert.ok(DEFAULT_PERSONAL_CARD_IMAGE.startsWith("data:image/png;base64,"));
  const raw = Buffer.from(DEFAULT_PERSONAL_CARD_IMAGE.split(",")[1], "base64");
  assert.ok(raw.length < 300_000, `expected < 300KB PNG, got ${raw.length}`);
});

test("QQMailService activateSaved switches immediately and reuses a warm command socket", async () => {
  const state = emptyState();
  Object.assign(state.settings, {
    smtpHost: "smtp.zoho.com",
    smtpUser: "tom@example.com",
    smtpPasswordSet: true,
    inboxProvider: "zoho-imap",
  });
  const secrets = new Map<string, string>([["smtp", "app-password"]]);
  const store = {
    get: () => state,
    settings: () => state.settings,
    mutate: (fn: (s: typeof state) => void) => fn(state),
    secret: (id: string) => secrets.get(id),
    setSecret: (id: string, value: string) => secrets.set(id, value),
    deleteSecret: (id: string) => secrets.delete(id),
  };

  let created = 0;
  let searchCalls = 0;
  const makeClient = () => {
    created++;
    return {
      usable: true,
      connect: async () => {},
      getMailboxLock: async () => ({ release() {} }),
      mailbox: { path: "INBOX" },
      mailboxOpen: async () => {},
      search: async () => {
        searchCalls++;
        return [101];
      },
      fetchAll: async () => [
        {
          uid: 101,
          envelope: { subject: "Warm switch", from: [{ address: "a@b.com" }], date: new Date() },
          flags: new Set<string>(),
          internalDate: new Date(),
        },
      ],
      logout: async () => {},
      close() {},
      on() {},
      idle: async () => {},
    } as any;
  };

  const background = new QQMailService(store as any, () => {}, undefined, makeClient);
  await background.checkSavedInbox(false);
  const warm = background.takeCommandClient();
  assert.ok(warm, "idle background monitor should hand off its warm socket");
  assert.equal(background.takeCommandClient(), undefined);

  const createdBeforeSwitch = created;
  let changedCalls = 0;
  const active = new QQMailService(
    store as any,
    () => {
      changedCalls++;
    },
    undefined,
    makeClient,
  );
  active.activateSaved(warm);
  assert.equal(active.status().connected, true);
  assert.equal(changedCalls, 1);

  const messages = await active.inbox(20);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].subject, "Warm switch");
  assert.equal(searchCalls, 2);
  // Only the background IDLE client (at most +1) should be created; inbox() reused the warm socket.
  assert.ok(created <= createdBeforeSwitch + 1, `expected warm socket reuse, created ${created - createdBeforeSwitch} clients`);

  active.close();
  background.close();
});
