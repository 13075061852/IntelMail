import test from "node:test";
import assert from "node:assert/strict";
import { WebsiteInquiries } from "../electron/website/inquiries";
import {
  websiteInquiriesRequest,
  websitePendingCount,
} from "../shared/website/inquiries";
import {
  validateWebsiteNewsTranslation,
  websiteNewsSave,
  websiteNewsTargetLanguages,
  websiteNewsText,
  websiteNewsTranslationChanges,
  withWebsiteNewsText,
  type WebsiteNewsArticle,
  type WebsiteNewsProgressStep,
  type WebsiteNewsWrite,
} from "../shared/website/news";
import { contentLanguageName } from "../shared/content-languages";
import { placeNewsImages, planNewsShots } from "../shared/website/news-layout";
import { Composer } from "../electron/agent";
import { demoState } from "../shared/domain";
import { websiteChatSuggestionRequest } from "../shared/website/reply-assistant";
import type { ModelAuthService } from "../electron/auth/model-auth";
import type { Store } from "../electron/store";
import {
  newsBodyImages,
  replaceNewsBodyImage,
} from "../shared/website/news-editor";

test("news image replacement targets the selected occurrence and preserves surrounding Markdown", () => {
  const shared = '![帐篷](/old.webp#crop=h=220 "场景")';
  const source = [
    `\`${shared}\``,
    shared,
    "> " + shared,
    "[网站](/old.webp)",
    "![特写][detail]",
    "[detail]: /detail.webp",
  ].join("\n\n");
  const replaced = replaceNewsBodyImage(source, 1, "/media/cms/new.webp")!;
  assert.deepEqual(
    newsBodyImages(replaced).map(({ href }) => href),
    ["/old.webp#crop=h=220", "/media/cms/new.webp#crop=h=220", "/detail.webp"],
  );
  assert.ok(replaced.startsWith(`\`${shared}\``));
  assert.ok(replaced.includes("[网站](/old.webp)"));
  assert.equal(newsBodyImages(replaced)[1].title, "场景");
  const referenceReplaced = replaceNewsBodyImage(
    replaced,
    2,
    "/media/cms/detail.webp",
  )!;
  assert.equal(
    newsBodyImages(referenceReplaced)[2].href,
    "/media/cms/detail.webp",
  );
});

test("news image upload uses the authenticated website media endpoint", async () => {
  const client = new WebsiteInquiries(async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/api/admin/login")
      return Response.json({ token: "YWJjZA==.fixture" });
    if (path === "/api/admin/inquiries")
      return Response.json({ inquiries: [], summary: { total: 0 } });
    assert.equal(path, "/api/admin/media");
    assert.equal(init.method, "POST");
    assert.equal(
      new Headers(init.headers).get("Authorization"),
      "Bearer YWJjZA==.fixture",
    );
    const file = (init.body as FormData).get("file");
    assert.ok(file instanceof File);
    assert.equal(file.name, "cover.png");
    assert.equal(file.type, "image/png");
    assert.deepEqual(
      new Uint8Array(await file.arrayBuffer()),
      Uint8Array.of(1, 2, 3),
    );
    return Response.json({ url: "/media/cms/cover.png" });
  });
  await client.run({ type: "login", password: "fixture" });
  assert.deepEqual(
    await client.run(
      websiteInquiriesRequest.parse({
        type: "news-image",
        name: "cover.png",
        mime: "image/png",
        bytes: Uint8Array.of(1, 2, 3),
      }),
    ),
    { connected: true, newsImage: "/media/cms/cover.png" },
  );
});

test("website contact translates via the persisted website cache and retains the full pending count", async () => {
  const inquiry = {
    id: 14,
    name: "Fixture Buyer",
    email: "buyer@example.com",
    locale: "en",
    message: "How much does this cost?",
    status: "待处理",
    created_at: "2026-11-20 12:47:00",
    message_zh: "",
    message_zh_source: "",
  };
  let pending = 9;
  let translationRequests = 0;
  const service = new WebsiteInquiries(async (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/login"))
      return Response.json({ token: "YWJjZA==.fixture" });
    assert.equal(
      new Headers(init.headers).get("Authorization"),
      "Bearer YWJjZA==.fixture",
    );
    if (path === "/api/admin/inquiries")
      return Response.json({
        inquiries: [inquiry],
        summary: { total: 110, pending },
      });
    if (path === "/api/admin/inquiries/14/translate") {
      assert.equal(init.method, "POST");
      assert.deepEqual(JSON.parse(String(init.body)), {});
      translationRequests++;
      inquiry.message_zh = "这款多少钱？";
      inquiry.message_zh_source = inquiry.message;
      return Response.json({ translation: inquiry.message_zh });
    }
    assert.equal(path, "/api/admin/inquiries/14/status");
    assert.equal(init.method, "PUT");
    inquiry.status = "已回复";
    pending--;
    return new Response(null, { status: 204 });
  });
  const login = await service.run({
    type: "login",
    password: "fixture-password",
  });
  assert.ok(login.connected && "editorScope" in login);
  const initial = await service.run({ type: "list" });
  assert.ok(initial.connected && "list" in initial);
  assert.equal(websitePendingCount(initial.list), 9);
  const translated = await service.run(
    websiteInquiriesRequest.parse({ type: "translate", id: 14 }),
  );
  assert.ok(translated.connected && "list" in translated);
  assert.equal(translated.list.inquiries[0].message_zh, "这款多少钱？");
  assert.equal(translated.list.inquiries[0].message_zh_source, inquiry.message);
  assert.equal(translationRequests, 1);
  const replied = await service.run({ type: "mark-replied", id: 14 });
  assert.ok(replied.connected && "list" in replied);
  assert.equal(replied.list.inquiries[0].status, "已回复");
  assert.equal(websitePendingCount(replied.list), 8);
});

test("news illustrations target distinct sections of the English master draft", () => {
  const draft = {
    slug: "camping-table",
    titleEn: "Camping Table",
    excerptEn: "Buying tips",
    markdownEn:
      "Introduction\n\n## Frame design\n\nFrame.\n\n## Usage scenarios\n\nCampsite.\n\n## Buying checks\n\nTest the setup.",
  };
  const [cover, usage, detail, comparison] = planNewsShots(draft, 4);
  assert.deepEqual(
    [cover.role, usage.role, detail.role, comparison.role],
    ["cover", "usage", "detail", "comparison"],
  );
  assert.deepEqual(
    [usage.section, detail.section, comparison.section],
    ["Usage scenarios", "Frame design", "Buying checks"],
  );
  assert.equal(usage.context, "Campsite.");
  const images = [
    { shot: usage, url: "/media/cms/use.webp" },
    { shot: detail, url: "/media/cms/frame.webp" },
  ];
  assert.match(
    placeNewsImages(draft.markdownEn, images),
    /Frame.\n\n!\[Construction detail\].*frame\.webp\)\n\n## Usage scenarios\n\nCampsite.\n\n!\[Product in use\].*use\.webp\)\n\n## Buying checks/,
  );
});

test("AI news uses the configured model and returns only complete English draft fields", async () => {
  const snapshot = { ...demoState(), demo: false };
  const article = {
    slug: "camping-table-guide",
    titleEn: "Camping Table Guide",
    excerptEn: "Choosing a Camping Table",
    markdownEn: "## Buying tips\nCheck tabletop dimensions.",
  };
  let response: unknown = {
    ...article,
    status: "published",
    titleZh: "Unused alternate",
  };
  let calls = 0;
  let selectionCalls = 0;
  let revision: WebsiteNewsWrite["revision"];
  let expectedModel = {
    provider: snapshot.settings.provider,
    model: snapshot.settings.model,
  };
  const product = {
    name: "Folding camping table",
    category: "Camping furniture",
    details: "Roll-top tabletop",
  };
  const reference: WebsiteNewsArticle = {
    ...article,
    id: 7,
    status: "published",
    publishedAt: "2026-11-18",
    coverUrl: "",
    titleZh: "",
    excerptZh: "",
    markdownZh: "",
  };
  const auth = {
    withRuntime: async (
      settings: unknown,
      run: (runtime: unknown) => Promise<unknown>,
    ) => {
      assert.deepEqual(settings, { ...snapshot.settings, ...expectedModel });
      return run({
        getModel: (provider: string, model: string) => {
          assert.deepEqual({ provider, model }, expectedModel);
          return {
            api:
              provider === "openai-codex"
                ? "openai-codex-responses"
                : "openai-completions",
          };
        },
        completeSimple: async (
          _model: unknown,
          context: { messages: { content: string }[] },
          options: { toolChoice: string; temperature?: number },
        ) => {
          assert.equal(options.toolChoice, "none");
          if (expectedModel.provider === "openai-codex")
            assert.ok(!Object.hasOwn(options, "temperature"));
          else assert.equal(options.temperature, 0);
          const input = JSON.parse(context.messages[0].content);
          assert.equal(input.brief, "介绍如何选择露营桌");
          if (input.candidates) {
            selectionCalls++;
            assert.equal(input.candidates[0].id, reference.id);
            return {
              stopReason: "stop",
              content: [{ type: "text", text: String(reference.id) }],
            };
          }
          calls++;
          assert.deepEqual(input.product, product);
          revision = input.revision;
          assert.equal(input.reference.markdownEn, reference.markdownEn);
          return {
            stopReason: "stop",
            content: [{ type: "text", text: JSON.stringify(response) }],
          };
        },
      });
    },
  } as unknown as ModelAuthService;
  const composer = new Composer(
    { snapshot: () => snapshot } as unknown as Store,
    "",
    auth,
  );
  const write = (id?: number) =>
    composer.website.writeWebsiteNews(
      "介绍如何选择露营桌",
      product,
      [reference],
      id,
    );
  const result = { ...article, referenceId: reference.id };
  assert.deepEqual(await write(), result);
  response = { ...article, markdownEn: "" };
  await assert.rejects(write(reference.id), /完整的英文新闻/);
  response = article;
  assert.deepEqual(await write(reference.id), result);
  await assert.rejects(write(123), /指定的参考新闻/);
  const progress: WebsiteNewsProgressStep[] = [];
  const edit = { instruction: "缩短开头", draft: article };
  expectedModel = { provider: "deepseek", model: "deepseek-fixture" };
  assert.deepEqual(
    await composer.website.writeWebsiteNews(
      "介绍如何选择露营桌",
      product,
      [reference],
      reference.id,
      {
        revision: edit,
        modelSelection: expectedModel,
        progress: (step) => progress.push(step),
      },
    ),
    result,
  );
  assert.notEqual(snapshot.settings.provider, expectedModel.provider);
  assert.deepEqual(revision, edit);
  assert.deepEqual(progress, [
    { stage: "writing", referenceTitle: reference.titleEn, revising: true },
  ]);
  expectedModel = { provider: "openai-codex", model: "gpt-5.6-luna" };
  assert.deepEqual(
    await composer.website.writeWebsiteNews(
      "介绍如何选择露营桌",
      product,
      [reference],
      undefined,
      {
        modelSelection: expectedModel,
      },
    ),
    result,
  );
  assert.equal(calls, 5);
  assert.equal(selectionCalls, 2);
});

test("category translation sends all seven target languages in one request and rejects an incomplete batch", async () => {
  const snapshot = { ...demoState(), demo: false };
  const names = {
    fr: "Auvents",
    es: "Toldos",
    de: "Vordächer",
    pt: " toldos ",
    it: "Tende",
    ja: "タープ",
    ko: "타프",
  };
  let answer: Partial<typeof names> = names;
  let requests = 0;
  const auth = {
    withRuntime: async (
      _settings: unknown,
      run: (runtime: unknown) => Promise<unknown>,
    ) =>
      run({
        getModel: () => ({}),
        completeSimple: async (
          _model: unknown,
          context: { messages: { content: string }[] },
        ) => {
          requests++;
          const input = JSON.parse(context.messages[0].content);
          assert.equal(input.name, "Canopies");
          assert.deepEqual(Object.keys(input.targetLanguages), [
            "fr",
            "es",
            "de",
            "pt",
            "it",
            "ja",
            "ko",
          ]);
          return {
            stopReason: "stop",
            content: [{ type: "text", text: JSON.stringify(answer) }],
          };
        },
      }),
  } as unknown as ModelAuthService;
  const composer = new Composer(
    { snapshot: () => snapshot } as unknown as Store,
    "",
    auth,
  );
  assert.deepEqual(
    await composer.website.translateWebsiteCategory({ name: "Canopies" }),
    { ...names, pt: "toldos" },
  );
  assert.equal(requests, 1);
  answer = { fr: "Auvents" };
  await assert.rejects(
    composer.website.translateWebsiteCategory({ name: "Canopies" }),
    /分类译名不完整/,
  );
  assert.equal(requests, 2);
});

test("product translation uses one model call for seven complete translations from English", async () => {
  const snapshot = { ...demoState(), demo: false };
  const source = {
    name: "Camping Tent",
    subtitle: "",
    highlights: ["Waterproof"],
    featureTitle: "",
    featureBody: "Built for outdoor camping.",
    specs: [{ label: "Material", value: "Nylon" }],
  };
  const languages = ["fr", "es", "de", "pt", "it", "ja", "ko"];
  const batch = Object.fromEntries(
    languages.map((code) => [code, { ...source, name: `Tent (${code})` }]),
  );
  let answer = batch;
  let requests = 0;
  const auth = {
    withRuntime: async (
      _settings: unknown,
      run: (runtime: unknown) => Promise<unknown>,
    ) =>
      run({
        getModel: () => ({}),
        completeSimple: async (
          _model: unknown,
          context: { messages: { content: string }[] },
        ) => {
          requests++;
          const input = JSON.parse(context.messages[0].content);
          assert.deepEqual(input.source, source);
          assert.deepEqual(Object.keys(input.targetLanguages), languages);
          return {
            stopReason: "stop",
            content: [{ type: "text", text: JSON.stringify(answer) }],
          };
        },
      }),
  } as unknown as ModelAuthService;
  const composer = new Composer(
    { snapshot: () => snapshot } as unknown as Store,
    "",
    auth,
  );
  assert.deepEqual(
    await composer.website.translateWebsiteProduct({ source }),
    batch,
  );
  assert.equal(requests, 1);
  answer = { ...batch, fr: { ...batch.fr, specs: [] } };
  await assert.rejects(
    composer.website.translateWebsiteProduct({ source }),
    /7 种商品译文不完整/,
  );
  answer = { fr: batch.fr };
  await assert.rejects(
    composer.website.translateWebsiteProduct({ source }),
    /7 种商品译文不完整/,
  );
  assert.equal(requests, 3);
});

test(
  "editor news translation starts every language in parallel and reports validated completions",
  { timeout: 5000 },
  async () => {
    const snapshot = { ...demoState(), demo: false };
    const source = {
      title: "Camping",
      excerpt: "Guide",
      markdown: [
        '正文 } \\ " {',
        "![图片](/media/cms/1.webp#crop=1,2,3,4) [详情](/products/tent)",
        "![大图][photo] [重复链接](/products/tent)",
        "[photo]: /media/cms/2.webp",
      ].join("\n\n"),
    };
    const codes = websiteNewsTargetLanguages;
    const translations = Object.fromEntries(
      codes.map((code) => [code, { ...source, title: code }]),
    );
    let calls = 0;
    let active = 0;
    let peak = 0;
    let releaseFrench: (() => void) | undefined;
    const completed: string[] = [];
    const auth = {
      withRuntime: async (
        _settings: unknown,
        run: (runtime: unknown) => Promise<unknown>,
        mode: string,
      ) => {
        assert.equal(mode, "news-translation");
        return run({
          getModel: () => ({}),
          completeSimple: async (
            _model: unknown,
            context: { messages: { content: string }[] },
          ) => {
            calls++;
            const payload = JSON.parse(context.messages[0].content);
            assert.equal(payload.source.title, source.title);
            assert.equal(payload.source.excerpt, source.excerpt);
            assert.doesNotMatch(
              payload.source.markdown,
              /\/media\/cms\/|\/products\/tent/,
            );
            assert.equal(
              payload.source.markdown.match(/https:\/\/im\.invalid\/n\/\d+/g)
                ?.length,
              4,
            );
            const code = codes.find(
              (value) => contentLanguageName(value) === payload.targetLanguage,
            );
            assert.ok(code);
            peak = Math.max(peak, ++active);
            if (code === "fr" && calls === 1)
              await new Promise<void>((resolve) => {
                releaseFrench = resolve;
              });
            else await new Promise<void>((resolve) => setImmediate(resolve));
            active--;
            const response = {
              ...translations[code],
              markdown:
                translations[code].markdown === source.markdown
                  ? payload.source.markdown
                  : translations[code].markdown,
            };
            return {
              stopReason: "stop",
              content: [{ type: "text", text: JSON.stringify(response) }],
            };
          },
        });
      },
    } as unknown as ModelAuthService;
    const composer = new Composer(
      { snapshot: () => snapshot } as unknown as Store,
      "",
      auth,
    );
    const ready = (language: string) => {
      completed.push(language);
      releaseFrench?.();
    };
    assert.deepEqual(
      await composer.website.translateWebsiteNewsBatch({ source }, ready),
      { translations, errors: {} },
    );
    assert.equal(completed[0], "es");
    assert.deepEqual([...completed].sort(), [...codes].sort());
    assert.equal(peak, codes.length);
    assert.equal(calls, 7);
    translations.fr.markdown = "无配图";
    completed.length = 0;
    const partial = await composer.website.translateWebsiteNewsBatch(
      { source },
      ready,
    );
    assert.match(partial.errors.fr ?? "", /法语.*配图/);
    assert.equal(Object.keys(partial.translations).length, 6);
    assert.equal(partial.translations.fr, undefined);
    assert.deepEqual(
      [...completed].sort(),
      codes.filter((code) => code !== "fr").sort(),
    );
    assert.equal(calls, 14);
    translations.fr.markdown = source.markdown;
    const retry = await composer.website.translateWebsiteNewsBatch(
      { source, languages: ["fr"] },
      ready,
    );
    assert.equal(calls, 15);
    assert.deepEqual(
      { ...partial.translations, ...retry.translations },
      translations,
    );
  },
);

test("news and mail translations send the selected language while inbox translation defaults to Chinese", async () => {
  const snapshot = { ...demoState(), demo: false };
  const languages: string[] = [];
  const auth = {
    withRuntime: async (
      _settings: unknown,
      run: (runtime: unknown) => Promise<unknown>,
    ) =>
      run({
        getModel: () => ({}),
        completeSimple: async (
          _model: unknown,
          context: { messages: { content: string }[] },
        ) => {
          const input = JSON.parse(context.messages[0].content);
          languages.push(input.targetLanguage);
          const text = input.source
            ? { ...input.source, title: "译文" }
            : {
                subject: "译文",
                body: "正文",
                zhSubject: "中文主题",
                zhBody: "中文正文",
              };
          return {
            stopReason: "stop",
            content: [{ type: "text", text: JSON.stringify(text) }],
          };
        },
      }),
  } as unknown as ModelAuthService;
  const composer = new Composer(
    { snapshot: () => snapshot, get: () => snapshot } as unknown as Store,
    "",
    auth,
  );
  const source = {
    title: "Example",
    excerpt: "",
    markdown: "## Example\n\n![Photo](/media/cms/a.jpg)",
  };
  for (const value of websiteNewsTargetLanguages) {
    assert.deepEqual(
      await composer.website.translateWebsiteNews({
        source,
        targetLanguage: value,
      }),
      { ...source, title: "译文" },
    );
  }
  await composer.translations.translateReply("Subject", "Body", "ko");
  await composer.translations.translateReply("Subject", "Body");
  const reply = await composer.website.suggestWebsiteReply({
    sender: "sender@example.com",
    customer: { name: "", company: "", locale: "en", message: "Bonjour" },
    modelSelection: snapshot.settings,
    targetLanguage: "fr",
    draft: { subject: "", body: "" },
    history: [],
    instruction: "回复客户",
  });
  assert.equal(reply.zhBody, "中文正文");
  assert.deepEqual(languages, [
    ...websiteNewsTargetLanguages.map(contentLanguageName),
    "한국어",
    "简体中文",
    "Français",
  ]);
});

test("chat suggestions use conversation and draft with the configured model, and reject invalid replies", async () => {
  const snapshot = { ...demoState(), demo: false };
  const request = websiteChatSuggestionRequest.parse({
    messages: [{ sender: "visitor", body: "How much is this chair?" }],
    draft: "请确认型号",
  });
  let output = '{ "body": "" }';
  const auth = {
    withRuntime: async (
      settings: unknown,
      run: (runtime: unknown) => Promise<unknown>,
    ) => {
      assert.equal(settings, snapshot.settings);
      return run({
        getModel: (provider: string, model: string) => {
          assert.equal(provider, snapshot.settings.provider);
          assert.equal(model, snapshot.settings.model);
          return {};
        },
        completeSimple: async (
          _model: unknown,
          context: { systemPrompt: string; messages: { content: string }[] },
        ) => {
          const input = JSON.parse(context.messages[0].content);
          assert.deepEqual(input.messages, request.messages);
          assert.equal(input.draft, request.draft);
          assert.match(context.systemPrompt, /Simplified Chinese/);
          return {
            stopReason: "stop",
            content: [{ type: "text", text: output }],
          };
        },
      });
    },
  } as unknown as ModelAuthService;
  const composer = new Composer(
    { snapshot: () => snapshot } as unknown as Store,
    "",
    auth,
  );
  await assert.rejects(
    composer.website.suggestWebsiteChat(request),
    /AI 未返回有效的在线回复/,
  );
  output = '{ "body": "请问您咨询的是哪款折叠椅？" }';
  assert.equal(
    await composer.website.suggestWebsiteChat(request),
    "请问您咨询的是哪款折叠椅？",
  );
});

test("news drafts, publishing and deletion reuse the website session without overwriting duplicate slugs", async () => {
  const draft = {
    slug: "outdoor-news",
    status: "draft" as const,
    publishedAt: "2026-11-19",
    titleZh: "户外新闻",
    titleEn: "Outdoor news",
    excerptZh: "",
    excerptEn: "",
    markdownZh: "## 中文正文",
    markdownEn: "## English body",
    coverUrl: "",
  };
  let saved: WebsiteNewsArticle | undefined;
  let dropTranslations = false;
  const service = new WebsiteInquiries(async (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/login"))
      return Response.json({ token: "YWJjZA==.fixture" });
    assert.equal(
      new Headers(init.headers).get("Authorization"),
      "Bearer YWJjZA==.fixture",
    );
    if (path.endsWith("/inquiries"))
      return Response.json({ inquiries: [], summary: { total: 0 } });
    if (path === "/api/admin/news")
      return Response.json({ articles: saved ? [saved] : [] });
    if (init.method === "DELETE") {
      assert.equal(path, "/api/admin/news/outdoor-news-update");
      if (!saved)
        return Response.json({ error: "Article not found." }, { status: 404 });
      saved = undefined;
      return Response.json({ ok: true });
    }
    assert.equal(init.method, "PUT");
    const article = JSON.parse(String(init.body));
    if (!article.id) {
      assert.match(path, /^\/api\/admin\/news\/__new-[\da-f-]+$/);
      if (saved?.slug === article.slug)
        return new Response(null, { status: 409 });
    } else {
      assert.equal(article.id, saved?.id);
    }
    saved = { ...article, id: 1 };
    if (dropTranslations) delete saved!.translations;
    return Response.json({ article: saved });
  });
  await service.run({ type: "login", password: "fixture-password" });
  const create = websiteInquiriesRequest.parse({
    type: "save-news",
    article: draft,
  });
  const oversized = websiteInquiriesRequest.parse({
    type: "save-news",
    article: { ...draft, markdownEn: "草稿".repeat(350000) },
  });
  await assert.rejects(service.run(oversized), /新闻.*2 MB/);
  assert.equal(saved, undefined);
  assert.deepEqual(await service.run(create), {
    connected: true,
    article: { ...draft, id: 1 },
  });
  await assert.rejects(service.run(create), /SEO 地址已存在/);
  const published = {
    ...draft,
    id: 1,
    slug: "outdoor-news-update",
    status: "published" as const,
    translations: {
      fr: { title: "Actualités", excerpt: "", markdown: "## Actualités" },
    },
  };
  const update = websiteInquiriesRequest.parse({
    type: "save-news",
    article: published,
  });
  dropTranslations = true;
  await assert.rejects(service.run(update), /网站未确认译文已保存/);
  dropTranslations = false;
  assert.deepEqual(await service.run(update), {
    connected: true,
    article: published,
  });
  assert.deepEqual(await service.run({ type: "news" }), {
    connected: true,
    articles: [published],
  });
  const deletion = websiteInquiriesRequest.parse({
    type: "delete-news",
    slug: published.slug,
  });
  const removed = { connected: true, deletedSlug: published.slug };
  assert.deepEqual(await service.run(deletion), removed);
  assert.deepEqual(await service.run(deletion), removed);
  assert.deepEqual(await service.run({ type: "news" }), {
    connected: true,
    articles: [],
  });
});

test("news requires an English master, retains legacy Chinese and sends only changed locales", () => {
  const chinese = {
    title: "露营桌",
    excerpt: "选购指南",
    markdown:
      "## 选购\n\n![样品](/media/cms/table.webp)\n\n[详情](/products/table)",
  };
  const draft = websiteNewsSave.parse({
    slug: "table",
    publishedAt: "2026-11-19",
    status: "draft",
    coverUrl: "",
    titleZh: chinese.title,
    excerptZh: chinese.excerpt,
    markdownZh: chinese.markdown,
    titleEn: "Camping Table",
    excerptEn: "Buying guide",
    markdownEn: "## Buying checks",
  });
  assert.ok(
    websiteNewsSave.safeParse({
      ...draft,
      status: "published",
      titleZh: "",
      excerptZh: "",
      markdownZh: "",
    }).success,
  );
  assert.ok(!websiteNewsSave.safeParse({ ...draft, titleEn: "" }).success);
  assert.deepEqual(websiteNewsTargetLanguages, [
    "fr",
    "es",
    "de",
    "pt",
    "it",
    "ja",
    "ko",
  ]);
  assert.deepEqual(websiteNewsText(draft, "zh"), chinese);
  const french = {
    title: "Table de camping",
    excerpt: "Guide",
    markdown:
      "## Choisir\n\n![Exemple](/media/cms/table.webp)\n\n[Détails](/products/table)",
  };
  assert.equal(validateWebsiteNewsTranslation(chinese, french), french);
  const equivalent = {
    ...french,
    markdown: french.markdown
      .replace(
        "/media/cms/table.webp",
        "https://dawnrisecamp-api.743122882.workers.dev/media/cms/table.webp",
      )
      .replace(
        "/products/table",
        "https://www.dawnrisecamp.com/products/table",
      ),
  };
  assert.equal(validateWebsiteNewsTranslation(chinese, equivalent), equivalent);
  assert.equal(
    validateWebsiteNewsTranslation({ ...chinese, excerpt: "" }, french).excerpt,
    "",
  );
  assert.throws(
    () => validateWebsiteNewsTranslation(chinese, { ...french, excerpt: "" }),
    /摘要/,
  );
  assert.throws(
    () =>
      validateWebsiteNewsTranslation(chinese, {
        ...french,
        markdown: french.markdown.replace("/media/cms/table.webp", "/wrong"),
      }),
    /配图/,
  );
  assert.throws(
    () =>
      validateWebsiteNewsTranslation(chinese, {
        ...french,
        markdown: french.markdown.replace("/products/table", "/products/other"),
      }),
    /链接/,
  );
  const baseline = withWebsiteNewsText(draft, "fr", french);
  assert.deepEqual(
    websiteNewsTranslationChanges(
      withWebsiteNewsText(baseline, "en", french),
      baseline,
    ),
    {},
  );
  assert.deepEqual(
    websiteNewsTranslationChanges(
      withWebsiteNewsText(baseline, "ja", french),
      baseline,
    ),
    { ja: french },
  );
  assert.deepEqual(websiteNewsText(baseline, "zh"), chinese);
});

test("remembered website login survives restart and expiry, retries after an outage, and clears on logout", async () => {
  const secrets = new Map<string, string>();
  const vault = {
    secret: (id: string) => secrets.get(id),
    setSecret: (id: string, value: string) => {
      secrets.set(id, value);
    },
    deleteSecret: (id: string) => {
      secrets.delete(id);
    },
  };
  const login = {
    type: "login",
    password: "fixture-password",
    remember: true,
  } as const;
  let online = true;
  let allowed = true;
  let issued = 0;
  let expired = 0;
  const create = () =>
    new WebsiteInquiries(async (url, init) => {
      if (!online) throw new Error("offline");
      if (url.endsWith("/login")) {
        assert.deepEqual(JSON.parse(String(init.body)), {
          password: login.password,
        });
        return allowed
          ? Response.json({ token: `YWJjZA==.fixture${++issued}` })
          : new Response(null, { status: 401 });
      }
      if (
        expired &&
        new Headers(init.headers).get("Authorization") ===
          `Bearer YWJjZA==.fixture${expired}`
      )
        return new Response(null, { status: 401 });
      return Response.json({ inquiries: [], summary: { total: 0 } });
    }, vault);
  await create().run(login);
  const restarted = create();
  online = false;
  await assert.rejects(restarted.run({ type: "list" }), /检查网络/);
  assert.equal(secrets.size, 1);
  online = true;
  const results = await Promise.all([
    restarted.run({ type: "list" }),
    restarted.run({ type: "list" }),
  ]);
  assert.ok(results.every((result) => result.connected));
  assert.equal(issued, 2);
  expired = issued;
  assert.equal((await restarted.run({ type: "list" })).connected, true);
  assert.equal(issued, 3);
  await restarted.run({ type: "logout" });
  assert.deepEqual(await create().run({ type: "list" }), { connected: false });
  assert.equal(secrets.size, 0);
  await create().run(login);
  await create().run({ ...login, remember: false });
  assert.equal(secrets.size, 0);
  await create().run(login);
  allowed = false;
  await assert.rejects(create().run({ type: "list" }), /密码已失效/);
  assert.equal(secrets.size, 0);
});

test("website inquiries use the supplied transport for login and authenticated reading", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const service = new WebsiteInquiries(async (url, init) => {
    calls.push({ url: String(url), init });
    return calls.length === 1
      ? Response.json({ token: "YWJjZA==.fixture" })
      : Response.json({ inquiries: [], summary: { total: 0 } });
  });
  const result = await service.run({
    type: "login",
    password: "fixture-password",
  });
  assert.deepEqual(result, {
    connected: true,
    editorScope: service.editorScope(),
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(await service.run({ type: "session" }), result);
  assert.deepEqual(await service.run({ type: "list" }), {
    connected: true,
    list: { inquiries: [], summary: { total: 0 } },
  });
  assert.deepEqual(
    calls.map(({ url }) => new URL(url).pathname),
    ["/api/admin/login", "/api/admin/inquiries"],
  );
  assert.ok(
    calls.every(
      ({ url, init }) =>
        new URL(url).origin ===
          "https://dawnrisecamp-api.743122882.workers.dev" &&
        init?.redirect === "error" &&
        init.credentials === "omit" &&
        init.signal instanceof AbortSignal,
    ),
  );
  assert.equal(
    calls[0].init?.body,
    JSON.stringify({ password: "fixture-password" }),
  );
  assert.equal(new Headers(calls[0].init?.headers).has("Authorization"), false);
  assert.equal(
    new Headers(calls[1].init?.headers).get("Authorization"),
    "Bearer YWJjZA==.fixture",
  );
  assert.equal(calls[1].init?.body, undefined);
});

test("bad inquiries never block restored sessions, products, chat, subscriptions or news", async () => {
  const calls: string[] = [];
  let healthy = false;
  const client = new WebsiteInquiries(
    async (input) => {
      const path = new URL(input).pathname;
      calls.push(path);
      switch (path) {
        case "/api/admin/login":
          return Response.json({ token: "YWJjZA==.fixture" });
        case "/api/admin/inquiries":
          return Response.json({
            inquiries: healthy
              ? []
              : [
                  {
                    id: 1,
                    name: "Buyer",
                    email: "buyer@example.test",
                    message: "Sample",
                    created_at: "2026-12-25",
                    locale: null,
                  },
                ],
            summary: { total: 0 },
          });
        case "/api/admin/product-catalog":
          return Response.json({ products: [], profiles: [] });
        case "/api/admin/news":
          return Response.json({ articles: [] });
        case "/api/admin/chats":
          return Response.json({ threads: [], unreadCount: 0 });
        case "/api/admin/newsletter-subscriptions":
          return Response.json({ subscriptions: [] });
        default:
          throw new Error(path);
      }
    },
    {
      secret: () => "fixture",
      setSecret: assert.fail,
      deleteSecret: assert.fail,
    },
  );
  const session = await client.run({ type: "session" });
  assert.ok(session.connected && "editorScope" in session);
  assert.deepEqual(calls, ["/api/admin/login"]);
  await assert.rejects(
    client.run({ type: "list" }),
    /留言数据.*第 1 条的.*locale/,
  );
  for (const type of [
    "product-catalog",
    "chat-threads",
    "subscriptions",
    "news",
  ] as const)
    assert.ok((await client.run({ type })).connected);
  assert.deepEqual(await client.run({ type: "session" }), session);
  assert.equal(calls.filter((path) => path.endsWith("/inquiries")).length, 1);
  healthy = true;
  assert.ok((await client.run({ type: "list" })).connected);
  assert.equal(calls.filter((path) => path.endsWith("/login")).length, 1);
});

test("website login distinguishes a connection timeout, invalid password and rate limit", async () => {
  const action = { type: "login", password: "fixture-password" } as const;
  const timeout = new WebsiteInquiries(async () => {
    throw new Error("net::ERR_CONNECTION_TIMED_OUT");
  });
  const wrongPassword = new WebsiteInquiries(
    async () => new Response(null, { status: 401 }),
  );
  const rateLimit = new WebsiteInquiries(
    async () => new Response(null, { status: 429 }),
  );
  await assert.rejects(timeout.run(action), /连接网站登录接口超时/);
  await assert.rejects(wrongPassword.run(action), /网站后台密码不正确/);
  await assert.rejects(rateLimit.run(action), /15 分钟.*429/);
});

test("website subscriptions and analytics reuse the login session and expire together", async () => {
  const paths: string[] = [];
  const metric = { pageViews: 9, visitors: 3 };
  const row = {
    id: 1,
    email: "fixture@example.com",
    locale: "en",
    source: "",
    status: "待处理",
    created_at: "2026-11-18 00:00:00",
  };
  const service = new WebsiteInquiries(async (url, init) => {
    const { pathname, search } = new URL(url);
    paths.push(pathname + search);
    if (pathname.endsWith("/login"))
      return Response.json({ token: "YWJjZA==.fixture" });
    assert.equal(
      new Headers(init.headers).get("Authorization"),
      "Bearer YWJjZA==.fixture",
    );
    if (pathname.endsWith("/inquiries"))
      return Response.json({ inquiries: [], summary: { total: 0 } });
    if (pathname.endsWith("/newsletter-subscriptions"))
      return Response.json({ subscriptions: [row] });
    if (search === "?days=7")
      return Response.json({
        summary: { total: metric, year: metric, month: metric, week: metric },
        daily: [{ date: "2026-11-18", ...metric }],
        rangeDays: 7,
        timezone: "Asia/Shanghai",
      });
    return new Response(null, { status: 401 });
  });
  assert.deepEqual(await service.run({ type: "subscriptions" }), {
    connected: false,
  });
  await service.run({ type: "login", password: "fixture-password" });
  assert.deepEqual(await service.run({ type: "subscriptions" }), {
    connected: true,
    subscriptions: [row],
  });
  const visits = await service.run({ type: "analytics", days: 7 });
  assert.ok(
    visits.connected &&
      "analytics" in visits &&
      visits.analytics.daily[0].visitors === 3,
  );
  assert.deepEqual(await service.run({ type: "analytics", days: 30 }), {
    connected: false,
  });
  assert.deepEqual(await service.run({ type: "subscriptions" }), {
    connected: false,
  });
  assert.deepEqual(paths, [
    "/api/admin/login",
    "/api/admin/newsletter-subscriptions",
    "/api/admin/analytics?days=7",
    "/api/admin/analytics?days=30",
  ]);
});
test("published news reads the requested website locale without sending the admin token", async () => {
  const requests: string[] = [];
  const client = new WebsiteInquiries(async (url, init) => {
    const { pathname, search } = new URL(url);
    if (pathname === "/api/admin/login")
      return Response.json({ token: "YWJjZA==.fixture" });
    if (pathname === "/api/admin/inquiries")
      return Response.json({ inquiries: [], summary: { total: 0 } });
    requests.push(pathname + search);
    assert.equal(new Headers(init.headers).has("Authorization"), false);
    assert.equal(init.method, undefined);
    if (search === "?lang=fr") return new Response(null, { status: 404 });
    if (search === "?lang=es")
      return Response.json({
        slug: "trekking-poles",
        bodyLocale: "en",
        title: "Trekking poles",
        excerpt: "",
        bodyMarkdown: "Original English text",
      });
    return Response.json({
      slug: "trekking-poles",
      title: "Wanderstöcke",
      excerpt: "Ein Überblick",
      bodyMarkdown: "## Details",
    });
  });
  await client.run({ type: "login", password: "fixture" });
  const read = (language: "de" | "fr" | "es") =>
    client.run({
      type: "read-news-translation",
      slug: "trekking-poles",
      language,
    });
  assert.deepEqual(await read("de"), {
    connected: true,
    publishedNewsText: {
      title: "Wanderstöcke",
      excerpt: "Ein Überblick",
      markdown: "## Details",
    },
  });
  await assert.rejects(read("fr"), /官网找不到/);
  assert.deepEqual(await read("es"), {
    connected: true,
    publishedNewsText: null,
  });
  assert.deepEqual(requests, [
    "/api/news/trekking-poles?lang=de",
    "/api/news/trekking-poles?lang=fr",
    "/api/news/trekking-poles?lang=es",
  ]);
});

test("the website editor keeps one private scope across reauthentication and rotates on logout or identity change", async () => {
  let valid = true;
  const client = new WebsiteInquiries(async (url) => {
    if (url.endsWith("/login"))
      return Response.json({ token: "YWJjZA==.fixture" });
    return valid
      ? Response.json({ inquiries: [], summary: { total: 0 } })
      : new Response(null, { status: 401 });
  });
  const login = { type: "login", password: "fixture" } as const;
  await client.run(login);
  const initial = client.editorScope();
  assert.ok(initial && !initial.includes(login.password));
  valid = false;
  assert.deepEqual(await client.run({ type: "list" }), { connected: false });
  assert.equal(client.editorScope(), undefined);
  valid = true;
  await client.run(login);
  assert.equal(client.editorScope(), initial);
  await client.run({ ...login, password: "second" });
  const other = client.editorScope();
  assert.notEqual(other, initial);
  await client.run({ type: "logout" });
  assert.equal(client.editorScope(), undefined);
  await client.run({ ...login, password: "second" });
  assert.notEqual(other, client.editorScope());
});
