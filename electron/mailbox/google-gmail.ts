import {
  gmailQuery,
  type MailSearch,
  type MailSearchResult,
} from "../../shared/mail/search.js";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { shell } from "electron";
import type { gmail_v1 } from "@googleapis/gmail";
import {
  CodeChallengeMethod,
  OAuth2Client,
  type Credentials,
} from "google-auth-library";
import type { PubSub, Subscription, Message } from "@google-cloud/pubsub";
import type { Store } from "../store.js";
import { log } from "../../shared/domain.js";
import { GmailFailure, type GmailMail } from "../mail/types.js";
import { encodeGmailMessage } from "../mail/google-send.js";
import {
  recentMailboxLimit,
  type GmailStatus,
  type InboxMessage,
} from "../../shared/mail/gmail.js";
import {
  GOOGLE_ACCOUNTS_SECRET,
  GOOGLE_ACTIVE_SECRET,
  LEGACY_GOOGLE_HISTORY_SECRET,
  LEGACY_GOOGLE_TOKEN_SECRET,
  googleHistorySecret,
  googleTokenSecret,
  normalizeGoogleEmail,
  parseGoogleAccounts,
  parseGoogleBundle,
  parseGooglePush,
  parseOAuthClient,
  parsePubsubKey,
} from "../../shared/mail/google-mailbox.js";
import {
  BUILTIN_OAUTH_CLIENT,
  BUILTIN_PUBSUB_KEY,
} from "../../shared/mail/google-builtin-credentials.js";

const SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.send",
];
const OAUTH_SECRET = "google-oauth-client";
const PUBSUB_SECRET = "google-pubsub-key";
const OAUTH_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_PROJECT = "my-project-intelmail";
const SUBSCRIPTION = "intelmail-gmail-pull";

function readTextFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return;
  }
}
/** Gmail watch expires after 7 days; renew well before that. */
const WATCH_RENEW_MS = 6 * 60 * 60 * 1000;
const WATCH_LIFETIME_MS = 6 * 24 * 60 * 60 * 1000;

type GoogleAccount = {
  email: string;
  client: OAuth2Client;
  gmail: gmail_v1.Gmail;
  historyId?: string;
  watchExpiresAt?: number;
  lastVerifiedAt?: number;
};

function message(raw: gmail_v1.Schema$Message): InboxMessage {
  const headers = Object.fromEntries(
    (raw.payload?.headers ?? []).map((h) => [
      String(h.name).toLowerCase(),
      String(h.value ?? ""),
    ]),
  );
  return {
    id: String(raw.id),
    messageId: headers["message-id"] || undefined,
    from: headers.from || "",
    to: headers.to || undefined,
    replyTo: headers["reply-to"] || undefined,
    inReplyTo: headers["in-reply-to"] || undefined,
    references: headers.references?.split(/\s+/),
    threadId: raw.threadId || undefined,
    subject: headers.subject || "（无主题）",
    date:
      headers.date ||
      new Date(Number(raw.internalDate || Date.now())).toISOString(),
    snippet: String(raw.snippet || ""),
    unread: (raw.labelIds || []).includes("UNREAD"),
  };
}

function parseJson(value: string | undefined): Credentials | undefined {
  if (!value) return;
  try {
    const stored: unknown = JSON.parse(value);
    if (stored && typeof stored === "object" && !Array.isArray(stored))
      return stored as Credentials;
    return undefined;
  } catch {
    return;
  }
}

export class GoogleGmailService {
  /** One entry per authorized mailbox; tokens stay in encrypted secrets. */
  private accounts = new Map<string, GoogleAccount>();
  private activeEmail?: string;
  private pubsub?: PubSub;
  private subscription?: Subscription;
  private connected = false;
  private error?: string;
  private generation = 0;
  private connecting = false;
  private cancelAuth?: () => void;
  private loading?: Promise<void>;
  private renewTimer?: ReturnType<typeof setInterval>;
  private onChange?: (mailbox?: string) => void;
  constructor(
    private store: Pick<
      Store,
      "secret" | "setSecret" | "deleteSecret" | "mutate"
    >,
    onChange?: (mailbox?: string) => void,
  ) {
    this.onChange = onChange;
  }
  /** Credentials imported in the app win over machine-specific legacy files. */
  private oauthConfig() {
    const saved = parseOAuthClient(this.store.secret(OAUTH_SECRET));
    if (saved) return saved;
    const fromEnv = process.env.INTELMAIL_GOOGLE_OAUTH_CLIENT;
    if (fromEnv) {
      const fields = parseOAuthClient(readTextFile(fromEnv));
      if (fields) return fields;
    }
    // Built in, so a new computer needs no file import at all.
    const builtin = parseOAuthClient(BUILTIN_OAUTH_CLIENT);
    if (builtin) return builtin;
    throw new GmailFailure(
      "尚未配置 Google OAuth 客户端，请先导入 Google Cloud 下载的客户端 JSON",
    );
  }
  oauthConfigured() {
    try {
      this.oauthConfig();
      return true;
    } catch {
      return false;
    }
  }
  /** Push is optional; without a service account the inbox simply polls. */
  private pubsubConfig(): {
    projectId: string;
    keyFilename?: string;
    credentials?: { client_email: string; private_key: string };
  } | void {
    const saved = parsePubsubKey(this.store.secret(PUBSUB_SECRET));
    if (saved) return saved;
    const override = process.env.INTELMAIL_GOOGLE_PUBSUB_KEY;
    if (override) {
      const file = parsePubsubKey(readTextFile(override));
      if (file) return { projectId: file.projectId, keyFilename: override };
    }
    const builtin = parsePubsubKey(BUILTIN_PUBSUB_KEY);
    if (builtin) return builtin;
  }
  pushConfigured() {
    return !!this.pubsubConfig();
  }
  /** Import a single unified JSON (oauth + pubsub) or either standalone Google JSON. */
  importBundle(text: string): { oauth: boolean; pubsub: boolean } {
    const bundle = parseGoogleBundle(text);
    if (!bundle)
      throw new GmailFailure(
        "这不是有效的 Google 配置文件，请选择桌面上的 IntelMail-Google-Credentials.json 或 Google Cloud 下载的 JSON 文件",
      );
    if (bundle.oauth) {
      this.store.setSecret(OAUTH_SECRET, JSON.stringify(bundle.oauth));
    }
    if (bundle.pubsubRaw) {
      this.store.setSecret(PUBSUB_SECRET, bundle.pubsubRaw);
    }
    this.error = undefined;
    if (bundle.pubsubRaw && this.connected) {
      void this.startPull()
        .then(async () => {
          for (const account of this.accounts.values()) {
            await this.watch(account.email);
          }
          this.startRenewal();
        })
        .catch(() => {});
    }
    this.changed();
    return { oauth: Boolean(bundle.oauth), pubsub: Boolean(bundle.pubsubRaw) };
  }
  /** Store only the two OAuth fields; unrelated download metadata is dropped. */
  importOAuthClient(text: string) {
    const bundle = parseGoogleBundle(text);
    if (!bundle?.oauth)
      throw new GmailFailure(
        "这不是有效的 OAuth 客户端 JSON，请选择从 Google Cloud 下载的 client_secret 文件或统一配置文件",
      );
    this.store.setSecret(OAUTH_SECRET, JSON.stringify(bundle.oauth));
    if (bundle.pubsubRaw) {
      this.store.setSecret(PUBSUB_SECRET, bundle.pubsubRaw);
    }
    this.error = undefined;
    this.changed();
    return true;
  }
  importPubsubKey(text: string) {
    const bundle = parseGoogleBundle(text);
    if (!bundle?.pubsubRaw)
      throw new GmailFailure(
        "这不是有效的服务账号密钥 JSON，请选择 Pub/Sub 读取服务账号的密钥文件或统一配置文件",
      );
    if (bundle.oauth) {
      this.store.setSecret(OAUTH_SECRET, JSON.stringify(bundle.oauth));
    }
    this.store.setSecret(PUBSUB_SECRET, bundle.pubsubRaw);
    if (this.connected) {
      void this.startPull()
        .then(async () => {
          for (const account of this.accounts.values()) {
            await this.watch(account.email);
          }
          this.startRenewal();
        })
        .catch(() => {});
    }
    this.changed();
    return true;
  }
  status(): GmailStatus {
    const active = this.active();
    const saved = this.savedEmails();
    const activeEmail =
      this.activeEmail ??
      (normalizeGoogleEmail(this.store.secret(GOOGLE_ACTIVE_SECRET) ?? "") ||
        saved[0]);
    return {
      configured: true,
      connected: this.connected && !!active,
      email: active?.email,
      provider: "google",
      connectionRevision: this.generation,
      readStateSupported: this.connected,
      flow: this.connecting ? "authorizing" : this.error ? "error" : "idle",
      error: this.error,
      googleAccounts: [...new Set([...saved, ...this.accounts.keys()])].map(
        (email) => {
          const expires = this.accounts.get(email)?.watchExpiresAt;
          return {
            email,
            active: email === activeEmail,
            ...(expires
              ? { watchExpiresAt: new Date(expires).toISOString() }
              : {}),
          };
        },
      ),
      oauthConfigured: this.oauthConfigured(),
      pushConfigured: this.pushConfigured(),
    };
  }
  supportsPush() {
    return this.connected && !!this.subscription;
  }
  private active() {
    return this.activeEmail ? this.accounts.get(this.activeEmail) : undefined;
  }
  private changed() {
    this.onChange?.();
  }
  private async clientFor(credentials: Credentials) {
    const installed = this.oauthConfig();
    const client = new OAuth2Client(
      installed.client_id,
      installed.client_secret,
      "http://localhost",
    );
    client.setCredentials(credentials);
    return client;
  }
  /** Rebuild an account from its stored token; undefined when the token is gone. */
  private async ensureAccount(
    email: string,
  ): Promise<GoogleAccount | undefined> {
    const key = normalizeGoogleEmail(email);
    const existing = this.accounts.get(key);
    if (existing) return existing;
    const token = parseJson(this.store.secret(googleTokenSecret(key)));
    if (!token) return;
    let client;
    try {
      client = await this.clientFor(token);
    } catch {
      // Without an OAuth client the saved token cannot be used yet; keep it.
      return;
    }
    client.on("tokens", (tokens: object) =>
      this.store.setSecret(
        googleTokenSecret(key),
        JSON.stringify({ ...(client.credentials || {}), ...tokens }),
      ),
    );
    const { gmail } = await import("@googleapis/gmail");
    const registered = this.accounts.get(key);
    if (registered) return registered;
    const account: GoogleAccount = {
      email: key,
      client,
      gmail: gmail({ version: "v1", auth: client }),
      ...(this.store.secret(googleHistorySecret(key))
        ? { historyId: this.store.secret(googleHistorySecret(key)) }
        : {}),
    };
    this.accounts.set(key, account);
    return account;
  }
  /** Restore the saved account list without ever opening a browser. */
  private savedEmails() {
    return parseGoogleAccounts(this.store.secret(GOOGLE_ACCOUNTS_SECRET));
  }
  private loadSaved() {
    this.loading ??= (async () => {
      await Promise.all(
        this.savedEmails().map((email) => this.ensureAccount(email)),
      );
      const saved = normalizeGoogleEmail(
        this.store.secret(GOOGLE_ACTIVE_SECRET) ?? "",
      );
      this.activeEmail = this.accounts.has(saved)
        ? saved
        : [...this.accounts.keys()][0];
    })().catch((error) => {
      this.loading = undefined;
      throw error;
    });
    return this.loading;
  }
  private persist() {
    this.store.setSecret(
      GOOGLE_ACCOUNTS_SECRET,
      JSON.stringify([...this.accounts.keys()]),
    );
    this.store.setSecret(GOOGLE_ACTIVE_SECRET, this.activeEmail ?? "");
  }
  /** A single-token install upgrades to per-account secrets on first use. */
  private async migrateLegacy() {
    const legacy = parseJson(this.store.secret(LEGACY_GOOGLE_TOKEN_SECRET));
    if (!legacy) return;
    try {
      const { gmail: createGmail } = await import("@googleapis/gmail");
      const gmail = createGmail({
        version: "v1",
        auth: await this.clientFor(legacy),
      });
      const profile = await gmail.users.getProfile({ userId: "me" });
      const email = normalizeGoogleEmail(profile.data.emailAddress ?? "");
      if (email) {
        this.store.setSecret(googleTokenSecret(email), JSON.stringify(legacy));
        const history = this.store.secret(LEGACY_GOOGLE_HISTORY_SECRET);
        if (history) this.store.setSecret(googleHistorySecret(email), history);
        this.loading = undefined;
        await this.loadSaved();
        if (!this.activeEmail) this.activeEmail = email;
        this.persist();
      }
    } catch {
      // An expired legacy token just means there is nothing to migrate.
    } finally {
      this.store.deleteSecret(LEGACY_GOOGLE_TOKEN_SECRET);
      this.store.deleteSecret(LEGACY_GOOGLE_HISTORY_SECRET);
    }
  }
  cancel() {
    this.cancelAuth?.();
  }
  private async authorize() {
    if (this.connecting) throw new Error("已有 Google 授权正在进行中");
    this.connecting = true;
    this.error = undefined;
    this.changed();
    try {
      const client = await this.clientFor({});
      const expectedState = randomBytes(24).toString("hex");
      const codeVerifier = randomBytes(32).toString("base64url");
      const codeChallenge = createHash("sha256")
        .update(codeVerifier)
        .digest("base64url");
      let redirectUri = "";
      const code = await new Promise<string>((resolve, reject) => {
        let settled = false;
        const finish = (error?: unknown, authCode?: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (this.cancelAuth === cancel) this.cancelAuth = undefined;
          server.close();
          if (error) reject(error);
          else resolve(authCode!);
        };
        const cancel = () => finish(new Error("已取消 Google 授权"));
        const timer = setTimeout(
          () => finish(new Error("Google 授权超时，请重新点击连接")),
          OAUTH_TIMEOUT_MS,
        );
        const server = createServer((req, res) => {
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          try {
            const url = new URL(req.url || "/", "http://127.0.0.1");
            if (url.pathname === "/favicon.ico") {
              res.statusCode = 204;
              res.end();
              return;
            }
            const returnedError = url.searchParams.get("error");
            if (returnedError)
              throw new Error(`Google 授权未完成（${returnedError}）`);
            const returnedState = url.searchParams.get("state");
            if (!returnedState || returnedState !== expectedState)
              throw new Error("授权状态校验失败，请重试");
            const authCode = url.searchParams.get("code");
            if (!authCode) throw new Error("授权回调缺少 code");
            res.end("IntelMail 授权成功，请返回应用。");
            finish(undefined, authCode);
          } catch (e) {
            res.statusCode = 400;
            res.end("授权失败，请返回 IntelMail 重试。");
            finish(e);
          }
        });
        server.on("error", (err) => finish(err));
        this.cancelAuth = cancel;
        server.listen(0, "localhost", () => {
          const address = server.address();
          if (!address || typeof address === "string")
            return finish(new Error("无法打开本地授权窗口"));
          const { port } = address;
          redirectUri = `http://localhost:${port}`;
          void shell.openExternal(
            client.generateAuthUrl({
              redirect_uri: redirectUri,
              access_type: "offline",
              // Always let the user choose the mailbox, even when one is saved.
              prompt: "select_account consent",
              scope: SCOPES,
              state: expectedState,
              code_challenge: codeChallenge,
              code_challenge_method: CodeChallengeMethod.S256,
            }),
          );
        });
      });
      const token = await client.getToken({
        code,
        redirect_uri: redirectUri,
        codeVerifier,
      });
      client.setCredentials(token.tokens);
      const { gmail: createGmail } = await import("@googleapis/gmail");
      const gmail = createGmail({ version: "v1", auth: client });
      const profile = await gmail.users.getProfile({ userId: "me" });
      const email = normalizeGoogleEmail(profile.data.emailAddress ?? "");
      if (!email) throw new Error("Google 未返回邮箱地址，请重试");
      this.store.setSecret(
        googleTokenSecret(email),
        JSON.stringify(token.tokens),
      );
      client.on("tokens", (tokens: object) =>
        this.store.setSecret(
          googleTokenSecret(email),
          JSON.stringify({ ...(client.credentials || {}), ...tokens }),
        ),
      );
      this.accounts.set(email, {
        email,
        client,
        gmail,
        lastVerifiedAt: Date.now(),
        ...(this.store.secret(googleHistorySecret(email))
          ? { historyId: this.store.secret(googleHistorySecret(email)) }
          : {}),
      });
      this.activeEmail = email;
      await this.watch(email);
      this.connected = true;
      this.generation++;
      await this.startPull();
      this.startRenewal();
      this.persist();
    } catch (e) {
      this.error = e instanceof Error ? e.message : "Google 授权失败";
      throw e;
    } finally {
      this.connecting = false;
      this.changed();
    }
  }
  /** Add or re-authorize a mailbox; always shows Google's account chooser. */
  async addAccount() {
    await this.loadSaved();
    await this.migrateLegacy();
    return this.authorize();
  }
  async connect() {
    this.error = undefined;
    await this.loadSaved();
    await this.migrateLegacy();
    if (!this.accounts.size) return this.authorize();
    await this.reconnect();
  }
  /** Rebuild clients for every saved mailbox and resume push. */
  async restore() {
    this.error = undefined;
    await this.loadSaved();
    await this.migrateLegacy();
    if (!this.accounts.size) {
      this.changed();
      return;
    }
    await this.reconnect();
  }
  private async reconnect() {
    for (const account of this.accounts.values()) {
      if (account.client.credentials?.refresh_token) continue;
      const token = parseJson(
        this.store.secret(googleTokenSecret(account.email)),
      );
      if (token) account.client.setCredentials(token);
    }
    let usable = 0;
    await Promise.all(
      [...this.accounts.values()].map(async (account) => {
        try {
          await account.gmail.users.getProfile({ userId: "me" });
          account.lastVerifiedAt = Date.now();
          usable++;
        } catch (e) {
          const message = e instanceof Error ? e.message : "Google 连接失败";
          // Revoked or deleted credentials are dropped; network errors are not.
          if (
            /invalid_grant|invalid_client|invalid_request|unauthorized|401/i.test(
              message,
            )
          ) {
            this.accounts.delete(account.email);
            this.store.deleteSecret(googleTokenSecret(account.email));
            this.store.deleteSecret(googleHistorySecret(account.email));
            this.store.mutate((s) =>
              log(
                s,
                "Google 账号授权已失效",
                `${account.email}：请重新授权这个邮箱`,
              ),
            );
            if (account.email === this.activeEmail)
              this.activeEmail = undefined;
          } else if (account.email === this.activeEmail) this.error = message;
        }
      }),
    );
    if (!this.accounts.has(this.activeEmail ?? ""))
      this.activeEmail = [...this.accounts.keys()][0];
    this.connected = usable > 0;
    if (!this.accounts.size) {
      await this.stopPull();
      this.generation++;
      this.persist();
      this.changed();
      return;
    }
    await this.startPull();
    await Promise.all(
      [...this.accounts.values()].map((account) => this.watch(account.email)),
    );
    this.generation++;
    this.startRenewal();
    this.persist();
    this.changed();
  }
  async switchTo(email: string) {
    await this.loadSaved();
    const key = normalizeGoogleEmail(email);
    if (!this.accounts.has(key) && !(await this.ensureAccount(key)))
      throw new Error("这个 Google 账号尚未连接");
    const account = this.accounts.get(key)!;
    this.error = undefined;
    this.activeEmail = key;
    this.connected = true;
    this.generation++;
    this.startRenewal();
    this.persist();
    this.changed();
    // Renew watch and verify credentials in the background so switching is instant.
    if (!this.subscription && this.pubsubConfig()) {
      void this.startPull().catch(() => {});
    }
    if (
      !account.watchExpiresAt ||
      account.watchExpiresAt - Date.now() < WATCH_RENEW_MS
    ) {
      void this.watch(key);
    }
    if (
      !account.lastVerifiedAt ||
      Date.now() - account.lastVerifiedAt > 5 * 60 * 1000
    ) {
      void this.verifyAccountInBackground(key);
    }
  }
  private async verifyAccountInBackground(key: string) {
    const account = this.accounts.get(key);
    if (!account) return;
    try {
      await account.gmail.users.getProfile({ userId: "me" });
      account.lastVerifiedAt = Date.now();
    } catch (e) {
      const message = e instanceof Error ? e.message : "Google 连接失败";
      if (
        /invalid_grant|invalid_client|invalid_request|unauthorized|401/i.test(
          message,
        )
      ) {
        this.accounts.delete(key);
        this.store.deleteSecret(googleTokenSecret(key));
        this.store.deleteSecret(googleHistorySecret(key));
        this.store.mutate((s) =>
          log(s, "Google 账号授权已失效", `${key}：请重新添加这个邮箱`),
        );
        if (this.activeEmail === key) {
          this.activeEmail = [...this.accounts.keys()][0];
        }
        this.connected = this.accounts.size > 0;
        if (!this.accounts.size) await this.stopPull();
        this.generation++;
        this.persist();
        this.changed();
      } else if (this.activeEmail === key) {
        this.error = message;
        this.changed();
      }
    }
  }
  private async watch(email: string) {
    const account = this.accounts.get(normalizeGoogleEmail(email));
    if (!account || !this.pubsubConfig()) return;
    try {
      const result = await account.gmail.users.watch({
        userId: "me",
        requestBody: {
          topicName: `projects/${this.pubsubConfig()?.projectId ?? DEFAULT_PROJECT}/topics/gmail-mailbox-events`,
          labelIds: ["INBOX"],
        },
      });
      const historyId = result.data.historyId;
      if (historyId) {
        account.historyId = historyId;
        this.store.setSecret(googleHistorySecret(account.email), historyId);
      }
      account.watchExpiresAt = Date.now() + WATCH_LIFETIME_MS;
    } catch (e) {
      // One mailbox failing must not hide the others.
      if (account.email === this.activeEmail)
        this.error = `${
          e instanceof Error ? e.message : "订阅失败"
        }（${account.email}）`;
    }
  }
  private startRenewal() {
    if (this.renewTimer) return;
    this.renewTimer = setInterval(() => {
      void (async () => {
        for (const account of this.accounts.values())
          if (
            !account.watchExpiresAt ||
            account.watchExpiresAt - Date.now() < 24 * 3600_000
          )
            await this.watch(account.email);
        this.changed();
      })();
    }, WATCH_RENEW_MS);
  }
  private async startPull() {
    if (this.subscription) return;
    const config = this.pubsubConfig();
    if (!config) return;
    const { PubSub } = await import("@google-cloud/pubsub");
    this.pubsub = new PubSub(config);
    this.subscription = this.pubsub.subscription(SUBSCRIPTION);
    this.subscription.on("message", async (msg: Message) => {
      let routed: string | undefined;
      try {
        const info = parseGooglePush(msg.data?.toString() ?? "");
        if (!info) return;
        const account = this.accounts.get(info.email);
        if (!account) return;
        routed = account.email;
        await this.syncHistory(account, info.historyId);
      } finally {
        msg.ack();
        if (routed) this.onChange?.(routed);
      }
    });
    this.subscription.on("error", (e: Error) => {
      this.error = e.message;
      this.changed();
    });
  }
  private async syncHistory(account: GoogleAccount, historyId?: string) {
    const previous =
      account.historyId ??
      this.store.secret(googleHistorySecret(account.email));
    if (previous && historyId && previous !== historyId) {
      try {
        await account.gmail.users.history.list({
          userId: "me",
          startHistoryId: previous,
          historyTypes: ["messageAdded", "labelAdded", "labelRemoved"],
        });
      } catch {
        // Gmail drops history older than a few days; the next sync resets it.
      }
    }
    if (historyId) {
      account.historyId = historyId;
      this.store.setSecret(googleHistorySecret(account.email), historyId);
    }
  }
  private async stopWatch(account: GoogleAccount) {
    try {
      await account.gmail.users.stop({ userId: "me" });
    } catch {
      // Best effort: the watch expires on its own.
    }
  }
  private async stopPull() {
    clearInterval(this.renewTimer);
    this.renewTimer = undefined;
    this.subscription?.removeAllListeners();
    const pubsub = this.pubsub;
    this.pubsub = undefined;
    this.subscription = undefined;
    await pubsub?.close().catch(() => {});
  }
  async verify() {
    if (!this.connected) await this.reconnect();
    const account = this.active();
    if (!account) throw new Error("邮箱尚未连接，请连接后再测试");
    await account.gmail.users.getProfile({ userId: "me" });
    return true;
  }
  private gmailOf() {
    const account = this.active();
    if (!account) throw new Error("邮箱尚未连接，请连接后再读取邮件");
    return account.gmail;
  }
  private async listFolder(
    label: "INBOX" | "SENT",
    limit: number,
    gmail = this.gmailOf(),
  ) {
    const result = await gmail.users.messages.list({
      userId: "me",
      labelIds: [label],
      maxResults: limit,
    });
    const ids = result.data.messages || [];
    const rows: InboxMessage[] = [];
    // Gmail list() returns IDs only. Fetch lightweight metadata in small
    // batches so subject/sender/date/unread are available without downloading bodies.
    for (let index = 0; index < ids.length; index += 10) {
      const batch = await Promise.all(
        ids.slice(index, index + 10).map(async (item) => {
          const full = await gmail.users.messages.get({
            userId: "me",
            id: String(item.id),
            format: "metadata",
            metadataHeaders: [
              "From",
              "To",
              "Reply-To",
              "Subject",
              "Date",
              "Message-ID",
              "In-Reply-To",
              "References",
            ],
          });
          return message(full.data);
        }),
      );
      rows.push(...batch);
    }
    return rows;
  }
  async search(input: MailSearch): Promise<MailSearchResult> {
    const gmail = this.gmailOf();
    const result = await gmail.users.messages.list({
      userId: "me",
      labelIds: [input.folder === "sent" ? "SENT" : "INBOX"],
      q: gmailQuery(input),
      maxResults: 50,
      pageToken: input.cursor,
    });
    const messages: InboxMessage[] = [];
    const ids = result.data.messages ?? [];
    for (let i = 0; i < ids.length; i += 5)
      messages.push(
        ...(await Promise.all(
          ids.slice(i, i + 5).map(async (item) =>
            message(
              (
                await gmail.users.messages.get({
                  userId: "me",
                  id: item.id!,
                  format: "metadata",
                  metadataHeaders: [
                    "From",
                    "To",
                    "Reply-To",
                    "Subject",
                    "Date",
                    "Message-ID",
                    "In-Reply-To",
                    "References",
                  ],
                })
              ).data,
            ),
          ),
        )),
      );
    return { messages, cursor: result.data.nextPageToken ?? undefined };
  }
  async inbox(limit = 20) {
    return this.listFolder("INBOX", limit);
  }
  async sent(limit = 20) {
    return this.listFolder("SENT", limit);
  }
  private async gmailFor(email?: string) {
    if (!email) return this.gmailOf();
    const account = await this.ensureAccount(email);
    if (!account) throw new GmailFailure("请重新连接此 Google 邮箱", 401);
    return account.gmail;
  }
  async checkSavedInbox(email: string) {
    const gmail = await this.gmailFor(email);
    return this.listFolder("INBOX", recentMailboxLimit, gmail);
  }
  async readMessage(id: string, email?: string) {
    const gmail = await this.gmailFor(email);
    const result = await gmail.users.messages.get({
      userId: "me",
      id,
      format: "full",
    });
    const item = message(result.data);
    const parts: string[] = [];
    const attachmentNames: string[] = [];
    const walk = (part: gmail_v1.Schema$MessagePart | undefined) => {
      if (!part) return;
      if (part.filename) {
        attachmentNames.push(part.filename);
        return;
      }
      if (part.mimeType === "text/plain" && part.body?.data)
        parts.push(Buffer.from(part.body.data, "base64url").toString("utf8"));
      for (const child of part.parts || []) walk(child);
    };
    walk(result.data.payload);
    item.body = parts.join("\n\n") || String(result.data.snippet || "");
    if (attachmentNames.length) item.attachmentNames = attachmentNames;
    return item;
  }
  async deleteMessage(id: string) {
    if (!(await this.deleteMessages([id])).ids.length)
      throw new GmailFailure("Gmail 未确认邮件移入回收站，请刷新核查");
    return { id };
  }
  /** Trash in small parallel batches instead of one request per mail. */
  async deleteMessages(ids: string[]) {
    const gmail = this.gmailOf();
    const generation = this.generation;
    const done: string[] = [];
    for (let index = 0; index < ids.length; index += 5) {
      if (generation !== this.generation) break;
      const slice = ids.slice(index, index + 5);
      const settled = await Promise.allSettled(
        slice.map((id) => gmail.users.messages.trash({ userId: "me", id })),
      );
      settled.forEach((result, offset) => {
        if (
          result.status === "fulfilled" &&
          result.value.data.id === slice[offset] &&
          result.value.data.labelIds?.includes("TRASH")
        )
          done.push(slice[offset]);
      });
    }
    return { ids: done };
  }
  async setUnread(id: string, unread: boolean) {
    const { data } = await this.gmailOf().users.messages.modify({
      userId: "me",
      id,
      requestBody: {
        addLabelIds: unread ? ["UNREAD"] : [],
        removeLabelIds: unread ? [] : ["UNREAD"],
      },
    });
    if (data.id !== id || (data.labelIds ?? []).includes("UNREAD") !== unread)
      throw new GmailFailure("Gmail 未确认邮件的已读状态，请刷新后重试");
    return { id, unread };
  }
  async setUnreadMany(ids: string[], unread: boolean) {
    if (!ids.length) return { ids, unread };
    await this.gmailOf().users.messages.batchModify({
      userId: "me",
      requestBody: {
        ids,
        addLabelIds: unread ? ["UNREAD"] : [],
        removeLabelIds: unread ? [] : ["UNREAD"],
      },
    });
    return { ids, unread };
  }
  /** Accounts with locally encrypted OAuth tokens, including non-active inboxes. */
  senderAccounts() {
    return this.savedEmails().filter(
      (email) => !!this.store.secret(googleTokenSecret(email)),
    );
  }
  async verifyAccount(email: string) {
    const account = await this.ensureAccount(email);
    if (!account)
      throw new GmailFailure("此 Google 邮箱的登录信息已失效，请重新连接", 401);
    const profile = await account.gmail.users.getProfile({ userId: "me" });
    if (normalizeGoogleEmail(profile.data.emailAddress ?? "") !== account.email)
      throw new GmailFailure("Google 邮箱身份已变化，请重新连接", 401);
    return true;
  }
  async sendFrom(email: string, mail: GmailMail) {
    const account = await this.ensureAccount(email);
    if (
      !account ||
      normalizeGoogleEmail(mail.from) !== normalizeGoogleEmail(email)
    )
      throw new GmailFailure("此 Google 邮箱的登录信息已失效，请重新连接", 401);
    const raw = await encodeGmailMessage(mail);
    const result = await account.gmail.users.messages.send({
      userId: "me",
      requestBody: {
        raw,
        ...(mail.replyThreadId ? { threadId: mail.replyThreadId } : {}),
      },
    });
    if (typeof result.data.id !== "string" || !result.data.id)
      throw new GmailFailure(
        "Gmail 未确认发送结果，请核查已发送文件夹，勿直接重试",
      );
    return {
      id: result.data.id,
      threadId: result.data.threadId ?? undefined,
    };
  }
  /** Send through the active mailbox, using the Gmail API message endpoint. */
  async send(mail: GmailMail) {
    const account = this.active();
    if (!account || !this.connected) throw new Error("请先连接 Google 邮箱");
    if (normalizeGoogleEmail(mail.from) !== account.email)
      throw new GmailFailure(
        `发件账号与当前 Google 账号不一致（${account.email}），请先在设置中切换`,
        401,
      );
    return this.sendFrom(account.email, mail);
  }
  /** Sign out one mailbox; without an address the active mailbox is dropped. */
  async disconnect(email?: string) {
    await this.loadSaved();
    const key = normalizeGoogleEmail(email ?? this.activeEmail ?? "");
    if (key) {
      const account = this.accounts.get(key);
      if (account) await this.stopWatch(account);
      this.accounts.delete(key);
      this.store.deleteSecret(googleTokenSecret(key));
      this.store.deleteSecret(googleHistorySecret(key));
      if (this.activeEmail === key)
        this.activeEmail = [...this.accounts.keys()][0];
    }
    this.connected = this.accounts.size > 0 && !!this.active();
    if (!this.accounts.size) await this.stopPull();
    this.generation++;
    this.persist();
    this.changed();
  }
  /** Keep credentials but stop network work (used when another provider is chosen). */
  async close() {
    this.cancel();
    await this.stopPull();
    this.connected = false;
    this.generation++;
    this.changed();
  }
}
