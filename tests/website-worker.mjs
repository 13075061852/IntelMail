// Optional cross-repo check: node --import tsx tests/website-worker.mjs ../dawnrisecamp-new
// Load only the Worker source and migrations. Never read Wrangler settings or use remote bindings.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WebsiteInquiries } from "../electron/website/inquiries.ts";
import { catalogEntryFor } from "../shared/website/admin.ts";
import { websiteInquiriesRequest } from "../shared/website/inquiries.ts";

assert.ok(process.argv[2], "Pass the path to the Dawnrise Camp repository");
const api = resolve(process.argv[2], "apps/api");
const require = createRequire(join(api, "package.json"));
const { build } = require("esbuild");
const { Miniflare, convertV4MiniflareOptions } = require("miniflare");

// SQLite parses the migrations including triggers and multi-statement SQL.
// Apply the final schema to disposable D1 without copying seeded content.
function schema() {
  const source = new DatabaseSync(":memory:");
  try {
    const dir = join(api, "migrations");
    for (const file of readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort()) {
      // 0001 already includes the status column in the current repository.
      if (
        file === "0009_add_inquiry_status.sql" &&
        source
          .prepare(
            "SELECT 1 FROM pragma_table_info('inquiries') WHERE name='status'",
          )
          .get()
      )
        continue;
      source.exec(readFileSync(join(dir, file), "utf8"));
    }
    return source
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid",
      )
      .all()
      .map((row) => row.sql);
  } finally {
    source.close();
  }
}
const bundled = await build({
  entryPoints: [join(api, "src/index.ts")],
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  target: "es2022",
});
const password = crypto.randomUUID();
let externalCalls = 0;
const worker = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    script: bundled.outputFiles[0].text,
    compatibilityDate: "2026-05-17",
    d1Databases: ["DB"],
    r2Buckets: ["MEDIA_BUCKET"],
    bindings: { ADMIN_PASSWORD: password },
    outboundService: async () => {
      externalCalls++;
      throw new Error("External access disabled");
    },
  }),
);
try {
  const db = await worker.getD1Database("DB");
  const statements = [
    ...schema(),
    "INSERT INTO products(slug,parent_slug,sort_order,name_en,name_zh) VALUES ('shelter',NULL,0,'Shelter','帐篷'),('dome','shelter',1,'Dome','圆顶')",
    "INSERT INTO product_profiles(slug,code) VALUES ('dome','D1')",
    "INSERT INTO category_content(slug,introduction,faqs_json,meta_title,revision,related_guides_json) VALUES ('shelter','Sample','[]','Guide','v1','[\"a\",\"b\"]')",
    "INSERT INTO chat_threads(id,admin_unread_count) VALUES ('sample-thread-01',1)",
    "INSERT INTO chat_messages(thread_id,sender,body) VALUES ('sample-thread-01','visitor','Hello')",
    "WITH RECURSIVE seq(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM seq WHERE x<78) INSERT INTO inquiries(name,email,company,message,locale) SELECT 'Buyer','buyer@example.test','','Question','en' FROM seq",
  ];
  await db.batch(statements.map((sql) => db.prepare(sql)));
  const send = (path, body) =>
    worker.dispatchFetch("https://local.test/api/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const wholesale = await send("wholesale", {
    requestId: crypto.randomUUID(),
    name: "Buyer",
    email: "buyer@example.test",
    locale: "es",
    country: "Spain",
    city: "Madrid",
    message: "Consulta",
    sourcePage: "/es/",
    sourceButton: "mixed-order",
  });
  assert.equal(wholesale.status, 201);
  const { id } = await wholesale.json();
  assert.ok(
    (
      await send("newsletter-subscriptions", {
        email: "news@example.test",
        locale: "it",
        source: "footer",
      })
    ).ok,
  );
  const requests = [];
  const client = new WebsiteInquiries(async (input, init) => {
    const { pathname, search } = new URL(input);
    requests.push(pathname);
    const request = new Request("https://local.test" + pathname + search, init);
    return worker.dispatchFetch(request.url, {
      method: request.method,
      headers: Object.fromEntries(request.headers),
      body: request.body
        ? new Uint8Array(await request.arrayBuffer())
        : undefined,
    });
  });
  const run = (type, data = {}) =>
    client.run(websiteInquiriesRequest.parse({ type, ...data }));
  await assert.rejects(run("login", { password: "invalid" }), /密码不正确/);
  assert.ok((await run("login", { password })).connected);
  const { catalog } = await run("product-catalog");
  assert.deepEqual(requests, [
    "/api/admin/login",
    "/api/admin/login",
    "/api/admin/product-catalog",
  ]);
  const { list } = await run("list");
  assert.equal(list.inquiries.length, 79);
  assert.equal(list.inquiries[0].locale, "es");
  assert.equal(list.inquiries[0].city, "Madrid");
  assert.equal(list.inquiries[0].id, id);
  assert.equal((await run("mark-replied", { id })).list.summary.pending, 78);
  assert.equal((await run("list")).list.inquiries[0].status, "已回复");
  assert.equal((await run("subscriptions")).subscriptions[0].locale, "it");
  assert.equal((await run("analytics", { days: 7 })).analytics.rangeDays, 7);
  const { chats } = await run("chat-threads", { visitorSamples: true });
  assert.equal(chats.unreadCount, 1);
  const threadId = chats.threads[0].id;
  assert.equal(
    (await run("chat-messages", { threadId })).conversation.messages[0].body,
    "Hello",
  );
  assert.equal(
    (await run("chat-rename", { threadId, name: "Visitor" })).renamedThread
      .visitorName,
    "Visitor",
  );
  console.log(
    "PASS Worker login, 78 en + 1 es, status, newsletter, analytics, chat",
  );
  const category = catalogEntryFor(catalog, "shelter");
  const entry = structuredClone(category);
  entry.product.name_en = "Shelters";
  await run("product-save", { previous: category, entry });
  await assert.rejects(
    run("product-save", { previous: category, entry }),
    /已.*更新/,
  );
  assert.equal(
    (
      await db
        .prepare(
          "SELECT related_guides_json FROM category_content WHERE slug='shelter'",
        )
        .first()
    ).related_guides_json,
    '["a","b"]',
  );
  const previous = catalogEntryFor(
    (await run("product-catalog")).catalog,
    "dome",
  );
  const updated = structuredClone(previous);
  updated.profile.code = "D2";
  await run("product-save", { previous, entry: updated });
  const savedCatalog = (await run("product-catalog")).catalog;
  assert.equal(catalogEntryFor(savedCatalog, "dome").profile.code, "D2");
  assert.equal(
    catalogEntryFor(savedCatalog, "shelter").product.name_en,
    "Shelters",
  );
  console.log(
    "PASS Worker catalog edits, conflict guard and category data preservation",
  );
  const article = {
    slug: "sample",
    publishedAt: "2026-12-01",
    status: "published",
    titleEn: "Title",
    titleZh: "",
    excerptEn: "",
    excerptZh: "",
    markdownEn: "Original",
    markdownZh: "",
    coverUrl: "",
    translations: { fr: { title: "Titre", excerpt: "", markdown: "Texte" } },
  };
  const saved = (await run("save-news", { article })).article;
  assert.equal(
    (await run("read-news-translation", { slug: saved.slug, language: "es" }))
      .publishedNewsText,
    null,
  );
  assert.equal(
    (await run("read-news-translation", { slug: saved.slug, language: "fr" }))
      .publishedNewsText.markdown,
    "Texte",
  );
  assert.equal((await run("news")).articles[0].id, saved.id);
  assert.equal(
    (await run("delete-news", { slug: saved.slug })).deletedSlug,
    saved.slug,
  );
  const bytes = Uint8Array.from(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  const { productImage } = await run("product-image", {
    name: "sample.png",
    mime: "image/png",
    bytes,
  });
  const stored = await worker.dispatchFetch(
    "https://local.test" + productImage,
  );
  assert.deepEqual(new Uint8Array(await stored.arrayBuffer()), bytes);
  await run("logout");
  assert.equal((await run("session")).connected, false);
  assert.equal(externalCalls, 0);
  console.log(
    "PASS Worker news, translation fallback, media upload/read, logout; zero outbound calls",
  );
} finally {
  await worker.dispose();
}
