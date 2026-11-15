import type { MailSearch, MailSearchResult } from "../shared/mail-search.js";
import { ImapFlow, type FetchMessageObject } from "imapflow";
import { simpleParser } from "mailparser";
import type { Store } from "./store.js";
import { GmailFailure } from "./mail-types.js";
import type { InboxMessage, GmailStatus } from "../shared/gmail.js";
import {
  cleanHtmlMailText,
  cleanPlainMailText,
  sanitizeMailHtml,
} from "./codex-gmail.js";

const ACCOUNT = "qq-mail:account";
const QQ_HOST = "imap.qq.com";
const QQ_PORT = 993;
const QQ_SMTP_HOST = "smtp.qq.com";
const QQ_SMTP_PORT = 465;
type QQFolder = "inbox" | "sent";
const idPattern = /^qq-(?:(inbox|sent)-)?(\d{1,20})$/;

type QQStore = Pick<
  Store,
  "get" | "secret" | "mutate" | "setSecret" | "deleteSecret"
>;
type QQFactory = (
  options: ConstructorParameters<typeof ImapFlow>[0],
) => ImapFlow;

function accountFromEnvelope(value: any): string {
  const first = value?.[0];
  if (!first) return "";
  const address = String(first.address || "");
  const name = String(first.name || "").trim();
  return name && address ? `${name} <${address}>` : address || name;
}
function messageId(folder: QQFolder, uid: number) {
  return `qq-${folder}-${uid}`;
}
function folderFromId(id: string): QQFolder {
  const match = idPattern.exec(id);
  if (!match) throw new GmailFailure("QQ 邮箱邮件标识无效，请刷新收件箱");
  return match[1] === "sent" ? "sent" : "inbox";
}
function uidFromId(id: string) {
  const match = idPattern.exec(id);
  if (!match) throw new GmailFailure("QQ 邮箱邮件标识无效，请刷新收件箱");
  return Number(match[2]);
}
function dateValue(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" ? value : "";
}
function flagsUnread(flags?: Set<string>) {
  return !flags?.has("\\Seen");
}
function preview(value: string) {
  return cleanPlainMailText(value).slice(0, 500);
}

export class QQMailService {
  private connected = false;
  private connecting = false;
  private error?: string;
  private generation = 0;
  private idleClient?: ImapFlow;
  private factory: QQFactory;

  constructor(
    private store: QQStore,
    private changed: () => void,
    private mailChanged?: () => void,
    factory: QQFactory = (options) => new ImapFlow(options),
  ) {
    this.factory = factory;
  }

  // Legacy qq-imap routing now also serves Fastmail's standard IMAP endpoint.
  private get fastmail() {
    return this.store.get().settings.smtpHost === "smtp.fastmail.com";
  }
  private get imapHost() {
    return this.fastmail ? "imap.fastmail.com" : QQ_HOST;
  }
  status(): GmailStatus {
    const settings = this.store.get().settings;
    let email = settings.smtpUser || undefined;
    try {
      const saved = this.store.secret(
        this.fastmail ? "fastmail:account" : ACCOUNT,
      );
      if (saved) email = JSON.parse(saved).email || email;
    } catch {}
    return {
      provider: this.fastmail ? "fastmail" : "qq",
      configured: !!email && settings.smtpPasswordSet,
      connected: this.connected,
      email,
      connectionRevision: this.generation,
      readStateSupported: this.connected,
      flow: this.connecting ? "authorizing" : this.error ? "error" : "idle",
      error: this.error,
    };
  }

  private credentials() {
    const settings = this.store.get().settings;
    const email = settings.smtpUser.trim();
    const password = this.store.secret("smtp");
    if (!email || !password)
      throw new GmailFailure("请先在设置中填写 QQ 邮箱和授权码");
    return { email, password };
  }

  private client() {
    const { email, password } = this.credentials();
    return this.factory({
      host: this.imapHost,
      port: QQ_PORT,
      secure: true,
      auth: { user: email, pass: password },
      servername: this.imapHost,
      disableAutoIdle: true,
      connectionTimeout: 15000,
      greetingTimeout: 10000,
      socketTimeout: 30000,
      logger: false,
    });
  }

  private async sentPath(client: ImapFlow) {
    const boxes = await client.list();
    const special = boxes.find(
      (box) => String(box.specialUse || "").toLowerCase() === "\\sent",
    );
    const named = boxes.find((box) => /sent|已发送|发件/i.test(box.path));
    const path = special?.path || named?.path;
    if (!path) throw new GmailFailure("QQ 邮箱未找到发件箱文件夹");
    return path;
  }

  private async withMailbox<T>(
    folder: QQFolder,
    work: (client: ImapFlow) => Promise<T>,
  ) {
    const client = this.client();
    try {
      await client.connect();
      const path = folder === "inbox" ? "INBOX" : await this.sentPath(client);
      const lock = await client.getMailboxLock(path);
      try {
        return await work(client);
      } finally {
        lock.release();
      }
    } catch (error) {
      if (error instanceof GmailFailure) throw error;
      const code = String((error as { code?: string })?.code || "");
      if (/AUTH|LOGIN|AUTHENTICATION/i.test(code + " " + String(error)))
        throw new GmailFailure(
          "邮箱认证失败，请确认套餐支持 IMAP，并使用应用专用密码或授权码",
        );
      if (/CERT|TLS|SSL/i.test(code + " " + String(error)))
        throw new GmailFailure("QQ 邮箱 TLS 连接失败，已停止连接");
      throw new GmailFailure("QQ 邮箱连接失败，请检查 IMAP 设置和网络");
    } finally {
      try {
        await client.logout();
      } catch {
        client.close();
      }
    }
  }

  private withInbox<T>(work: (client: ImapFlow) => Promise<T>) {
    return this.withMailbox("inbox", work);
  }

  private withSent<T>(work: (client: ImapFlow) => Promise<T>) {
    return this.withMailbox("sent", work);
  }

  supportsPush() {
    return !!this.idleClient && this.connected;
  }

  private async startIdle() {
    this.idleClient?.close();
    this.idleClient = undefined;
    let client: ImapFlow | undefined;
    try {
      const { email, password } = this.credentials();
      client = this.factory({
        host: this.imapHost,
        port: QQ_PORT,
        secure: true,
        auth: { user: email, pass: password },
        servername: this.imapHost,
        connectionTimeout: 15000,
        greetingTimeout: 10000,
        socketTimeout: 0,
        logger: false,
      });
      client.on("exists", () => this.mailChanged?.());
      client.on("close", () => {
        if (this.idleClient === client) {
          this.idleClient = undefined;
          this.changed();
        }
      });
      await client.connect();
      await client.mailboxOpen("INBOX", { readOnly: true });
      this.idleClient = client;
      void client.idle().catch(() => {
        if (this.idleClient === client) {
          this.idleClient = undefined;
          client?.close();
          this.changed();
        }
      });
    } catch {
      client?.close();
      this.idleClient = undefined;
    }
  }

  async connect() {
    if (this.connecting) throw new GmailFailure("QQ 邮箱正在连接，请稍候");
    this.connecting = true;
    this.error = undefined;
    this.changed();
    const generation = ++this.generation;
    try {
      await this.withInbox(async (client) => {
        if (!client.mailbox) throw new GmailFailure("QQ 邮箱未打开收件箱");
      });
      if (generation !== this.generation) return;
      const { email } = this.credentials();
      this.store.mutate((state) => {
        state.settings.inboxProvider = "qq-imap";
        state.settings.mailTransport = "smtp";
        state.settings.smtpHost = this.fastmail
          ? "smtp.fastmail.com"
          : QQ_SMTP_HOST;
        state.settings.smtpPort = QQ_SMTP_PORT;
        state.settings.smtpSecure = true;
        state.settings.smtpUser = email;
        state.queuePaused = true;
      });
      this.store.mutate((state) => {
        logQQ(state, "QQ 邮箱已连接", email);
      });
      this.storeSecret(email);
      this.connected = true;
      await this.startIdle();
      this.connecting = false;
      this.changed();
    } catch (error) {
      this.connecting = false;
      this.connected = false;
      this.error = error instanceof Error ? error.message : "QQ 邮箱连接失败";
      this.changed();
      throw error instanceof GmailFailure
        ? error
        : new GmailFailure(this.error);
    }
  }

  private storeSecret(email: string) {
    // Keep only the non-sensitive account identity here; the authorization
    // code remains in the existing encrypted SMTP secret.
    this.store.setSecret(
      this.fastmail ? "fastmail:account" : ACCOUNT,
      JSON.stringify({ email }),
    );
  }

  async verify() {
    await this.withInbox(async () => undefined);
    return true;
  }

  private async listFolder(folder: QQFolder, limit: number) {
    const size = Math.min(Math.max(Math.trunc(limit) || 20, 1), 200);
    return this.withMailbox(folder, async (client) => {
      const result = await client.search({ all: true }, { uid: true });
      const uids = Array.isArray(result) ? result.slice(-size) : [];
      if (!uids.length) return [];
      const rows = await client.fetchAll(
        uids,
        { uid: true, envelope: true, flags: true, internalDate: true },
        { uid: true },
      );
      return rows
        .sort((a, b) => b.uid - a.uid)
        .map((row) => this.metadata(row, folder));
    });
  }

  async search(input: MailSearch): Promise<MailSearchResult> {
    if (!this.connected) throw new GmailFailure("请先连接邮箱");
    return this.withMailbox(input.folder, async (client) => {
      const result = await client.search(
        {
          all: true,
          ...(input.text ? { text: input.text } : {}),
          ...(input.from ? { from: input.from } : {}),
          ...(input.to ? { to: input.to } : {}),
          ...(input.after
            ? { since: new Date(`${input.after}T00:00:00`) }
            : {}),
          ...(input.before
            ? { before: new Date(`${input.before}T00:00:00`) }
            : {}),
        },
        { uid: true },
      );
      const ceiling = input.cursor ? Number(input.cursor) : Infinity;
      if (!(ceiling > 0)) throw new Error("分页已失效，请重新搜索");
      const available = (Array.isArray(result) ? result : [])
        .filter((uid) => uid < ceiling)
        .sort((a, b) => b - a);
      const ids = available.slice(0, 50);
      if (!ids.length) return { messages: [] };
      const rows = await client.fetchAll(
        ids,
        { uid: true, envelope: true, flags: true, internalDate: true },
        { uid: true },
      );
      return {
        messages: rows
          .sort((a, b) => b.uid - a.uid)
          .map((row) => this.metadata(row, input.folder)),
        cursor: available.length > ids.length ? String(ids.at(-1)) : undefined,
      };
    });
  }
  async inbox(limit = 20): Promise<InboxMessage[]> {
    if (!this.connected) throw new GmailFailure("请先连接 QQ 邮箱");
    return this.listFolder("inbox", limit);
  }

  async sent(limit = 20): Promise<InboxMessage[]> {
    if (!this.connected) throw new GmailFailure("请先连接 QQ 邮箱");
    return this.listFolder("sent", limit);
  }

  private metadata(row: FetchMessageObject, folder: QQFolder): InboxMessage {
    return {
      id: messageId(folder, row.uid),
      from: accountFromEnvelope(row.envelope?.from),
      inReplyTo: row.envelope?.inReplyTo,
      subject: row.envelope?.subject || "（无主题）",
      date: dateValue(row.internalDate || row.envelope?.date),
      snippet: "",
      unread: flagsUnread(row.flags),
    };
  }

  async readMessage(id: string): Promise<InboxMessage> {
    if (!this.connected) throw new GmailFailure("请先连接 QQ 邮箱");
    const folder = folderFromId(id);
    const uid = uidFromId(id);
    return this.withMailbox(folder, async (client) => {
      const row = await client.fetchOne(
        uid,
        {
          uid: true,
          envelope: true,
          flags: true,
          internalDate: true,
          source: true,
        },
        { uid: true },
      );
      if (!row || !row.source) throw new GmailFailure("QQ 邮箱未返回邮件内容");
      const parsed = await simpleParser(row.source);
      const html = typeof parsed.html === "string" ? parsed.html : "";
      const safeHtml = html ? sanitizeMailHtml(html) : "";
      const htmlText = safeHtml ? cleanHtmlMailText(safeHtml) : "";
      const plain = typeof parsed.text === "string" ? parsed.text : "";
      const body = (htmlText || cleanPlainMailText(plain)).slice(0, 200000);
      const message = this.metadata(row, folder);
      const replyTo = parsed.replyTo?.text?.trim();
      if (replyTo) message.replyTo = replyTo;
      message.snippet = preview(plain || htmlText);
      message.body = body || message.snippet;
      if (safeHtml && htmlText) message.htmlBody = safeHtml.slice(0, 300000);
      return message;
    });
  }

  async deleteMessage(id: string) {
    if (!this.connected) throw new GmailFailure("请先连接 QQ 邮箱");
    const folder = folderFromId(id);
    const uid = uidFromId(id);
    await this.withMailbox(folder, (client) =>
      client.messageDelete(uid, { uid: true }),
    );
    return { id };
  }

  /** One IMAP connection per folder instead of one per mail. */
  async deleteMessages(ids: string[]) {
    if (!this.connected) throw new GmailFailure("请先连接 QQ 邮箱");
    const byFolder = new Map<QQFolder, { id: string; uid: number }[]>();
    for (const id of ids) {
      const folder = folderFromId(id);
      const list = byFolder.get(folder) || [];
      list.push({ id, uid: uidFromId(id) });
      byFolder.set(folder, list);
    }
    const done: string[] = [];
    for (const [folder, targets] of byFolder) {
      await this.withMailbox(folder, async (client) => {
        for (const target of targets) {
          await client.messageDelete(target.uid, { uid: true });
          done.push(target.id);
        }
      });
    }
    return { ids: done };
  }

  async setUnreadMany(ids: string[], unread: boolean) {
    if (!this.connected) throw new GmailFailure("请先连接 QQ 邮箱");
    const folders = new Set(ids.map(folderFromId));
    if (folders.size > 1 || folders.has("sent"))
      throw new GmailFailure("发件箱邮件不能修改已读状态");
    const uids = [...new Set(ids.map(uidFromId))];
    await this.withInbox(async (client) => {
      const options = { uid: true, silent: true };
      if (unread) await client.messageFlagsRemove(uids, ["\\Seen"], options);
      else await client.messageFlagsAdd(uids, ["\\Seen"], options);
    });
    return { ids: [...new Set(ids)], unread };
  }

  async setUnread(id: string, unread: boolean) {
    const result = await this.setUnreadMany([id], unread);
    return { id, unread: result.unread };
  }

  disconnect() {
    this.generation++;
    this.idleClient?.close();
    this.idleClient = undefined;
    this.connected = false;
    this.connecting = false;
    this.error = undefined;
    this.store.deleteSecret(this.fastmail ? "fastmail:account" : ACCOUNT);
    this.store.mutate((state) => {
      if (state.settings.inboxProvider === "qq-imap")
        state.settings.inboxProvider = undefined;
      state.queuePaused = true;
      logQQ(state, "QQ 邮箱已断开", "未删除 QQ 邮件");
    });
    this.changed();
  }
}

function logQQ(state: any, action: string, detail: string) {
  // Keep the dependency surface small: Store.mutate owns persistence, while
  // the shared audit helper is intentionally not part of the mailbox adapter.
  state.audit.unshift({
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    action,
    detail,
  });
}
