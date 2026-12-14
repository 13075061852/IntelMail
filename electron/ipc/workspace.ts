import { packStateDelta } from "../../shared/state-cards.js";
import { StateFeed } from "../../shared/state-delta.js";
import { approveDelivery } from "../workspace/approval.js";
import { workspaceActions } from "../workspace/actions.js";
import { type BrowserWindow, dialog } from "electron";
import { z } from "zod";
import { prepareMailAccount } from "../mail/accounts.js";
import { mailAccount } from "../../shared/mail/accounts.js";
import type { GoogleGmailService } from "../mailbox/google-gmail.js";
import type { QQMailService } from "../mailbox/qq-mail.js";
import type { MailboxSync } from "../mailbox/mailbox-sync.js";
import type { SavedMailboxMonitor } from "../mailbox/saved-mailboxes.js";
import type { Store } from "../store.js";
import type { Composer } from "../agent.js";
import type { Mailer } from "../mailer.js";
import type { CustomerImportWatcher } from "../customers/import.js";
import {
  applyCommand,
  applySettings,
  seedCompanyProfiles,
} from "../../shared/domain.js";
import { commandSchema } from "../../shared/validation.js";
import type { ModelAuthService } from "../auth/model-auth.js";
import type { Register } from "./router.js";

type Dependencies = {
  handle: Register;
  store: Store;
  composer: Composer;
  mailer: Mailer;
  modelAuth: ModelAuthService;
  customerImport: CustomerImportWatcher;
  hasSendingMail: () => boolean;
  isWorkspaceBusy: () => boolean;
  googleGmail: GoogleGmailService;
  qqMail: QQMailService;
  mailbox: MailboxSync;
  savedMailboxMonitor: SavedMailboxMonitor;
  savedImap: Map<string, QQMailService>;
  restoreMailbox: () => Promise<void>;
  getWindow: () => BrowserWindow | null;
};

export function registerWorkspace({
  handle,
  store,
  composer,
  mailer,
  modelAuth,
  customerImport,
  hasSendingMail,
  isWorkspaceBusy,
  googleGmail,
  qqMail,
  mailbox,
  savedMailboxMonitor,
  savedImap,
  restoreMailbox,
  getWindow,
}: Dependencies) {
  const stateFeed = new StateFeed();
  handle("state:delta", (version) =>
    packStateDelta(
      stateFeed.read(
        store.snapshot(),
        z.number().int().nonnegative().parse(version),
      ),
    ),
  );
  handle("state", () => store.snapshot());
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
  handle("command", async (data) => {
    const c = commandSchema.parse(data);
    const preview = store.snapshot().demo;
    if (
      preview &&
      ![
        "clearDemo",
        "import",
        "edit",
        "reject",
        "block",
        "customer-workflow",
        "customer-delete",
        "draft-delete",
        "customer-edit",
        "approve",
      ].includes(c.type)
    )
      throw new Error("示例修改不会保存，请先退出示例空间");
    if (c.type === "clearDemo") {
      if (!preview) throw new Error("当前不在示例空间");
      store.save(store.businessSnapshot());
      return;
    }
    if (
      c.type === "reject" &&
      c.ids.some((id) => composer.isGeneratingCustomer(id))
    )
      throw new Error("客户正在排队或写信，请等处理完成后再重写");
    if (
      (c.type === "customer-delete" || c.type === "draft-delete") &&
      c.ids.some((id) => composer.isGeneratingCustomer(id))
    )
      throw new Error("正在为所选客户写信，请等待完成或取消任务后再删除");
    if (c.type === "edit" && composer.isGeneratingCustomer(c.id))
      throw new Error("正在为该客户写信，请在完成后核对新版本");
    if (c.type === "demo" && isWorkspaceBusy())
      throw new Error("请等待当前任务完成后再切换工作区");
    if (c.type === "settings") {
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
        (await modelAuth.vault.read(c.settings.provider))?.type === "api_key";
      if (JSON.stringify(currentSettings) !== JSON.stringify(store.settings()))
        throw new Error("设置已在其他操作中更新，请刷新后重试");
      if (store.snapshot().demo) throw new Error("请退出示例空间再保存设置");
      if (hasSendingMail()) throw new Error("正在发送邮件，请稍后修改邮箱账户");
    }
    if (c.type === "pause") {
      store.mutate((s) => {
        s.queuePaused = c.paused;
        s.manualQueuePaused = c.paused;
      });
      return;
    }
    if (
      c.type === "resume-mail-sender" &&
      !mailer.senderAccounts().some((sender) => sender.id === c.id)
    )
      throw new Error("请先重新连接此发件账号");
    const before =
      preview && c.type === "import"
        ? store.businessSnapshot()
        : store.snapshot();
    if (c.type === "resolve-send" && c.attemptId === undefined)
      throw new Error("请重新打开核查窗口确认发送记录");
    const next =
      c.type === "settings"
        ? { ...before, settings: applySettings(before.settings, c) }
        : c.type === "approve" || c.type === "queue"
          ? approveDelivery(before, c, mailer.senderAccounts(), (id) =>
              composer.isGeneratingCustomer(id),
            )
          : applyCommand(before, c);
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
      prepareMailAccount(store, before.settings, next.settings, c.smtpPassword);
      next.settings.apiKeySet = c.settings.apiKeySet;
      if (
        mailAccount(before.settings).id !== mailAccount(next.settings).id ||
        before.settings.mailTransport !== next.settings.mailTransport
      ) {
        qqMail.close();
        next.settings.inboxProvider =
          next.settings.mailTransport === "google-api"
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
    if (c.type === "settings" || c.type === "mail-account-delete") {
      if (c.type === "settings" && c.smtpPassword) {
        const id = `smtp:${mailAccount(next.settings).id}`;
        savedImap.get(id)?.close();
        savedImap.delete(id);
      }
      mailbox.connectionChanged();
      savedMailboxMonitor?.refresh();
    }
    if (c.type === "approve") composer.approvals.learnApprovals(c.ids);
  });
  handle(
    "workspace",
    workspaceActions(
      store,
      composer,
      customerImport,
      getWindow,
      isWorkspaceBusy,
    ),
  );
  handle("customer-import:select", async () => {
    const window = getWindow();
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
    settings.customerImportPaused = false;
    store.saveSettings(settings, store.snapshot().queuePaused);
    customerImport.setPath(path);
    const imported = await customerImport.import();
    return { path, imported };
  });
}
