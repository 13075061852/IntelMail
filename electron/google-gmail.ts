import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { shell } from "electron";
import { google, type gmail_v1 } from "googleapis";
import { PubSub } from "@google-cloud/pubsub";
import type { Store } from "./store.js";
import type { GmailStatus, InboxMessage } from "../shared/gmail.js";

const SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.send",
];
const OAUTH_FILE =
  "C:\\Users\\32911\\Desktop\\client_secret_886384108212-8s0h5vc5adep9p9se5nesko3ko3gonhl.apps.googleusercontent.com.json";
const PUBSUB_FILE =
  "C:\\Users\\32911\\Desktop\\my-project-intelmail-d83768a5adc9.json";
const PROJECT = "my-project-intelmail";
const SUBSCRIPTION = "intelmail-gmail-pull";
const TOKEN_SECRET = "google-gmail-api:token";
const HISTORY_SECRET = "google-gmail-api:history";

function message(raw: gmail_v1.Schema$Message): InboxMessage {
  const headers = Object.fromEntries(
    (raw.payload?.headers ?? []).map((h) => [
      String(h.name).toLowerCase(),
      String(h.value ?? ""),
    ]),
  );
  return {
    id: String(raw.id),
    from: headers.from || "",
    replyTo: headers["reply-to"] || undefined,
    subject: headers.subject || "（无主题）",
    date:
      headers.date ||
      new Date(Number(raw.internalDate || Date.now())).toISOString(),
    snippet: String(raw.snippet || ""),
    unread: (raw.labelIds || []).includes("UNREAD"),
  };
}

export class GoogleGmailService {
  private client?: any;
  private gmail?: gmail_v1.Gmail;
  private pubsub?: PubSub;
  private subscription?: any;
  private connected = false;
  private email?: string;
  private error?: string;
  private generation = 0;
  private onChange?: () => void;
  constructor(
    private store: Pick<Store, "secret" | "setSecret" | "deleteSecret">,
    onChange?: () => void,
  ) {
    this.onChange = onChange;
  }
  status(): GmailStatus {
    return {
      configured: true,
      connected: this.connected,
      email: this.email,
      provider: "google",
      connectionRevision: this.generation,
      readStateSupported: this.connected,
      flow: this.error ? "error" : "idle",
      error: this.error,
    };
  }
  supportsPush() {
    return this.connected && !!this.subscription;
  }
  private loadClient() {
    const cfg = JSON.parse(readFileSync(OAUTH_FILE, "utf8"));
    const installed = cfg.installed || cfg.web;
    this.client = new google.auth.OAuth2(
      installed.client_id,
      installed.client_secret,
      "http://localhost",
    );
    const token = this.store.secret(TOKEN_SECRET);
    if (token) this.client.setCredentials(JSON.parse(token));
    this.client.on("tokens", (tokens: object) => {
      const current = this.client.credentials || {};
      this.store.setSecret(
        TOKEN_SECRET,
        JSON.stringify({ ...current, ...tokens }),
      );
    });
    this.gmail = google.gmail({ version: "v1", auth: this.client });
  }
  async connect(fresh = false) {
    this.error = undefined;
    // A stored refresh token would silently reconnect the previous mailbox.
    if (fresh) {
      this.store.deleteSecret(TOKEN_SECRET);
      this.store.deleteSecret(HISTORY_SECRET);
    }
    this.loadClient();
    if (fresh) this.client!.credentials = {};
    if (!this.client.credentials?.refresh_token) {
      const code = await new Promise<string>((resolve, reject) => {
        const server = createServer((req, res) => {
          try {
            const url = new URL(req.url || "/", "http://127.0.0.1");
            const code = url.searchParams.get("code");
            if (!code) throw new Error("授权回调缺少 code");
            res.end("IntelMail 授权成功，请返回应用。");
            server.close();
            resolve(code);
          } catch (e) {
            res.statusCode = 400;
            res.end("授权失败");
            server.close();
            reject(e);
          }
        });
        server.listen(0, "localhost", () => {
          const port = (server.address() as any).port;
          this.client.redirectUri = `http://localhost:${port}`;
          shell.openExternal(
            this.client.generateAuthUrl({
              access_type: "offline",
              prompt: "consent",
              scope: SCOPES,
            }),
          );
        });
      });
      const token = await this.client.getToken(code);
      this.client.setCredentials(token.tokens);
      this.store.setSecret(TOKEN_SECRET, JSON.stringify(token.tokens));
    }
    const profile = await this.gmail!.users.getProfile({ userId: "me" });
    this.email = profile.data.emailAddress || undefined;
    await this.startPull();
    const watch = await this.gmail!.users.watch({
      userId: "me",
      requestBody: {
        topicName: `projects/${PROJECT}/topics/gmail-mailbox-events`,
        labelIds: ["INBOX"],
      },
    });
    if (watch.data.historyId)
      this.store.setSecret(HISTORY_SECRET, watch.data.historyId);
    this.connected = true;
    this.generation++;
    this.onChange?.();
  }
  private async startPull() {
    this.pubsub = new PubSub({ projectId: PROJECT, keyFilename: PUBSUB_FILE });
    this.subscription = this.pubsub.subscription(SUBSCRIPTION);
    this.subscription.on("message", async (msg: any) => {
      try {
        const event = JSON.parse(msg.data.toString()) as { historyId?: string };
        const previous = this.store.secret(HISTORY_SECRET);
        if (previous && event.historyId) {
          await this.gmail!.users.history.list({
            userId: "me",
            startHistoryId: previous,
            historyTypes: ["messageAdded", "labelAdded", "labelRemoved"],
          });
        }
        if (event.historyId)
          this.store.setSecret(HISTORY_SECRET, event.historyId);
      } finally {
        msg.ack();
        this.onChange?.();
      }
    });
    this.subscription.on("error", (e: Error) => {
      this.error = e.message;
      this.onChange?.();
    });
  }
  async disconnect() {
    this.subscription?.removeAllListeners();
    await this.pubsub?.close();
    this.subscription = undefined;
    this.pubsub = undefined;
    this.connected = false;
    this.generation++;
    this.onChange?.();
  }
  async verify() {
    if (!this.connected) await this.connect();
    return true;
  }
  private async listFolder(label: "INBOX" | "SENT", limit: number) {
    const result = await this.gmail!.users.messages.list({
      userId: "me",
      labelIds: [label],
      maxResults: limit,
    });
    const ids = result.data.messages || [];
    const rows: InboxMessage[] = [];
    // Gmail list() returns IDs only. Fetch lightweight metadata in small
    // batches so subject/sender/date/unread are available without downloading bodies.
    for (let index = 0; index < ids.length; index += 5) {
      const batch = await Promise.all(
        ids.slice(index, index + 5).map(async (item) => {
          const full = await this.gmail!.users.messages.get({
            userId: "me",
            id: String(item.id),
            format: "metadata",
            metadataHeaders: ["From", "Reply-To", "Subject", "Date"],
          });
          return message(full.data);
        }),
      );
      rows.push(...batch);
    }
    return rows;
  }
  async inbox(limit = 20) {
    return this.listFolder("INBOX", limit);
  }
  async sent(limit = 20) {
    return this.listFolder("SENT", limit);
  }
  async readMessage(id: string) {
    const result = await this.gmail!.users.messages.get({
      userId: "me",
      id,
      format: "full",
    });
    const item = message(result.data);
    const parts: string[] = [];
    const walk = (part: gmail_v1.Schema$MessagePart | undefined) => {
      if (!part) return;
      if (part.mimeType === "text/plain" && part.body?.data)
        parts.push(Buffer.from(part.body.data, "base64url").toString("utf8"));
      for (const child of part.parts || []) walk(child);
    };
    walk(result.data.payload);
    item.body = parts.join("\\n\\n") || String(result.data.snippet || "");
    return item;
  }
  async deleteMessage(id: string) {
    await this.gmail!.users.messages.trash({ userId: "me", id });
    return { id };
  }
  /** Trash in small parallel batches instead of one request per mail. */
  async deleteMessages(ids: string[]) {
    const done: string[] = [];
    for (let index = 0; index < ids.length; index += 5) {
      const slice = ids.slice(index, index + 5);
      const settled = await Promise.allSettled(
        slice.map((id) =>
          this.gmail!.users.messages.trash({ userId: "me", id }),
        ),
      );
      settled.forEach((result, offset) => {
        if (result.status === "fulfilled") done.push(slice[offset]);
      });
    }
    return { ids: done };
  }
  async setUnread(id: string, unread: boolean) {
    await this.gmail!.users.messages.modify({
      userId: "me",
      id,
      requestBody: {
        addLabelIds: unread ? ["UNREAD"] : [],
        removeLabelIds: unread ? [] : ["UNREAD"],
      },
    });
    return { id, unread };
  }
  async setUnreadMany(ids: string[], unread: boolean) {
    for (const id of ids) await this.setUnread(id, unread);
    return { ids, unread };
  }
  async close() {
    await this.disconnect();
  }
}
