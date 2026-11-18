import { contextBridge, ipcRenderer } from "electron";
import type { LoginFlow } from "../shared/auth.js";
import type { Bridge } from "../shared/domain.js";
const bridge: Bridge = {
  setWindowCloseGuard: (enabled) =>
    ipcRenderer.invoke("window:close-guard", enabled),
  closeWindow: () => ipcRenderer.invoke("window:close"),
  onWindowClose(callback) {
    const listener = () => callback();
    ipcRenderer.on("window:close-request", listener);
    return () => ipcRenderer.removeListener("window:close-request", listener);
  },
  getStateDelta: (version) => ipcRenderer.invoke("state:delta", version),
  searchMail: (request) => ipcRenderer.invoke("gmail:search", request),
  workspace: (request) => ipcRenderer.invoke("workspace", request),
  getMailDrafts: () => ipcRenderer.invoke("mail:drafts"),
  mailDraftAction: (action) => ipcRenderer.invoke("mail:draft-action", action),
  getGmail: () => ipcRenderer.invoke("gmail:status"),
  googleCredential: (kind) => ipcRenderer.invoke("gmail:credential", { kind }),
  getMailbox: () => ipcRenderer.invoke("gmail:mailbox"),
  syncMailbox: () => ipcRenderer.invoke("gmail:sync"),
  loadMoreMail: () => ipcRenderer.invoke("gmail:more"),
  senderIcons: (domains) => ipcRenderer.invoke("gmail:sender-icons", domains),
  dismissNewMail: () => ipcRenderer.invoke("gmail:dismiss-new"),
  gmailSetUnread: (id, unread) =>
    ipcRenderer.invoke("gmail:set-unread", { id, unread }),
  gmailSetUnreadMany: (ids, unread) =>
    ipcRenderer.invoke("gmail:set-unread-many", { ids, unread }),
  onMailbox(callback) {
    const listener = (
      _event: unknown,
      snapshot: import("../shared/gmail.js").MailboxSnapshot,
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
  gmailRead: (id) => ipcRenderer.invoke("gmail:read", id),
  gmailDelete: (id) => ipcRenderer.invoke("gmail:delete", id),
  gmailDeleteMany: (ids) => ipcRenderer.invoke("gmail:delete-many", ids),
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
  cancelLeadDiscovery: () => ipcRenderer.invoke("leads:cancel"),
  onLeadJob(callback) {
    const listener = (
      _event: unknown,
      job: import("../shared/lead-jobs.js").LeadJob,
    ) => callback(job);
    ipcRenderer.on("leads:job", listener);
    return () => ipcRenderer.removeListener("leads:job", listener);
  },
  leadSearchStatus: () => ipcRenderer.invoke("leads:search-status"),
  onLeadProgress(callback) {
    const listener = (
      _event: unknown,
      progress: {
        phase: string;
        current: number;
        total: number;
        message: string;
      },
    ) => callback(progress);
    ipcRenderer.on("leads:progress", listener);
    return () => ipcRenderer.removeListener("leads:progress", listener);
  },
  getCachedProductCatalog: () => ipcRenderer.invoke("company:product-catalog-cache"),
  getProductCatalog: () => ipcRenderer.invoke("company:product-catalog"),
  command: (command) => ipcRenderer.invoke("command", command),
  generate: (ids) => ipcRenderer.invoke("generate", ids),
  translateDraft: (customerId, version) =>
    ipcRenderer.invoke("draft:translate", { customerId, version }),
  translateReply: (subject, body) =>
    ipcRenderer.invoke("reply:translate", { subject, body }),
  getGenerationProgress: () => ipcRenderer.invoke("generation:progress"),
  onGenerationProgress(callback) {
    const listener = (
      _event: unknown,
      progress: import("../shared/generation-progress.js").GenerationProgress,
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
