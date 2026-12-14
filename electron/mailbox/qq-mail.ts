import { log as logQQ } from "../../shared/audit.js";
import type { MailSearch, MailSearchResult } from "../../shared/mail/search.js";
import {
  imapId,
  parseImapId,
  checkImapId,
  type ImapFolder as QQFolder,
} from "./imap-identity.js";
import { trashFolder, moveToTrash } from "./trash.js";
import { ImapFlow, type FetchMessageObject } from "imapflow";
import { simpleParser } from "mailparser";
import type { Store } from "../store.js";
import { GmailFailure } from "../mail/types.js";
import { resolveMailRoute, type SystemProxyResolver } from "../mail/network.js";
import type { InboxMessage, GmailStatus } from "../../shared/mail/gmail.js";
import type { MailAccount } from "../../shared/domain.js";
import { mailAccount } from "../../shared/mail/accounts.js";
import {
  cleanHtmlMailText,
  cleanPlainMailText,
  sanitizeMailHtml,
} from "../mail/html.js";

const ACCOUNT = "qq-mail:account";
const QQ_HOST = "imap.qq.com";
const QQ_PORT = 993;
const QQ_SMTP_HOST = "smtp.qq.com";
const QQ_SMTP_PORT = 465;
const ZOHO_HOST = "imap.zoho.com";
const ZOHO_ACCOUNT = "zoho-mail:account";
const idleRetryDelay = 30_000;
const commandKeepAliveMs = 90_000;
const imapClientErrors = new WeakMap<ImapFlow, Error>();
export type WarmImapClient = {
  client: ImapFlow;
  imapDirect: boolean;
  sentFolder?: string;
};

type QQStore = Pick<
  Store,
  "get" | "secret" | "mutate" | "setSecret" | "deleteSecret"
> &
  Partial<Pick<Store, "settings">>;
type QQFactory = (
  options: ConstructorParameters<typeof ImapFlow>[0],
) => ImapFlow;
const directProxyResolver: SystemProxyResolver = async () => "DIRECT";

function accountFromEnvelope(
  value?: readonly { address?: string; name?: string }[],
): string {
  const first = value?.[0];
  if (!first) return "";
  const address = String(first.address || "");
  const name = String(first.name || "").trim();
  return name && address ? `${name} <${address}>` : address || name;
}
function dateValue(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" ? value : "";
}
function flagsUnread(flags?: Set<string>) {
  return !!flags && ![...flags].some((flag) => flag.toLowerCase() === "\\seen");
}
function preview(value: string) {
  return cleanPlainMailText(value).slice(0, 500);
}

export class QQMailService {
  private connected = false;
  private connecting = false;
  private error?: string;
  private generation = 0;
  private imapDirect = false;
  private idleClient?: ImapFlow;
  private idleStarting?: Promise<void>;
  private idleRetryAt = 0;
  private watchInbox = true;
  private commandClient?: ImapFlow;
  private commandBusy = false;
  private commandTimer?: ReturnType<typeof setTimeout>;
  private sentFolder?: string;
  private commands: Promise<unknown> = Promise.resolve();
  private factory: QQFactory;

  constructor(
    private store: QQStore,
    private changed: () => void,
    private mailChanged?: () => void,
    factory: QQFactory = (options) => new ImapFlow(options),
    private proxyResolver: SystemProxyResolver = directProxyResolver,
    private savedAccount?: MailAccount,
  ) {
    this.factory = factory;
  }

  // The same IMAP implementation serves QQ, Fastmail and Zoho Mail.
  private settings() {
    const settings = this.store.settings?.() ?? this.store.get().settings;
    return this.savedAccount ? { ...settings, ...this.savedAccount } : settings;
  }

  private get fastmail() {
    return this.settings().smtpHost === "smtp.fastmail.com";
  }
  private get zoho() {
    const host = this.settings().smtpHost.toLowerCase();
    return host === "smtp.zoho.com" || host === "smtppro.zoho.com";
  }
  private get provider() {
    return this.zoho ? "zoho" : this.fastmail ? "fastmail" : "qq";
  }
  private get providerName() {
    return this.zoho ? "Zoho Mail" : this.fastmail ? "Fastmail" : "QQ 邮箱";
  }
  private get accountSecret() {
    return this.zoho
      ? ZOHO_ACCOUNT
      : this.fastmail
        ? "fastmail:account"
        : ACCOUNT;
  }
  private get inboxProvider() {
    return this.zoho ? "zoho-imap" : "qq-imap";
  }
  private get imapHost() {
    return this.zoho
      ? ZOHO_HOST
      : this.fastmail
        ? "imap.fastmail.com"
        : QQ_HOST;
  }
  status(): GmailStatus {
    const settings = this.settings();
    let email = settings.smtpUser || undefined;
    try {
      const saved = this.store.secret(this.accountSecret);
      if (!email && saved) email = JSON.parse(saved).email || undefined;
    } catch {}
    return {
      provider: this.provider,
      configured: !!email && settings.smtpPasswordSet,
      connected: this.connected,
      email,
      connectionRevision: this.generation,
      readStateSupported: this.connected,
      flow: this.connecting ? "authorizing" : this.error ? "error" : "idle",
      error: this.error,
    };
  }

  hasSavedAccount() {
    return !!this.store.secret(this.accountSecret);
  }

  private credentials() {
    const settings = this.settings();
    const email = settings.smtpUser.trim();
    const password = this.savedAccount
      ? this.store.secret(`mail-account:${this.savedAccount.id}`) ||
        (mailAccount(this.store.settings?.() ?? this.store.get().settings)
          .id === this.savedAccount.id
          ? this.store.secret("smtp")
          : undefined)
      : this.store.secret("smtp");
    if (!email || !password)
      throw new GmailFailure(
        `请先在设置中填写${this.providerName}和应用专用密码`,
      );
    return { email, password };
  }

  private async client(socketTimeout = 30000, direct = this.imapDirect) {
    const { email, password } = this.credentials();
    const route = direct
      ? undefined
      : await resolveMailRoute(
          { smtpHost: this.imapHost, smtpPort: QQ_PORT },
          this.proxyResolver,
        );
    const client = this.factory({
      host: this.imapHost,
      port: QQ_PORT,
      secure: true,
      auth: { user: email, pass: password },
      servername: this.imapHost,
      disableAutoIdle: true,
      connectionTimeout: 15000,
      greetingTimeout: 10000,
      socketTimeout,
      proxy: route?.proxyUrl,
      logger: false,
    });
    // ImapFlow emits socket failures after connect() has resolved, then closes
    // the connection and rejects pending commands. Keep the original cause.
    client.on("error", (error) => imapClientErrors.set(client, error));
    return client;
  }

  private async sentPath(client: ImapFlow) {
    const boxes = await client.list();
    const special = boxes.find(
      (box) => String(box.specialUse || "").toLowerCase() === "\\sent",
    );
    const named = boxes.find((box) => /sent|已发送|发件/i.test(box.path));
    const path = special?.path || named?.path;
    if (!path) throw new GmailFailure(`${this.providerName}未找到发件箱文件夹`);
    return path;
  }

  private closeCommandClient() {
    clearTimeout(this.commandTimer);
    this.commandClient?.close();
    this.commandClient = undefined;
    this.sentFolder = undefined;
  }

  /** Detach a warm, idle command socket so switching accounts avoids a fresh TCP/TLS/LOGIN handshake. */
  takeCommandClient(): WarmImapClient | undefined {
    if (this.commandBusy) return undefined;
    const client = this.commandClient;
    if (!client?.usable || imapClientErrors.has(client)) return undefined;
    clearTimeout(this.commandTimer);
    this.commandTimer = undefined;
    this.commandClient = undefined;
    const sentFolder = this.sentFolder;
    this.sentFolder = undefined;
    return { client, imapDirect: this.imapDirect, sentFolder };
  }

  /** Adopt a previously detached warm command socket when idle. */
  adoptCommandClient(warm?: WarmImapClient) {
    if (!warm || !warm.client.usable || imapClientErrors.has(warm.client))
      return;
    if (
      this.commandBusy ||
      (this.commandClient?.usable && !imapClientErrors.has(this.commandClient))
    ) {
      warm.client.close();
      return;
    }
    this.closeCommandClient();
    this.commandClient = warm.client;
    this.imapDirect = warm.imapDirect;
    this.sentFolder = warm.sentFolder;
    this.commandTimer = setTimeout(
      () => this.closeCommandClient(),
      commandKeepAliveMs,
    ).unref();
  }

  /** Stop background IDLE watching without tearing down the warm command socket. */
  pauseIdle() {
    this.watchInbox = false;
    this.stopIdle();
  }

  private withMailbox<T>(
    folder: QQFolder,
    work: (client: ImapFlow) => Promise<T>,
  ) {
    const generation = this.generation;
    const request = this.commands.then(async () => {
      if (generation !== this.generation)
        throw new GmailFailure("邮箱已切换，请重新打开邮件");
      clearTimeout(this.commandTimer);
      this.commandBusy = true;
      let started = false;
      let command: ImapFlow | undefined;
      const useMailbox = async (direct = this.imapDirect) => {
        let client = this.commandClient;
        command = client;
        if (!client?.usable || imapClientErrors.has(client)) {
          this.closeCommandClient();
          command = client = await this.client(30_000, direct);
          if (generation !== this.generation) {
            client.close();
            throw new GmailFailure("邮箱已切换，请重新打开邮件");
          }
          this.commandClient = client;
          await client.connect();
          if (generation !== this.generation) {
            client.close();
            throw new GmailFailure("邮箱已切换，请重新打开邮件");
          }
          if (direct) this.imapDirect = true;
        }
        const path =
          folder === "inbox"
            ? "INBOX"
            : (this.sentFolder ??= await this.sentPath(client));
        const lock = await client.getMailboxLock(path);
        try {
          if (generation !== this.generation)
            throw new GmailFailure("邮箱已切换，请重新打开邮件");
          started = true;
          const value = await work(client);
          if (generation !== this.generation)
            throw new GmailFailure("邮箱已切换，请重新选择邮件");
          return value;
        } finally {
          lock.release();
        }
      };
      try {
        return await useMailbox();
      } catch (caught) {
        const error = (command && imapClientErrors.get(command)) ?? caught;
        this.closeCommandClient();
        const detail = String(error);
        const retryDirect =
          !started &&
          !this.imapDirect &&
          generation === this.generation &&
          !(error instanceof GmailFailure) &&
          /TLS|SSL|ECONNRESET|ESOCKET|ECONNECTION|CONN/i.test(detail) &&
          !/AUTH|LOGIN|AUTHENTICATION/i.test(detail);
        if (retryDirect) {
          command = undefined;
          try {
            return await useMailbox(true);
          } catch (caughtAgain) {
            const retryError =
              (command && imapClientErrors.get(command)) ?? caughtAgain;
            this.closeCommandClient();
            if (retryError instanceof GmailFailure) throw retryError;
            return this.handleMailboxFailure(retryError);
          }
        }
        if (error instanceof GmailFailure) throw error;
        return this.handleMailboxFailure(error);
      } finally {
        this.commandBusy = false;
        if (this.commandClient)
          this.commandTimer = setTimeout(
            () => this.closeCommandClient(),
            commandKeepAliveMs,
          ).unref();
      }
    });
    this.commands = request.catch(() => {});
    return request;
  }

  private handleMailboxFailure(error: unknown): never {
    const failure = error as {
      code?: string;
      responseText?: string;
      authenticationFailed?: boolean;
    };
    const code = String(failure?.code || "");
    // ImapFlow can report only "Command failed" in message/code. The
    // actionable server rejection is carried separately in responseText.
    const detail = `${code} ${String(error)} ${failure?.responseText || ""}`;
    if (
      this.zoho &&
      /(?:enable|disabled|not enabled|not allowed|not permitted).*IMAP|IMAP.*(?:disabled|not enabled|not allowed|not permitted)/i.test(
        detail,
      )
    ) {
      const message =
        "Zoho 账号未启用 IMAP 或被管理员禁用，请在 Zoho Mail 的设置 → 邮箱账户 → IMAP 中开启；若无法开启，请联系管理员";
      if (!this.savedAccount && this.connected) {
        this.connected = false;
        this.error = message;
        this.changed();
      }
      throw new GmailFailure(message);
    }
    if (
      failure?.authenticationFailed ||
      /AUTH|LOGIN|AUTHENTICATION/i.test(detail)
    ) {
      const message = `${this.providerName}认证失败，请确认已开启 IMAP，并使用应用专用密码或授权码`;
      if (!this.savedAccount && this.connected) {
        this.connected = false;
        this.error = message;
        this.changed();
      }
      throw new GmailFailure(message);
    }
    if (/CERT|TLS|SSL/i.test(detail))
      throw new GmailFailure(`${this.providerName} TLS 连接失败，已停止连接`);
    if (/EPROXY|PROXY|系统代理/i.test(detail))
      throw new GmailFailure(
        `${this.providerName}代理隧道建立失败，请检查系统代理`,
      );
    if (/ETIMEDOUT|ETIMEOUT/i.test(code))
      throw new GmailFailure(
        `${this.providerName}收件服务器连接超时（${this.imapHost}:993）`,
      );
    if (/ENOTFOUND|EAI_AGAIN|EDNS/i.test(code))
      throw new GmailFailure(
        `${this.providerName}收件服务器域名解析失败（${this.imapHost}）`,
      );
    throw new GmailFailure(
      `${this.providerName}连接失败，请检查 IMAP 设置和网络`,
    );
  }

  private withInbox<T>(work: (client: ImapFlow) => Promise<T>) {
    return this.withMailbox("inbox", work);
  }

  supportsPush() {
    return !!this.idleClient && this.connected;
  }

  private ensureIdle() {
    if (!this.watchInbox || this.idleClient || Date.now() < this.idleRetryAt)
      return;
    return (this.idleStarting ??= this.startIdle(this.generation).finally(
      () => {
        this.idleStarting = undefined;
      },
    ));
  }

  private async startIdle(generation: number) {
    let client: ImapFlow | undefined;
    try {
      client = await this.client(0);
      if (generation !== this.generation) {
        client.close();
        return;
      }
      client.on("exists", () => {
        if (this.idleClient === client) this.mailChanged?.();
      });
      client.on("flags", () => {
        if (this.idleClient === client) this.mailChanged?.();
      });
      client.on("expunge", () => {
        if (this.idleClient === client) this.mailChanged?.();
      });
      client.on("close", () => {
        if (this.idleClient === client) {
          this.idleClient = undefined;
          this.idleRetryAt = Date.now() + idleRetryDelay;
          this.changed();
        }
      });
      await client.connect();
      await client.mailboxOpen("INBOX", { readOnly: true });
      if (generation !== this.generation || !this.watchInbox) {
        client.close();
        return;
      }
      this.idleClient = client;
      void client.idle().catch(() => {
        if (this.idleClient === client) {
          this.idleClient = undefined;
          this.idleRetryAt = Date.now() + idleRetryDelay;
          client?.close();
          this.changed();
        }
      });
    } catch {
      client?.close();
      if (generation === this.generation && this.watchInbox)
        this.idleRetryAt = Date.now() + idleRetryDelay;
    }
  }

  async connect() {
    if (this.connecting)
      throw new GmailFailure(`${this.providerName}正在连接，请稍候`);
    this.connecting = true;
    this.error = undefined;
    this.changed();
    const generation = ++this.generation;
    this.closeCommandClient();
    this.stopIdle();
    this.idleRetryAt = 0;
    this.imapDirect = false;
    try {
      await this.withInbox(async (client) => {
        if (!client.mailbox)
          throw new GmailFailure(`${this.providerName}未打开收件箱`);
      });
      if (generation !== this.generation) return;
      const { email } = this.credentials();
      this.store.mutate((state) => {
        state.settings.inboxProvider = this.inboxProvider;
        state.settings.mailTransport = "smtp";
        if (!this.fastmail && !this.zoho) {
          state.settings.smtpHost = QQ_SMTP_HOST;
          state.settings.smtpPort = QQ_SMTP_PORT;
          state.settings.smtpSecure = true;
        }
        state.settings.smtpUser = email;
        state.queuePaused = true;
        logQQ(state, `${this.providerName}已连接`, email);
      });
      this.storeSecret(email);
      this.connected = true;
      await this.ensureIdle();
      if (generation !== this.generation) return;
      this.connecting = false;
      this.changed();
    } catch (error) {
      if (generation !== this.generation) return;
      this.connecting = false;
      this.connected = false;
      this.error =
        error instanceof Error ? error.message : `${this.providerName}连接失败`;
      this.changed();
      throw error instanceof GmailFailure
        ? error
        : new GmailFailure(this.error);
    }
  }

  /**
   * Instant switch to an already-saved IMAP account. Adopts any warm socket from
   * background monitoring so the cached inbox renders immediately and server sync
   * plus IDLE run asynchronously without blocking the UI.
   */
  activateSaved(warm?: WarmImapClient) {
    const { email } = this.credentials();
    this.connecting = false;
    this.error = undefined;
    this.generation++;
    this.closeCommandClient();
    this.stopIdle();
    this.idleRetryAt = 0;
    this.watchInbox = true;
    this.imapDirect = warm?.imapDirect ?? false;
    if (warm && warm.client.usable && !imapClientErrors.has(warm.client)) {
      this.commandClient = warm.client;
      this.sentFolder = warm.sentFolder;
      this.commandTimer = setTimeout(
        () => this.closeCommandClient(),
        commandKeepAliveMs,
      ).unref();
    }
    this.storeSecret(email);
    this.connected = true;
    this.changed();
    void this.ensureIdle();
  }

  private storeSecret(email: string) {
    // Keep only the non-sensitive account identity here; the authorization
    // code remains in the existing encrypted SMTP secret.
    this.store.setSecret(this.accountSecret, JSON.stringify({ email }));
  }

  async verify() {
    await this.withInbox(async () => undefined);
    return true;
  }

  private async listFolder(folder: QQFolder, limit: number) {
    const size = Math.min(Math.max(Math.trunc(limit) || 20, 1), 200);
    return this.withMailbox(folder, (client) =>
      this.latest(client, folder, size),
    );
  }

  private async latest(client: ImapFlow, folder: QQFolder, size: number) {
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
      .map((row) => this.metadata(row, folder, client));
  }

  /** Read an explicitly bound account without changing the app's selected mailbox. */
  async checkSavedInbox(watch: boolean) {
    this.watchInbox = watch;
    if (!watch) this.stopIdle();
    const messages = await this.listFolder("inbox", 50);
    void this.ensureIdle();
    return messages;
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
          .map((row) => this.metadata(row, input.folder, client)),
        cursor: available.length > ids.length ? String(ids.at(-1)) : undefined,
      };
    });
  }
  async inbox(limit = 20): Promise<InboxMessage[]> {
    if (!this.connected) throw new GmailFailure(`请先连接${this.providerName}`);
    const messages = await this.listFolder("inbox", limit);
    void this.ensureIdle();
    return messages;
  }

  async sent(limit = 20): Promise<InboxMessage[]> {
    if (!this.connected) throw new GmailFailure(`请先连接${this.providerName}`);
    return this.listFolder("sent", limit);
  }

  private metadata(
    row: FetchMessageObject,
    folder: QQFolder,
    client: ImapFlow,
  ): InboxMessage {
    return {
      id: imapId(
        this.provider,
        this.settings().smtpUser,
        folder,
        row.uid,
        client.mailbox,
      ),
      messageId: row.envelope?.messageId,
      from: accountFromEnvelope(row.envelope?.from),
      to:
        row.envelope?.to
          ?.map((entry) => entry.address)
          .filter(Boolean)
          .join(", ") || undefined,
      inReplyTo: row.envelope?.inReplyTo,
      subject: row.envelope?.subject || "（无主题）",
      date: dateValue(row.internalDate || row.envelope?.date),
      snippet: "",
      unread: flagsUnread(row.flags),
    };
  }

  async readMessage(id: string): Promise<InboxMessage> {
    if (!this.connected && !this.savedAccount)
      throw new GmailFailure(`请先连接${this.providerName}`);
    const { folder } = parseImapId(id, this.provider);
    return this.withMailbox(folder, async (client) => {
      const uid = checkImapId(
        id,
        this.provider,
        this.settings().smtpUser,
        client.mailbox,
      );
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
      if (!row || row.uid !== uid || !row.source)
        throw new GmailFailure(`${this.providerName}未返回邮件内容`);
      const parsed = await simpleParser(row.source);
      const html = typeof parsed.html === "string" ? parsed.html : "";
      const safeHtml = html ? sanitizeMailHtml(html) : "";
      const htmlText = safeHtml ? cleanHtmlMailText(safeHtml) : "";
      const plain = typeof parsed.text === "string" ? parsed.text : "";
      const body = (htmlText || cleanPlainMailText(plain)).slice(0, 200000);
      const message = this.metadata(row, folder, client);
      message.messageId = parsed.messageId || message.messageId;
      message.references =
        typeof parsed.references === "string"
          ? [parsed.references]
          : parsed.references;
      const replyTo = parsed.replyTo?.text?.trim();
      if (replyTo) message.replyTo = replyTo;
      message.snippet = preview(plain || htmlText);
      message.body = body || message.snippet;
      const attachmentNames = parsed.attachments.flatMap((file) =>
        file.filename ? [file.filename] : [],
      );
      if (attachmentNames.length) message.attachmentNames = attachmentNames;
      if (safeHtml && htmlText) message.htmlBody = safeHtml.slice(0, 300000);
      return message;
    });
  }

  async deleteMessage(id: string) {
    const result = await this.deleteMessages([id]);
    if (!result.ids.includes(id))
      throw new GmailFailure("邮箱未确认移动邮件，请刷新核查");
    return { id };
  }

  async deleteMessages(ids: string[]) {
    if (!this.connected) throw new GmailFailure(`请先连接${this.providerName}`);
    const generation = this.generation;
    const current = () => {
      if (generation !== this.generation)
        throw new GmailFailure("邮箱已切换，请重新选择邮件");
    };
    const targets = [...new Set(ids)].map((id) =>
      parseImapId(id, this.provider),
    );
    const done: string[] = [];
    for (const folder of new Set(targets.map((target) => target.folder))) {
      current();
      try {
        await this.withMailbox(folder, async (client) => {
          const batch = targets.filter((target) => target.folder === folder);
          const validate = (id: string) =>
            checkImapId(
              id,
              this.provider,
              this.settings().smtpUser,
              client.mailbox,
            );
          for (const target of batch) validate(target.id);
          const trash = await trashFolder(client);
          for (const target of batch) {
            current();
            if (await moveToTrash(client, validate(target.id), trash))
              done.push(target.id);
          }
        });
      } catch (error) {
        current();
        if (!done.length) throw error;
        break;
      }
    }
    current();
    return { ids: done };
  }

  async setUnreadMany(ids: string[], unread: boolean) {
    if (!this.connected) throw new GmailFailure(`请先连接${this.providerName}`);
    if (!ids.length) return { ids, unread };
    if (ids.some((id) => parseImapId(id, this.provider).folder !== "inbox"))
      throw new GmailFailure("发件箱邮件不能修改已读状态");
    await this.withInbox(async (client) => {
      const uids = [
        ...new Set(
          ids.map((id) =>
            checkImapId(
              id,
              this.provider,
              this.settings().smtpUser,
              client.mailbox,
            ),
          ),
        ),
      ];
      const options = { uid: true, silent: true };
      const updated = unread
        ? await client.messageFlagsRemove(uids, ["\\Seen"], options)
        : await client.messageFlagsAdd(uids, ["\\Seen"], options);
      if (!updated)
        throw new GmailFailure(
          `${this.providerName}未接受已读状态修改，请重试`,
        );
      const confirmed = await client.fetchAll(
        uids,
        { uid: true, flags: true },
        { uid: true },
      );
      const matching = new Set(
        confirmed
          .filter((row) => row.flags && flagsUnread(row.flags) === unread)
          .map((row) => row.uid),
      );
      if (!uids.every((uid) => matching.has(uid)))
        throw new GmailFailure(
          `${this.providerName}未确认所有邮件的已读状态，请刷新后重试`,
        );
    });
    return { ids: [...new Set(ids)], unread };
  }

  async setUnread(id: string, unread: boolean) {
    const result = await this.setUnreadMany([id], unread);
    return { id, unread: result.unread };
  }

  private stopIdle() {
    const client = this.idleClient;
    this.idleClient = undefined;
    client?.close();
  }

  close() {
    this.generation++;
    this.closeCommandClient();
    this.stopIdle();
    this.idleRetryAt = 0;
    this.connected = false;
    this.connecting = false;
    this.error = undefined;
  }

  disconnect() {
    this.close();
    this.store.deleteSecret(this.accountSecret);
    this.store.mutate((state) => {
      if (state.settings.inboxProvider === this.inboxProvider)
        state.settings.inboxProvider = undefined;
      state.queuePaused = true;
      logQQ(state, `${this.providerName}已断开`, "未删除邮箱中的邮件");
    });
    this.changed();
  }
}
