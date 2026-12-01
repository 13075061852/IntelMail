import {
  gmailQuery,
  type MailSearch,
  type MailSearchResult,
} from "../shared/mail-search.js";
import { cleanMailTemplateMarkers } from "../shared/mail-template.js";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readdir, stat, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { z } from "zod";
import { load } from "cheerio";
import type { Store } from "./store.js";
import { GmailFailure, type GmailMail } from "./mail-types.js";
import type { SystemProxyResolver } from "./mail-network.js";
import { parseSystemProxy } from "./mail-network.js";
import { recentMailboxLimit, type GmailStatus, type InboxMessage } from "../shared/gmail.js";
import { log } from "../shared/domain.js";

export const CODEX_GMAIL_ID = "connector_2128aebfecb84f64a069897515042a44";
const ACCOUNT = "codex-gmail:account";
const READ_TOOLS = ["get_profile", "search_emails", "read_email"];
const profileSchema = z.object({ email: z.string().email() });
const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/);
export interface CodexTransport {
  request(method: string, params: unknown): Promise<any>;
  close(): void;
}
export type CodexFactory = (
  executable: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  stopped: () => void,
) => CodexTransport;
export class CodexRpc implements CodexTransport {
  private process: ChildProcessWithoutNullStreams;
  private pending = new Map<
    number,
    {
      resolve: (value: any) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private sequence = 0;
  private closed = false;
  private initialAccountNotification = false;
  constructor(
    executable: string,
    cwd: string,
    env: NodeJS.ProcessEnv,
    private stopped: () => void,
  ) {
    this.process = spawn(
      executable,
      [
        "app-server",
        "--stdio",
        "--enable",
        "apps",
        "--disable",
        "hooks",
        "--config",
        "mcp_servers={}",
      ],
      { cwd, env, windowsHide: true, stdio: "pipe" },
    );
    let buffered = "";
    this.process.stdout.setEncoding("utf8");
    this.process.stdout.on("data", (chunk: string) => {
      buffered += chunk;
      if (buffered.length > 16 * 1024 * 1024) {
        this.close();
        return;
      }
      let end: number;
      while ((end = buffered.indexOf("\n")) >= 0) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        let message: any;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.id !== undefined && message.method) {
          this.process.stdin.write(
            JSON.stringify({
              id: message.id,
              error: {
                code: -32601,
                message:
                  "IntelMail does not grant shell, filesystem, approval or arbitrary tool execution",
              },
            }) + "\n",
          );
          continue;
        }
        const p = this.pending.get(message.id);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(message.id);
          if (message.error)
            p.reject(
              new GmailFailure(
                "Codex 连接请求未完成，请检查 Codex 登录和 Gmail 插件授权",
              ),
            );
          else p.resolve(message.result);
        } else if (message.method === "account/updated") {
          // Codex emits its initial account snapshot after initialize; that is not an account switch.
          if (!this.initialAccountNotification)
            this.initialAccountNotification = true;
          else this.close();
        } else if (message.method === "account/loggedOut") this.close();
      }
    });
    // Never forward Codex stderr, token values, tool arguments or message content to logs.
    this.process.stderr.resume();
    this.process.stdin.on("error", () => this.close());
    this.process.on("error", () => this.close());
    this.process.on("exit", () => this.close());
  }
  request(method: string, params: unknown): Promise<any> {
    if (this.closed)
      return Promise.reject(new GmailFailure("Codex 连接已关闭，请重新连接"));
    if (
      ![
        "initialize",
        "app/read",
        "app/installed",
        "mcpServerStatus/list",
        "thread/start",
        "mcpServer/tool/call",
      ].includes(method)
    )
      return Promise.reject(new GmailFailure("不允许的 Codex 请求"));
    const promise = new Promise<any>((resolve, reject) => {
      const id = ++this.sequence,
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new GmailFailure("Codex 请求超时，未自动重试"));
          this.close();
        }, 45000);
      this.pending.set(id, { resolve, reject, timer });
      this.process.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
    return promise.then((result) => {
      if (method === "initialize" && !this.closed)
        this.process.stdin.write(
          JSON.stringify({ method: "initialized" }) + "\n",
        );
      return result;
    });
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new GmailFailure("Codex 连接中断，未自动重试"));
    }
    this.pending.clear();
    this.process.stdin.end();
    this.process.kill();
    try {
      this.stopped();
    } catch {}
  }
}
export async function findCodexExecutable(): Promise<string | undefined> {
  const root = join(
    process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"),
    "OpenAI",
    "Codex",
    "bin",
  );
  try {
    const dirs = await readdir(root, { withFileTypes: true });
    const candidates = await Promise.all(
      dirs
        .filter((d) => d.isDirectory())
        .map(async (d) => {
          const path = join(root, d.name, "codex.exe");
          try {
            return { path, time: (await stat(path)).mtimeMs };
          } catch {
            return undefined;
          }
        }),
    );
    return candidates
      .filter((v): v is { path: string; time: number } => !!v)
      .sort((a, b) => b.time - a.time)[0]?.path;
  } catch {
    return undefined;
  }
}
export function codexEnvironment(
  proxy?: string,
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const allowed = [
    "PATH",
    "SystemRoot",
    "WINDIR",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
    "TEMP",
    "TMP",
    "HOME",
    "COMSPEC",
    "PATHEXT",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "SystemDrive",
  ];
  const env: NodeJS.ProcessEnv = {};
  for (const key of allowed) {
    const actual = Object.keys(source).find(
      (k) => k.toLowerCase() === key.toLowerCase(),
    );
    if (actual) env[actual] = source[actual];
  }
  env.CODEX_HOME = join(homedir(), ".codex");
  if (proxy) {
    env.HTTPS_PROXY = proxy;
    env.HTTP_PROXY = proxy;
    env.ALL_PROXY = proxy;
    env.NO_PROXY = "localhost,127.0.0.1,::1";
  }
  return env;
}
export function codexResult(result: any): any {
  if (!result || result.isError)
    throw new GmailFailure(
      "Codex Gmail 未完成请求，请检查插件连接或在 Codex 中完成授权",
    );
  if (result.structuredContent != null) return result.structuredContent;
  const text = result.content?.find(
    (c: any) => c.type === "text" && typeof c.text === "string",
  )?.text;
  if (!text || text.length > 8 * 1024 * 1024)
    throw new GmailFailure("Codex Gmail 返回格式无效或邮件过大");
  try {
    return JSON.parse(text);
  } catch {
    throw new GmailFailure("Codex Gmail 返回格式不受支持");
  }
}
export function cleanPlainMailText(value: string) {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/\[image:\s*[^\]]*\]/gi, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
// Presentational attributes and scoped CSS keep table-based mail layouts intact.
const mailAttributes = new Set([
  "href",
  "src",
  "title",
  "alt",
  "colspan",
  "rowspan",
  "dir",
  "lang",
  "style",
  "class",
  "id",
  "align",
  "valign",
  "width",
  "height",
  "bgcolor",
  "border",
  "cellpadding",
  "cellspacing",
  "color",
  "face",
  "size",
  "scope",
  "role",
  "aria-label",
  "aria-hidden",
]);
const blockedCss =
  /expression\s*\(|javascript\s*:|vbscript\s*:|behavior\s*:|-moz-binding|@import|position\s*:\s*fixed/i;
/** Keep mail CSS but drop anything that could fetch remote resources or execute. */
function cleanMailCss(value: string) {
  const css = value
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/url\s*\([^)]*\)/gi, "none")
    .replace(/@import[^;]*;?/gi, "")
    .trim();
  if (!css || blockedCss.test(css) || blockedCss.test(css.replace(/\s+/g, "")))
    return "";
  return css.slice(0, 20000);
}
export function sanitizeMailHtml(value: string) {
  const $ = load(cleanMailTemplateMarkers(value));
  const headCss = $("head style")
    .map((_, node: any) => String($(node).text()))
    .get()
    .join("\n");
  $(
    "script,iframe,object,embed,noscript,svg,head,meta,link,base,form,input,button,textarea,select,[hidden]",
  ).remove();
  $("*").each((_, node: any) => {
    for (const name of Object.keys(node.attribs ?? {})) {
      const key = name.toLowerCase();
      if (!mailAttributes.has(key)) {
        $(node).removeAttr(name);
        continue;
      }
      const raw = String($(node).attr(name) ?? "");
      if (key === "src") {
        // Only keep HTTPS images and supported inline raster images.
        if (
          !/^(https:\/\/|data:image\/(?:png|jpe?g|gif|webp);base64,)/i.test(
            raw.trim(),
          )
        )
          $(node).removeAttr(name);
      } else if (key === "style") {
        const css = cleanMailCss(raw);
        if (css) $(node).attr("style", css);
        else $(node).removeAttr(name);
      } else if (key === "width" || key === "height") {
        if (!/^\d{1,5}(?:px|%)?$/i.test(raw.trim())) $(node).removeAttr(name);
      }
    }
    const href = $(node).attr("href");
    if (href && !/^(https?:|mailto:)/i.test(href)) $(node).removeAttr("href");
    if (href) {
      $(node).attr("target", "_blank");
      $(node).attr("rel", "noopener noreferrer");
    }
  });
  $("style").each((_, node: any) => {
    const css = cleanMailCss(String($(node).text()));
    if (css) $(node).text(css);
    else $(node).remove();
  });
  const scoped = cleanMailCss(headCss);
  const body = $("body").html() || $.root().html() || "";
  return scoped ? `<style>${scoped}</style>${body}` : body;
}
export function cleanHtmlMailText(value: string) {
  const $ = load(cleanMailTemplateMarkers(value));
  $("script,style,iframe,object,noscript,svg,head,img,[hidden]").remove();
  $("a").each((_, node) => {
    const link = $(node).attr("href") || "";
    if (!$(node).text().trim() && /^https?:\/\//i.test(link))
      $(node).text(link);
  });
  $("br").replaceWith("\n");
  $("p,div,section,article,header,footer,li,tr,h1,h2,h3,h4,blockquote").append(
    "\n\n",
  );
  return $.root()
    .text()
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
export function codexMessage(raw: any, full = false): InboxMessage {
  const id = idSchema.parse(raw.id);
  const headers = Array.isArray(raw.payload?.headers)
    ? raw.payload.headers
    : [];
  const header = (name: string) =>
    String(
      headers.find((h: any) => String(h.name).toLowerCase() === name)?.value ||
        "",
    );
  const labels = raw.label_ids ?? raw.labels;
  if (
    !Array.isArray(labels) ||
    !labels.every((label: unknown) => typeof label === "string")
  )
    throw new GmailFailure("邮件缺少有效的已读状态，请刷新收件箱");
  const message: InboxMessage = {
    id,
    messageId: header("message-id") || undefined,
    from: String(raw.from_ || header("from")),
    to: header("to") || (typeof raw.to === "string" ? raw.to : undefined),
    inReplyTo:
      String(raw.in_reply_to || header("in-reply-to") || "") || undefined,
    references: header("references").split(/\s+/).filter(Boolean),
    threadId: typeof raw.thread_id === "string" ? raw.thread_id : undefined,
    replyTo: String(raw.reply_to || header("reply-to") || "") || undefined,
    subject: String(raw.subject || header("subject") || "（无主题）"),
    date: String(raw.email_ts || header("date") || ""),
    snippet: String(raw.snippet || ""),
    unread: Array.isArray(labels) && labels.includes("UNREAD"),
  };
  if (full) {
    const plain: string[] = [],
      html: string[] = [];
    const attachmentNames: string[] = [];
    const walk = (p: any, depth = 0) => {
      if (!p || depth > 20) return;
      if (typeof p.filename === "string" && p.filename) { attachmentNames.push(p.filename); return; }
      const mime = String(p.mime_type || "");
      let text = p.body?.content;
      if (
        typeof text !== "string" &&
        typeof p.body?.base64_url_content === "string"
      )
        text = Buffer.from(p.body.base64_url_content, "base64url").toString(
          "utf8",
        );
      if (typeof text === "string") {
        if (mime === "text/plain") plain.push(text);
        else if (mime === "text/html") html.push(text);
      }
      if (Array.isArray(p.parts))
        p.parts.forEach((part: any) => walk(part, depth + 1));
    };
    walk(raw.payload);
    if (attachmentNames.length) message.attachmentNames = attachmentNames;
    const safeHtml = html.length ? sanitizeMailHtml(html.join("\n")) : "";
    const htmlText = safeHtml ? cleanHtmlMailText(safeHtml) : "";
    const plainText = plain.length ? cleanPlainMailText(plain.join("\n")) : "";
    if (safeHtml && htmlText) message.htmlBody = safeHtml.slice(0, 300000);
    message.body = (htmlText || plainText || message.snippet).slice(0, 200000);
  }
  return message;
}
export class CodexGmailService {
  private client?: CodexTransport;
  private session?: {
    read: string;
    tools: any[];
    write?: string;
    state?: string;
  };
  private executable?: string;
  private connected = false;
  private connecting = false;
  private users = 0;
  private error?: string;
  private generation = 0;
  constructor(
    private store: Pick<
      Store,
      "secret" | "setSecret" | "deleteSecret" | "mutate"
    >,
    private directory: string,
    private resolver: SystemProxyResolver,
    private changed: () => void,
    private factory: CodexFactory = (exe, cwd, env, stopped) =>
      new CodexRpc(exe, cwd, env, stopped),
    private discover: () => Promise<string | undefined> = findCodexExecutable,
  ) {}
  async detect() {
    this.executable = await this.discover();
    this.changed();
  }
  supportsPush() {
    return false;
  }

  status(): GmailStatus {
    let email: string | undefined;
    try {
      const value = this.store.secret(ACCOUNT);
      if (value) email = profileSchema.parse(JSON.parse(value)).email;
    } catch {}
    return {
      configured: !!this.executable,
      connected: this.connected,
      email,
      provider: "codex",
      codexAvailable: !!this.executable,
      connectionRevision: this.generation,
      readStateSupported:
        this.connected &&
        !!this.session?.tools.some(
          (t) => t.name === "batch_modify_email" && t.isEnabled,
        ),
      flow: this.connecting ? "authorizing" : this.error ? "error" : "idle",
      error: this.error,
    };
  }
  private pause() {
    this.store.mutate((s) => {
      s.queuePaused = true;
    });
  }
  private stop() {
    this.generation++;
    const client = this.client;
    this.client = undefined;
    this.session = undefined;
    this.connected = false;
    client?.close();
  }
  close() {
    this.stop();
  }
  cancel() {
    this.connecting = false;
    this.error = undefined;
    this.stop();
    this.changed();
  }
  private async thread(mode: "read" | "send" | "state" = "read") {
    if (!this.client || !this.session)
      throw new GmailFailure("请先连接 Codex Gmail", 401);
    const tools = Object.fromEntries(
      this.session.tools.map((t) => [
        t.name,
        {
          enabled:
            READ_TOOLS.includes(t.name) ||
            (mode === "send" && t.name === "send_email") ||
            (mode === "state" && t.name === "batch_modify_email"),
        },
      ]),
    );
    const result = await this.client.request("thread/start", {
      cwd: this.directory,
      ephemeral: true,
      sandbox: "read-only",
      approvalPolicy: "untrusted",
      environments: [],
      config: {
        "features.hooks": false,
        "features.shell_tool": false,
        "features.unified_exec": false,
        mcp_servers: {},
        apps: {
          _default: { enabled: false },
          [CODEX_GMAIL_ID]: { enabled: true, tools },
        },
      },
    });
    if (typeof result?.thread?.id !== "string")
      throw new GmailFailure("Codex 未创建受限邮箱会话");
    return result.thread.id as string;
  }
  async connect(savedEmail?: string) {
    if (this.connecting || this.users)
      throw new GmailFailure("邮箱正在处理请求，请稍后再试");
    if (!savedEmail) this.pause();
    this.stop();
    this.connecting = true;
    this.error = undefined;
    this.changed();
    const generation = this.generation;
    try {
      this.executable = await this.discover();
      if (!this.executable)
        throw new GmailFailure(
          "未找到本机 Codex，请先安装 Codex 并在其中连接 Gmail 插件",
        );
      await mkdir(this.directory, { recursive: true });
      const route = parseSystemProxy(
        await this.resolver("https://chatgpt.com/"),
      );
      const client = this.factory(
        this.executable,
        this.directory,
        codexEnvironment(route.proxyUrl),
        () => {
          if (this.client !== client) return;
          this.client = undefined;
          this.session = undefined;
          this.connected = false;
          this.connecting = false;
          this.error = "Codex 连接已关闭或账号发生变化，请重新连接";
          this.generation++;
          this.changed();
        },
      );
      this.client = client;
      await client.request("initialize", {
        clientInfo: {
          name: "intelmail",
          title: "IntelMail Gmail adapter",
          version: "0.1.0",
        },
        capabilities: { experimentalApi: true },
      });
      const installed = await client.request("app/installed", {
        forceRefresh: true,
      });
      if (
        !installed.apps?.some(
          (a: any) => a.id === CODEX_GMAIL_ID && a.enabled && a.callable,
        )
      )
        throw new GmailFailure("请先在 Codex 中安装 Gmail 插件并完成邮箱授权");
      const metadata = await client.request("app/read", {
        appIds: [CODEX_GMAIL_ID],
        includeTools: true,
      });
      const tools = metadata.apps?.find(
        (a: any) => a.id === CODEX_GMAIL_ID,
      )?.toolSummaries;
      if (
        !Array.isArray(tools) ||
        !READ_TOOLS.every((name) =>
          tools.some(
            (t) => t.name === name && t.isReadOnly === true && t.isEnabled,
          ),
        )
      )
        throw new GmailFailure(
          "Codex Gmail 缺少受支持的只读工具，请更新插件后重试",
        );
      this.session = { read: "", tools };
      this.session.read = await this.thread();
      const profile = profileSchema.parse(
        await this.invoke("get_profile", {}, this.session.read),
      );
      if (generation !== this.generation || this.client !== client) {
        // The app-server exited or was replaced mid-setup: never leave the UI
        // stuck on "连接中" without an explanation.
        this.connecting = false;
        this.changed();
        return;
      }
      if (savedEmail && (profile.email.toLowerCase() !== savedEmail.toLowerCase() ||
          this.status().email?.toLowerCase() !== savedEmail.toLowerCase()))
        throw new GmailFailure("Codex Gmail 登录邮箱已变化，请重新连接");
      if (!savedEmail) {
        this.store.setSecret(ACCOUNT, JSON.stringify(profile));
        this.store.mutate((s) => {
          s.queuePaused = true;
          s.settings.mailTransport = "codex-gmail";
          s.settings.inboxProvider = "codex-gmail";
          log(s, "Codex Gmail 已连接", profile.email);
        });
      }
      this.connected = true;
      this.connecting = false;
      this.error = undefined;
      this.changed();
    } catch (e) {
      if (generation !== this.generation) return;
      this.stop();
      this.connecting = false;
      this.error =
        e instanceof GmailFailure
          ? e.message
          : "Codex Gmail 连接未完成，请检查 Codex 登录和插件授权";
      this.changed();
      throw new GmailFailure(this.error);
    }
  }
  private async invoke(tool: string, args: unknown, thread: string) {
    if (
      ![
        "get_profile",
        "search_emails",
        "read_email",
        "send_email",
        "batch_modify_email",
      ].includes(tool) ||
      !this.client
    )
      throw new GmailFailure("不允许的 Gmail 插件操作");
    const result = await this.client.request("mcpServer/tool/call", {
      threadId: thread,
      server: "codex_apps",
      tool: "gmail." + tool,
      arguments: args,
    });
    return codexResult(result);
  }
  private async use<T>(
    work: (session: NonNullable<CodexGmailService["session"]>) => Promise<T>,
  ): Promise<T> {
    if (!this.connected || !this.session || this.connecting)
      throw new GmailFailure("请先连接 Codex Gmail", 401);
    this.users++;
    try {
      return await work(this.session);
    } catch (e) {
      if (e instanceof GmailFailure) throw e;
      throw new GmailFailure("Codex Gmail 返回数据无效，请重新连接");
    } finally {
      this.users--;
    }
  }
  private async checkProfile(
    session: NonNullable<CodexGmailService["session"]>,
  ) {
    const profile = profileSchema.parse(
      await this.invoke("get_profile", {}, session.read),
    );
    if (profile.email !== this.status().email) {
      this.stop();
      this.error = "Codex 中的 Gmail 账号已更换，请重新连接";
      this.changed();
      throw new GmailFailure(this.error, 401);
    }
    return profile;
  }
  async verify() {
    return this.use(async (session) => {
      await this.checkProfile(session);
      return true;
    });
  }
  private async searchFolder(label: "INBOX" | "SENT", limit: number) {
    const size = Math.min(Math.max(Math.trunc(limit) || 20, 1), 200);
    return this.use(async (session) => {
      await this.checkProfile(session);
      const result = await this.invoke(
        "search_emails",
        { query: "", label_ids: [label], max_results: size },
        session.read,
      );
      if (!Array.isArray(result.emails))
        throw new GmailFailure("插件邮件列表格式不受支持");
      return result.emails
        .slice(0, size)
        .map((mail: any) => codexMessage(mail));
    });
  }
  async search(input: MailSearch): Promise<MailSearchResult> {
    return this.use(async (session) => {
      await this.checkProfile(session);
      const result = await this.invoke(
        "search_emails",
        {
          query: gmailQuery(input),
          label_ids: [input.folder === "sent" ? "SENT" : "INBOX"],
          max_results: 200,
        },
        session.read,
      );
      if (!Array.isArray(result.emails))
        throw new GmailFailure("插件邮件列表格式不受支持");
      return {
        messages: result.emails
          .slice(0, 200)
          .map((mail: any) => codexMessage(mail)),
        limited: result.emails.length >= 200,
      };
    });
  }
  async inbox(limit = 20) {
    return this.searchFolder("INBOX", limit);
  }
  async checkSavedInbox(email: string) {
    if (!this.status().connected) await this.connect(email);
    return this.inbox(recentMailboxLimit);
  }
  async sent(limit = 20) {
    return this.searchFolder("SENT", limit);
  }
  async readMessage(id: string, expectedEmail?: string) {
    id = idSchema.parse(id);
    return this.use(async (session) => {
      await this.checkProfile(session);
      if (expectedEmail && this.status().email?.toLowerCase() !== expectedEmail)
        throw new GmailFailure("此 Codex Gmail 邮箱已切换");
      const message = codexMessage(
        await this.invoke(
          "read_email",
          { message_id: id, format: "full" },
          session.read,
        ),
        true,
      );
      if (message.id !== id)
        throw new GmailFailure("返回的邮件与选择不一致，请刷新后重试");
      return message;
    });
  }
  private async confirmLabels(
    session: NonNullable<CodexGmailService["session"]>,
    ids: string[],
  ) {
    const confirmed = new Map<string, boolean>();
    try {
      // One search covers the inbox window, so a bulk change needs one check.
      const result = await this.invoke(
        "search_emails",
        { query: "", label_ids: ["INBOX"], max_results: 100 },
        session.read,
      );
      if (Array.isArray(result.emails))
        for (const mail of result.emails) {
          const message = codexMessage(mail);
          confirmed.set(message.id, message.unread);
        }
    } catch {
      /* Fall back to per-message confirmation below. */
    }
    for (const id of ids.filter((value) => !confirmed.has(value))) {
      const raw = await this.invoke(
        "read_email",
        { message_id: id, format: "minimal" },
        session.read,
      );
      if (!Array.isArray(raw?.labels ?? raw?.label_ids)) continue;
      const message = codexMessage(raw);
      if (message.id === id) confirmed.set(id, message.unread);
    }
    return confirmed;
  }
  /** One batched label write plus one confirmation, instead of a call per mail. */
  async deleteMessage(_id: string): Promise<{ id: string }> {
    throw new GmailFailure(
      "当前 Codex Gmail 通道不支持删除邮件，请在 Gmail 中删除",
    );
  }
  async setUnreadMany(values: string[], unread: boolean) {
    const ids = [...new Set(values.map((id) => idSchema.parse(id)))];
    if (!ids.length) throw new GmailFailure("请选择要标记的邮件");
    if (ids.length > 200) throw new GmailFailure("一次最多标记 200 封邮件");
    return this.use(async (session) => {
      if (
        !session.tools.some(
          (t) => t.name === "batch_modify_email" && t.isEnabled,
        )
      )
        throw new GmailFailure(
          "当前插件未开放已读状态修改，请在 Gmail 中修改后同步",
        );
      await this.checkProfile(session);
      if (!session.state) session.state = await this.thread("state");
      // Only UNREAD is ever touched: no archive, delete or other label capability.
      for (let index = 0; index < ids.length; index += 100)
        await this.invoke(
          "batch_modify_email",
          {
            message_ids: ids.slice(index, index + 100),
            add_labels: unread ? ["UNREAD"] : [],
            remove_labels: unread ? [] : ["UNREAD"],
          },
          session.state,
        );
      const confirmed = await this.confirmLabels(session, ids);
      const stale = ids.filter((id) => confirmed.get(id) !== unread);
      if (stale.length)
        throw new GmailFailure(
          `${stale.length} 封邮件的已读状态尚未同步，请刷新收件箱核查`,
        );
      return { ids, unread };
    });
  }
  async setUnread(id: string, unread: boolean) {
    const result = await this.setUnreadMany([id], unread);
    return { id: result.ids[0], unread: result.unread };
  }
  async send(mail: GmailMail) {
    return this.use(async (session) => {
      try {
        const profile = await this.checkProfile(session);
        if (profile.email !== mail.from || profile.email !== this.status().email)
          throw new GmailFailure("发件账号与 Codex Gmail 不一致，请重新连接", 401);
        if (!session.tools.some((t) => t.name === "send_email" && t.isEnabled))
          throw new GmailFailure("Codex Gmail 未允许发信，请检查插件权限", 401);
        if (!session.write) session.write = await this.thread("send");
      } catch (error) {
        if (error instanceof GmailFailure)
          throw new GmailFailure(error.message, error.responseCode, true);
        throw new GmailFailure("无法建立 Codex Gmail 发件会话，请重新连接", undefined, true);
      }
      // Only Mailer's approved-version queue can reach this method. Never expose a generic tool/send IPC.
      const result = await this.invoke(
        "send_email",
        {
          to: mail.to,
          subject: mail.subject,
          from_address: mail.from,
          ...(mail.replyMessageId
            ? { reply_message_id: idSchema.parse(mail.replyMessageId) }
            : {}),
          cc: "",
          bcc: "",
          payload: {
            mime_type: mail.html ? "text/html" : "text/plain",
            charset: "UTF-8",
            body: { content: mail.html || mail.text },
          },
          response_fields: ["id", "thread_id"],
        },
        session.write,
      );
      if (typeof result?.id !== "string" || !result.id)
        throw new GmailFailure(
          "插件未确认发送结果，请核查 Gmail 已发送记录，勿直接重试",
        );
      return result;
    });
  }
  disconnect() {
    if (this.users || this.connecting)
      throw new GmailFailure("邮箱正在处理请求，请稍后再试");
    this.stop();
    this.store.deleteSecret(ACCOUNT);
    this.error = undefined;
    this.store.mutate((s) => {
      s.queuePaused = true;
      if (s.settings.mailTransport === "codex-gmail")
        s.settings.mailTransport = "smtp";
      if (s.settings.inboxProvider === "codex-gmail")
        s.settings.inboxProvider = undefined;
      log(
        s,
        "Codex Gmail 本地适配已断开",
        "未登出 Codex，未撤销或删除 Google 邮件",
      );
    });
    this.changed();
  }
}
