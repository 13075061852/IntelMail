import { WebsiteComposer } from "../../dist-electron/electron/composer/website.js";
import { WebsiteInquiries } from "../../dist-electron/electron/website/inquiries.js";

// Mock the external website and the translation engine, leaving IPC and editor state intact.
const result = { batches: [], saves: [], connected: true, scope: "A" };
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
Object.assign(WebsiteInquiries.prototype, {
  isConnected() {
    return result.connected;
  },
  editorScope() {
    return result.scope;
  },
  async run(action) {
    if (action.type === "logout") result.connected = false;
    if (action.type === "login") {
      result.scope = action.password === "different" ? "B" : "A";
      result.connected = true;
    }
    if (!result.connected) return { connected: false };
    switch (action.type) {
      case "list":
      case "login":
        return {
          connected: true,
          list: { inquiries: [], summary: { total: 0 } },
        };
      case "subscriptions":
        return { connected: true, subscriptions: [] };
      case "chat-threads":
        return { connected: true, threads: [], unread: 0 };
      case "news":
        return { connected: true, articles: [article] };
      case "save-news":
        result.saves.push(action.article);
        article = {
          ...article,
          ...action.article,
          translations: {
            ...article.translations,
            ...action.article.translations,
          },
        };
        return { connected: true, article };
      default:
        throw new Error("Unexpected website request " + action.type);
    }
  },
});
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
