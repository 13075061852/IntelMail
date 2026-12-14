import { type BrowserWindow, dialog } from "electron";
import { readFile, stat } from "node:fs/promises";
import { z } from "zod";
import { prepareMailAccount } from "../mail/accounts.js";
import { mailAccount, savedMailAccounts } from "../../shared/mail/accounts.js";
import type { GoogleGmailService } from "../mailbox/google-gmail.js";
import type { QQMailService } from "../mailbox/qq-mail.js";
import type { MailboxSync } from "../mailbox/mailbox-sync.js";
import type { SavedMailboxMonitor } from "../mailbox/saved-mailboxes.js";
import type { Store } from "../store.js";
import { type MailboxAccountStatus } from "../../shared/mail/gmail.js";
import { gmailActionSchema } from "../../shared/validation.js";
import type { GmailStatus } from "../../shared/mail/gmail.js";
import type { Register } from "./router.js";

export function inboxProviderFor(account: { smtpHost: string }) {
  const host = account.smtpHost.toLowerCase();
  if (host === "smtp.zoho.com" || host === "smtppro.zoho.com")
    return "zoho" as const;
  if (host === "smtp.fastmail.com") return "fastmail" as const;
  return host === "smtp.qq.com" ? ("qq" as const) : undefined;
}

type Dependencies = {
  handle: Register;
  store: Store;
  googleGmail: GoogleGmailService;
  qqMail: QQMailService;
  mailbox: MailboxSync;
  savedMailboxMonitor: SavedMailboxMonitor;
  savedImap: Map<string, QQMailService>;
  activeMailboxSource: () => GoogleGmailService | QQMailService;
  mailboxSource: {
    status: () => GmailStatus & { mailboxAccounts: MailboxAccountStatus[] };
  };
  hasSendingMail: () => boolean;
  getWindow: () => BrowserWindow | null;
  notifyChanged: () => void;
};

export function registerAccounts({
  handle,
  store,
  googleGmail,
  qqMail,
  mailbox,
  savedMailboxMonitor,
  savedImap,
  activeMailboxSource,
  mailboxSource,
  hasSendingMail,
  getWindow,
  notifyChanged,
}: Dependencies) {
  handle("gmail:status", () => mailboxSource.status());
  handle("gmail:credential", async (data) => {
    const { kind, text: supplied } = z
      .object({
        kind: z.enum(["bundle", "oauth", "pubsub"]),
        text: z.string().trim().min(1).max(200_000).optional(),
      })
      .parse(data);
    let text = supplied;
    if (text === undefined) {
      const window = getWindow();
      if (!window) throw new Error("窗口尚未准备好");
      const picked = await dialog.showOpenDialog(window, {
        title:
          kind === "bundle"
            ? "选择 Google 统一配置文件（IntelMail-Google-Credentials.json）"
            : kind === "oauth"
              ? "选择 Google OAuth 客户端 JSON"
              : "选择 Pub/Sub 服务账号密钥 JSON",
        properties: ["openFile"],
        filters: [{ name: "JSON 凭据", extensions: ["json"] }],
      });
      const path = picked.filePaths[0];
      if (picked.canceled || !path) return { canceled: true };
      // Credentials are small; refuse anything unexpectedly large.
      if ((await stat(path)).size > 200_000)
        throw new Error("这个 JSON 文件过大，请选择 Google 凭据 JSON 文件");
      text = await readFile(path, "utf8");
    }
    let imported: { oauth: boolean; pubsub: boolean };
    if (kind === "bundle") {
      imported = googleGmail.importBundle(text);
    } else if (kind === "oauth") {
      googleGmail.importOAuthClient(text);
      imported = { oauth: true, pubsub: googleGmail.pushConfigured() };
    } else {
      googleGmail.importPubsubKey(text);
      imported = { oauth: googleGmail.oauthConfigured(), pubsub: true };
    }
    return { canceled: false, imported, status: googleGmail.status() };
  });
  handle("gmail:action", async (data) => {
    const action = gmailActionSchema.parse(data);
    if (
      hasSendingMail() &&
      [
        "connect-qq",
        "connect-zoho",
        "connect-google",
        "connect-google-account",
        "switch-google-account",
        "switch-mailbox",
        "disconnect-google-account",
        "disconnect",
      ].includes(action.type)
    )
      throw new Error("正在发送邮件，请稍后再切换邮箱连接");
    if (
      action.type === "connect-google" ||
      action.type === "connect-google-account"
    ) {
      qqMail.close();
      store.mutate((s) => {
        s.settings.inboxProvider = "google-api";
      });
      if (action.type === "connect-google") await googleGmail.connect();
      else await googleGmail.addAccount();
      if (!googleGmail.status().connected)
        throw new Error("Google 邮箱尚未连接");
      store.mutate((s) => {
        s.settings.mailTransport = "google-api";
        s.queuePaused = true;
      });
      return;
    }
    const parkActiveImap = () => {
      const settings = store.settings();
      if (
        settings.inboxProvider !== "qq-imap" &&
        settings.inboxProvider !== "zoho-imap"
      ) {
        qqMail.close();
        return;
      }
      const warm = qqMail.takeCommandClient();
      const prevId = `smtp:${mailAccount(settings).id}`;
      qqMail.close();
      if (warm) {
        const existing = savedImap.get(prevId);
        if (existing) existing.adoptCommandClient(warm);
        else warm.client.close();
      }
    };
    if (action.type === "switch-mailbox") {
      if (!action.accountId) throw new Error("请选择要切换的邮箱");
      if (action.accountId.startsWith("google:")) {
        const email = action.accountId.slice("google:".length);
        if (!email) throw new Error("请选择要使用的 Google 账号");
        const before = store.settings().inboxProvider;
        parkActiveImap();
        store.mutate((s) => {
          s.settings.inboxProvider = "google-api";
          s.settings.mailTransport = "google-api";
          s.queuePaused = true;
        });
        await googleGmail.switchTo(email);
        if (before !== "google-api") mailbox?.connectionChanged();
        return;
      }
      if (!action.accountId.startsWith("smtp:"))
        throw new Error("该邮箱不能用于收件箱切换");
      const id = action.accountId.slice("smtp:".length);
      const before = store.snapshot();
      const account = savedMailAccounts(before.settings).find(
        (item) => item.id === id && item.smtpPasswordSet,
      );
      const provider = account && inboxProviderFor(account);
      if (!account || !provider)
        throw new Error("该邮箱不可用，请在邮箱账户中重新连接");
      const prevImapId =
        before.settings.inboxProvider === "qq-imap" ||
        before.settings.inboxProvider === "zoho-imap"
          ? `smtp:${mailAccount(before.settings).id}`
          : undefined;
      const next = { ...before, settings: structuredClone(before.settings) };
      if (prevImapId && prevImapId !== action.accountId) {
        parkActiveImap();
      } else if (!prevImapId) {
        qqMail.close();
      }
      Object.assign(next.settings, account, {
        mailTransport: "smtp" as const,
        inboxProvider: provider === "zoho" ? "zoho-imap" : "qq-imap",
      });
      prepareMailAccount(store, before.settings, next.settings);
      next.queuePaused = true;
      store.save(next);
      if (prevImapId === action.accountId && qqMail.status().connected) {
        notifyChanged();
        return;
      }
      const savedSource = savedImap.get(action.accountId);
      savedSource?.pauseIdle();
      const warm = savedSource?.takeCommandClient();
      qqMail.activateSaved(warm);
      return;
    }
    if (action.type === "switch-google-account") {
      if (!action.email) throw new Error("请选择要使用的 Google 账号");
      const before = store.settings().inboxProvider;
      parkActiveImap();
      store.mutate((s) => {
        s.settings.inboxProvider = "google-api";
        s.settings.mailTransport = "google-api";
        s.queuePaused = true;
      });
      await googleGmail.switchTo(action.email);
      if (before !== "google-api") mailbox?.connectionChanged();
      return;
    }
    if (action.type === "disconnect-google-account") {
      if (!action.email) throw new Error("请选择要断开的 Google 账号");
      return googleGmail.disconnect(action.email);
    }
    if (action.type === "connect-qq") {
      store.mutate((s) => {
        s.settings.inboxProvider = "qq-imap";
      });
      return qqMail.connect();
    }
    if (action.type === "connect-zoho") {
      const host = store.settings().smtpHost.toLowerCase();
      if (host !== "smtp.zoho.com" && host !== "smtppro.zoho.com")
        throw new Error("请先在设置中选择并保存 Zoho Mail 账户");
      store.mutate((s) => {
        s.settings.inboxProvider = "zoho-imap";
      });
      return qqMail.connect();
    }
    if (action.type === "verify") {
      await activeMailboxSource().verify();
      return;
    }
    if (action.type === "cancel") {
      googleGmail.cancel();
      return;
    }
    if (action.type === "disconnect") {
      if (
        store.settings().inboxProvider === "qq-imap" ||
        store.settings().inboxProvider === "zoho-imap"
      )
        qqMail.disconnect();
      else await googleGmail.disconnect();
      // Leaving the account drops cached bodies so mail content does not linger.
      store.clearMailBodies();
      mailbox?.connectionChanged();
      savedMailboxMonitor?.refresh();
    }
  });
}
