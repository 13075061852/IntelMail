import assert from "node:assert/strict";
import test from "node:test";
import { WebsiteInquiries } from "../electron/website/inquiries";
import { catalogEntryFor, websiteCatalog } from "../shared/website/admin";
import { websiteInquiriesRequest } from "../shared/website/inquiries";
import {
  readWebsiteProductGallery,
  serializeWebsiteProductGallery,
} from "../shared/website/product-gallery";
import {
  parseWebsiteProductTranslation,
  productTranslationTargets,
  websiteProductLanguage,
  websiteProductText,
  withWebsiteProductText,
} from "../shared/website/product-languages";

const loginToken = "YWJjZA==.fixture";
const timestamp = "2026-11-21 03:20:00";
const row = (slug: string, parent_slug: string | null) => ({
  slug,
  parent_slug,
  sort_order: 0,
  name_en: slug,
  name_zh: slug,
  is_listed: 1,
});

test("website chat uses the admin session and only posts the explicit reply", async () => {
  const thread = {
    id: "fixture.chat:1",
    locale: "en",
    status: "open",
    visitorName: "Buyer",
    lastMessage: "Hello",
    lastMessageAt: timestamp,
    adminUnreadCount: 1,
    createdAt: timestamp,
  };
  const requests: string[] = [];
  const website = new WebsiteInquiries(async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/api/admin/login")
      return Response.json({ token: loginToken });
    if (path === "/api/admin/inquiries")
      return Response.json({ inquiries: [], summary: { total: 0 } });
    assert.equal(
      new Headers(init.headers).get("Authorization"),
      `Bearer ${loginToken}`,
    );
    requests.push(`${init.method ?? "GET"} ${path}`);
    if (path === "/api/admin/chats")
      return Response.json({ threads: [thread], unreadCount: 1 });
    assert.equal(path, "/api/admin/chats/fixture.chat%3A1/messages");
    if (init.method === "POST")
      assert.deepEqual(JSON.parse(String(init.body)), { body: "您好" });
    return Response.json({
      thread: { ...thread, adminUnreadCount: 0 },
      messages:
        init.method === "POST"
          ? [
              {
                id: 1,
                sender: "admin",
                body: "Hello",
                originalBody: "您好",
                translatedBody: "Hello",
                createdAt: timestamp,
              },
            ]
          : [],
    });
  });
  assert.deepEqual(await website.run({ type: "chat-threads" }), {
    connected: false,
  });
  await website.run({ type: "login", password: "fixture" });
  await website.run({ type: "chat-threads" });
  await website.run({ type: "chat-messages", threadId: thread.id });
  const reply = await website.run(
    websiteInquiriesRequest.parse({
      type: "chat-reply",
      threadId: thread.id,
      body: " 您好 ",
    }),
  );
  assert.ok(reply.connected && "conversation" in reply);
  assert.equal(reply.conversation.messages[0].translatedBody, "Hello");
  assert.deepEqual(requests, [
    "GET /api/admin/chats",
    "GET /api/admin/chats/fixture.chat%3A1/messages",
    "POST /api/admin/chats/fixture.chat%3A1/messages",
  ]);
});

test("website product save merges into the live catalog and rejects stale or destructive category changes", async () => {
  let catalog = websiteCatalog.parse({
    products: [
      row("tents", null),
      row("dome", "tents"),
      row("canopy", "tents"),
    ],
    profiles: [],
  });
  let updates = 0;
  const website = new WebsiteInquiries(async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/api/admin/login")
      return Response.json({ token: loginToken });
    if (path === "/api/admin/inquiries")
      return Response.json({ inquiries: [], summary: { total: 0 } });
    assert.equal(path, "/api/admin/product-catalog");
    if (init.method !== "PUT") return Response.json(catalog);
    catalog = websiteCatalog.parse(JSON.parse(String(init.body)));
    updates++;
    return Response.json({ ok: true });
  });
  await website.run({ type: "login", password: "fixture" });
  const previous = catalogEntryFor(catalog, "dome")!;
  catalog.products[2] = { ...catalog.products[2], name_zh: "网站端更新" };
  const entry = { product: { ...previous.product, name_zh: "圆顶帐篷" } };
  await website.run({ type: "product-save", previous, entry });
  assert.equal(catalogEntryFor(catalog, "dome")?.product.name_zh, "圆顶帐篷");
  assert.equal(
    catalogEntryFor(catalog, "canopy")?.product.name_zh,
    "网站端更新",
  );
  await assert.rejects(
    website.run({ type: "product-save", previous, entry }),
    /已在网站后台更新/,
  );
  await assert.rejects(
    website.run({
      type: "product-delete",
      previous: catalogEntryFor(catalog, "tents")!,
    }),
    /移走此分类/,
  );
  assert.equal(updates, 1);
});

test("product galleries deduplicate legacy scenes and preserve cover and scene roles on edits", () => {
  const cover = "/media/cms/cover.webp";
  const detail = "/media/cms/detail.webp";
  const scene = "/media/cms/scene.webp";
  const legacy = "/media/cms/legacy.webp";
  const replacement = "/media/cms/replacement.webp";
  const gallery = readWebsiteProductGallery(
    JSON.stringify({
      studio: cover,
      images: [detail, cover, scene],
      lifestyle: scene,
      sceneImages: [scene],
      scenes: [
        `https://dawnrisecamp-api.743122882.workers.dev${scene}`,
        legacy,
      ],
      custom: "preserved",
    }),
  );
  assert.deepEqual(gallery.images, [cover, detail, scene, legacy]);
  assert.deepEqual(gallery.scenes, [scene, legacy]);
  const edited = serializeWebsiteProductGallery(
    gallery.fields,
    [detail, cover, replacement],
    [replacement, legacy],
  );
  assert.deepEqual(JSON.parse(edited), {
    studio: detail,
    images: [detail, cover, replacement],
    lifestyle: replacement,
    sceneImages: [replacement],
    scenes: [replacement],
    custom: "preserved",
  });
});

test("product translation preserves the primary English text, gallery and other locales", () => {
  const profile = {
    slug: "dome",
    code: "DRC-09",
    subtitle_zh: "",
    subtitle_en: "",
    highlights_zh: "[]",
    highlights_en: '["Portable"]',
    feature_title_zh: "",
    feature_title_en: "",
    feature_body_zh: "",
    feature_body_en: "",
    specs_zh: "[]",
    specs_en: '[{"label":"Material","value":"Cotton"}]',
    gallery_json: '{"studio":"/media/cms/cover.webp"}',
  };
  const entry = {
    product: { ...row("dome", "tents"), name_en: "Dome tent" },
    profile,
  };
  const source = websiteProductText(entry, "en");
  const french = {
    ...source,
    name: "Tente dôme",
    highlights: ["Portable"],
    specs: [{ label: "Matériau", value: "Coton" }],
  };
  const updated = withWebsiteProductText(
    entry,
    profile,
    "fr",
    parseWebsiteProductTranslation(source, JSON.stringify(french)),
  );
  const spanish = withWebsiteProductText(updated, updated.profile!, "es", {
    name: "Tienda domo",
  });
  assert.deepEqual(websiteProductLanguage.options, [
    "en",
    "fr",
    "es",
    "de",
    "pt",
    "it",
    "ja",
    "ko",
  ]);
  assert.deepEqual(productTranslationTargets, [
    "fr",
    "es",
    "de",
    "pt",
    "it",
    "ja",
    "ko",
  ]);
  assert.deepEqual(websiteProductText(spanish, "en"), source);
  assert.deepEqual(websiteProductText(spanish, "fr"), french);
  assert.equal(spanish.profile?.gallery_json, profile.gallery_json);
  assert.equal(websiteProductText(spanish, "es").name, "Tienda domo");
  assert.throws(
    () =>
      parseWebsiteProductTranslation(
        source,
        JSON.stringify({ ...french, specs: [] }),
      ),
    /译文不完整/,
  );
});
