import { contextBridge, ipcRenderer } from "electron";
import type { LoginFlow } from "../shared/auth.js";
import type { Bridge } from "../shared/domain.js";
const bridge: Bridge = {
  getSubscriptionThanks: () =>
    ipcRenderer.invoke("website:subscription-thanks"),
  saveSubscriptionThanks: (config) =>
    ipcRenderer.invoke("website:subscription-thanks-save", config),
  onSubscriptionThanks(callback) {
    const listener = (
      _event: unknown,
      status: import("../shared/website/subscription-thanks.js").SubscriptionThanksStatus,
    ) => callback(status);
    ipcRenderer.on("website:subscription-thanks", listener);
    return () =>
      ipcRenderer.removeListener("website:subscription-thanks", listener);
  },
  websiteInquiries: (action) => ipcRenderer.invoke("website:inquiries", action),
  suggestWebsiteReply: (request) =>
    ipcRenderer.invoke("website:reply-suggestion", request),
  suggestWebsiteChat: (request) =>
    ipcRenderer.invoke("website:chat-suggestion", request),
  identifyWebsiteChatRegions: (samples) =>
    ipcRenderer.invoke("website:chat-regions", samples),
  writeWebsiteNews: (request) =>
    ipcRenderer.invoke("website:write-news", request),
  translateWebsiteNews: (request) =>
    ipcRenderer.invoke("website:translate-news", request),
  translateWebsiteNewsBatch: (request) =>
    ipcRenderer.invoke("website:translate-news-batch", request),
  translateWebsiteProduct: (request) =>
    ipcRenderer.invoke("website:translate-product", request),
  translateWebsiteCategory: (request) =>
    ipcRenderer.invoke("website:translate-category", request),
  onWebsiteNewsProgress(callback) {
    const listener = (
      _event: unknown,
      progress: import("../shared/website/news.js").WebsiteNewsProgress,
    ) => callback(progress);
    ipcRenderer.on("website:news-progress", listener);
    return () => ipcRenderer.removeListener("website:news-progress", listener);
  },
  illustrateWebsiteNews: (request) =>
    ipcRenderer.invoke("website:illustrate-news", request),
  uploadWebsiteNewsImage: (dataUrl) =>
    ipcRenderer.invoke("website:upload-news-image", dataUrl),
  getAppUpdate: () => ipcRenderer.invoke("update:status"),
  appUpdateAction: (action) => ipcRenderer.invoke("update:action", action),
  onAppUpdate(callback) {
    const listener = (
      _event: unknown,
      state: import("../shared/app-update.js").AppUpdateState,
    ) => callback(state);
    ipcRenderer.on("update:state", listener);
    return () => ipcRenderer.removeListener("update:state", listener);
  },
  setWindowCloseGuard: (enabled) =>
    ipcRenderer.invoke("window:close-guard", enabled),
  closeWindow: () => ipcRenderer.invoke("window:close"),
  onWindowClose(callback) {
    const listener = () => callback();
    ipcRenderer.on("window:close-request", listener);
    return () => ipcRenderer.removeListener("window:close-request", listener);
  },
  getStateDelta: (version) => ipcRenderer.invoke("state:delta", version),
  searchMail: (request, context) =>
    ipcRenderer.invoke("gmail:search", { payload: request, context }),
  workspace: (request) => ipcRenderer.invoke("workspace", request),
  getMailDrafts: () => ipcRenderer.invoke("mail:drafts"),
  mailDraftAction: (action) => ipcRenderer.invoke("mail:draft-action", action),
  readCustomerReply: (request) =>
    ipcRenderer.invoke("mail:customer-reply", request),
  linkCustomerMail: (request) =>
    ipcRenderer.invoke("mail:customer-link", request),
  readTimelineSent: (request) =>
    ipcRenderer.invoke("mail:timeline-sent", request),
  getGmail: () => ipcRenderer.invoke("gmail:status"),
  googleCredential: (kind, text) =>
    ipcRenderer.invoke("gmail:credential", {
      kind,
      ...(text !== undefined ? { text } : {}),
    }),
  getMailbox: () => ipcRenderer.invoke("gmail:mailbox"),
  syncMailbox: () => ipcRenderer.invoke("gmail:sync"),
  loadMoreMail: () => ipcRenderer.invoke("gmail:more"),
  senderIcons: (domains) => ipcRenderer.invoke("gmail:sender-icons", domains),
  dismissNewMail: () => ipcRenderer.invoke("gmail:dismiss-new"),
  gmailSetUnread: (id, unread, context) =>
    ipcRenderer.invoke("gmail:set-unread", {
      payload: { id, unread },
      context,
    }),
  gmailSetUnreadMany: (ids, unread, context) =>
    ipcRenderer.invoke("gmail:set-unread-many", {
      payload: { ids, unread },
      context,
    }),
  onMailbox(callback) {
    const listener = (
      _event: unknown,
      snapshot: import("../shared/mail/gmail.js").MailboxSnapshot,
    ) => callback(snapshot);
    ipcRenderer.on("gmail:mailbox", listener);
    return () => {
      ipcRenderer.removeListener("gmail:mailbox", listener);
    };
  },
  onMailboxOpen(callback) {
    const listener = () => callback();
    ipcRenderer.on("gmail:open", listener);
    return () => {
      ipcRenderer.removeListener("gmail:open", listener);
    };
  },
  gmailAction: (action) => ipcRenderer.invoke("gmail:action", action),
  gmailInbox: () => ipcRenderer.invoke("gmail:inbox"),
  getCachedSentMail: () => ipcRenderer.invoke("gmail:sent-cache"),
  gmailSent: () => ipcRenderer.invoke("gmail:sent"),
  gmailRead: (id, context) =>
    ipcRenderer.invoke("gmail:read", { payload: id, context }),
  gmailDeleteMany: (ids, context) =>
    ipcRenderer.invoke("gmail:delete-many", { payload: ids, context }),
  getAuth: () => ipcRenderer.invoke("auth:list"),
  getProviderBalance: (providerId, refresh = false) =>
    ipcRenderer.invoke("auth:balance", { providerId, refresh }),
  authAction: (action) => ipcRenderer.invoke("auth:action", action),
  onAuth(callback) {
    const listener = (_event: unknown, flow: LoginFlow) => callback(flow);
    ipcRenderer.on("auth", listener);
    return () => {
      ipcRenderer.removeListener("auth", listener);
    };
  },
  setWindowModal: (active) => ipcRenderer.invoke("window:modal", active),
  getState: () => ipcRenderer.invoke("state"),
  getMailQueue: () => ipcRenderer.invoke("mail:queue"),
  getSenderAccounts: () => ipcRenderer.invoke("mail:senders"),
  startLeadDiscovery: (request) => ipcRenderer.invoke("leads:start", request),
  getLeadJob: () => ipcRenderer.invoke("leads:status"),
  cancelLeadDiscovery: (jobId) => ipcRenderer.invoke("leads:cancel", jobId),
  onLeadJob(callback) {
    const listener = (
      _event: unknown,
      job: import("../shared/customers/lead-jobs.js").LeadJob,
    ) => callback(job);
    ipcRenderer.on("leads:job", listener);
    return () => ipcRenderer.removeListener("leads:job", listener);
  },
  leadSearchStatus: () => ipcRenderer.invoke("leads:search-status"),
  getCachedProductCatalog: () =>
    ipcRenderer.invoke("company:product-catalog-cache"),
  getProductCatalog: () => ipcRenderer.invoke("company:product-catalog"),
  command: (command) => ipcRenderer.invoke("command", command),
  generate: (ids, templateIds, targetLanguage, extraFields) =>
    ipcRenderer.invoke("generate", {
      ids,
      templateIds,
      targetLanguage,
      extraFields,
    }),
  translateDraft: (customerId, version) =>
    ipcRenderer.invoke("draft:translate", { customerId, version }),
  translateReply: (subject, body, targetLanguage, htmlBody) =>
    ipcRenderer.invoke("reply:translate", {
      subject,
      body,
      targetLanguage,
      htmlBody,
    }),
  getGenerationProgress: () => ipcRenderer.invoke("generation:progress"),
  onGenerationProgress(callback) {
    const listener = (
      _event: unknown,
      progress: import("../shared/composer/generation-progress.js").GenerationProgress,
    ) => callback(progress);
    ipcRenderer.on("generation:progress", listener);
    return () => ipcRenderer.removeListener("generation:progress", listener);
  },
  analyzeImport: (rows) => ipcRenderer.invoke("import:analyze", rows),
  recognizeTemplateImage: (request) =>
    ipcRenderer.invoke("template:recognize-image", request),
  selectCustomerImportFile: () => ipcRenderer.invoke("customer-import:select"),
  testMail: () => ipcRenderer.invoke("mail:test"),
  onChange(callback) {
    const listener = () => callback();
    ipcRenderer.on("changed", listener);
    return () => {
      ipcRenderer.removeListener("changed", listener);
    };
  },
};
contextBridge.exposeInMainWorld("intelmail", bridge);
