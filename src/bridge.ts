import type { Bridge } from "../shared/bridge";
import { mergeState } from "../shared/state-delta";
import {
  applyCommand,
  demoState,
  emptyState,
  seedCompanyProfiles,
  type AppState,
} from "../shared/domain";
import { emptyMailbox } from "../shared/mail/gmail";
import { submittedToday, isMailQueuePaused } from "../shared/mail/queue";
import { savedMailAccounts } from "../shared/mail/accounts";
import type { AuthSnapshot } from "../shared/auth";
import { defaultSubscriptionThanks } from "../shared/website/subscription-thanks";
declare global {
  interface Window {
    intelmail?: Bridge;
  }
}
const key = "intelmail-preview-v1";
const listeners = new Set<() => void>();
let preview: AppState | undefined;
function durable(): AppState {
  const saved = localStorage.getItem(key);
  if (!saved) return emptyState();
  const state: AppState = JSON.parse(saved);
  if (state.demo) {
    state.customers = state.customers.filter((c) => !c.id.startsWith("demo-"));
    state.demo = false;
  }
  return state;
}
function load(): AppState {
  if (preview) return structuredClone(preview);
  if (
    !localStorage.getItem(key) &&
    !sessionStorage.getItem("intelmail.preview.closed")
  ) {
    preview = demoState();
    return structuredClone(preview);
  }
  return durable();
}
function saveBrowser(state: AppState) {
  if (state.demo) preview = structuredClone(state);
  else {
    localStorage.setItem(key, JSON.stringify(state));
    preview = undefined;
    sessionStorage.setItem("intelmail.preview.closed", "1");
  }
  listeners.forEach((listener) => listener());
}
const browser: Bridge = {
  getAppUpdate: async () => ({
    currentVersion: "预览模式",
    supported: false,
    phase: "unsupported",
    autoCheck: false,
  }),
  appUpdateAction: async (action) => {
    if (action.type === "open-releases") {
      window.open(
        "https://github.com/13075061852/IntelMail/releases",
        "_blank",
        "noopener,noreferrer",
      );
      return browser.getAppUpdate();
    }
    throw new Error("请在已安装的 IntelMail 桌面端中使用自动更新");
  },
  onAppUpdate: () => () => {},
  writeWebsiteNews: async () => {
    throw new Error("请在 IntelMail 桌面端使用 AI 写新闻");
  },
  translateWebsiteNews: async () => {
    throw new Error("请在 IntelMail 桌面端翻译新闻");
  },
  translateWebsiteNewsBatch: async () => {
    throw new Error("请在 IntelMail 桌面端翻译新闻");
  },
  translateWebsiteProduct: async () => {
    throw new Error("请在 IntelMail 桌面端翻译商品");
  },
  translateWebsiteCategory: async () => {
    throw new Error("请在 IntelMail 桌面端翻译分类名称");
  },
  onWebsiteNewsProgress: () => () => {},
  illustrateWebsiteNews: async () => {
    throw new Error("请在 IntelMail 桌面端使用 GPT 配图");
  },
  uploadWebsiteNewsImage: async () => {
    throw new Error("请在 IntelMail 桌面端上传新闻配图");
  },
  getSubscriptionThanks: async () => ({
    config: defaultSubscriptionThanks,
    connected: false,
    outcomes: {},
  }),
  saveSubscriptionThanks: async () => {
    throw new Error("请在 IntelMail 桌面端设置自动感谢信");
  },
  onSubscriptionThanks: () => () => {},
  suggestWebsiteReply: async () => {
    throw new Error("请在 IntelMail 桌面端使用 AI 回复建议");
  },
  suggestWebsiteChat: async () => {
    throw new Error("请在 IntelMail 桌面端使用 AI 在线回复建议");
  },
  identifyWebsiteChatRegions: async () => {
    throw new Error("请在 IntelMail 桌面端识别访客地区");
  },
  websiteInquiries: async () => {
    throw new Error("请在 IntelMail 桌面端连接网站后台");
  },
  searchMail: async () => {
    throw new Error("请在桌面端搜索邮件");
  },
  workspace: async () => {
    throw new Error("请在桌面端管理工作区");
  },
  getMailDrafts: async () => [],
  mailDraftAction: async () => {
    throw new Error("请在 IntelMail 桌面端编辑和发送邮件");
  },
  readCustomerReply: async () => {
    throw new Error("请在 IntelMail 桌面端读取客户回复");
  },
  linkCustomerMail: async () => {
    throw new Error("请在桌面端关联来信");
  },
  readTimelineSent: async () => {
    throw new Error("请在桌面端读取邮件");
  },
  getGmail: async () => ({ configured: false, connected: false, flow: "idle" }),
  googleCredential: async () => {
    throw new Error("请在 IntelMail 桌面端导入 Google 授权文件");
  },
  getMailbox: async () => emptyMailbox(),
  syncMailbox: async () => {
    throw new Error("浏览器预览不能同步真实邮箱");
  },
  loadMoreMail: async () => {
    throw new Error("浏览器预览不能同步真实邮箱");
  },
  senderIcons: async () => ({}),
  dismissNewMail: async () => {},
  gmailDeleteMany: async () => {
    throw new Error("请在桌面端删除邮件");
  },
  gmailSetUnread: async () => {
    throw new Error("请在桌面端修改邮件已读状态");
  },
  gmailSetUnreadMany: async () => {
    throw new Error("请在桌面端修改邮件已读状态");
  },
  onMailbox: () => () => {},
  onMailboxOpen: () => () => {},
  gmailAction: async () => {
    throw new Error("请在 IntelMail 桌面端连接 Gmail");
  },
  gmailInbox: async () => {
    throw new Error("浏览器预览不能读取真实邮件");
  },
  getCachedSentMail: async () => [],
  gmailSent: async () => {
    throw new Error("浏览器预览不能读取真实邮件");
  },
  gmailRead: async () => {
    throw new Error("浏览器预览不能读取真实邮件");
  },
  getProviderBalance: async (providerId) => ({
    providerId,
    status: "preview",
    message: "预览模式不查询余额",
    checkedAt: Date.now(),
  }),
  getAuth: async () =>
    structuredClone(
      (await import("./features/settings/model-catalog.json")).default,
    ) as AuthSnapshot,
  authAction: async () => {
    throw new Error("浏览器预览不能登录或保存凭据，请启动 IntelMail 桌面端");
  },
  onAuth: () => () => {},
  setWindowModal: async () => {},
  getState: async () => load(),
  startLeadDiscovery: async () => {
    throw new Error("客户开发仅支持桌面应用");
  },
  getLeadJob: async () => undefined,
  cancelLeadDiscovery: async () => {},
  onLeadJob: () => () => {},
  leadSearchStatus: async () => ({
    configured: false,
    provider: "unknown",
    model: "",
    label: "仅桌面应用可用",
  }),
  getCachedProductCatalog: async () => undefined,
  getProductCatalog: async () => ({
    sourceUrl:
      "https://dawnrisecamp-api.743122882.workers.dev/api/bootstrap?lang=en&lite=1",
    fetchedAt: new Date().toISOString(),
    categories: [],
    products: [],
    items: [],
  }),
  getSenderAccounts: async () => {
    const state = load();
    const accounts = savedMailAccounts(state.settings)
      .filter((account) => account.smtpUser && account.smtpPasswordSet)
      .map((account) => ({
        id: `smtp:${account.id}`,
        email: account.smtpUser,
        transport: "smtp" as const,
        label: `${account.smtpUser} · ${account.smtpHost}`,
      }));
    if (
      seedCompanyProfiles(
        state,
        accounts.map((account) => account.email),
      )
    ) {
      saveBrowser(state);
    }
    return accounts;
  },
  getMailQueue: async () => {
    const state = load();
    return {
      nextAt: 0,
      intervalSeconds: state.settings.intervalSeconds,
      dailySent: submittedToday(state),
      dailyLimit: state.settings.dailyLimit,
      queued: state.customers.filter((c) => c.status === "queued").length,
      paused: isMailQueuePaused(state),
      sending: false,
    };
  },
  command: async (command) => {
    if (command.type === "settings" && (command.apiKey || command.smtpPassword))
      throw new Error("请在桌面端保存凭据");
    if (command.type === "queue") throw new Error("浏览器预览不发送邮件");
    const current = load();
    if (current.demo && command.type === "clearDemo")
      return saveBrowser(durable());
    const base =
      current.demo && command.type === "import" ? durable() : current;
    saveBrowser(applyCommand(base, command));
  },
  translateDraft: async () => {
    throw new Error("请在桌面端配置模型后翻译邮件");
  },
  translateReply: async () => {
    throw new Error("请在桌面端配置模型后翻译客户回复");
  },
  getGenerationProgress: async () => undefined,
  onGenerationProgress: () => () => {},
  generate: async () => {
    throw new Error("请在桌面端配置模型后生成");
  },
  analyzeImport: async () => {
    throw new Error("请在桌面端配置模型后进行 AI 导入分析");
  },
  recognizeTemplateImage: async () => {
    throw new Error("请在桌面端配置支持图片的模型后识别截图");
  },
  selectCustomerImportFile: async () => {
    throw new Error("请选择 IntelMail 桌面端中的客户名单文件");
  },
  testMail: async () => {
    throw new Error("邮箱连接仅在桌面端可用");
  },
  onChange: (cb) => {
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  },
};
let stateVersion = 0;
let cachedState: AppState | undefined;
let stateQueue: Promise<unknown> = Promise.resolve();
const desktop = window.intelmail;
export const api: Bridge = desktop
  ? {
      ...desktop,
      getState: () => {
        if (!desktop.getStateDelta) return desktop.getState();
        const next = stateQueue.then(async () => {
          const delta = await desktop.getStateDelta!(stateVersion);
          cachedState = mergeState(cachedState, delta);
          stateVersion = delta.version;
          return cachedState;
        });
        stateQueue = next.catch(() => {
          stateVersion = 0;
        });
        return next;
      },
    }
  : browser;
export const isDesktop = !!window.intelmail;
