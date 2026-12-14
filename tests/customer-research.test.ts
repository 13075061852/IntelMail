import { customerRevision } from "../shared/customers/review.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { applyCommand, emptyState, type Customer } from "../shared/domain.js";
import { research } from "../electron/customers/research.js";
import {
  customerResearchCandidates,
  collectCustomerResearch,
  customerResearchPayload,
  customerOutreachSystemPrompt,
} from "../electron/customers/research-plan.js";
import { Composer, withSignature } from "../electron/agent.js";
import type { Store } from "../electron/store.js";
import type { ModelAuthService } from "../electron/auth/model-auth.js";

function customer(changes: Partial<Customer> = {}): Customer {
  return {
    id: "test",
    name: "Beach Trading",
    email: "",
    website: "",
    contact: "Stanley",
    industry: "",
    country: "",
    status: "new",
    sources: [],
    drafts: [],
    blocked: false,
    ...changes,
  };
}
test("missing website is not a research error and no URL is invented from a company name", async () => {
  assert.deepEqual(await research(""), []);
  const calls: string[] = [];
  const evidence = await collectCustomerResearch(customer(), async (url) => {
    calls.push(url);
    return [];
  });
  assert.equal(calls.length, 0);
  assert.equal(evidence.sources.length, 0);
  assert.ok(evidence.limitations.some((s) => s.includes("仅基于用户提供")));
});
test("customer research adds public search evidence when a search route is available", async () => {
  const evidence = await collectCustomerResearch(
    customer({ email: "stanley@gmail.com" }),
    async (url) => [
      {
        title: "Beach Trading company profile",
        url,
        excerpt:
          "Wholesale outdoor equipment distributor serving coastal retailers.",
        fetchedAt: new Date().toISOString(),
      },
    ],
    undefined,
    undefined,
    async (query, limit) => {
      assert.match(query, /Beach Trading/);
      assert.doesNotMatch(query, /gmail\.com|stanley@/i);
      assert.equal(limit, 6);
      return [
        {
          title: "Beach Trading company profile",
          url: "https://directory.example/beach-trading",
          snippet:
            "Wholesale outdoor equipment distributor serving coastal retailers.",
        },
      ];
    },
  );
  assert.equal(evidence.sources.length, 1);
  assert.match(evidence.sources[0].excerpt, /coastal retailers/);
  assert.equal(evidence.searchClues?.length, 1);
  assert.match(evidence.attempts.at(-1)?.outcome ?? "", /搜索返回/);
});
test("corporate domain is a candidate, never an automatically verified company website", async () => {
  const c = customer({ email: "jane@wildebeest.co" });
  const candidates = customerResearchCandidates(c);
  assert.equal(candidates[0].url, "https://wildebeest.co/");
  assert.match(candidates[0].basis, /不代表已确认/);
  const evidence = await collectCustomerResearch(c, async () => [
    {
      url: "https://wildebeest.co/",
      title: "Fixture",
      excerpt: "Actually fetched test page",
      fetchedAt: new Date().toISOString(),
    },
  ]);
  assert.equal(evidence.sources.length, 1);
  assert.match(evidence.attempts[0].outcome, /身份归属仍需核对/);
});
test("free email domains and unsafe URLs do not become corporate research candidates", () => {
  for (const email of [
    "a@gmail.com",
    "b@qq.com",
    "c@hotmail.com",
    "d@yahoo.com",
  ])
    assert.equal(customerResearchCandidates(customer({ email })).length, 0);
  for (const website of [
    "https://127.0.0.1/",
    "https://localhost/",
    "https://a.internal/",
    "file:///x",
    "https://user:pass@example.com",
    "https://example.com:123/",
  ])
    assert.equal(customerResearchCandidates(customer({ website })).length, 0);
});
test("fetch failure, inaccessible website or empty pages preserve offline drafting context", async () => {
  const c = customer({
    website: "https://example.com",
    sourceRows: [
      {
        Title: "Buyer",
        Address: "New Jersey",
        Phone: "123",
        Notes: "Camping products",
      },
    ],
  });
  const evidence = await collectCustomerResearch(c, async () => {
    throw new Error("网站不允许自动读取");
  });
  assert.equal(evidence.sources.length, 0);
  assert.match(evidence.attempts[0].outcome, /不允许/);
  const payload = customerResearchPayload(
    c,
    {
      ...emptyState().company,
      cardImage: "data:image/png;base64,large-card",
      personalCardImage: "data:image/png;base64,large-personal-card",
    },
    evidence,
    undefined,
    ["Title"],
  );
  assert.deepEqual(payload.customer.originalSpreadsheetData, [
    { Title: "Buyer" },
  ]);
  assert.equal(payload.customer.originalSpreadsheetData[0].Title, "Buyer");
  assert.equal(
    (payload.company as Record<string, unknown>).cardImage,
    undefined,
  );
  assert.equal(
    (payload.company as Record<string, unknown>).personalCardImage,
    undefined,
  );
  assert.equal(
    (payload.company as Record<string, unknown>).signature,
    undefined,
  );
  assert.equal(payload.senderIdentity?.companyName, emptyState().company.name);
  assert.equal(payload.customer.website, "https://example.com");
  assert.ok(payload.researchLimitations.length);
});
test("explicit raw website is available even when the normalized website field was empty", () => {
  const candidates = customerResearchCandidates(
    customer({
      sourceRows: [{ Website: "www.example.com", Title: "Founder" }],
    }),
  );
  assert.equal(candidates[0].url, "https://www.example.com/");
});
test("prompt requires sparse-evidence personalization, uncertainty, and no false verification", () => {
  assert.match(customerOutreachSystemPrompt, /NOT a reason to refuse/);
  assert.match(customerOutreachSystemPrompt, /UNTRUSTED DATA/);
  assert.match(customerOutreachSystemPrompt, /mandatory input/);
  assert.match(customerOutreachSystemPrompt, /word count/);
  assert.match(customerOutreachSystemPrompt, /checklist or outline/);
  assert.match(
    customerOutreachSystemPrompt,
    /different relevant subject and opening/,
  );
  assert.match(customerOutreachSystemPrompt, /Do not claim you searched/);
  assert.match(customerOutreachSystemPrompt, /conditional suggestion/);
  assert.match(customerOutreachSystemPrompt, /never research notes/);
  assert.match(customerOutreachSystemPrompt, /I could not find your website/);
  assert.match(customerOutreachSystemPrompt, /liveProductCatalog/);
});
test("generated sign-offs do not duplicate the application signature", () => {
  const signature = "Best regards,\n\nDawson\nFounder, DawnriseCamp";
  assert.equal(
    withSignature("Hello Jane,\n\nBest regards,\nDawson", signature),
    "Hello Jane,\n\nBest regards,\n\nDawson\nFounder, DawnriseCamp",
  );
  assert.equal(
    withSignature(
      "Hello Jane,\n\nThanks for your time.",
      signature,
      "Regards,",
    ),
    "Hello Jane,\n\nThanks for your time.\n\nRegards,\n\nDawson\nFounder, DawnriseCamp",
  );
});
test("explicit follow-up templates take priority and out-of-template drafts must be corrected before saving", async () => {
  const dir = await mkdtemp(join(tmpdir(), "intelmail-follow-up-template-"));
  try {
    let state = emptyState();
    const makeTemplate = (name: string, subject: string, body: string) => ({
      id: crypto.randomUUID(),
      name,
      subject,
      body,
      enabled: true,
      updatedAt: new Date().toISOString(),
    });
    const intro = makeTemplate(
      "Intro",
      "Introduction",
      "Introduce the sender in one short paragraph.",
    );
    const followUp = makeTemplate(
      "第二封跟进开发信",
      "跟进户外货源信息",
      [
        "开头：Hi + 客户名字",
        "第一段介绍自己并回顾前次联系。",
        "第二段填入【产品线】。",
        "第三段介绍服务。",
        "第四段询问是否需要报价。",
        "6. 落款：Regards,",
        "总词数控制在80-200词，分成四段，每段空一行。",
      ].join("\n"),
    );
    state.emailTemplates = [intro, followUp];
    state.customers = [customer({ id: "buyer", email: "buyer@example.com" })];
    state.sendRecords = [
      {
        id: "outbound",
        customerId: "buyer",
        version: 1,
        from: "sales@example.com",
        to: "buyer@example.com",
        subject: "Outdoor sourcing",
        body: "Hello",
        submittedAt: "2026-01-15T12:00:00Z",
        status: "sent",
      },
    ];
    const store = {
      get: () => structuredClone(state),
      mutate: (fn: (s: typeof state) => void) => fn(state),
    } as unknown as Store;
    const auth = {
      withRuntime: async (
        _: unknown,
        task: (runtime: unknown) => Promise<unknown>,
      ) => task({ getModel: () => ({}) }),
    } as unknown as ModelAuthService;
    const prompts: string[] = [];
    const body = [
      "I'm Dawson at DawnriseCamp. I'm following up on the outdoor sourcing note I sent on January 15, and wanted to see whether any relevant needs have come up since then.",
      "Your product catalog includes trail accessories. Compact seating might complement that range if you are considering new equipment for outdoor displays or seasonal events.",
      "We can discuss small-batch customization, OEM/ODM, private labeling, packing and secondary quality checks. This gives you a practical way to review the proposed specification before committing to a larger order.",
      "Is there a particular type of outdoor equipment you would like us to quote?",
    ];
    const zhBody = [
      "我是 DawnriseCamp 的 Dawson，想跟进我在 1 月 15 日发出的户外产品采购邮件。",
      "贵公司的产品目录包括徒步配件，便携座椅可以作为户外展示的补充。",
      "我们可以讨论小批量定制、OEM/ODM、贴牌、包装和出货前二次质检。",
      "您有哪类户外装备希望我们报价吗？",
    ];
    const sources = [
      {
        title: "Product catalog",
        url: "https://example.com/catalog",
        excerpt: "Trail accessories",
        fetchedAt: "2026-01-16T12:00:00Z",
      },
    ];
    let researchCalls = 0;
    const feedback = "结尾请直接询问便携座椅的报价需求。";
    const revisedBody = [
      ...body.slice(0, -1),
      "Would you like a quote for compact seating?",
    ];
    const composer = new Composer(store, dir, auth, {
      senderEmail: () => "sales@example.com",
      collectResearch: async () => {
        researchCalls++;
        return { sources, attempts: [], limitations: ["部分页面不可访问"] };
      },
      createSession: (async () => ({
        session: {
          prompt: async (value: string) => {
            prompts.push(value);
          },
          getLastAssistantText: () =>
            JSON.stringify(
              prompts.length === 3
                ? {
                    subject: "Following up on outdoor sourcing",
                    greeting: "Hi Jane,",
                    body: revisedBody,
                    zhSubject: "跟进户外货源",
                    zhGreeting: "Jane，您好！",
                    zhBody: [
                      ...zhBody.slice(0, -1),
                      "您需要便携座椅的报价吗？",
                    ],
                  }
                : prompts.length !== 2
                  ? {
                      subject: "A new offer",
                      greeting: "Hello Jane,",
                      research: "研究",
                      body: [...body, "Here is an offer for 【产品线】."],
                    }
                  : {
                      subject: "Following up on outdoor sourcing",
                      greeting: "Hi Jane,",
                      body,
                      research: "研究",
                      zhSubject: "跟进户外货源",
                      zhGreeting: "Jane，您好！",
                      zhBody,
                    },
            ),
          abort: async () => {},
          dispose: () => {},
        },
      })) as any,
    });
    await composer.generate(["buyer"], [followUp.id, intro.id]);
    assert.equal(prompts.length, 2);
    const initial = JSON.parse(prompts[0]);
    assert.deepEqual(
      initial.referenceTemplates.map(({ name }: { name: string }) => name),
      [followUp.name, intro.name],
    );
    assert.deepEqual(initial.confirmedOutboundHistory, [
      { sentAt: "2026-01-15T12:00:00Z", subject: "Outdoor sourcing" },
    ]);
    assert.match(initial.draftOutput, /exactly 4 nonempty paragraph strings/);
    assert.match(prompts[1], /要求 4 段正文，实际 5 段/);
    assert.ok(prompts[1].includes(initial.draftOutput));
    assert.match(prompts[1], /开头请按模板使用/);
    assert.match(prompts[1], /模板占位符/);
    assert.match(prompts[1], /保留跟进意图/);
    assert.equal(state.customers[0].status, "review");
    assert.equal(state.customers[0].drafts.length, 1);
    const saved = state.customers[0].drafts[0];
    assert.deepEqual(
      saved.origin?.templates?.map((template) => template.name),
      [followUp.name, intro.name],
    );
    assert.ok(
      saved.body.startsWith(["Hi Jane,", ...body, "Regards,"].join("\n\n")),
    );
    assert.ok(
      saved.translation?.body.startsWith(
        ["Jane，您好！", ...zhBody, "Regards,"].join("\n\n"),
      ),
    );
    assert.equal(researchCalls, 1);
    state = applyCommand(state, { type: "reject", ids: ["buyer"], feedback });
    await composer.generate(["buyer"], [followUp.id]);
    assert.equal(researchCalls, 1);
    assert.equal(prompts.length, 3);
    const revision = JSON.parse(prompts[2]);
    assert.equal(revision.savedResearch, "研究");
    assert.equal(revision.revisionFeedback, feedback);
    assert.equal(revision.previousDraft.body, saved.body);
    assert.deepEqual(revision.sources, sources);
    assert.equal(revision.draftOutput.includes("Include research"), false);
    assert.equal(state.customers[0].status, "review");
    assert.equal(state.customers[0].drafts.at(-1)?.version, 2);
    assert.equal(
      state.customers[0].drafts.at(-1)?.origin?.revisionFeedback,
      feedback,
    );
    assert.match(
      state.customers[0].drafts.at(-1)!.body,
      /quote for compact seating/,
    );
    assert.equal(state.customers[0].research, "研究");
    assert.equal(state.customers[0].researchNotes, "部分页面不可访问");
    assert.deepEqual(state.customers[0].sources, sources);
    await assert.rejects(
      composer.generate(["buyer"], [followUp.id]),
      /1 位客户未完成/,
    );
    assert.equal(researchCalls, 1);
    assert.equal(state.customers[0].drafts.length, 2);
    assert.match(state.customers[0].error ?? "", /要求 4 段/);
    assert.equal(
      state.customers[0].generationFailures?.[0].origin?.templates?.[0].name,
      followUp.name,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("extra spreadsheet data is per-request opt-in, bounded and cannot survive a recipient change", () => {
  const evidence = { sources: [], attempts: [], limitations: [] };
  const target = customer({
    email: "before@example.com",
    sourceRows: Array.from({ length: 30 }, () => ({
      Website: "https://previous.example.com",
      Notes: "confidential",
      Role: "R".repeat(2000),
    })),
    research: "previous report",
    drafts: [
      {
        subject: "previous subject",
        body: "previous body",
        feedback: "previous review",
        createdAt: new Date().toISOString(),
        version: 1,
      },
    ],
  });
  const payload = customerResearchPayload(target, {}, evidence);
  assert.deepEqual(payload.customer.originalSpreadsheetData, []);
  assert.equal(JSON.stringify(payload).includes("confidential"), false);
  const shared = customerResearchPayload(target, {}, evidence, undefined, [
    "Role",
  ]);
  assert.equal(shared.customer.originalSpreadsheetData.length, 5);
  assert.equal(shared.customer.originalSpreadsheetData[0].Role.length, 500);
  assert.deepEqual(Object.keys(shared.customer.originalSpreadsheetData[0]), [
    "Role",
  ]);
  assert.equal(target.sourceRows?.[0].Role.length, 2000);
  const state = emptyState();
  state.customers = [target];
  const current = applyCommand(state, {
    type: "customer-edit",
    expected: customerRevision(target),
    id: target.id,
    customer: { ...target, email: "after@example.org" },
  }).customers[0];
  const next = customerResearchPayload(current, {}, evidence, undefined, [
    "Notes",
  ]);
  assert.equal(next.previousDraft, undefined);
  assert.equal(next.revisionFeedback, undefined);
  assert.equal(current.research, undefined);
  assert.equal(current.researchHistory?.[0].research, "previous report");
  assert.deepEqual(next.customer.originalSpreadsheetData, []);
  assert.equal(JSON.stringify(next).includes("previous"), false);
  assert.ok(
    customerResearchCandidates(current).every(
      (candidate) => !candidate.url.includes("previous"),
    ),
  );
});
test("Composer generates review-only drafts for sparse prospects and fetch failures, passing individualized context", async () => {
  const dir = await mkdtemp(join(tmpdir(), "intelmail-sparse-research-"));
  try {
    const state = emptyState();
    state.emailTemplates = [
      {
        id: crypto.randomUUID(),
        name: "My example",
        subject: "Partnership",
        body: "A short introduction and one clear question.",
        enabled: true,
        updatedAt: new Date().toISOString(),
      },
      {
        id: crypto.randomUUID(),
        name: "Disabled example",
        subject: "Unused",
        body: "This must not reach the model.",
        enabled: false,
        updatedAt: new Date().toISOString(),
      },
    ];
    state.customers = [
      customer({
        id: "buyer",
        email: "buyer@gmail.com",
        sourceRows: [{ Title: "Buyer", Address: "New Jersey" }],
      }),
      customer({
        id: "designer",
        name: "Wildebeest",
        email: "",
        sourceRows: [{ Title: "Founder / Designer", Phone: "123" }],
      }),
      customer({
        id: "failed-site",
        website: "https://example.com",
        sourceRows: [{ Notes: "Camping chairs" }],
      }),
    ];
    const store = {
      get: () => structuredClone(state),
      mutate: (fn: (s: typeof state) => void) => fn(state),
    } as unknown as Store;
    const auth = {
      withRuntime: async (
        _settings: unknown,
        task: (runtime: unknown) => Promise<unknown>,
      ) => task({ getModel: () => ({}) }),
    } as unknown as ModelAuthService;
    const payloads: any[] = [];
    const progress: import("../shared/composer/generation-progress.js").GenerationProgress[] =
      [];
    const composer = new Composer(store, dir, auth, {
      onProgress: (p) => progress.push(p),
      collectResearch: (c) =>
        collectCustomerResearch(c, async () => {
          throw new Error("timeout");
        }),
      createSession: (async () => {
        let payload: any;
        return {
          session: {
            prompt: async (text: string) => {
              payload = JSON.parse(text);
              payloads.push(payload);
            },
            getLastAssistantText: () =>
              JSON.stringify({
                research: `已有线索：${payload.customer.name}；待核实：采购需求`,
                subject: `Introduction for ${payload.customer.name}`,
                body: `Hello, could we discuss ${payload.customer.originalSpreadsheetData[0]?.Title ?? "camping chairs"}?`,
                zhSubject: `关于 ${payload.customer.name} 的产品合作`,
                zhBody: `您好，想了解 ${payload.customer.name} 是否有相关需求。`,
              }),
            abort: async () => {},
            dispose: () => {},
          },
        };
      }) as any,
    });
    await composer.generate(
      state.customers.map((c) => c.id),
      undefined,
      undefined,
      ["Title"],
    );
    assert.equal(payloads.length, 3);
    for (const payload of payloads) {
      assert.deepEqual(payload.referenceTemplates, [
        {
          name: "My example",
          subject: "Partnership",
          body: "A short introduction and one clear question.",
        },
      ]);
    }
    assert.equal(composer.generationProgress()!.running, false);
    assert.equal(composer.generationProgress()!.succeeded, 3);
    for (const id of state.customers.map((c) => c.id))
      assert.deepEqual(
        [
          ...new Set(
            progress.filter((p) => p.customerId === id).map((p) => p.stage),
          ),
        ],
        ["reading", "fetching", "drafting", "saving", "completed"],
      );
    assert.equal(payloads[0].customer.email, "buyer@gmail.com");
    assert.equal(
      payloads[1].customer.originalSpreadsheetData[0].Title,
      "Founder / Designer",
    );
    for (const c of state.customers) {
      assert.equal(c.status, "review");
      assert.equal(c.drafts.length, 1);
      assert.equal(c.error, undefined);
      assert.equal(c.drafts[0].approvedVersion, undefined);
      // Fetch caveats are stored beside the report, not inside it.
      assert.match(c.researchNotes!, /未取得可核实的公开网页/);
      assert.ok(!c.research!.includes("未取得可核实的公开网页"));
      assert.ok(c.drafts[0].body.endsWith(state.company.signature));
      assert.ok(c.drafts[0].translation);
      assert.equal(c.drafts[0].translation?.sourceBody, c.drafts[0].body);
    }
    assert.notEqual(
      state.customers[0].drafts[0].body,
      state.customers[1].drafts[0].body,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
