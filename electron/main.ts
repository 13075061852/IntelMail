import { createRouter } from "./ipc/router.js";
import { registerMailboxHandlers } from "./mailbox/handlers.js";
import { collectReplies, collectSentMail } from "../shared/workspace.js";
import { WorkspaceDataError } from "./workspace/entities.js";
import {
  app,
  BrowserWindow,
  dialog,
  shell,
  Notification,
  nativeImage,
  net,
  session as electronSession,
} from "electron";
import { join, dirname } from "node:path";
import { z } from "zod";
import { fileURLToPath } from "node:url";
import { mailAccount, savedMailAccounts } from "../shared/mail/accounts.js";
import { GOOGLE_ACCOUNTS_SECRET } from "../shared/mail/google-mailbox.js";
import { GoogleGmailService } from "./mailbox/google-gmail.js";
import { QQMailService } from "./mailbox/qq-mail.js";
import { MailboxSync } from "./mailbox/mailbox-sync.js";
import { SavedMailboxMonitor } from "./mailbox/saved-mailboxes.js";
import { Store } from "./store.js";
import { Composer } from "./agent.js";
import { Mailer } from "./mailer.js";
import { MailDrafts } from "./mail/drafts.js";
import { CustomerImportWatcher } from "./customers/import.js";
import { SenderIcons } from "./mailbox/sender-icons.js";
import { ProductCatalogCache } from "./website/product-catalog.js";
import { WebsiteInquiries } from "./website/inquiries.js";
import { SubscriptionThanks } from "./website/subscription-thanks.js";
import { searchWeb, searchModel } from "./customers/lead-search.js";
import { LeadJobService } from "./customers/lead-jobs.js";
import { leadRequestSchema } from "../shared/customers/lead-jobs.js";
import {
  mailboxStorageKey,
  countRecentUnread,
  recentMailboxLimit,
  type InboxMessage,
  type MailboxAccountStatus,
  type MailboxSnapshot,
} from "../shared/mail/gmail.js";
import {
  authActionSchema,
  providerBalanceRequestSchema,
} from "../shared/validation.js";
import { ModelAuthService } from "./auth/model-auth.js";
import { ProviderBalanceService } from "./auth/provider-balance.js";
import { AppLogger } from "./logger.js";
import { AppUpdaterService } from "./updater.js";
import { appUpdateActionSchema } from "../shared/app-update.js";
import { registerWebsite } from "./ipc/website.js";
import { registerGeneration } from "./ipc/generation.js";
import { registerWorkspace } from "./ipc/workspace.js";
import { registerDrafts } from "./ipc/drafts.js";
import { registerAccounts, inboxProviderFor } from "./ipc/accounts.js";

const root = dirname(fileURLToPath(import.meta.url));
const dev = !app.isPackaged && process.argv.includes("--dev");
let logger: AppLogger | undefined;
let updater: AppUpdaterService | undefined;
let window: BrowserWindow | null = null;
let store: Store;
let mailer: Mailer;
let mailDrafts: MailDrafts;
let subscriptionThanks: SubscriptionThanks | undefined;
let customerImport: CustomerImportWatcher;
let senderIcons: SenderIcons;
const hasSendingMail = () => {
  const state = store.snapshot();
  return (
    mailer?.isBusy() ||
    state.customers.some((c) => c.status === "sending") ||
    !!state.mailDrafts?.some((d) => d.status === "sending")
  );
};
let modelAuth: ModelAuthService;
let googleGmail: GoogleGmailService;
let qqMail: QQMailService;
let mailbox: MailboxSync;
let savedMailboxMonitor: SavedMailboxMonitor | undefined;
const savedImap = new Map<string, QQMailService>();
let mailNotification: Notification | undefined;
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
      // Avoid inheriting search configuration from an unrelated Pi workspace.
      process.env.PI_WEB_SEARCH_CONFIG = join(
        app.getPath("userData"),
        "agent",
        "web-search.json",
      );
      logger = new AppLogger(app.getPath("userData"));
      logger.info("app", `IntelMail ${app.getVersion()} ready`);
      process.on("uncaughtException", (error) => {
        logger?.error("process", "Uncaught exception", error);
        console.error("Uncaught exception", error);
      });
      process.on("unhandledRejection", (reason) => {
        logger?.error("process", "Unhandled rejection", reason);
        console.error("Unhandled rejection", reason);
      });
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
      googleGmail = new GoogleGmailService(store, (email) => {
        if (
          store.settings().inboxProvider === "google-api" &&
          (!email || googleGmail.status().email === email)
        )
          void mailbox?.refresh();
        savedMailboxMonitor?.refresh(email ? `google:${email}` : undefined);
        notifyChanged();
      });
      qqMail = new QQMailService(
        store,
        () => {
          mailbox?.connectionChanged();
          notifyChanged();
        },
        () => {
          void mailbox?.refresh();
          const active = mailboxSource
            .status()
            .mailboxAccounts.find((account) => account.active);
          if (active) savedMailboxMonitor?.refresh(active.id);
        },
        undefined,
        resolveSystemProxy,
      );
      const activeMailboxSource = () => {
        const provider = store.settings().inboxProvider;
        return provider === "qq-imap" || provider === "zoho-imap"
          ? qqMail
          : googleGmail;
      };
      const imapAccounts = () => {
        const settings = store.settings();
        return savedMailAccounts(settings).flatMap((account) => {
          const provider = inboxProviderFor(account);
          return provider && account.smtpPasswordSet
            ? [{ account, provider }]
            : [];
        });
      };
      const mailboxSource = {
        status: () => {
          const status = activeMailboxSource().status();
          const google = googleGmail.status();
          const googleAccounts = (google.googleAccounts ?? []).map(
            (account) => ({
              ...account,
              active:
                status.provider === "google" &&
                account.email.toLowerCase() === status.email?.toLowerCase(),
            }),
          );
          const savedInboxAccounts = imapAccounts().map(
            ({ account, provider }) => ({
              id: `smtp:${account.id}`,
              email: account.smtpUser,
              provider,
              active:
                status.provider === provider &&
                account.id === mailAccount(store.settings()).id,
            }),
          );
          const mailboxAccounts: MailboxAccountStatus[] = [
            ...savedInboxAccounts,
            ...googleAccounts.map((account) => ({
              id: `google:${account.email.toLowerCase()}`,
              email: account.email,
              provider: "google" as const,
              active: account.active,
            })),
          ];
          return {
            ...status,
            googleAccounts,
            mailboxAccounts,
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
      const currentMailboxId = () =>
        mailboxSource.status().mailboxAccounts.find((account) => account.active)
          ?.id;
      const imapFor = (id: string) => {
        let source = savedImap.get(id);
        if (!source) {
          const entry = imapAccounts().find(
            ({ account }) => `smtp:${account.id}` === id,
          );
          if (!entry) throw new Error("此邮箱已移除，请重新添加后再读取邮件");
          source = new QQMailService(
            store,
            () => {},
            () => savedMailboxMonitor?.refresh(id),
            undefined,
            resolveSystemProxy,
            entry.account,
          );
          savedImap.set(id, source);
        }
        return source;
      };
      const collectMailboxReplies = (
        account: string,
        messages: InboxMessage[],
        id?: string,
      ) => {
        if (!messages.length || store.snapshot().demo) return;
        store.mutate((next) => {
          collectReplies(next, account, messages, id);
        });
      };
      const collectMailboxSent = (
        account: string,
        messages: InboxMessage[],
      ) => {
        if (!messages.length || store.snapshot().demo) return;
        store.mutate((next) => {
          collectSentMail(next, account, messages);
        });
      };
      let mailboxRevision = 0;
      const mailboxSnapshot = (
        snapshot = mailbox.snapshot(),
      ): MailboxSnapshot => {
        const unreadByAccount = savedMailboxMonitor?.unreadByAccount ?? {};
        const status = mailboxSource.status();
        const activeId =
          status.email?.toLowerCase() === snapshot.account?.toLowerCase()
            ? status.mailboxAccounts.find((account) => account.active)?.id
            : undefined;
        if (activeId && snapshot.lastSyncedAt)
          unreadByAccount[activeId] = countRecentUnread(snapshot.messages);
        return { ...snapshot, revision: mailboxRevision, unreadByAccount };
      };
      const publishMailbox = (snapshot?: MailboxSnapshot) => {
        mailboxRevision++;
        window?.webContents.send("gmail:mailbox", mailboxSnapshot(snapshot));
      };
      savedMailboxMonitor = new SavedMailboxMonitor(
        () => {
          const status = mailboxSource.status();
          const accounts = status.mailboxAccounts;
          const ids = new Set(accounts.map(({ id }) => id));
          for (const [id, source] of savedImap) {
            if (ids.has(id)) continue;
            source.close();
            savedImap.delete(id);
          }
          return accounts.map(({ id, email, provider, active }) => ({
            id,
            email,
            check: () =>
              provider === "google"
                ? googleGmail.checkSavedInbox(email)
                : imapFor(id).checkSavedInbox(!(active && status.connected)),
          }));
        },
        (email, messages, id) => {
          collectMailboxReplies(email, messages, id);
          if (id !== currentMailboxId()) {
            if (messages.length)
              store.saveMailboxSnapshot(
                mailboxStorageKey(id, email),
                messages.slice(0, recentMailboxLimit),
              );
            return;
          }
          if (!activeMailboxSource().status().connected) return;
          const snapshot = mailbox.snapshot();
          if (
            snapshot.syncing ||
            snapshot.account?.toLowerCase() !== email.toLowerCase()
          )
            return;
          const latest = messages.slice(0, recentMailboxLimit);
          const current = snapshot.messages.slice(0, recentMailboxLimit);
          if (
            latest.length !== current.length ||
            latest.some(
              (message, index) =>
                message.id !== current[index]?.id ||
                message.unread !== current[index]?.unread,
            )
          )
            void mailbox.refresh();
        },
        publishMailbox,
      );
      mailbox = new MailboxSync(
        mailboxSource,
        (snapshot) => {
          if (snapshot.account)
            collectMailboxReplies(
              snapshot.account,
              snapshot.messages,
              currentMailboxId(),
            );
          publishMailbox(snapshot);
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
          onReadStateChanged: () => {
            const id = currentMailboxId();
            if (id) savedMailboxMonitor?.refresh(id);
          },
          cache: {
            remove: (account, ids) => store.removeMailBodies(account, ids),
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
          if (
            store.secret(GOOGLE_ACCOUNTS_SECRET) ||
            store.secret("google-gmail-api:token")
          )
            await googleGmail.restore();
        } catch {
          if (attempt >= 5) return;
          const delay = [3000, 8000, 20000, 45000][attempt - 1] || 45000;
          setTimeout(() => void restoreMailbox(attempt + 1), delay);
        }
      };
      mailer = new Mailer(store, resolveSystemProxy, googleGmail, () =>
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
            .some(
              (sender) => sender.email.toLowerCase() === account.toLowerCase(),
            ),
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
      const router = createRouter(
        () => window,
        trusted,
        () => store.snapshot().demo,
      );
      const { handle } = router;
      const websiteInquiries = new WebsiteInquiries(
        (input, init) => net.fetch(input, init),
        store,
      );
      const thanks = new SubscriptionThanks(
        websiteInquiries,
        store,
        mailDrafts,
        mailer,
        (status) =>
          window?.webContents.send("website:subscription-thanks", status),
      );
      subscriptionThanks = thanks;
      thanks.start();
      void websiteInquiries
        .restoreSession()
        .then(() => {
          if (websiteInquiries.isConnected()) thanks.connectionChanged();
        })
        .catch(() => {});
      registerWebsite({
        handle,
        websiteInquiries,
        productCatalog,
        composer,
        resolveSystemProxy,
        thanks,
      });
      handle("company:product-catalog-cache", () => productCatalog.cached());
      handle("company:product-catalog", () => productCatalog.refresh());
      const leadSearchContext = async (): Promise<
        import("./customers/lead-search.js").LeadSearchContext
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
      const leadJobs = new LeadJobService(
        async () => {
          const context = await leadSearchContext();
          const { provider } = await searchModel(context);
          if (!modelAuth.vault.activeAccount(provider))
            throw new Error("请先在设置中连接搜索模型");
          return context;
        },
        (job) => window?.webContents.send("leads:job", job),
      );
      handle("leads:start", (data) =>
        leadJobs.start(leadRequestSchema.parse(data)),
      );
      handle("leads:status", () => leadJobs.status());
      handle("leads:cancel", (id) =>
        leadJobs.cancel(z.string().uuid().parse(id)),
      );
      handle("leads:search-status", async () => {
        const selected = await searchModel(await leadSearchContext());
        return {
          ...selected,
          configured: !!modelAuth.vault.activeAccount(selected.provider),
        };
      });
      const hasBackgroundWork = () =>
        hasSendingMail() ||
        composer.isRunning() ||
        modelAuth.isBusy() ||
        leadJobs.isRunning() ||
        thanks.isBusy() ||
        customerImport.status().running;
      registerWorkspace({
        handle,
        store,
        composer,
        mailer,
        modelAuth,
        customerImport,
        hasSendingMail,
        googleGmail,
        qqMail,
        mailbox,
        savedMailboxMonitor,
        savedImap,
        restoreMailbox,
        getWindow: () => window,
        isWorkspaceBusy: () =>
          router.activity.hasOtherWork() || hasBackgroundWork(),
      });
      let closeGuard = false;
      updater = new AppUpdaterService({
        currentVersion: app.getVersion(),
        isPackaged: app.isPackaged,
        onState: (state) => {
          if (!window || window.isDestroyed()) return;
          window.webContents.send("update:state", state);
          const progress = state.progress;
          window.setProgressBar(
            state.phase !== "downloading"
              ? -1
              : progress?.total
                ? progress.percent / 100
                : 2,
          );
        },
        openExternal: (url) => shell.openExternal(url),
        hasActiveWork: () => router.activity.busy() || hasBackgroundWork(),
        prepareQuitForInstall: () => {
          const previous = closeGuard;
          closeGuard = false;
          return () => {
            closeGuard = previous;
          };
        },
        logger,
      });
      handle("update:status", () => updater!.status());
      handle("update:action", (data) =>
        updater!.run(appUpdateActionSchema.parse(data)),
      );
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
        return balances.get(providerId, refresh, store.snapshot().demo);
      });
      handle("auth:action", (data) =>
        modelAuth.action(authActionSchema.parse(data)),
      );
      registerGeneration({ handle, composer });
      registerDrafts({
        handle,
        store,
        mailer,
        mailDrafts,
        googleGmail,
        activeMailboxSource,
        mailboxSource,
        currentMailboxId,
        imapFor,
      });
      registerAccounts({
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
        getWindow: () => window,
        notifyChanged,
      });
      handle("gmail:mailbox", () => mailboxSnapshot());
      handle("gmail:sync", async () => {
        savedMailboxMonitor?.refresh();
        await mailbox.refresh();
        return mailboxSnapshot();
      });
      handle("gmail:dismiss-new", () => mailbox.dismissNew());
      handle("gmail:inbox", async () => (await mailbox.refresh()).messages);
      registerMailboxHandlers({
        handle,
        mailbox,
        status: mailboxSource.status,
        activeMailboxSource,
        currentMailboxId,
        collectMailboxReplies,
        collectMailboxSent,
        store,
        senderIcons,
        mailboxSnapshot,
      });
      handle("mail:test", () => mailer.test());
      window.on("closed", () => {
        window = null;
      });
      window.webContents.on("render-process-gone", (_event, details) => {
        logger?.error("renderer", "Render process gone", details);
      });
      if (dev) void window.loadURL("http://127.0.0.1:5173");
      else void window.loadFile(renderer);
      window.webContents.once("did-finish-load", () => {
        setImmediate(() => {
          if (!window) return;
          void restoreMailbox();
          if (
            store.settings().inboxProvider !== "google-api" &&
            (store.secret(GOOGLE_ACCOUNTS_SECRET) ||
              store.secret("google-gmail-api:token"))
          )
            void googleGmail.restore().catch(() => {});
          savedMailboxMonitor?.start();
          updater?.start();
        });
      });
    })
    .catch(async (error) => {
      logger?.error("app", "Startup failed", error);
      await logger?.flush();
      console.error(error);
      if (error instanceof WorkspaceDataError)
        dialog.showErrorBox("IntelMail 无法打开工作区", error.message);
      app.quit();
    });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", () => {
    updater?.stop();
    subscriptionThanks?.stop();
    modelAuth?.cancel();
    mailbox?.stop();
    savedMailboxMonitor?.stop();
    for (const source of savedImap.values()) source.close();
    savedImap.clear();
    qqMail?.close();
    void googleGmail?.close();
    mailNotification?.close();
    mailer?.stop();
    customerImport?.stop();
  });
  app.on("will-quit", () => {
    store?.close();
  });
}
