import { StateFeed } from "../shared/state-delta.js";
import { templateImageSchema } from "../shared/template-image.js";
import { mailSearchSchema } from "../shared/mail-search.js";
import {
  exportBusiness,
  parseBusiness,
  restoreBusiness,
} from "../shared/backup.js";
import { collectReplies } from "../shared/workspace.js";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  Notification,
  nativeImage,
  net,
  session as electronSession,
  type IpcMainInvokeEvent,
} from "electron";
import { join, dirname } from "node:path";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { fileURLToPath } from "node:url";
import { prepareMailAccount } from "./mail-accounts.js";
import { mailAccount, savedMailAccounts } from "../shared/mail-accounts.js";
import { GOOGLE_ACCOUNTS_SECRET } from "../shared/google-mailbox.js";
import { CodexGmailService } from "./codex-gmail.js";
import { GoogleGmailService } from "./google-gmail.js";
import { QQMailService } from "./qq-mail.js";
import { MailboxSync } from "./mailbox-sync.js";
import { Store } from "./store.js";
import { Composer } from "./agent.js";
import { Mailer } from "./mailer.js";
import { MailDrafts } from "./mail-drafts.js";
import { CustomerImportWatcher } from "./customer-import.js";
import { SenderIcons } from "./sender-icons.js";
import { ProductCatalogCache } from "./product-catalog.js";
import { WebsiteInquiries } from "./website-inquiries.js";
import { SubscriptionThanks } from "./subscription-thanks.js";
import { subscriptionThanksConfigSchema } from "../shared/subscription-thanks.js";
import { websiteInquiriesRequest } from "../shared/website-inquiries.js";
import { websiteChatSuggestionRequest, websiteReplyRequestSchema } from "../shared/website-reply-assistant.js";
import { chatRegionSamples } from "../shared/website-chat-regions.js";
import { websiteNewsWrite, websiteNewsTranslate, websiteNewsTranslateBatch, websiteNewsIllustrate, websiteNewsImageData, type WebsiteNewsProgressStep } from "../shared/website-news.js";
import { websiteCategoryTranslate, websiteProductTranslate } from "../shared/website-product-languages.js";
import { contentLanguage } from "../shared/content-languages.js";
import { generateWebsiteNewsImage } from "./website-news-image.js";
import { discoverLeads } from "./lead-discovery.js";
import { searchWeb } from "./lead-search.js";
import { LeadJobService } from "./lead-jobs.js";
import {
  applyCommand,
  applySettings,
  companyForSender,
  seedCompanyProfiles,
} from "../shared/domain.js";
import type { InboxMessage } from "../shared/gmail.js";
import {
  commandSchema,
  generateRequestSchema,
  translationRequestSchema,
  authActionSchema,
  providerBalanceRequestSchema,
  gmailActionSchema,
  gmailMessageIdSchema,
  gmailDeleteBatchSchema,
  gmailReadStateSchema,
  gmailReadStateBatchSchema,
  mailDraftActionSchema,
  importRowsSchema,
  senderIconRequestSchema,
} from "../shared/validation.js";
import { ModelAuthService } from "./model-auth.js";
import { ProviderBalanceService } from "./provider-balance.js";
const root = dirname(fileURLToPath(import.meta.url));
const dev = !app.isPackaged && process.argv.includes("--dev");
let window: BrowserWindow | null = null;
let store: Store;
let mailer: Mailer;
let mailDrafts: MailDrafts;
let subscriptionThanks: SubscriptionThanks | undefined;
let customerImport: CustomerImportWatcher;
let senderIcons: SenderIcons;
const hasSendingMail = () => {
  const state = store.snapshot();
  return state.customers.some((c) => c.status === "sending") ||
    !!state.mailDrafts?.some((d) => d.status === "sending");
};
let modelAuth: ModelAuthService;
let codexGmail: CodexGmailService;
let googleGmail: GoogleGmailService;
let qqMail: QQMailService;
let mailbox: MailboxSync;
let mailNotification: Notification | undefined;
function inboxProviderFor(account: { smtpHost: string }) {
  const host = account.smtpHost.toLowerCase();
  if (host === "smtp.zoho.com" || host === "smtppro.zoho.com")
    return "zoho" as const;
  if (host === "smtp.fastmail.com") return "fastmail" as const;
  return host === "smtp.qq.com" ? ("qq" as const) : undefined;
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app
    .whenReady()
    .then(() => {
      // Windows resolves the taskbar icon from the AUMID's registered shortcut.
      // In a packaged build the NSIS shortcut provides it; in dev an unmatched
      // AUMID makes Windows fall back to the electron.exe atom icon, so keep the
      // default identity there and let the window icon stand in.
      if (process.platform === "win32" && app.isPackaged)
        app.setAppUserModelId("com.intelmail.desktop.mail");
      let changeNotification: ReturnType<typeof setTimeout> | undefined;
      const notifyChanged = () => {
        changeNotification ??= setTimeout(() => {
          changeNotification = undefined;
          window?.webContents.send("changed");
        }, 16);
      };
      store = new Store(app.getPath("userData"), notifyChanged);
      customerImport = new CustomerImportWatcher(store, notifyChanged);
      customerImport.start(store.settings().customerImportPath);
      senderIcons = new SenderIcons(
        join(app.getPath("userData"), "sender-icons"),
      );
      const resolveSystemProxy = async (url: string) => {
        await electronSession.defaultSession.forceReloadProxyConfig();
        return electronSession.defaultSession.resolveProxy(url);
      };
      modelAuth = new ModelAuthService(
        store,
        (flow) => window?.webContents.send("auth", flow),
        (url) => shell.openExternal(url),
        resolveSystemProxy,
      );
      const balances = new ProviderBalanceService(
        modelAuth.vault,
        (input, init) => net.fetch(input, init),
        Date.now,
        async (providerId) => {
          const runtime = await modelAuth.runtime();
          await runtime.getAuth(providerId, {
            signal: AbortSignal.timeout(10000),
          });
        },
      );
      const showDesktopNotification = (
        title: string,
        body: string,
        onClick?: () => void,
      ) => {
        if (!Notification.isSupported()) return undefined;
        const notification = new Notification({ title, body, silent: false });
        if (onClick) notification.on("click", onClick);
        notification.show();
        return notification;
      };
      const productCatalog = new ProductCatalogCache(store);
      const notifiedGenerationJobs = new Set<string>();
      const composer = new Composer(store, app.getPath("userData"), modelAuth, {
        productCatalog: () => productCatalog.forWriting(),
        searchResearch: async (query, limit, signal) =>
          searchWeb(await leadSearchContext(), query, limit, signal, true),
        senderEmail: () => {
          const settings = store.settings();
          if (settings.mailTransport === "google-api")
            return googleGmail?.status().email;
          if (settings.mailTransport === "codex-gmail")
            return codexGmail?.status().email;
          return settings.smtpUser;
        },
        onProgress: (progress) => {
          window?.webContents.send("generation:progress", progress);
          if (
            !progress.running &&
            !notifiedGenerationJobs.has(progress.jobId)
          ) {
            notifiedGenerationJobs.add(progress.jobId);
            while (notifiedGenerationJobs.size > 100)
              notifiedGenerationJobs.delete(
                notifiedGenerationJobs.values().next().value!,
              );
            showDesktopNotification(
              "IntelMail · 邮件撰写完成",
              `已完成 ${progress.processed} 封：成功 ${progress.succeeded}，失败或跳过 ${progress.failed}。`,
              () => {
                if (window?.isMinimized()) window.restore();
                window?.focus();
              },
            );
          }
        },
      });
      googleGmail = new GoogleGmailService(store, () => {
        void mailbox?.refresh();
        notifyChanged();
      });
      codexGmail = new CodexGmailService(
        store,
        join(app.getPath("userData"), "codex-gmail-workspace"),
        resolveSystemProxy,
        () => {
          mailbox?.connectionChanged();
          notifyChanged();
        },
      );
      qqMail = new QQMailService(
        store,
        () => {
          mailbox?.connectionChanged();
          notifyChanged();
        },
        () => {
          void mailbox?.refresh();
        },
        undefined,
        resolveSystemProxy,
      );
      const activeMailboxSource = () => {
        const provider = store.settings().inboxProvider;
        return provider === "qq-imap" || provider === "zoho-imap"
          ? qqMail
          : provider === "google-api"
            ? googleGmail
            : codexGmail;
      };
      const mailboxSource = {
        status: () => {
          const status = activeMailboxSource().status();
          const google = googleGmail.status();
          const googleAccounts = (google.googleAccounts ?? []).map((account) => ({
            ...account,
            active:
              status.provider === "google" &&
              account.email.toLowerCase() === status.email?.toLowerCase(),
          }));
          const savedInboxAccounts = savedMailAccounts(store.settings())
            .filter((account) => account.smtpPasswordSet)
            .map((account) => ({ account, provider: inboxProviderFor(account) }))
            .filter(
              (value): value is typeof value & { provider: "qq" | "zoho" | "fastmail" } =>
                !!value.provider,
            )
            .map(({ account, provider }) => ({
              id: `smtp:${account.id}`,
              email: account.smtpUser,
              provider,
              active:
                status.provider === provider &&
                account.smtpUser.toLowerCase() === status.email?.toLowerCase(),
            }));
          return {
            ...status,
            googleAccounts,
            mailboxAccounts: [
              ...savedInboxAccounts,
              ...googleAccounts.map((account) => ({
                id: `google:${account.email.toLowerCase()}`,
                email: account.email,
                provider: "google" as const,
                active: account.active,
              })),
            ],
            // Setup state belongs to the Google tab, not the active provider.
            oauthConfigured: google.oauthConfigured,
            pushConfigured: google.pushConfigured,
          };
        },
        inbox: (limit: number) => activeMailboxSource().inbox(limit),
        sent: (limit: number) => activeMailboxSource().sent(limit),
        readMessage: (id: string) => activeMailboxSource().readMessage(id),
        setUnread: (id: string, unread: boolean) =>
          activeMailboxSource().setUnread(id, unread),
        setUnreadMany: (ids: string[], unread: boolean) =>
          activeMailboxSource().setUnreadMany(ids, unread),
        deleteMessage: (id: string) => activeMailboxSource().deleteMessage(id),
        // Only providers that batch expose it, so MailboxSync can fall back.
        get deleteMessages() {
          const source = activeMailboxSource() as {
            deleteMessages?: (ids: string[]) => Promise<{ ids: string[] }>;
          };
          const batch = source.deleteMessages;
          return batch ? (ids: string[]) => batch.call(source, ids) : undefined;
        },
        supportsPush: () => activeMailboxSource().supportsPush?.() ?? false,
      };
      mailbox = new MailboxSync(
        mailboxSource,
        (snapshot) => {
          if (snapshot.account && store.snapshot().sendRecords?.length) {
            const next = store.get();
            if (collectReplies(next, snapshot.account, snapshot.messages))
              store.save(next);
          }
          window?.webContents.send("gmail:mailbox", snapshot);
          if (!snapshot.account || snapshot.newCount === 0) {
            mailNotification?.close();
            mailNotification = undefined;
          }
        },
        (count) => {
          if (!Notification.isSupported()) return;
          mailNotification?.close();
          mailNotification = showDesktopNotification(
            "IntelMail · 新邮件",
            `收到 ${count} 封新邮件，点击查看收件箱。`,
            () => {
              if (window?.isMinimized()) window.restore();
              window?.focus();
              window?.webContents.send("gmail:open");
            },
          );
        },
        {
          cache: {
            read: (account, id) => {
              const stored = store.mailBody(account, id);
              if (!stored) return undefined;
              try {
                return JSON.parse(stored) as InboxMessage;
              } catch {
                return undefined;
              }
            },
            write: (account, id, message) => {
              store.saveMailBody(account, id, JSON.stringify(message));
            },
            readMailbox: (account) => {
              const stored = store.mailboxSnapshot(account);
              return stored as InboxMessage[] | undefined;
            },
            writeMailbox: (account, messages) => {
              store.saveMailboxSnapshot(account, messages);
            },
          },
        },
      );
      mailbox.start();
      // Restore the selected inbox provider after the BrowserWindow exists.
      // Standard IMAP providers reuse the encrypted SMTP application password.
      const restoreMailbox = async (attempt = 1): Promise<void> => {
        try {
          const settings = store.settings();
          if (
            settings.inboxProvider === "qq-imap" ||
            settings.inboxProvider === "zoho-imap"
          ) {
            if (qqMail.hasSavedAccount()) await qqMail.connect();
            return;
          }
          if (settings.inboxProvider === "google-api") {
            // Saved mailboxes reconnect silently; never open a browser on startup.
            if (
              store.secret(GOOGLE_ACCOUNTS_SECRET) ||
              store.secret("google-gmail-api:token")
            )
              await googleGmail.restore();
            return;
          }
          await codexGmail.detect();
          const saved =
            settings.mailTransport === "codex-gmail" &&
            !!store.secret("codex-gmail:account");
          if (!saved) return;
          const state = codexGmail.status();
          if (state.connected || state.flow === "authorizing") return;
          if (!state.codexAvailable) throw new Error("Codex 尚未就绪");
          await codexGmail.connect();
        } catch {
          if (attempt >= 5) return;
          const delay = [3000, 8000, 20000, 45000][attempt - 1] || 45000;
          setTimeout(() => void restoreMailbox(attempt + 1), delay);
        }
      };
      mailer = new Mailer(
        store,
        resolveSystemProxy,
        codexGmail,
        googleGmail,
        () =>
          showDesktopNotification(
            "IntelMail · 邮件发送完成",
            "发送队列中的邮件已全部发送完成。",
            () => {
              if (window?.isMinimized()) window.restore();
              window?.focus();
              window?.webContents.send("gmail:open");
            },
          ),
      );
      mailer.start();
      mailDrafts = new MailDrafts(
        store,
        mailboxSource,
        (id) => mailbox.peek(id),
        (account) =>
          mailer
            .senderAccounts()
            .some((sender) => sender.email.toLowerCase() === account.toLowerCase()),
      );
      electronSession.defaultSession.setPermissionRequestHandler(
        (_wc, _permission, callback) => callback(false),
      );
      electronSession.defaultSession.webRequest.onHeadersReceived(
        (details, callback) => {
          // Mail-body srcdoc frames inherit this policy and apply their own CSP.
          const csp = `default-src 'self'; script-src 'self'${dev ? " 'unsafe-inline'" : ""}; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self'; connect-src 'self'${dev ? " ws://127.0.0.1:5173" : ""}; object-src 'none'; base-uri 'none'; frame-src 'self'`;
          callback({
            responseHeaders: {
              ...details.responseHeaders,
              "Content-Security-Policy": [csp],
            },
          });
        },
      );
      // A multi-resolution .ico keeps the window/taskbar icon crisp at any
      // display scale; the PNG stays as the fallback for non-Windows builds.
      const appIconPath = join(
        app.getAppPath(),
        process.platform === "win32" ? "build/icon.ico" : "build/icon.png",
      );
      const appIcon = nativeImage.createFromPath(appIconPath);
      const windowIcon = appIcon.isEmpty() ? undefined : appIcon;
      window = new BrowserWindow({
        width: 1440,
        height: 930,
        minWidth: 800,
        minHeight: 600,
        title: "IntelMail",
        icon: windowIcon,
        titleBarStyle: "hidden",
        titleBarOverlay: {
          color: "#00000000",
          symbolColor: "#63718a",
          height: 32,
        },
        backgroundColor: "#f6f8fc",
        autoHideMenuBar: true,
        webPreferences: {
          preload: join(root, "preload.cjs"),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
          spellcheck: false,
        },
      });
      const renderer = join(root, "../../dist/index.html");
      const trusted = (url: string) =>
        dev
          ? new URL(url).origin === "http://127.0.0.1:5173"
          : url === new URL(`file:///${renderer.replace(/\\/g, "/")}`).href;
      window.webContents.on("will-navigate", (event, url) => {
        if (!trusted(url)) event.preventDefault();
      });
      window.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https:\/\//i.test(url)) void shell.openExternal(url);
        return { action: "deny" };
      });
      const handle = (channel: string, fn: (data: unknown, event: IpcMainInvokeEvent) => unknown) =>
        ipcMain.handle(channel, (event, data) => {
          if (
            event.sender !== window?.webContents ||
            event.senderFrame !== window.webContents.mainFrame ||
            !trusted(event.senderFrame.url)
          )
            throw new Error("非法请求来源");
          return fn(data, event);
        });
      const stateFeed = new StateFeed();
      const websiteInquiries = new WebsiteInquiries((input, init) => net.fetch(input, init), store);
      const thanks = new SubscriptionThanks(websiteInquiries, store, mailDrafts, mailer, (status) =>
        window?.webContents.send("website:subscription-thanks", status));
      subscriptionThanks = thanks;
      thanks.start();
      void websiteInquiries.restoreSession().then(() => {
        if (websiteInquiries.isConnected()) thanks.connectionChanged();
      }).catch(() => {});
      handle("website:inquiries", async (data) => {
        const action = websiteInquiriesRequest.parse(data);
        const result = await websiteInquiries.run(action);
        if ((action.type === "product-save" || action.type === "product-delete") && "catalog" in result)
          void productCatalog.refresh().catch(() => {});
        if (action.type === "login" || action.type === "logout" || !result.connected)
          thanks.connectionChanged();
        return result;
      });
      handle("website:subscription-thanks", () => thanks.status());
      handle("website:subscription-thanks-save", (data) => thanks.configure(subscriptionThanksConfigSchema.parse(data)));
      handle("state:delta", (version) =>
        stateFeed.read(
          store.snapshot(),
          z.number().int().nonnegative().parse(version),
        ),
      );
      handle("state", () => store.get());
      handle("mail:queue", () => mailer.status());
      handle("mail:senders", () => {
        const senders = mailer.senderAccounts();
        // Profiles used to fall back to one shared company object until the
        // first manual save. Seed every sender so identity, signature and both
        // cards are independent from the moment the account picker is opened.
        const profiles = store.snapshot().companyProfiles;
        const accounts = senders.map((sender) => sender.email);
        if (accounts.some((account) => !profiles?.[account.trim().toLowerCase()]))
          store.mutate((state) => seedCompanyProfiles(state, accounts));
        return senders;
      });
      handle("company:product-catalog-cache", () => productCatalog.cached());
      handle("company:product-catalog", () => productCatalog.refresh());
      const leadSearchContext = async (): Promise<
        import("./lead-search.js").LeadSearchContext
      > => {
        const settings = store.settings();
        const runtime = await modelAuth.runtime();
        const model = runtime.getModel(settings.provider, settings.model);
        if (!model) throw new Error("当前模型不可用，请先在设置中选择一个模型");
        const { ModelRegistry } =
          await import("@earendil-works/pi-coding-agent");
        return {
          runtime,
          registry: new ModelRegistry(runtime),
          model,
          agentDir: join(app.getPath("userData"), "agent"),
        };
      };
      const leadJobs = new LeadJobService(leadSearchContext, (job) =>
        window?.webContents.send("leads:job", job),
      );
      handle("leads:start", (data) =>
        leadJobs.start(data as import("./lead-discovery.js").LeadRequest),
      );
      handle("leads:status", () => leadJobs.status());
      handle("leads:cancel", () => leadJobs.cancel());
      handle("leads:search-status", async () => {
        const settings = store.settings();
        const runtime = await modelAuth.runtime();
        const model = runtime.getModel(settings.provider, settings.model);
        return {
          provider: settings.provider,
          model: settings.model,
          label: model ? `${settings.model}` : "未选择模型",
        };
      });
      let closeGuard = false;
      handle("window:close-guard", (value) => {
        closeGuard = z.boolean().parse(value);
      });
      handle("window:close", () => {
        closeGuard = false;
        window?.close();
      });
      window?.on("close", (event) => {
        if (closeGuard) {
          event.preventDefault();
          window?.webContents.send("window:close-request");
        }
      });
      handle("window:modal", (data) => {
        if (typeof data !== "boolean")
          throw new Error("Invalid window modal state");
        // The transparent overlay shows the dialog backdrop underneath it.
        window?.setTitleBarOverlay({
          symbolColor: data ? "#5f6b7d" : "#63718a",
        });
      });
      handle("auth:list", () => modelAuth.snapshot());
      handle("auth:balance", (data) => {
        const { providerId, refresh } =
          providerBalanceRequestSchema.parse(data);
        return balances.get(providerId, refresh, store.get().demo);
      });
      handle("auth:action", (data) =>
        modelAuth.action(authActionSchema.parse(data)),
      );
      handle("command", async (data) => {
        const c = commandSchema.parse(data);
        if (c.type === "reject" && c.ids.some((id) => composer.isGeneratingCustomer(id)))
          throw new Error("客户正在排队或写信，请等处理完成后再重写");
        if ((c.type === "demo" || c.type === "clearDemo") && hasSendingMail())
          throw new Error("正在发送邮件，请稍后切换工作区");
        if (c.type === "settings") {
          if (
            c.settings.mailTransport === "codex-gmail" &&
            !codexGmail.status().connected
          )
            throw new Error("请先连接 Gmail");
          if (
            c.settings.mailTransport === "google-api" &&
            !googleGmail.status().connected
          )
            throw new Error("请先连接 Google 邮箱");
          if (c.apiKey) throw new Error("请通过“登录配置”保存 API Key");
          const currentSettings = store.settings();
          if (
            ["provider", "model", "baseUrl"].some(
              (key) =>
                currentSettings[key as keyof typeof currentSettings] !==
                c.settings[key as keyof typeof c.settings],
            )
          )
            await modelAuth.validateSettings(c.settings);
          c.settings.apiKeySet =
            (await modelAuth.vault.read(c.settings.provider))?.type ===
            "api_key";
          if (hasSendingMail())
            throw new Error("正在发送邮件，请稍后修改邮箱账户");
        }
        if (c.type === "pause") {
          store.saveSettings(store.settings(), c.paused);
          return store.snapshot();
        }
        const before = c.type === "settings" ? store.snapshot() : store.get();
        let command = c;
        let selectedSender: ReturnType<Mailer["senderAccounts"]>[number] | undefined;
        if (c.type === "queue" || c.type === "approve") {
          const saved = mailer.senderAccounts();
          selectedSender = c.senderAccountId
            ? saved.find((account) => account.id === c.senderAccountId)
            : saved.find((account) => account.active) || saved[0];
          if (!selectedSender)
            throw new Error("请选择一个已保存且可发送的邮箱账号");
          command = { ...c, senderAccountId: selectedSender.id };
        }
        // Approval snapshots the company identity of the selected sender.
        // Keep the page's currently edited profile unchanged afterwards.
        const commandState =
          c.type === "approve" && selectedSender
            ? { ...before, company: companyForSender(before, selectedSender.email) }
            : before;
        const next = c.type === "settings"
          ? { ...before, settings: applySettings(before.settings, c) }
          : applyCommand(commandState, command);
        if (commandState !== before) next.company = before.company;
        // The selected saved sender is retained per mail. The scheduler uses
        // this value rather than the inbox account currently open on screen.
        if ((c.type === "queue" || c.type === "approve") && selectedSender) {
          const sender = selectedSender;
          if (!sender) throw new Error("所选发件账号已不可用，请重新选择");
          for (const customer of next.customers)
            if (c.ids.includes(customer.id) && customer.status === "queued") {
              customer.senderAccount = sender.email;
              customer.senderAccountId = sender.id;
            }
        }
        if (c.type === "settings") {
          if (
            c.smtpPassword ||
            [
              "smtpHost",
              "smtpPort",
              "smtpUser",
              "smtpSecure",
              "mailTransport",
            ].some(
              (key) =>
                before.settings[key as keyof typeof before.settings] !==
                c.settings[key as keyof typeof c.settings],
            )
          )
            next.queuePaused = true;
          prepareMailAccount(
            store,
            before.settings,
            next.settings,
            c.smtpPassword,
          );
          next.settings.apiKeySet = c.settings.apiKeySet;
          if (
            mailAccount(before.settings).id !== mailAccount(next.settings).id ||
            before.settings.mailTransport !== next.settings.mailTransport
          ) {
            qqMail.disconnect();
            if (next.settings.mailTransport !== "codex-gmail")
              codexGmail.close();
            if (next.settings.mailTransport !== "google-api")
              void googleGmail.close();
            next.settings.inboxProvider =
              next.settings.mailTransport === "codex-gmail"
                ? "codex-gmail"
                : next.settings.mailTransport === "google-api"
                  ? "google-api"
                  : undefined;
            next.queuePaused = true;
          }
        }
        if (c.type === "settings") {
          store.saveSettings(next.settings, next.queuePaused);
          if (c.smtpPassword && qqMail.status().connected) {
            qqMail.close();
            void restoreMailbox();
          }
        } else store.save(next);
        if (c.type === "mail-account-delete")
          store.deleteSecret(`mail-account:${c.id}`);
        if (c.type === "approve") composer.learnApprovals(c.ids);
        return next;
      });
      let restorePreview: { token: string; value: unknown } | undefined;
      handle("workspace", async (data) => {
        const request = z
          .discriminatedUnion("type", [
            z.object({ type: z.literal("export") }),
            z.object({ type: z.literal("backup-preview") }),
            z.object({
              type: z.literal("backup-restore"),
              token: z.string().uuid(),
            }),
            z.object({ type: z.literal("import-status") }),
            z.object({
              type: z.literal("import-control"),
              action: z.enum(["retry", "pause", "resume", "remove"]),
            }),
            z.object({
              type: z.literal("generation-control"),
              action: z.enum(["stop-pending", "cancel"]),
              customerId: z.string().max(100).optional(),
            }),
          ])
          .parse(data);
        if (request.type === "generation-control") {
          composer.control(request.action, request.customerId);
          return {};
        }
        if (request.type === "import-status")
          return { importStatus: customerImport.status() };
        if (request.type === "import-control")
          return { importStatus: await customerImport.control(request.action) };
        if (!window) throw new Error("窗口尚未准备好");
        if (request.type === "export") {
          const chosen = await dialog.showSaveDialog(window, {
            defaultPath: `IntelMail-${new Date().toISOString().slice(0, 10)}.json`,
            filters: [{ name: "业务备份", extensions: ["json"] }],
          });
          if (chosen.canceled || !chosen.filePath) return { canceled: true };
          writeFileSync(
            chosen.filePath,
            JSON.stringify(exportBusiness(store.get()), null, 2),
            "utf8",
          );
          return { path: chosen.filePath };
        }
        if (request.type === "backup-preview") {
          restorePreview = undefined;
          const chosen = await dialog.showOpenDialog(window, {
            properties: ["openFile"],
            filters: [{ name: "业务备份", extensions: ["json"] }],
          });
          if (chosen.canceled || !chosen.filePaths[0])
            return { canceled: true };
          if (statSync(chosen.filePaths[0]).size > 100_000_000)
            throw new Error("备份超过 100 MB，请分批恢复");
          const value = parseBusiness(
            JSON.parse(readFileSync(chosen.filePaths[0], "utf8")),
          );
          const token = crypto.randomUUID();
          restorePreview = { token, value };
          return {
            preview: {
              token,
              customers: value.data.customers.length,
              messages: value.data.sendRecords?.length ?? 0,
              createdAt: value.createdAt,
            },
          };
        }
        if (
          hasSendingMail() ||
          composer.isRunning() ||
          customerImport.status().running
        )
          throw new Error("请等待当前任务完成后再恢复");
        if (!restorePreview || request.token !== restorePreview.token)
          throw new Error("恢复预览已失效，请重新选择文件");
        const next = restoreBusiness(store.get(), restorePreview.value);
        store.backup();
        store.save(next);
        store.clearMailBodies();
        customerImport.restore(next.settings.customerImportPath);
        restorePreview = undefined;
        return {};
      });
      handle("generate", (data) => {
        const request = generateRequestSchema.parse(data);
        return composer.generate(request.ids, request.templateIds, request.targetLanguage);
      });
      handle("template:recognize-image", (data) =>
        composer.recognizeTemplateImage(templateImageSchema.parse(data)),
      );
      handle("generation:progress", () => composer.generationProgress());
      handle("draft:translate", (data) => {
        const request = translationRequestSchema.parse(data);
        return composer.translateDraft(request.customerId, request.version);
      });
      handle("reply:translate", (data) => {
        const request = z
          .object({
            subject: z.string().max(2000),
            body: z.string().min(1).max(50000),
            targetLanguage: contentLanguage.optional(),
          })
          .parse(data);
        return composer.translateReply(request.subject, request.body, request.targetLanguage);
      });
      handle("import:analyze", (data) =>
        composer.analyzeImport(importRowsSchema.parse(data)),
      );
      handle("website:reply-suggestion", (data) =>
        composer.suggestWebsiteReply(websiteReplyRequestSchema.parse(data)),
      );
      handle("website:chat-suggestion", (data) =>
        composer.suggestWebsiteChat(websiteChatSuggestionRequest.parse(data)),
      );
      handle("website:chat-regions", (data) => composer.identifyWebsiteChatRegions(chatRegionSamples.parse(data)));
      handle("website:translate-news", (data) => composer.translateWebsiteNews(websiteNewsTranslate.parse(data)));
      handle("website:translate-news-batch", (data, event) => {
        const { requestId, ...request } = websiteNewsTranslateBatch.parse(data);
        return composer.translateWebsiteNewsBatch(request, (language) => {
          if (!event.sender.isDestroyed()) event.sender.send("website:news-progress", { requestId, stage: "translation-ready", language });
        });
      });
      handle("website:translate-product", (data) => composer.translateWebsiteProduct(websiteProductTranslate.parse(data)));
      handle("website:translate-category", (data) => composer.translateWebsiteCategory(websiteCategoryTranslate.parse(data)));
      const reportNews = (event: IpcMainInvokeEvent, requestId: string) => (step: WebsiteNewsProgressStep) => {
        if (!event.sender.isDestroyed()) event.sender.send("website:news-progress", { requestId, ...step });
      };
      handle("website:write-news", async (data, event) => {
        const { requestId, productName, brief, referenceId, editingId, revision, modelSelection } = websiteNewsWrite.parse(data);
        const progress = reportNews(event, requestId);
        progress({ stage: "sources" });
        const [product, result] = await Promise.all([
          productCatalog.forNews(productName),
          websiteInquiries.run({ type: "news" }),
        ]);
        if (!result.connected || !("articles" in result)) throw new Error("请先登录网站后台，才能读取参考新闻");
        const candidates = referenceId ? result.articles :
          result.articles.filter((article) => article.status === "published" && article.id !== editingId);
        return composer.writeWebsiteNews(brief, product, candidates, referenceId, { revision, progress, modelSelection });
      });
      handle("website:illustrate-news", async (data, event) => {
        const request = websiteNewsIllustrate.parse(data);
        return generateWebsiteNewsImage(await productCatalog.forNews(request.productName), request, resolveSystemProxy, reportNews(event, request.requestId));
      });
      handle("website:upload-news-image", (data) => {
        const payload = Buffer.from(websiteNewsImageData.parse(data).split(",")[1], "base64");
        if (payload[0] !== 0xff || payload[1] !== 0xd8 || payload[2] !== 0xff)
          throw new Error("新闻配图不是有效的 JPEG 文件");
        return websiteInquiries.uploadNewsImage(new Uint8Array(payload));
      });
      handle("customer-import:select", async () => {
        if (!window) throw new Error("窗口尚未准备好");
        const picked = await dialog.showOpenDialog(window, {
          properties: ["openFile"],
          filters: [{ name: "固定格式客户名单", extensions: ["xlsx"] }],
        });
        if (picked.canceled || !picked.filePaths[0])
          return {
            path: store.settings().customerImportPath ?? "",
            imported: 0,
          };
        const path = picked.filePaths[0];
        const settings = store.settings();
        settings.customerImportPath = path;
        store.saveSettings(settings, store.snapshot().queuePaused);
        customerImport.setPath(path);
        const imported = await customerImport.import();
        return { path, imported };
      });
      handle("mail:drafts", () => mailDrafts.list());
      handle("mail:draft-action", (data) => {
        const action = mailDraftActionSchema.parse(data);
        if (action.type === "resolve") return mailDrafts.resolve(action);
        if (action.type === "save") return mailDrafts.save(action);
        if (action.type === "forward")
          return mailDrafts.forward(action.messageId, action.account);
        if (action.type === "reply")
          return mailDrafts.reply(action.messageId, action.account);
        if (action.type === "approve")
          return mailDrafts.approve(action.id, action.version);
        if (action.type === "send-now") {
          const saved = mailDrafts.save({
            type: "save",
            account: action.account,
            ...(action.id ? { id: action.id } : {}),
            ...(action.version !== undefined
              ? { version: action.version }
              : {}),
            to: action.to,
            subject: action.subject,
            body: action.body,
            attachPersonalCard: action.attachPersonalCard,
          });
          mailDrafts.approve(saved.id, saved.version);
          return mailer.sendDraft(saved.id, saved.version);
        }
        if (action.type === "send")
          return mailer.sendDraft(action.id, action.version);
        throw new Error("不支持的邮件操作");
      });
      handle("gmail:status", () => mailboxSource.status());
      handle("gmail:credential", async (data) => {
        const { kind } = z
          .object({ kind: z.enum(["oauth", "pubsub"]) })
          .parse(data);
        if (!window) throw new Error("窗口尚未准备好");
        const picked = await dialog.showOpenDialog(window, {
          title:
            kind === "oauth"
              ? "选择 Google OAuth 客户端 JSON"
              : "选择 Pub/Sub 服务账号密钥 JSON",
          properties: ["openFile"],
          filters: [{ name: "JSON 凭据", extensions: ["json"] }],
        });
        const path = picked.filePaths[0];
        if (picked.canceled || !path) return { canceled: true };
        // Credentials are small; refuse anything unexpectedly large.
        if (statSync(path).size > 200_000)
          throw new Error(
            "这个 JSON 文件过大，请选择 Google Cloud 下载的凭据文件",
          );
        const text = readFileSync(path, "utf8");
        if (kind === "oauth") googleGmail.importOAuthClient(text);
        else googleGmail.importPubsubKey(text);
        return { canceled: false, status: googleGmail.status() };
      });
      handle("gmail:action", async (data) => {
        const action = gmailActionSchema.parse(data);
        if (
          hasSendingMail() &&
          [
            "connect-codex",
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
        if (action.type === "connect-codex") {
          if (
            store.settings().inboxProvider === "qq-imap" ||
            store.settings().inboxProvider === "zoho-imap"
          )
            qqMail.disconnect();
          store.mutate((s) => {
            s.settings.inboxProvider = "codex-gmail";
          });
          return codexGmail.connect();
        }
        if (action.type === "connect-google") {
          codexGmail.close();
          qqMail.disconnect();
          store.mutate((s) => {
            s.settings.inboxProvider = "google-api";
          });
          await googleGmail.connect();
          if (!googleGmail.status().connected)
            throw new Error("Google 邮箱尚未连接");
          store.mutate((s) => {
            s.settings.mailTransport = "google-api";
            s.queuePaused = true;
          });
          return;
        }
        if (action.type === "connect-google-account") {
          codexGmail.close();
          qqMail.disconnect();
          store.mutate((s) => {
            s.settings.inboxProvider = "google-api";
          });
          await googleGmail.addAccount();
          if (!googleGmail.status().connected)
            throw new Error("Google 邮箱尚未连接");
          store.mutate((s) => {
            s.settings.mailTransport = "google-api";
            s.queuePaused = true;
          });
          return;
        }
        if (action.type === "switch-mailbox") {
          if (!action.accountId) throw new Error("请选择要切换的邮箱");
          if (action.accountId.startsWith("google:")) {
            const email = action.accountId.slice("google:".length);
            if (!email) throw new Error("请选择要使用的 Google 账号");
            const before = store.settings().inboxProvider;
            store.mutate((s) => {
              s.settings.inboxProvider = "google-api";
            });
            codexGmail.close();
            qqMail.disconnect();
            await googleGmail.switchTo(email);
            store.mutate((s) => {
              s.settings.mailTransport = "google-api";
              s.queuePaused = true;
            });
            if (before !== "google-api") mailbox?.connectionChanged();
            return;
          }
          if (!action.accountId.startsWith("smtp:"))
            throw new Error("该邮箱不能用于收件箱切换");
          const id = action.accountId.slice("smtp:".length);
          const before = store.get();
          const account = savedMailAccounts(before.settings).find(
            (item) => item.id === id && item.smtpPasswordSet,
          );
          const provider = account && inboxProviderFor(account);
          if (!account || !provider)
            throw new Error("该邮箱不可用，请在邮箱账户中重新连接");
          const next = structuredClone(before);
          qqMail.disconnect();
          codexGmail.close();
          googleGmail.close();
          Object.assign(next.settings, account, {
            mailTransport: "smtp" as const,
            inboxProvider: provider === "zoho" ? "zoho-imap" : "qq-imap",
          });
          prepareMailAccount(store, before.settings, next.settings);
          next.queuePaused = true;
          store.save(next);
          await qqMail.connect();
          return;
        }
        if (action.type === "switch-google-account") {
          if (!action.email) throw new Error("请选择要使用的 Google 账号");
          const before = store.settings().inboxProvider;
          store.mutate((s) => {
            s.settings.inboxProvider = "google-api";
          });
          codexGmail.close();
          qqMail.disconnect();
          await googleGmail.switchTo(action.email);
          store.mutate((s) => {
            s.settings.mailTransport = "google-api";
            s.queuePaused = true;
          });
          if (before !== "google-api") mailbox?.connectionChanged();
          return;
        }
        if (action.type === "disconnect-google-account") {
          if (!action.email) throw new Error("请选择要断开的 Google 账号");
          return googleGmail.disconnect(action.email);
        }
        if (action.type === "connect-qq") {
          codexGmail.close();
          googleGmail.close();
          store.mutate((s) => {
            s.settings.inboxProvider = "qq-imap";
          });
          return qqMail.connect();
        }
        if (action.type === "connect-zoho") {
          const host = store.settings().smtpHost.toLowerCase();
          if (host !== "smtp.zoho.com" && host !== "smtppro.zoho.com")
            throw new Error("请先在设置中选择并保存 Zoho Mail 账户");
          codexGmail.close();
          googleGmail.close();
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
          codexGmail.cancel();
          return;
        }
        if (action.type === "disconnect") {
          if (
            store.settings().inboxProvider === "qq-imap" ||
            store.settings().inboxProvider === "zoho-imap"
          )
            qqMail.disconnect();
          else if (store.settings().inboxProvider === "google-api")
            await googleGmail.disconnect();
          else codexGmail.disconnect();
          // Leaving the account drops cached bodies so mail content does not linger.
          store.clearMailBodies();
          mailbox?.connectionChanged();
        }
      });
      handle("gmail:mailbox", () => mailbox.snapshot());
      handle("gmail:sync", () => mailbox.refresh());
      handle("gmail:dismiss-new", () => mailbox.dismissNew());
      handle("gmail:inbox", async () => (await mailbox.refresh()).messages);
      handle("gmail:search", async (data) => {
        const source = activeMailboxSource(),
          identity = source.status();
        const query = mailSearchSchema.parse(data);
        const result = await source.search(query);
        if (
          activeMailboxSource() !== source ||
          source.status().email !== identity.email ||
          source.status().connectionRevision !== identity.connectionRevision
        )
          throw new Error("邮箱已切换，请重新搜索");
        mailbox.registerSearch(result.messages);
        if (identity.email && query.folder === "inbox") {
          const next = store.get();
          if (collectReplies(next, identity.email, result.messages))
            store.save(next);
        }
        return result;
      });
      const sentIdentity = () => {
        const source = activeMailboxSource();
        const status = source.status();
        return {
          source,
          revision: status.connectionRevision,
          key: status.email ? `sent:${status.provider}:${status.email.toLowerCase()}` : undefined,
        };
      };
      let sentVersion = 0;
      let sentFlight: { key: string; version: number; result: Promise<InboxMessage[]> } | undefined;
      handle("gmail:sent-cache", () => {
        const { key } = sentIdentity();
        return key ? store.mailboxSnapshot(key) ?? [] : [];
      });
      handle("gmail:sent", () => {
        const identity = sentIdentity();
        if (!identity.key) return identity.source.sent(20);
        const key = `${identity.key}:${identity.revision}`;
        const version = sentVersion;
        if (sentFlight?.key === key && sentFlight.version === version) return sentFlight.result;
        const result = identity.source.sent(20).then((messages) => {
          const current = sentIdentity();
          if (current.key !== identity.key || current.revision !== identity.revision || current.source !== identity.source)
            throw new Error("邮箱已切换，请重新打开已发送邮件");
          if (version === sentVersion && identity.key) {
            try { store.saveMailboxSnapshot(identity.key, messages); } catch {}
          }
          return version === sentVersion ? messages : store.mailboxSnapshot(identity.key!) ?? [];
        }).finally(() => {
          if (sentFlight?.result === result) sentFlight = undefined;
        });
        sentFlight = { key, version, result };
        return result;
      });
      const forgetSent = (key: string | undefined, ids: readonly string[]) => {
        if (!key) return;
        sentVersion++;
        const removed = new Set(ids);
        const cached = store.mailboxSnapshot(key) as InboxMessage[] | undefined;
        if (cached) store.saveMailboxSnapshot(key, cached.filter((mail) => !removed.has(mail.id)));
      };
      handle("gmail:more", () => mailbox.loadMore());
      handle("gmail:sender-icons", (data) =>
        senderIcons.list(senderIconRequestSchema.parse(data)),
      );
      handle("gmail:read", (data) =>
        mailbox.read(gmailMessageIdSchema.parse(data)),
      );
      handle("gmail:delete", async (data) => {
        const { key } = sentIdentity();
        const result = await mailbox.delete(gmailMessageIdSchema.parse(data));
        forgetSent(key, [result.id]);
        return result;
      });
      handle("gmail:delete-many", async (data) => {
        const { key } = sentIdentity();
        try {
          const result = await mailbox.deleteMany(gmailDeleteBatchSchema.parse(data));
          forgetSent(key, result.ids);
          return result;
        } catch (error) {
          // Partial provider deletes need a fresh list before caching it again.
          if (key) {
            sentVersion++;
            store.removeMailboxSnapshot(key);
          }
          throw error;
        }
      });
      handle("gmail:set-unread", (data) => {
        const { id, unread } = gmailReadStateSchema.parse(data);
        return mailbox.setUnread(id, unread);
      });
      handle("gmail:set-unread-many", (data) => {
        const { ids, unread } = gmailReadStateBatchSchema.parse(data);
        return mailbox.setUnreadMany(ids, unread);
      });
      handle("mail:test", () => mailer.test());
      window.on("closed", () => {
        window = null;
      });
      if (dev) void window.loadURL("http://127.0.0.1:5173");
      else void window.loadFile(renderer);
      window.webContents.once("did-finish-load", () => {
        setImmediate(() => { if (window) void restoreMailbox(); });
      });
    })
    .catch((error) => {
      console.error(error);
      app.quit();
    });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", () => {
    subscriptionThanks?.stop();
    modelAuth?.cancel();
    mailbox?.stop();
    qqMail?.close();
    mailNotification?.close();
    codexGmail?.close();
    mailer?.stop();
    customerImport?.stop();
  });
  app.on("will-quit", () => {
    store?.close();
  });
}
