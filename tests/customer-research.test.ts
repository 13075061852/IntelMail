import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { emptyState, type Customer } from "../shared/domain.js";
import { research } from "../electron/research.js";
import {
  customerResearchCandidates,
  collectCustomerResearch,
  customerResearchPayload,
  customerOutreachSystemPrompt,
} from "../electron/customer-research.js";
import { Composer, withSignature } from "../electron/agent.js";
import type { Store } from "../electron/store.js";
import type { ModelAuthService } from "../electron/model-auth.js";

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
        excerpt: "Wholesale outdoor equipment distributor serving coastal retailers.",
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
          snippet: "Wholesale outdoor equipment distributor serving coastal retailers.",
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
  );
  assert.equal(payload.customer.originalSpreadsheetData[0].Title, "Buyer");
  assert.equal((payload.company as Record<string, unknown>).cardImage, undefined);
  assert.equal(
    (payload.company as Record<string, unknown>).personalCardImage,
    undefined,
  );
  assert.equal((payload.company as Record<string, unknown>).signature, undefined);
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
    const progress: import("../shared/generation-progress.js").GenerationProgress[] =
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
                body: `Hello, could we discuss ${payload.customer.originalSpreadsheetData[0].Title ?? "camping chairs"}?`,
                zhSubject: `关于 ${payload.customer.name} 的产品合作`,
                zhBody: `您好，想了解 ${payload.customer.name} 是否有相关需求。`,
              }),
            abort: async () => {},
            dispose: () => {},
          },
        };
      }) as any,
    });
    await composer.generate(state.customers.map((c) => c.id));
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
