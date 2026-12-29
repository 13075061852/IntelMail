import { WebsiteComposer } from "../../dist-electron/electron/composer/website.js";
import { WebsiteInquiries } from "../../dist-electron/electron/website/inquiries.js";

// Mock the external website and the translation engine, leaving IPC and editor state intact.
const result = {
  batches: [],
  saves: [],
  connected: false,
  invalidList: true,
  paths: [],
};
globalThis.imWebsite = result;
let article = {
  id: 1,
  status: "draft",
  slug: "example",
  publishedAt: "2026-02-02",
  coverUrl: "",
  titleZh: "",
  excerptZh: "",
  markdownZh: "",
  titleEn: "Offline story",
  excerptEn: "Example",
  markdownEn: "Sample body.",
};
const row = (slug, parent_slug, name_en) => ({
  slug,
  parent_slug,
  name_en,
  name_zh: "",
  sort_order: 0,
  is_listed: 1,
});
const catalog = {
  products: [
    row("shelters", null, "Shelters"),
    row("tents", "shelters", "Tents"),
    row("dome", "tents", "Dome Tent"),
  ],
  profiles: [
    {
      slug: "dome",
      code: "DC-001",
      subtitle_en: "Family tent",
      subtitle_zh: "",
      highlights_en: "[]",
      highlights_zh: "[]",
      specs_en: "[]",
      specs_zh: "[]",
      feature_title_en: "",
      feature_title_zh: "",
      feature_body_en: "",
      feature_body_zh: "",
      gallery_json: "{}",
    },
  ],
};
const created_at = "2026-12-26 02:00:00";
const message =
  "¿Cuál es el pedido mínimo para una combinación de tiendas y accesorios?";
const inquiry = {
  id: 79,
  locale: "es",
  status: "待处理",
  created_at,
  name: "Clara Montes",
  email: "sample@example.test",
  company: "Example Outdoors",
  country: "Spain",
  city: "Madrid",
  source_page: "/es/",
  source_button: "mixed-order",
  wholesale_email_status: "accepted",
  message,
  message_zh_source: message,
  message_zh: "帐篷和配件混批的最低订购量是多少？",
};
// Substitute only the transport. Keep real authentication, schema checks and IPC.
WebsiteInquiries.prototype.request = async function (path, init, token) {
  result.paths.push(path);
  if (path === "/api/admin/login") {
    if (JSON.parse(init.body).password === "wrong")
      return new Response(null, { status: 401 });
    result.connected = true;
    return Response.json({ token: "YWJjZA==.fixture" });
  }
  if (path.startsWith("/api/admin/") && (!result.connected || !token))
    return new Response(null, { status: 401 });
  switch (path) {
    case "/api/admin/product-catalog?translations=1":
      return Response.json(catalog);
    case "/api/admin/inquiries":
      return Response.json({
        inquiries: result.invalidList
          ? [{ ...inquiry, locale: null }]
          : [inquiry],
        summary: { total: 1, pending: inquiry.status === "待处理" ? 1 : 0 },
      });
    case "/api/admin/inquiries/79/status":
      inquiry.status = JSON.parse(init.body).status;
      return Response.json({ ok: true });
    case "/api/admin/newsletter-subscriptions":
      return Response.json({
        subscriptions: [
          {
            id: 1,
            email: "sample@example.test",
            locale: "it",
            source: "quality-subscribe-email",
            created_at,
          },
        ],
      });
    case "/api/admin/chats":
    case "/api/admin/chats?visitorSamples=1":
      return Response.json({ threads: [], unreadCount: 0 });
    case "/api/admin/news":
      return Response.json({
        articles: [
          article,
          {
            ...article,
            id: 2,
            status: "published",
            slug: "fallback",
            titleEn: "Fallback story",
            translations: {
              fr: { title: "Essai", excerpt: "", markdown: "Texte" },
            },
          },
        ],
      });
    case "/api/news/fallback?lang=es":
      return Response.json({
        slug: "fallback",
        bodyLocale: "en",
        bodyMarkdown: "English fallback",
        title: "Fallback story",
        excerpt: "Sample",
      });
    case "/api/admin/news/example": {
      const incoming = JSON.parse(init.body);
      result.saves.push(incoming);
      article = {
        ...article,
        ...incoming,
        translations: { ...article.translations, ...incoming.translations },
      };
      return Response.json({ article });
    }
    default:
      throw new Error("Unexpected website request " + path);
  }
};
WebsiteComposer.prototype.translateWebsiteNewsBatch = async function (
  request,
  progress,
) {
  const { languages } = request;
  result.batches.push([...languages]);
  const partial = result.batches.length === 1;
  const translations = {},
    errors = {};
  for (const code of languages) {
    if (partial && code === languages.at(-1)) {
      errors[code] = "Offline translation failed";
      continue;
    }
    const value = {
      title: "Title " + code,
      excerpt: "Excerpt " + code,
      markdown: "Text " + code,
    };
    progress(code, value);
    translations[code] = value;
  }
  return { translations, errors };
};
