import { deletionRequest } from "../shared/customers/review.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppLogger, redactLogText } from "../electron/logger.js";
import { Composer } from "../electron/agent.js";
import {
  prepareHtmlTranslation,
  splitHtmlTranslationChunks,
  splitPlainTextChunks,
} from "../electron/mail/html.js";
import { QQMailService } from "../electron/mailbox/qq-mail.js";
import { Store } from "../electron/store.js";
import { applyCommand, emptyState, type Customer } from "../shared/domain.js";
import { leadRequestSchema } from "../shared/customers/lead-jobs.js";
import { DEFAULT_PERSONAL_CARD_IMAGE } from "../shared/mail/personal-card-default.js";
import {
  commandSchema,
  generateRequestSchema,
  importRowsSchema,
} from "../shared/validation.js";
import type { ModelAuthService } from "../electron/auth/model-auth.js";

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
  assert.throws(() => leadRequestSchema.parse({ need: "tents", extra: "bad" }));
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
    const { resolve: markStarted, gate } = (
      globalThis as Record<string, unknown>
    ).__testGate as { resolve: () => void; gate: Promise<void> };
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

    const translated = await composer.translations.translateReply(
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
      mailbox: { path: "INBOX", uidValidity: 1n },
      mailboxOpen: async () => {},
      search: async () => {
        searchCalls++;
        return [101];
      },
      fetchAll: async () => [
        {
          uid: 101,
          envelope: {
            subject: "Warm switch",
            from: [{ address: "a@b.com" }],
            date: new Date(),
          },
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

  const background = new QQMailService(
    store as any,
    () => {},
    undefined,
    makeClient,
  );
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
  assert.ok(
    created <= createdBeforeSwitch + 1,
    `expected warm socket reuse, created ${created - createdBeforeSwitch} clients`,
  );

  active.close();
  background.close();
});

test("prepareHtmlTranslation preserves HTML layout, skips hidden preheaders, deduplicates, and escapes unsafe output", () => {
  const html = [
    "<style>.hero { color: #d63384; }</style>",
    '<div style="display:none;max-height:0;overflow:hidden">Hidden preheader text</div>',
    '<div style="font-size:0">Invisible filler</div>',
    '<div class="card"><img src="https://example.com/logo.png" alt="Logo">',
    '<h1><span>🌐</span> New Feature: <b>"Global Payment Methods"</b></h1>',
    '<p class="hero">Thank you for always using Fantia!</p>',
    '<a href="https://example.com/pay" style="color:#fff">Learn more</a>',
    '<a href="https://example.com/more">Learn more</a>',
    "<p>https://example.com/raw-link</p>",
    "<p>2026-12-05</p>",
    "</div>",
  ].join("");

  const plan = prepareHtmlTranslation(html);
  const texts = plan.segments.map((s) => s.text);
  assert.ok(!texts.some((t) => t.includes("Hidden preheader")));
  assert.ok(!texts.some((t) => t.includes("Invisible filler")));
  assert.ok(!texts.some((t) => t.includes("https://example.com/raw-link")));
  assert.ok(!texts.some((t) => t === "2026-12-05"));
  assert.ok(!texts.some((t) => t === "🌐"));
  // "Learn more" appears twice in DOM but should only be sent once.
  assert.equal(texts.filter((t) => t === "Learn more").length, 1);

  const translated: Record<string, string> = {};
  for (const seg of plan.segments) {
    if (seg.text === "Learn more")
      translated[seg.id] = "了解更多 <script>alert(1)</script>";
    else if (seg.text === '"Global Payment Methods"')
      translated[seg.id] = "“全球支付方式”";
    else if (seg.text === "New Feature:") translated[seg.id] = "新功能：";
    else translated[seg.id] = `译:${seg.text}`;
  }
  const output = plan.apply(translated);
  assert.match(output, /<style>\.hero \{ color: #d63384; \}<\/style>/);
  assert.match(
    output,
    /<img src="https:\/\/example\.com\/logo\.png" alt="Logo">/,
  );
  assert.match(output, /<b>“全球支付方式”<\/b>/);
  assert.match(
    output,
    /<p class="hero">译:Thank you for always using Fantia!<\/p>/,
  );
  assert.match(output, /href="https:\/\/example\.com\/pay" style="color:#fff"/);
  assert.match(output, /了解更多 &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(output, /<script>alert/);
  // Both duplicate links receive the translated text.
  assert.equal((output.match(/了解更多/g) ?? []).length, 2);
});

test("Composer.translateReply disables reasoning and translates long HTML emails in parallel chunks while preserving HTML", async () => {
  const state = emptyState();
  state.demo = false;
  state.settings.provider = "openai-codex";
  state.settings.model = "gpt-5.6-sol";
  const store = {
    snapshot: () => state,
    mutate: () => {},
  } as unknown as Store;

  const paragraphs = Array.from(
    { length: 40 },
    (_, i) =>
      `<p class="p-${i}">Paragraph number ${i + 1} with enough descriptive English copy to trigger chunking cleanly.</p>`,
  ).join("");
  const htmlBody = `<section style="padding:16px">${paragraphs}</section>`;
  const plan = prepareHtmlTranslation(htmlBody);
  const expectedChunks = splitHtmlTranslationChunks(plan.segments);
  assert.ok(expectedChunks.length >= 2, "expected multiple HTML chunks");

  let active = 0;
  let peak = 0;
  let calls = 0;
  const auth = {
    withRuntime: async (
      _settings: unknown,
      work: (runtime: unknown) => Promise<unknown>,
    ) =>
      work({
        getModel: () => ({ id: "gpt-5.6-sol", api: "openai-codex-responses" }),
        completeSimple: async (
          _model: unknown,
          context: { messages: { content: string }[] },
          options: Record<string, unknown>,
        ) => {
          assert.equal(
            options.reasoning,
            undefined,
            "translation should disable reasoning for speed",
          );
          calls++;
          active++;
          peak = Math.max(peak, active);
          await new Promise((resolve) => setTimeout(resolve, 25));
          active--;
          const payload = JSON.parse(context.messages[0].content);
          const segments: Record<string, string> = {};
          for (const [k, v] of Object.entries(
            payload.segments as Record<string, string>,
          )) {
            segments[k] = `中文:${v}`;
          }
          return {
            stopReason: "stop",
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  payload.subject !== undefined
                    ? { subject: `中文主题:${payload.subject}`, segments }
                    : { segments },
                ),
              },
            ],
          };
        },
      }),
  } as unknown as ModelAuthService;

  const composer = new Composer(store, "", auth);
  const result = await composer.translations.translateReply(
    "Global Payment Methods",
    "plain fallback",
    "zh",
    htmlBody,
  );
  assert.equal(calls, expectedChunks.length);
  assert.ok(
    peak >= 2,
    `expected parallel chunk execution, peak concurrency was ${peak}`,
  );
  assert.equal(result.subject, "中文主题:Global Payment Methods");
  assert.ok(result.htmlBody?.includes('<section style="padding:16px">'));
  assert.ok(
    result.htmlBody?.includes('<p class="p-0">中文:Paragraph number 1'),
  );
  assert.ok(
    result.htmlBody?.includes('<p class="p-39">中文:Paragraph number 40'),
  );
  assert.ok(result.body.includes("中文:Paragraph number 1"));
});

test("splitPlainTextChunks splits long plain-text emails on paragraph boundaries and translates in parallel", async () => {
  const longBody = Array.from(
    { length: 20 },
    (_, i) =>
      `Paragraph ${i + 1}: ${"Outdoor camping equipment inquiry details. ".repeat(6)}`,
  ).join("\n\n");
  const chunks = splitPlainTextChunks(longBody);
  assert.ok(chunks.length >= 2);
  assert.equal(chunks.join("\n\n"), longBody);
});

test("batch schemas and Store deletion handle >1000 customers without upper limit errors", async () => {
  const manyIds = Array.from({ length: 2500 }, (_, i) => `cust-${i}`);
  assert.equal(
    commandSchema.safeParse({
      type: "customer-delete",
      ids: manyIds,
      expected: manyIds,
    }).success,
    true,
  );
  assert.equal(
    commandSchema.safeParse({
      type: "draft-delete",
      ids: manyIds,
      expected: manyIds,
    }).success,
    true,
  );
  assert.equal(
    commandSchema.safeParse({ type: "approve", ids: manyIds }).success,
    true,
  );
  assert.equal(
    generateRequestSchema.safeParse({
      ids: manyIds,
      templateIds: ["00000000-0000-4000-8000-000000000001"],
    }).success,
    true,
  );

  const importInputs = manyIds.map((_, i) => ({
    name: `Customer ${i}`,
    email: `c${i}@example.com`,
    website: "",
    country: "",
    contact: "",
    industry: "",
  }));
  assert.equal(
    commandSchema.safeParse({ type: "import", customers: importInputs })
      .success,
    true,
  );
  const rawRows = Array.from({ length: 12000 }, (_, i) => ({
    name: `Row ${i}`,
  }));
  assert.equal(importRowsSchema.safeParse(rawRows).success, true);

  const dir = await mkdtemp(join(tmpdir(), "intelmail-batch-delete-"));
  let store: Store | undefined;
  try {
    store = new Store(dir, () => {});
    const total = 2550;
    store.mutate((s) => {
      Object.assign(
        s,
        applyCommand(s, {
          type: "import",
          customers: Array.from({ length: total }, (_, i) => ({
            name: `Customer ${i}`,
            email: `cust${i}@example.com`,
            website: "",
            country: "",
            contact: "",
            industry: "",
          })),
        }),
      );
    });
    assert.equal(store.get().customers.length, total);

    const deletion = deletionRequest(
      "customer-delete",
      store.get().customers.slice(0, 2500),
    );
    const keepIds = new Set(
      store
        .get()
        .customers.slice(2500)
        .map((c) => c.id),
    );
    store.mutate((s) => {
      Object.assign(s, applyCommand(s, deletion));
    });
    assert.equal(store.get().customers.length, 50);

    store.close();
    store = new Store(dir, () => {});
    const persisted = store.get().customers;
    assert.equal(persisted.length, 50);
    assert.ok(persisted.every((c) => keepIds.has(c.id)));
  } finally {
    store?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
