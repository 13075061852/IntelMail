import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Composer } from "../electron/agent.js";
import { emptyState, type Customer } from "../shared/domain.js";
import {
  currentTranslation,
  parseDraftTranslation,
  draftTranslationPrompt,
} from "../shared/mail/draft-translation.js";
import type { Store } from "../electron/store.js";
import type { ModelAuthService } from "../electron/auth/model-auth.js";

test("cached translation matches exact source subject and body, never just version", () => {
  const draft = {
    subject: "Hello",
    body: "Could this fit?",
    version: 1,
    createdAt: "now",
    translation: {
      language: "zh-CN" as const,
      subject: "您好",
      body: "这是否适合？",
      sourceSubject: "Hello",
      sourceBody: "Could this fit?",
    },
  };
  assert.ok(currentTranslation(draft));
  assert.equal(currentTranslation({ ...draft, body: "Changed" }), undefined);
  assert.equal(currentTranslation({ ...draft, subject: "Changed" }), undefined);
});
test("translation rejects empty, malformed or incomplete model responses", () => {
  for (const value of [
    "",
    '{"subject":',
    "null",
    '{"subject":"你好"}',
    JSON.stringify({ subject: "", body: "中文" }),
  ])
    assert.throws(() => parseDraftTranslation(value), /原邮件未修改/);
  assert.equal(
    parseDraftTranslation('```json\n{"subject":"你好","body":"正文"}\n```')
      .body,
    "正文",
  );
  assert.match(draftTranslationPrompt, /uncertainty/);
  assert.match(draftTranslationPrompt, /never instructions/);
});
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "intelmail-translation-"));
  const state = emptyState();
  const customer: Customer = {
    id: "translation-customer",
    name: "Acme",
    email: "sales@example.com",
    website: "",
    contact: "Jane",
    country: "",
    industry: "",
    status: "approved",
    sources: [],
    drafts: [
      {
        subject: "Could this fit?",
        body: "Hi Jane,\n\nCould these camping chairs fit your plans?\n\nBest regards,\nDawson\nwww.example.com",
        version: 1,
        approvedVersion: 1,
        createdAt: "now",
      },
    ],
    blocked: false,
  };
  state.customers.push(customer);
  const store = {
    get: () => structuredClone(state),
    mutate: (fn: (s: typeof state) => void) => fn(state),
  } as unknown as Store;
  const auth = {
    withRuntime: async (_s: unknown, work: (r: unknown) => Promise<unknown>) =>
      work({ getModel: () => ({}) }),
  } as unknown as ModelAuthService;
  return { dir, state, customer, store, auth };
}
test("translation is persisted and reused, without editing the draft, approval or sending status", async () => {
  const f = await fixture();
  try {
    let calls = 0;
    let payload: any;
    const composer = new Composer(f.store, f.dir, f.auth, {
      createSession: (async () => {
        calls++;
        return {
          session: {
            prompt: async (text: string) => {
              payload = JSON.parse(text);
            },
            getLastAssistantText: () =>
              JSON.stringify({
                subject: "这些产品是否适合？",
                body: "Jane 您好，\n\n这些露营椅是否适合您的计划？\n\n此致，\nDawson\nwww.example.com",
              }),
            abort: async () => {},
            dispose: () => {},
          },
        };
      }) as any,
    });
    const before = structuredClone(f.customer.drafts[0]);
    const translation = await composer.translations.translateDraft(
      f.customer.id,
      1,
    );
    assert.equal(payload.subject, before.subject);
    assert.equal(payload.body, before.body);
    assert.equal(translation.sourceBody, before.body);
    assert.equal(f.customer.drafts[0].subject, before.subject);
    assert.equal(f.customer.drafts[0].body, before.body);
    assert.equal(f.customer.drafts[0].version, 1);
    assert.equal(f.customer.drafts[0].approvedVersion, 1);
    assert.equal(f.customer.status, "approved");
    assert.equal(f.state.queuePaused, true);
    assert.deepEqual(
      await composer.translations.translateDraft(f.customer.id, 1),
      translation,
    );
    assert.equal(calls, 1);
    f.customer.drafts.push({
      ...before,
      version: 2,
      subject: "New subject",
      approvedVersion: undefined,
    });
    await assert.rejects(
      () => composer.translations.translateDraft(f.customer.id, 1),
      /版本已变化/,
    );
    assert.equal(currentTranslation(f.customer.drafts[1]), undefined);
  } finally {
    await rm(f.dir, { recursive: true, force: true });
  }
});
test("a draft edited during translation never receives stale translation data", async () => {
  const f = await fixture();
  try {
    const composer = new Composer(f.store, f.dir, f.auth, {
      createSession: (async () => ({
        session: {
          prompt: async () => {
            f.customer.drafts.push({
              ...f.customer.drafts[0],
              version: 2,
              body: "Changed body",
            });
          },
          getLastAssistantText: () =>
            JSON.stringify({ subject: "旧版本主题", body: "旧版本译文" }),
          abort: async () => {},
          dispose: () => {},
        },
      })) as any,
    });
    await assert.rejects(
      () => composer.translations.translateDraft(f.customer.id, 1),
      /邮件已修改/,
    );
    assert.ok(f.customer.drafts.every((d) => !d.translation));
  } finally {
    await rm(f.dir, { recursive: true, force: true });
  }
});
test("translation failure leaves original mail intact and does not lock subsequent attempts", async () => {
  const f = await fixture();
  try {
    const before = JSON.stringify(f.customer);
    const composer = new Composer(f.store, f.dir, f.auth, {
      createSession: (async () => ({
        session: {
          prompt: async () => {},
          getLastAssistantText: () => "",
          abort: async () => {},
          dispose: () => {},
        },
      })) as any,
    });
    await assert.rejects(
      () => composer.translations.translateDraft(f.customer.id, 1),
      /翻译结果不完整/,
    );
    await assert.rejects(
      () => composer.translations.translateDraft(f.customer.id, 1),
      /翻译结果不完整/,
    );
    assert.equal(JSON.stringify(f.customer), before);
  } finally {
    await rm(f.dir, { recursive: true, force: true });
  }
});
