import type { AuthPrompt, AuthEvent } from "@earendil-works/pi-ai";
import { Agent, ProxyAgent, setGlobalDispatcher } from "undici";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { SecretStorage } from "./auth-vault.js";
import type { AppState } from "../../shared/domain.js";
export interface ModelAuthStorage extends SecretStorage {
  get(): AppState;
  settings?(): Settings;
}
import type { Settings } from "../../shared/domain.js";
import { AuthVault } from "./auth-vault.js";
import { parseSystemProxy, type SystemProxyResolver } from "../mail/network.js";
import {
  flowActive,
  type AuthAction,
  type AuthSnapshot,
  type LoginFlow,
  type LoginPrompt,
} from "../../shared/auth.js";
export class ModelAuthService {
  readonly vault: AuthVault;
  private runtimePromise?: Promise<ModelRuntime>;
  private flow?: LoginFlow;
  private controller?: AbortController;
  private pending?: {
    id: string;
    resolve(value: string): void;
    reject(error: Error): void;
    dispose(): void;
  };
  private urls = new Set<string>();
  private mutatingAccount = false;
  private activeJobs = new Map<symbol, Settings>();
  private proxyRoute?: string;
  constructor(
    private store: ModelAuthStorage,
    private notify: (flow: LoginFlow) => void,
    private openBrowser: (url: string) => Promise<void>,
    private resolveProxy: SystemProxyResolver = async () => "DIRECT",
  ) {
    this.vault = new AuthVault(store);
  }
  private publish() {
    if (this.flow) this.notify(structuredClone(this.flow));
  }
  private async configureNetworkProxy() {
    let route;
    try {
      route = parseSystemProxy(
        await this.resolveProxy("https://api.openai.com/"),
      );
    } catch (error) {
      throw new Error(
        `无法读取系统代理，模型登录未开始：${error instanceof Error ? error.message : "未知错误"}`,
      );
    }
    const nextRoute = route.proxyUrl || "DIRECT";
    if (this.proxyRoute === nextRoute) return;
    if (route.kind === "socks4" || route.kind === "socks5")
      throw new Error(
        "模型登录仅支持 HTTP/HTTPS 系统代理，请在代理软件中启用 HTTP 端口",
      );
    setGlobalDispatcher(
      route.proxyUrl ? new ProxyAgent(route.proxyUrl) : new Agent(),
    );
    if (route.proxyUrl) {
      process.env.HTTP_PROXY = route.proxyUrl;
      process.env.HTTPS_PROXY = route.proxyUrl;
      process.env.ALL_PROXY = route.proxyUrl;
      process.env.NO_PROXY = "localhost,127.0.0.1,::1";
    } else {
      delete process.env.HTTP_PROXY;
      delete process.env.HTTPS_PROXY;
      delete process.env.ALL_PROXY;
    }
    this.proxyRoute = nextRoute;
  }
  async runtime() {
    if (!this.runtimePromise)
      this.runtimePromise = (async () => {
        await this.configureNetworkProxy();
        const { ModelRuntime } =
          await import("@earendil-works/pi-coding-agent");
        const runtime = await ModelRuntime.create({
          credentials: this.vault,
          modelsPath: null,
          refreshOnCreate: false,
        });
        this.configureCustom(
          runtime,
          this.store.settings?.() ?? this.store.get().settings,
        );
        for (const provider of runtime.getProviders()) {
          const old = this.store.secret(`api:${provider.id}`);
          if (!old) continue;
          if (!(await this.vault.read(provider.id)))
            await this.vault.capture(provider.id, () =>
              this.vault.modify(provider.id, async () => ({
                type: "api_key",
                key: old,
              })),
            );
          this.store.deleteSecret(`api:${provider.id}`);
        }
        return runtime;
      })().catch((error) => {
        this.runtimePromise = undefined;
        throw error;
      });
    return this.runtimePromise;
  }
  private configureCustom(runtime: ModelRuntime, settings: Settings) {
    runtime.registerProvider("custom", {
      name: "自定义兼容接口",
      baseUrl:
        settings.provider === "custom" && settings.baseUrl
          ? settings.baseUrl
          : "https://example.invalid/v1",
      api: "openai-completions",
      models: [
        {
          id: settings.provider === "custom" ? settings.model : "custom-model",
          name: settings.provider === "custom" ? settings.model : "自定义模型",
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 64000,
          maxTokens: 8000,
        },
      ],
    });
  }
  async snapshot(): Promise<AuthSnapshot> {
    const runtime = await this.runtime();
    const providers = runtime
      .getProviders()
      .filter((p) => p.auth.oauth?.login || p.auth.apiKey?.login)
      .map((p) => {
        const accounts = this.vault.accounts(p.id);
        return {
          id: p.id,
          name: p.name || p.id,
          canOAuth: !!p.auth.oauth?.login,
          canApiKey: !!p.auth.apiKey?.login,
          subscription: p.auth.oauth?.isSubscription === true,
          configured: accounts.some((a) => a.active),
          accounts,
        };
      })
      .sort(
        (a, b) =>
          Number(b.configured) - Number(a.configured) ||
          a.name.localeCompare(b.name),
      );
    const allowed = new Set(providers.map((p) => p.id));
    return {
      providers,
      models: runtime
        .getModels()
        .filter((m) => allowed.has(m.provider))
        .map((m) => ({ provider: m.provider, id: m.id, name: m.name })),
      flow: this.flow,
    };
  }
  isBusy() {
    return (
      this.mutatingAccount ||
      this.activeJobs.size > 0 ||
      !!this.controller ||
      flowActive(this.flow)
    );
  }
  private assertIdle(allowConcurrent = false) {
    if (this.mutatingAccount || (!allowConcurrent && this.activeJobs.size))
      throw new Error("已有 AI 任务进行中，请等任务完成后重试");
    if (this.controller || flowActive(this.flow))
      throw new Error("请先完成或取消当前登录");
  }
  async validateSettings(settings: Settings) {
    const runtime = await this.runtime();
    if (!runtime.getProvider(settings.provider)) throw new Error("未知服务商");
    if (settings.provider !== "custom" && settings.baseUrl)
      throw new Error(
        "自定义端点请选择“自定义兼容接口”，避免订阅令牌发送到其他地址",
      );
    if (
      settings.provider === "custom" &&
      !/^https:\/\//i.test(settings.baseUrl)
    )
      throw new Error("请填写自定义 HTTPS 接口地址");
    if (
      settings.provider !== "custom" &&
      !runtime.getModel(settings.provider, settings.model)
    )
      throw new Error("请选择此服务商支持的模型");
  }
  async withRuntime<T>(
    settings: Settings,
    work: (runtime: ModelRuntime) => Promise<T>,
    _mode?: "news-translation" | "concurrent",
  ): Promise<T> {
    this.assertIdle(true);
    if (
      settings.provider === "custom" &&
      [...this.activeJobs.values()].some(
        (active) =>
          active.provider === "custom" &&
          (active.baseUrl !== settings.baseUrl ||
            active.model !== settings.model),
      )
    )
      throw new Error("已有任务使用另一套自定义模型配置，请稍后重试");
    const job = Symbol();
    this.activeJobs.set(job, settings);
    try {
      await this.validateSettings(settings);
      const runtime = await this.runtime();
      if (!(await this.vault.read(settings.provider)))
        throw new Error("请先在“登录配置”中登录此服务商");
      if (settings.provider === "custom")
        this.configureCustom(runtime, settings);
      return await work(runtime);
    } finally {
      this.activeJobs.delete(job);
    }
  }
  private prompt(prompt: AuthPrompt): Promise<string> {
    if (!this.flow || !this.controller)
      return Promise.reject(new Error("登录已取消"));
    const id = crypto.randomUUID();
    const view: LoginPrompt =
      prompt.type === "select"
        ? {
            id,
            type: "select",
            message: prompt.message,
            options: prompt.options.map((o) => ({ ...o })),
          }
        : {
            id,
            type: prompt.type,
            message: prompt.message,
            placeholder: prompt.placeholder,
          };
    return new Promise((resolve, reject) => {
      const abort = () => {
        if (this.pending?.id !== id) return;
        this.pending.dispose();
        this.pending = undefined;
        if (this.flow) {
          this.flow.prompt = undefined;
          this.publish();
        }
        reject(new Error("登录输入已结束"));
      };
      const dispose = () => {
        prompt.signal?.removeEventListener("abort", abort);
        this.controller?.signal.removeEventListener("abort", abort);
      };
      this.pending = { id, resolve, reject, dispose };
      if (prompt.signal?.aborted || this.controller!.signal.aborted) {
        abort();
        return;
      }
      prompt.signal?.addEventListener("abort", abort, { once: true });
      this.controller!.signal.addEventListener("abort", abort, { once: true });
      this.flow!.phase = "waiting";
      this.flow!.prompt = view;
      this.publish();
    });
  }
  private notice(event: AuthEvent) {
    if (!this.flow) return;
    if (event.type === "auth_url") {
      this.urls.add(event.url);
      this.flow.authorization = { url: event.url };
      this.flow.notice = {
        type: event.type,
        url: event.url,
        instructions: event.instructions,
      };
    } else if (event.type === "device_code") {
      this.urls.add(event.verificationUri);
      this.flow.authorization = {
        url: event.verificationUri,
        userCode: event.userCode,
      };
      this.flow.notice = {
        type: event.type,
        userCode: event.userCode,
        verificationUri: event.verificationUri,
      };
    } else {
      if (event.type === "info")
        for (const link of event.links ?? []) this.urls.add(link.url);
      this.flow.notice =
        event.type === "info"
          ? {
              type: "info",
              message: event.message,
              links: event.links?.map((link) => ({ ...link })),
            }
          : { type: "progress", message: event.message };
    }
    this.publish();
  }
  async action(action: AuthAction): Promise<void> {
    if (action.type === "respond") {
      if (
        this.flow?.id !== action.flowId ||
        this.pending?.id !== action.promptId
      )
        throw new Error("登录输入已失效，请使用当前提示");
      if (
        this.flow.prompt?.type === "select" &&
        !this.flow.prompt.options.some((o) => o.id === action.value)
      )
        throw new Error("无效选项");
      const pending = this.pending;
      pending.dispose();
      this.pending = undefined;
      this.flow.prompt = undefined;
      this.publish();
      pending.resolve(action.value);
      return;
    }
    if (action.type === "cancel") {
      if (this.flow?.id !== action.flowId || !flowActive(this.flow)) return;
      this.controller?.abort();
      this.flow.phase = "cancelled";
      this.flow.prompt = undefined;
      this.flow.notice = undefined;
      this.flow.authorization = undefined;
      this.urls.clear();
      this.publish();
      return;
    }
    if (action.type === "open") {
      if (
        this.flow?.id !== action.flowId ||
        !flowActive(this.flow) ||
        !this.urls.has(action.url)
      )
        throw new Error("授权链接已失效");
      const url = new URL(action.url);
      if (url.protocol !== "https:" || url.username || url.password)
        throw new Error("授权地址必须使用 HTTPS");
      await this.openBrowser(url.href);
      return;
    }
    this.assertIdle();
    const runtime = await this.runtime();
    const provider = runtime.getProvider(action.providerId);
    if (!provider) throw new Error("未知服务商");
    if (action.type === "login") {
      if (
        action.method === "oauth"
          ? !provider.auth.oauth?.login
          : !provider.auth.apiKey?.login
      )
        throw new Error("此服务商不支持该登录方式");
      // Recheck after lazy initialization to prevent two simultaneous starts.
      this.assertIdle();
      this.controller = new AbortController();
      this.urls.clear();
      this.flow = {
        id: crypto.randomUUID(),
        providerId: action.providerId,
        phase: "starting",
      };
      this.publish();
      const flow = this.flow,
        controller = this.controller;
      const timeout = setTimeout(() => controller.abort(), 10 * 60 * 1000);
      void this.vault
        .capture(action.providerId, () =>
          runtime.login(
            action.providerId,
            action.method,
            {
              signal: controller.signal,
              prompt: (p) => this.prompt(p),
              notify: (e) => this.notice(e),
            },
            {
              agentName: "IntelMail",
              getDeviceId: () => {
                let id = this.store.secret("model-device-id");
                if (!id) {
                  id = crypto.randomUUID();
                  this.store.setSecret("model-device-id", id);
                }
                return id;
              },
            },
          ),
        )
        .then(
          () => {
            flow.phase = controller.signal.aborted ? "cancelled" : "done";
          },
          () => {
            flow.phase = controller.signal.aborted ? "cancelled" : "error";
            flow.error = controller.signal.aborted
              ? undefined
              : "登录未完成，请检查授权信息或网络后重试";
          },
        )
        .finally(() => {
          clearTimeout(timeout);
          this.pending?.dispose();
          this.pending = undefined;
          flow.prompt = undefined;
          flow.notice = undefined;
          flow.authorization = undefined;
          this.urls.clear();
          this.controller = undefined;
          this.publish();
        });
      return;
    }
    // Account mutations are forbidden while a request is using its refresh tokens.
    this.assertIdle();
    this.mutatingAccount = true;
    try {
      if (action.type === "logout") await runtime.logout(action.providerId);
      else if (action.type === "switch")
        await this.vault.switch(action.providerId, action.accountId);
      else await this.vault.remove(action.providerId, action.accountId);
      await runtime.refresh({
        providers: [action.providerId],
        allowNetwork: false,
      });
    } finally {
      this.mutatingAccount = false;
    }
  }
  cancel() {
    this.controller?.abort();
  }
}
