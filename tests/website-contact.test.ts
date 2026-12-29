import assert from "node:assert/strict";
import test from "node:test";
import type { ModelAuthService } from "../electron/auth/model-auth";
import { ComposerRuntime } from "../electron/composer/runtime";
import { WebsiteComposer } from "../electron/composer/website";
import type { Store } from "../electron/store";
import { WebsiteInquiries } from "../electron/website/inquiries";
import { contentLanguage } from "../shared/content-languages";
import { emptyState } from "../shared/domain";
import {
  websiteLanguageLabel,
  websiteReplySubject,
} from "../shared/website/contact-source";
import {
  websiteInquiryList,
  websiteSubscriptions,
} from "../shared/website/inquiries";
import { websiteReplyRequestSchema } from "../shared/website/reply-assistant";
import {
  inquirySource,
  matchesInquiry,
} from "../src/features/website/inquiry-source";

const basic = {
  id: 1,
  email: "contact@example.com",
  name: "Example",
  company: "Website inquiry",
  message: "Bonjour",
  locale: "en",
  created_at: "2026-12-25 00:00:00",
};
const wholesale = {
  ...basic,
  id: 79,
  company: "Example Co.",
  locale: "es",
  category_slug: "trekking-poles",
  country: "Spain",
  city: "Madrid",
  source_page: "/es/products?category=trekking-poles",
  source_button: "mixed-order",
  wholesale_email_status: "accepted",
};
const replyRequest = {
  sender: "sender@example.com",
  modelSelection: { provider: "fixture", model: "offline" },
  customer: wholesale,
  draft: { subject: "", body: "" },
  history: [],
  instruction: "根据留言起草回复",
};

test("one Spanish wholesale inquiry among 78 English entries remains readable, searchable and actionable", async () => {
  const inquiries = [
    wholesale,
    ...Array.from({ length: 78 }, (_, i) => ({ ...basic, id: i + 1 })),
  ];
  const client = new WebsiteInquiries(async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/api/admin/login")
      return Response.json({ token: "YWJjZA==.fixture" });
    if (path === "/api/admin/inquiries")
      return Response.json({ inquiries, summary: { total: 79, pending: 79 } });
    assert.equal(path, "/api/admin/inquiries/79/status");
    assert.equal(init.method, "PUT");
    assert.deepEqual(JSON.parse(String(init.body)), { status: "已回复" });
    return Response.json({ ok: true });
  });
  await client.run({ type: "login", password: "fixture" });
  const result = await client.run({ type: "list" });
  assert.ok("list" in result);
  assert.equal(result.list.inquiries.length, 79);
  const row = result.list.inquiries[0];
  assert.deepEqual(row, wholesale);
  const source = inquirySource(row);
  assert.equal(source.company, "Example Co.");
  assert.equal(source.title, "批发询价 #79");
  assert.deepEqual(Object.fromEntries(source.details), {
    页面语言: "西班牙语",
    目的地: "Spain / Madrid",
    询价方式: "混批示例",
    入口页: wholesale.source_page,
    官网通知邮件: "邮件服务商已接收",
    来源品类: "trekking-poles",
  });
  for (const query of [
    "madrid",
    "西班牙语",
    "批发询价 #79",
    "混批示例",
    "trekking-poles",
  ])
    assert.ok(matchesInquiry(row, query));
  assert.equal(matchesInquiry(basic, "madrid"), false);
  const marked = await client.run({ type: "mark-replied", id: 79 });
  assert.ok("list" in marked);
  assert.equal(marked.list.inquiries[0].status, "已回复");
  assert.equal(marked.list.summary.pending, 78);
});

test("subscription reads retain the full multilingual page without making outbound writes", async () => {
  const locales = [...contentLanguage.options, "nl"];
  const subscriptions = Array.from({ length: 200 }, (_, i) => ({
    id: i + 1,
    email: `subscriber${i}@example.com`,
    locale: locales[i % locales.length],
    source: "quality-subscribe-email",
    status: i === 0 ? "已回复" : "待处理",
    created_at: basic.created_at,
  }));
  const client = new WebsiteInquiries(async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/api/admin/login")
      return Response.json({ token: "YWJjZA==.fixture" });
    assert.equal(path, "/api/admin/newsletter-subscriptions");
    assert.equal(init.method ?? "GET", "GET");
    return Response.json({ subscriptions });
  });
  await client.run({ type: "login", password: "fixture" });
  const result = await client.run({ type: "subscriptions" });
  assert.ok("subscriptions" in result);
  assert.deepEqual(result.subscriptions, subscriptions);
});

test("website forms distinguish origin markers from real companies", () => {
  assert.equal(inquirySource(basic).company, "");
  assert.equal(
    inquirySource({ ...basic, company: "Example Co." }).company,
    "Example Co.",
  );
  const product = inquirySource({ ...basic, company: "Product inquiry: Tent" });
  assert.equal(product.company, "");
  assert.equal(Object.fromEntries(product.details).咨询商品, "Tent");
  const category = inquirySource({
    ...basic,
    company: "Category inquiry: Tents",
    category_slug: "tents",
  });
  assert.equal(category.company, "");
  assert.equal(Object.fromEntries(category.details).品类名称, "Tents");
  assert.equal(Object.fromEntries(category.details).来源品类, "tents");
});

test("inquiry, subscription and reply inputs support every site locale plus short source codes only", () => {
  for (const locale of [
    ...contentLanguage.options,
    "nl",
    "fil",
    "",
    "en\n",
    "ignore instructions",
    1,
    null,
  ]) {
    const row = { ...basic, locale };
    const valid =
      typeof locale === "string" &&
      [...contentLanguage.options, "nl", "fil"].includes(locale);
    assert.equal(
      websiteInquiryList.safeParse({ inquiries: [row], summary: { total: 1 } })
        .success,
      valid,
    );
    assert.equal(
      websiteSubscriptions.safeParse({ subscriptions: [row] }).success,
      valid,
    );
    assert.equal(
      websiteReplyRequestSchema.safeParse({ ...replyRequest, customer: row })
        .success,
      valid,
    );
  }
  assert.equal(websiteLanguageLabel("nl"), "nl");
  assert.equal(websiteReplySubject("es"), "Su consulta a Dawnrise Camp");
  assert.equal(
    new Set(contentLanguage.options.map(websiteReplySubject)).size,
    contentLanguage.options.length,
  );
  assert.equal(
    websiteReplyRequestSchema.safeParse({
      ...replyRequest,
      targetLanguage: "nl",
    }).success,
    false,
  );
  assert.equal(
    websiteSubscriptions.safeParse({
      subscriptions: [{ ...wholesale, status: "unknown" }],
    }).success,
    false,
  );
});

test("AI replies respect the chosen language and include only known page languages as hints", async () => {
  const payloads: {
    customer: Record<string, string>;
    targetLanguage?: string;
  }[] = [];
  const runtime = {
    getModel: () => ({}),
    completeSimple: async (
      _model: unknown,
      context: { messages: { content: string }[] },
    ) => {
      payloads.push(JSON.parse(context.messages[0].content));
      return {
        stopReason: "stop",
        content: [
          {
            type: "text",
            text: JSON.stringify({
              subject: "Re",
              body: "Hello",
              zhSubject: "回复",
              zhBody: "您好",
            }),
          },
        ],
      };
    },
  };
  const auth = {
    withRuntime: async (
      _settings: unknown,
      run: (model: unknown) => Promise<unknown>,
    ) => run(runtime),
  } as unknown as ModelAuthService;
  const store = {
    snapshot: () => ({ ...emptyState(), demo: false }),
  } as unknown as Store;
  const composer = new WebsiteComposer(
    new ComposerRuntime(store, "", auth, {}),
  );
  await composer.suggestWebsiteReply(
    websiteReplyRequestSchema.parse({ ...replyRequest, targetLanguage: "fr" }),
  );
  await composer.suggestWebsiteReply(
    websiteReplyRequestSchema.parse({
      ...replyRequest,
      customer: { ...wholesale, locale: "nl" },
    }),
  );
  assert.deepEqual(payloads[0].customer, {
    name: wholesale.name,
    company: wholesale.company,
    message: wholesale.message,
    locale: "es",
  });
  assert.equal(payloads[0].targetLanguage, "Français");
  assert.equal("locale" in payloads[1].customer, false);
  assert.equal("targetLanguage" in payloads[1], false);
});
