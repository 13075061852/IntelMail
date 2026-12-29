import { z } from "zod";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  websiteInquiryList,
  websiteSubscriptions,
  websiteAnalytics,
  type WebsiteInquiriesRequest,
  type WebsiteInquiriesResult,
} from "../../shared/website/inquiries.js";
import type { Store } from "../store.js";
import {
  websiteApiOrigin,
  websiteNewsArticle,
  websitePublishedNewsText,
} from "../../shared/website/news.js";
import {
  chatConversation,
  chatThread,
  chatThreads,
  savedWebsiteCatalog,
  updateWebsiteCatalog,
  websiteCatalog,
  websiteCatalogSaved,
  type WebsiteAdminAction,
  type WebsiteAdminResult,
} from "../../shared/website/admin.js";

const listPath = "/api/admin/inquiries";
const loginPath = "/api/admin/login";
const newsPath = "/api/admin/news";
const websitePasswordSecret = "website-admin-password";
const tokenSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9+\/=]+\.[A-Za-z0-9_-]+$/),
});

export class WebsiteInquiries {
  private token?: string;
  // This website has a single password-only login. Match reconnects inside
  // this process without exposing a credential or a password digest over IPC.
  private readonly sessionKey = randomBytes(32);
  private editor?: { fingerprint: string; scope: string };
  private identifyEditor(password: string) {
    const fingerprint = createHmac("sha256", this.sessionKey)
      .update(password)
      .digest("hex");
    if (this.editor?.fingerprint !== fingerprint)
      this.editor = { fingerprint, scope: randomUUID() };
    return this.editor.scope;
  }
  editorScope() {
    return this.token ? this.editor?.scope : undefined;
  }
  private generation = 0;
  private restoring?: Promise<void>;
  private savingCatalog = false;

  constructor(
    private readonly fetchWebsite: (
      url: string,
      init: RequestInit,
    ) => Promise<Response>,
    private readonly credentials?: Pick<
      Store,
      "secret" | "setSecret" | "deleteSecret"
    >,
  ) {}

  restoreSession() {
    return (this.restoring ??= this.restore().finally(() => {
      this.restoring = undefined;
    }));
  }

  isConnected() {
    return !!this.token;
  }

  async uploadNewsImage(jpeg: Uint8Array<ArrayBuffer>) {
    const generation = this.generation;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!this.token) await this.restoreSession();
      const token = this.token;
      if (!token || generation !== this.generation) break;
      const form = new FormData();
      form.set(
        "file",
        new Blob([jpeg], { type: "image/jpeg" }),
        "news-illustration.jpg",
      );
      const response = await this.request(
        "/api/admin/media",
        { method: "POST", body: form },
        token,
        "上传新闻配图",
      );
      if (generation !== this.generation) break;
      if (response.status === 401) {
        if (this.token === token) this.token = undefined;
        continue;
      }
      const result = z
        .object({ url: z.string().regex(/^\/media\/cms\/[a-z0-9._-]+$/i) })
        .safeParse(await this.readJson(response, "上传新闻配图"));
      if (!result.success) throw new Error("网站未返回有效的配图地址");
      if (generation === this.generation) return result.data.url;
      break;
    }
    throw new Error("网站后台登录已失效，请重新登录后再上传配图");
  }

  async run(action: WebsiteInquiriesRequest): Promise<WebsiteInquiriesResult> {
    if (action.type === "logout") {
      this.credentials?.deleteSecret(websitePasswordSecret);
      this.generation++;
      this.token = undefined;
      this.editor = undefined;
      return { connected: false };
    }
    if (action.type === "login") {
      const generation = ++this.generation;
      const token = await this.authenticate(action.password);
      if (generation !== this.generation) return { connected: false };
      if (!token) throw new Error("网站后台密码不正确");
      if (this.credentials) {
        if (action.remember)
          this.credentials.setSecret(websitePasswordSecret, action.password);
        else this.credentials.deleteSecret(websitePasswordSecret);
      }
      this.token = token;
      return {
        connected: true,
        editorScope: this.identifyEditor(action.password),
      };
    }

    const generation = this.generation;
    if (!this.token) await this.restoreSession();
    if (!this.token || generation !== this.generation)
      return { connected: false };
    // A workspace can open without loading any other admin module.
    if (action.type === "session")
      return this.editor
        ? { connected: true, editorScope: this.editor.scope }
        : { connected: false };
    const result = await this.read(action);
    if (result.connected || generation !== this.generation || !this.credentials)
      return result;
    await this.restoreSession();
    return this.token && generation === this.generation
      ? this.read(action)
      : result;
  }

  private async read(
    action: Exclude<
      WebsiteInquiriesRequest,
      { type: "login" | "logout" | "session" }
    >,
  ): Promise<WebsiteInquiriesResult> {
    const token = this.token;
    const generation = this.generation;
    if (!token) return { connected: false };
    switch (action.type) {
      case "chat-threads":
      case "chat-messages":
      case "chat-reply":
      case "chat-rename":
      case "chat-delete":
      case "chat-clear":
      case "product-catalog":
      case "product-save":
      case "product-delete":
      case "product-image":
      case "news-image":
        return this.readAdmin(action, token, generation);
    }
    if (action.type === "read-news-translation") {
      const step = "读取官网新闻译文";
      const path = `/api/news/${encodeURIComponent(action.slug)}?lang=${action.language}`;
      const response = await this.request(path, {}, undefined, step);
      if (generation !== this.generation) return { connected: false };
      if (response.status === 404)
        throw new Error("官网找不到这篇已发布的文章，请刷新文章列表后重试。");
      const parsed = websitePublishedNewsText.safeParse(
        await this.readJson(response, step),
      );
      if (!parsed.success || parsed.data.slug !== action.slug)
        throw new Error("官网返回了无法识别的新闻译文。");
      if (generation !== this.generation) return { connected: false };
      const {
        title,
        excerpt,
        bodyMarkdown: markdown,
        bodyLocale,
      } = parsed.data;
      // Public pages fall back to English even when returning HTTP 200.
      // The editor must never save that fallback as translated content.
      return {
        connected: true,
        publishedNewsText:
          bodyLocale && bodyLocale !== action.language
            ? null
            : { title, excerpt, markdown },
      };
    }
    if (action.type === "delete-news") {
      const step = "删除新闻";
      const path = `${newsPath}/${encodeURIComponent(action.slug)}`;
      const response = await this.request(
        path,
        { method: "DELETE" },
        token,
        step,
      );
      if (generation !== this.generation) return { connected: false };
      if (response.status === 401) {
        if (this.token === token) this.token = undefined;
        return { connected: false };
      }
      if (response.status !== 404) {
        const result = z
          .object({ ok: z.literal(true) })
          .safeParse(await this.readJson(response, step));
        if (!result.success)
          throw new Error("网站未确认删除结果，请刷新文章列表核对。");
      }
      return generation === this.generation
        ? { connected: true, deletedSlug: action.slug }
        : { connected: false };
    }
    if (action.type === "news" || action.type === "save-news") {
      const saving = action.type === "save-news";
      const step = !saving
        ? "读取新闻文章"
        : action.article.status === "draft"
          ? "保存新闻草稿"
          : "发布新闻";
      const path = saving
        ? // Without an ID the Worker looks up the URL slug before inserting. Use a
          // fresh placeholder so an occupied SEO slug produces a conflict.
          `${newsPath}/${encodeURIComponent(action.article.id ? action.article.slug : `__new-${randomUUID()}`)}`
        : newsPath;
      const body = saving ? JSON.stringify(action.article) : undefined;
      if (body && Buffer.byteLength(body, "utf8") > 2 * 1024 * 1024)
        throw new Error(
          "新闻和本次修改的译文超过官网的 2 MB 上限，请分次保存译文或精简正文。",
        );
      const init = body ? { method: "PUT", body } : {};
      const response = await this.request(path, init, token, step);
      if (generation !== this.generation) return { connected: false };
      if (response.status === 401) {
        if (this.token === token) this.token = undefined;
        return { connected: false };
      }
      if (saving && response.status === 409)
        throw new Error("SEO 地址已存在，请换一个地址。");
      const data = await this.readJson(response, step);
      if (generation !== this.generation) return { connected: false };
      if (saving) {
        const parsed = z
          .object({ article: websiteNewsArticle })
          .safeParse(data);
        if (
          parsed.success &&
          parsed.data.article.slug === action.article.slug &&
          parsed.data.article.status === action.article.status &&
          (!action.article.id || parsed.data.article.id === action.article.id)
        ) {
          for (const [locale, text] of Object.entries(
            action.article.translations ?? {},
          )) {
            const saved =
              parsed.data.article.translations?.[
                locale as keyof NonNullable<typeof action.article.translations>
              ];
            if (
              !saved ||
              saved.title !== text.title ||
              saved.excerpt !== text.excerpt ||
              saved.markdown !== text.markdown
            )
              throw new Error("网站未确认译文已保存，请刷新文章核对。");
          }
          return { connected: true, article: parsed.data.article };
        }
      } else {
        const parsed = z
          .object({ articles: z.array(websiteNewsArticle) })
          .safeParse(data);
        if (parsed.success)
          return { connected: true, articles: parsed.data.articles };
      }
      throw new Error(
        `${step}时网站返回了无法识别的数据，请刷新文章列表核对。`,
      );
    }
    if (action.type === "subscriptions" || action.type === "analytics") {
      const isSubscriptions = action.type === "subscriptions";
      const step = isSubscriptions ? "读取邮件订阅" : "读取网站访问量";
      const path = isSubscriptions
        ? "/api/admin/newsletter-subscriptions"
        : `/api/admin/analytics?days=${action.days}`;
      const response = await this.request(path, {}, token, step);
      if (generation !== this.generation) return { connected: false };
      if (response.status === 401) {
        if (this.token === token) this.token = undefined;
        return { connected: false };
      }
      const data = await this.readJson(response, step);
      if (generation !== this.generation) return { connected: false };
      if (isSubscriptions) {
        const parsed = websiteSubscriptions.safeParse(data);
        if (parsed.success)
          return { connected: true, subscriptions: parsed.data.subscriptions };
      } else {
        const parsed = websiteAnalytics.safeParse(data);
        if (parsed.success && parsed.data.rangeDays === action.days)
          return { connected: true, analytics: parsed.data };
      }
      throw new Error(`${step}失败，网站返回的数据格式无法识别`);
    }
    if (action.type === "translate") {
      const response = await this.request(
        `${listPath}/${action.id}/translate`,
        {
          method: "POST",
          body: "{}",
        },
        token,
        "翻译网站留言",
        45000,
      );
      if (generation !== this.generation) return { connected: false };
      if (response.status === 401) {
        if (this.token === token) this.token = undefined;
        return { connected: false };
      }
      if (response.status === 409) {
        const data = await response.json().catch(() => undefined);
        if (data?.error === "DeepSeek API key is not configured.")
          throw new Error("请先在网站后台配置翻译模型。");
      }
      this.checkResponse(response, "翻译网站留言");
      await response.body?.cancel();
    }
    let list = await this.list(token);
    if (generation !== this.generation) return { connected: false };
    if (list && action.type === "mark-replied") {
      const inquiry = list.inquiries.find((row) => row.id === action.id);
      if (!inquiry) throw new Error("这条留言已不在网站的近期列表中，请刷新");
      if (!inquiry.status || inquiry.status === "待处理") {
        const response = await this.request(
          `${listPath}/${action.id}/status`,
          {
            method: "PUT",
            body: JSON.stringify({ status: "已回复" }),
          },
          token,
        );
        if (response.status === 401) {
          list = undefined;
        } else {
          this.checkResponse(response);
          await response.body?.cancel();
          inquiry.status = "已回复";
          if (list.summary.pending !== undefined)
            list.summary.pending = Math.max(0, list.summary.pending - 1);
        }
      }
    }
    if (generation !== this.generation) return { connected: false };
    if (!list) {
      if (this.token === token) this.token = undefined;
      return { connected: false };
    }
    return { connected: true, list };
  }

  private async restore() {
    if (this.token) return;
    const generation = this.generation;
    let password: string | undefined;
    try {
      password = this.credentials?.secret(websitePasswordSecret);
    } catch {
      throw new Error("无法读取本机保存的登录信息，请重新登录");
    }
    if (!password) return;
    const token = await this.authenticate(password);
    if (generation !== this.generation) return;
    if (!token) {
      this.credentials?.deleteSecret(websitePasswordSecret);
      throw new Error("网站后台密码已失效，请重新登录");
    }
    this.token = token;
    this.identifyEditor(password);
  }

  private async readAdmin(
    action: WebsiteAdminAction,
    token: string,
    generation: number,
  ): Promise<WebsiteAdminResult> {
    const fetchJson = async <T>(
      path: string,
      init: RequestInit,
      step: string,
      schema: z.ZodType<T>,
      timeout?: number,
    ) => {
      const response = await this.request(path, init, token, step, timeout);
      if (generation !== this.generation) return undefined;
      if (response.status === 401) {
        if (this.token === token) this.token = undefined;
        return undefined;
      }
      if (action.type === "chat-reply" && response.status === 409)
        throw new Error(
          "网站无法翻译这条回复，请检查网站后台的翻译配置后重试。",
        );
      const parsed = schema.safeParse(await this.readJson(response, step));
      if (!parsed.success)
        throw new Error(`${step}时网站返回了无法识别的数据。`);
      return generation === this.generation ? parsed.data : undefined;
    };
    const catalogPath = "/api/admin/product-catalog";
    const catalogReadPath = `${catalogPath}?translations=1`;
    const readCatalog = () =>
      fetchJson(catalogReadPath, {}, "读取网站商品", websiteCatalog, 20000);
    if (action.type === "product-catalog") {
      const catalog = await readCatalog();
      return catalog ? { connected: true, catalog } : { connected: false };
    }
    if (action.type === "product-save" || action.type === "product-delete") {
      if (this.savingCatalog) throw new Error("网站商品正在保存，请稍后再试。");
      this.savingCatalog = true;
      try {
        const catalog = await readCatalog();
        if (!catalog || generation !== this.generation)
          return { connected: false };
        const updated = updateWebsiteCatalog(
          catalog,
          action.previous,
          action.type === "product-save" ? action.entry : null,
        );
        const payload = {
          ...updated,
          profiles: updated.profiles.map(
            ({
              translations,
              translationFallbacks: _fallbacks,
              ...profile
            }) => {
              if (
                action.type !== "product-save" ||
                profile.slug !== action.entry.product.slug ||
                !translations
              )
                return profile;
              const previous = action.previous?.profile?.translations;
              const changed = Object.fromEntries(
                Object.entries(translations).filter(
                  ([language, value]) =>
                    JSON.stringify(value) !==
                    JSON.stringify(
                      previous?.[language as keyof typeof translations],
                    ),
                ),
              );
              return Object.keys(changed).length
                ? { ...profile, translations: changed }
                : profile;
            },
          ),
        };
        const body = JSON.stringify(payload);
        if (Buffer.byteLength(body, "utf8") > 8 * 1024 * 1024)
          throw new Error(
            "商品目录超过官网的 8 MB 上限，请精简图片或文案后重试。",
          );
        const saved = await fetchJson(
          catalogPath,
          { method: "PUT", body },
          "更新网站商品",
          websiteCatalogSaved,
          45000,
        );
        return saved
          ? {
              connected: true,
              catalog: savedWebsiteCatalog(updated, saved.slugRenames),
              slugRenames: saved.slugRenames,
            }
          : { connected: false };
      } finally {
        this.savingCatalog = false;
      }
    }
    if (action.type === "product-image" || action.type === "news-image") {
      const form = new FormData();
      form.set(
        "file",
        new Blob([Uint8Array.from(action.bytes)], { type: action.mime }),
        action.name,
      );
      const image = await fetchJson(
        "/api/admin/media",
        { method: "POST", body: form },
        action.type === "news-image" ? "上传新闻图片" : "上传商品图片",
        z.object({ url: z.string().regex(/^\/media\/cms\/[a-z0-9._-]+$/i) }),
        45000,
      );
      if (!image) return { connected: false };
      return action.type === "news-image"
        ? { connected: true, newsImage: image.url }
        : { connected: true, productImage: image.url };
    }
    if (action.type === "chat-threads") {
      const path = action.visitorSamples
        ? "/api/admin/chats?visitorSamples=1"
        : "/api/admin/chats";
      const chats = await fetchJson(path, {}, "读取在线对话", chatThreads);
      return chats ? { connected: true, chats } : { connected: false };
    }
    const path = `/api/admin/chats/${encodeURIComponent(action.threadId)}`;
    if (action.type === "chat-rename") {
      const result = await fetchJson(
        path,
        { method: "PUT", body: JSON.stringify({ visitorName: action.name }) },
        "修改访客名称",
        z.object({ thread: chatThread }),
      );
      return result
        ? { connected: true, renamedThread: result.thread }
        : { connected: false };
    }
    const messagesPath = `${path}/messages`;
    const init =
      action.type === "chat-reply"
        ? { method: "POST", body: JSON.stringify({ body: action.body }) }
        : action.type === "chat-delete" || action.type === "chat-clear"
          ? { method: "DELETE" }
          : {};
    const conversation = await fetchJson(
      action.type === "chat-delete"
        ? `${messagesPath}/${action.messageId}`
        : messagesPath,
      init,
      action.type === "chat-reply"
        ? "发送在线回复"
        : init.method === "DELETE"
          ? "删除对话消息"
          : "读取对话消息",
      chatConversation,
      action.type === "chat-reply" ? 60000 : undefined,
    );
    return conversation
      ? { connected: true, conversation }
      : { connected: false };
  }

  private async authenticate(password: string) {
    const response = await this.request(loginPath, {
      method: "POST",
      body: JSON.stringify({ password }),
    });
    if (response.status === 401) return undefined;
    const parsed = tokenSchema.safeParse(
      await this.readJson(response, "网站密码验证"),
    );
    if (!parsed.success) throw new Error("网站返回了无法识别的登录会话");
    return parsed.data.token;
  }

  private async list(token: string) {
    const response = await this.request(listPath, {}, token);
    if (response.status === 401) return undefined;
    const parsed = websiteInquiryList.safeParse(
      await this.readJson(response, "读取网站留言"),
    );
    if (!parsed.success) {
      const [section, index, field] = parsed.error.issues[0].path;
      const location =
        section === "inquiries" && typeof index === "number"
          ? `第 ${index + 1} 条${typeof field === "string" ? "的 " + field + " 字段" : ""}`
          : section === "summary"
            ? "留言统计"
            : "列表结构";
      throw new Error(
        `网站返回了无法识别的留言数据（${location}）。请刷新重试，其他网站功能仍可使用。`,
      );
    }
    return parsed.data;
  }

  private async request(
    path: string,
    init: RequestInit,
    token?: string,
    description?: string,
    timeout = 12000,
  ) {
    const signal = AbortSignal.timeout(timeout);
    try {
      return await this.fetchWebsite(`${websiteApiOrigin}${path}`, {
        ...init,
        headers: {
          Accept: "application/json",
          ...(typeof init.body === "string"
            ? { "Content-Type": "application/json" }
            : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        signal,
      });
    } catch (error) {
      const step =
        description ??
        (path === loginPath
          ? "连接网站登录接口"
          : path === listPath
            ? "读取网站留言"
            : "同步网站留言状态");
      const timedOut =
        signal.aborted ||
        (error instanceof Error &&
          /ERR_(?:CONNECTION_)?TIMED_OUT/.test(error.message));
      throw new Error(
        `${step}${timedOut ? "超时" : "失败"}，请检查网络或系统代理后重试`,
      );
    }
  }

  private checkResponse(response: Response, step = "同步网站留言状态") {
    if (response.ok) return;
    if (response.status === 429)
      throw new Error(
        step === "网站密码验证"
          ? "网站后台登录尝试过多，请等待约 15 分钟后重试（HTTP 429）"
          : "网站请求过于频繁，请稍后重试（HTTP 429）",
      );
    if (response.status === 403)
      throw new Error(`${step}被网站拒绝（HTTP 403）`);
    throw new Error(`${step}失败（HTTP ${response.status}）`);
  }

  private async readJson(response: Response, step: string): Promise<unknown> {
    this.checkResponse(response, step);
    try {
      return await response.json();
    } catch {
      throw new Error(`${step}时无法读取网站后台响应，请重试`);
    }
  }
}
