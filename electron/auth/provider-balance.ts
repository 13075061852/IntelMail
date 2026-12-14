import { createHash } from "node:crypto";
import { z } from "zod";
import type { AuthVault } from "./auth-vault.js";
import type { ProviderBalance } from "../../shared/provider-balance.js";

// Fixed official endpoints only. Never send a vendor credential to a user-supplied URL.
// https://api-docs.deepseek.com/api/get-user-balance
// https://platform.kimi.ai/docs/api/balance (international USD; China CNY)
// https://openrouter.ai/docs/api/api-reference/credits/get-remaining-credits
const endpoints: Record<
  string,
  {
    url: string;
    kind: "deepseek" | "moonshot" | "openrouter" | "codex";
    currency?: string;
  }
> = {
  "openai-codex": {
    url: "https://chatgpt.com/backend-api/wham/usage",
    kind: "codex",
  },
  deepseek: { url: "https://api.deepseek.com/user/balance", kind: "deepseek" },
  moonshotai: {
    url: "https://api.moonshot.ai/v1/users/me/balance",
    kind: "moonshot",
    currency: "USD",
  },
  "moonshotai-cn": {
    url: "https://api.moonshot.cn/v1/users/me/balance",
    kind: "moonshot",
    currency: "CNY",
  },
  openrouter: {
    url: "https://openrouter.ai/api/v1/credits",
    kind: "openrouter",
    currency: "USD",
  },
};
function endpointFor(id: string) {
  return Object.hasOwn(endpoints, id) ? endpoints[id] : undefined;
}
// Matches Codex's backend RateLimitWindowSnapshot; never infer missing usage as 0%.
// https://github.com/openai/codex/tree/main/codex-rs/codex-backend-openapi-models/src/models
export function parseCodexQuota(
  input: unknown,
): NonNullable<ProviderBalance["quota"]> {
  const window = z.object({
    used_percent: z.number().finite().nonnegative(),
    limit_window_seconds: z.number().int().positive(),
    reset_at: z.number().int().nonnegative().optional(),
  });
  const data = z
    .object({
      rate_limit: z
        .object({
          primary_window: window.nullish(),
          secondary_window: window.nullish(),
        })
        .nullish(),
      credits: z
        .object({
          unlimited: z.boolean(),
          balance: amount.nullish(),
        })
        .nullish(),
    })
    .parse(input);
  const windows = [
    data.rate_limit?.primary_window,
    data.rate_limit?.secondary_window,
  ]
    .filter((entry) => entry != null)
    .map((entry) => ({
      label:
        entry.limit_window_seconds === 604800
          ? "每周"
          : entry.limit_window_seconds % 86400 === 0
            ? `${entry.limit_window_seconds / 86400} 天`
            : entry.limit_window_seconds % 3600 === 0
              ? `${entry.limit_window_seconds / 3600} 小时`
              : `${entry.limit_window_seconds / 60} 分钟`,
      remainingPercent: Math.max(
        0,
        Math.round((100 - entry.used_percent) * 10) / 10,
      ),
      resetsAt: entry.reset_at ? entry.reset_at * 1000 : undefined,
    }));
  if (
    !windows.length &&
    data.credits?.balance == null &&
    !data.credits?.unlimited
  )
    throw new Error("Missing Codex quota");
  return {
    windows,
    credits: data.credits?.balance ?? undefined,
    unlimitedCredits: data.credits?.unlimited,
  };
}

function codexAccountId(credential: {
  access: string;
  [key: string]: unknown;
}): string {
  if (typeof credential.accountId === "string" && credential.accountId)
    return credential.accountId;
  const claims = JSON.parse(
    Buffer.from(credential.access.split(".")[1], "base64url").toString("utf8"),
  );
  return z
    .string()
    .min(1)
    .parse(claims["https://api.openai.com/auth"]?.chatgpt_account_id);
}
function subtractCredits(credits: number, usage: number) {
  const parts = (value: number) => {
    const [mantissa, exponent = "0"] = String(value).split("e");
    const [whole, fraction = ""] = mantissa.split(".");
    const scale = fraction.length - Number(exponent);
    return {
      value:
        BigInt(whole + fraction) * (scale < 0 ? 10n ** BigInt(-scale) : 1n),
      scale: Math.max(0, scale),
    };
  };
  const a = parts(credits),
    b = parts(usage),
    scale = Math.max(a.scale, b.scale);
  const remaining =
    a.value * 10n ** BigInt(scale - a.scale) -
    b.value * 10n ** BigInt(scale - b.scale);
  const digits = (remaining < 0n ? -remaining : remaining)
    .toString()
    .padStart(scale + 1, "0");
  const text = scale
    ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}`
        .replace(/0+$/, "")
        .replace(/\.$/, "")
    : digits;
  return `${remaining < 0n ? "-" : ""}${text}`;
}
const amount = z
  .union([z.number().finite(), z.string().regex(/^-?\d+(?:\.\d+)?$/)])
  .transform(String);
export function parseProviderBalance(
  providerId: string,
  input: unknown,
): NonNullable<ProviderBalance["amounts"]> {
  const endpoint = endpointFor(providerId);
  if (endpoint?.kind === "deepseek")
    return z
      .object({
        balance_infos: z
          .array(
            z.object({
              currency: z.string().regex(/^[A-Z]{3}$/),
              total_balance: amount,
            }),
          )
          .min(1)
          .max(10),
      })
      .parse(input)
      .balance_infos.map((b) => ({
        currency: b.currency,
        amount: b.total_balance,
      }));
  if (endpoint?.kind === "moonshot") {
    const data = z
      .object({
        code: z.literal(0),
        data: z.object({ available_balance: amount }),
      })
      .parse(input);
    return [
      { currency: endpoint.currency!, amount: data.data.available_balance },
    ];
  }
  if (endpoint?.kind === "openrouter") {
    const data = z
      .object({
        data: z.object({
          total_credits: z.number().finite(),
          total_usage: z.number().finite(),
        }),
      })
      .parse(input).data;
    return [
      {
        currency: "USD",
        amount: subtractCredits(data.total_credits, data.total_usage),
      },
    ];
  }
  throw new Error("Unsupported balance provider");
}
async function jsonResponse(response: Response) {
  if (!response.body) throw new Error("Empty response");
  const reader = response.body.getReader();
  let size = 0;
  const parts: Uint8Array[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 65536) throw new Error("Oversized balance response");
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}
type BalanceFetch = (url: string, init?: RequestInit) => Promise<Response>;
export class ProviderBalanceService {
  private cache = new Map<string, ProviderBalance>();
  private pending = new Map<string, Promise<ProviderBalance>>();
  constructor(
    private vault: Pick<AuthVault, "activeAccount">,
    private request: BalanceFetch = fetch,
    private clock = Date.now,
    private prepareOAuth?: (providerId: string) => Promise<void>,
  ) {}
  async get(
    providerId: string,
    refresh = false,
    preview = false,
  ): Promise<ProviderBalance> {
    const active = this.vault.activeAccount(providerId);
    const base = {
      providerId,
      accountId: active?.accountId,
      checkedAt: this.clock(),
    };
    if (preview)
      return { ...base, status: "preview", message: "示例空间不查询余额" };
    if (!active)
      return { ...base, status: "unconfigured", message: "请先登录服务商" };
    const codex =
      providerId === "openai-codex" && active.credential.type === "oauth";
    if (active.credential.type === "oauth" && !codex)
      return {
        ...base,
        status: "subscription",
        message: "订阅登录，不提供现金余额查询",
      };
    const endpoint = endpointFor(providerId);
    if (!endpoint || (endpoint.kind === "codex" && !codex))
      return {
        ...base,
        status: "unsupported",
        message:
          providerId === "custom"
            ? "自定义接口不支持统一余额查询"
            : "该厂商未接入余额查询",
      };
    const key =
      active.credential.type === "oauth"
        ? active.credential.access
        : active.credential.key;
    if (!key)
      return {
        ...base,
        status: "unconfigured",
        message: "未找到用于余额查询的 API Key",
      };
    const cacheKey = `${providerId}:${active.accountId}:${createHash("sha256").update(key).digest("hex")}`;
    const existing = this.pending.get(cacheKey);
    if (existing) return existing;
    const cached = this.cache.get(cacheKey);
    if (!refresh && cached && this.clock() - cached.checkedAt < 60000)
      return structuredClone(cached);
    const work = (async (): Promise<ProviderBalance> => {
      let result: ProviderBalance;
      try {
        const headers: Record<string, string> = {
          Authorization: `Bearer ${key}`,
          Accept: "application/json",
        };
        if (codex) {
          await this.prepareOAuth?.(providerId);
          const current = this.vault.activeAccount(providerId);
          if (
            current?.accountId !== active.accountId ||
            current.credential.type !== "oauth"
          )
            throw new Error("Account changed");
          if (current.credential.expires <= this.clock())
            throw new Error("Expired credential");
          headers.Authorization = `Bearer ${current.credential.access}`;
          headers["ChatGPT-Account-Id"] = codexAccountId(current.credential);
        }
        const response = await this.request(endpoint.url, {
          method: "GET",
          headers,
          signal: AbortSignal.timeout(10000),
          redirect: "error",
          cache: "no-store",
          credentials: "omit",
        });
        if (!response.ok) {
          void response.body?.cancel().catch(() => {});
          const message = codex
            ? response.status === 401
              ? "登录已过期，请重新登录"
              : response.status === 403
                ? "当前账号无法查询额度"
                : response.status === 429
                  ? "额度查询频繁，请稍后刷新"
                  : "额度服务暂不可用"
            : response.status === 401
              ? "余额查询凭据无效或已过期"
              : response.status === 403
                ? providerId === "openrouter"
                  ? "账户余额查询需要管理密钥，当前推理密钥无此权限"
                  : "当前密钥无余额查询权限"
                : response.status === 429
                  ? "余额接口请求频繁，请稍后刷新"
                  : "厂商余额服务暂不可用";
          result = {
            ...base,
            checkedAt: this.clock(),
            status: "error",
            message,
          };
        } else {
          result = {
            ...base,
            checkedAt: this.clock(),
            status: "ok",
            ...(codex
              ? { quota: parseCodexQuota(await jsonResponse(response)) }
              : {
                  amounts: parseProviderBalance(
                    providerId,
                    await jsonResponse(response),
                  ),
                }),
          };
        }
      } catch {
        result = {
          ...base,
          checkedAt: this.clock(),
          status: "error",
          message: codex
            ? "额度查询失败，请刷新或重新登录"
            : "余额查询失败，请检查网络或稍后刷新",
        };
      }
      // A late reply may be returned to its original caller, but never changes another account's cache.
      this.cache.set(cacheKey, result);
      if (this.cache.size > 100)
        this.cache.delete(this.cache.keys().next().value!);
      return structuredClone(result);
    })();
    this.pending.set(cacheKey, work);
    try {
      return await work;
    } finally {
      this.pending.delete(cacheKey);
    }
  }
}
