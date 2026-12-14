import { createRequire } from "node:module";
import { createJiti } from "jiti";

/**
 * Search runs through the pi-web-search extension instead of a hand-rolled
 * search client: the extension calls the model vendor's own web-search
 * capability with the credentials the app is already logged in with, so no
 * extra search account is needed and every provider route stays in one place.
 */
export type LeadSearchContext = {
  /** ModelRuntime from pi-coding-agent, used for credentials and models. */
  runtime: unknown;
  /** ModelRegistry built from that runtime. */
  registry: unknown;
  model: unknown;
  /** pi agent directory (extension discovery + web-search.json). */
  agentDir: string;
};

export type LeadSearchResult = { title: string; url: string; snippet: string };

type SearchPayload = { content?: unknown; details?: unknown };
type LoadedSearch = {
  getWebSearchModel?: (
    ctx: unknown,
  ) => Promise<{ id: string; provider: string } | undefined>;
  webSearch?: (
    id: string,
    params: { query: string; urls?: string[] },
    signal: AbortSignal,
    onUpdate: undefined,
    ctx: unknown,
    thinkingLevel?: unknown,
  ) => Promise<SearchPayload>;
  error?: string;
};

let loaded: Promise<LoadedSearch> | undefined;

/**
 * Load the extension's own search implementation instead of the registered
 * tool: the tool wrapper asks the pi session for its thinking level, and this
 * app calls the extension outside an interactive agent turn.
 */
async function loadSearch(): Promise<LoadedSearch> {
  loaded ??= (async () => {
    try {
      const require = createRequire(import.meta.url);
      const entry = require.resolve("pi-web-search/src/web_search.ts");
      const jiti = createJiti(import.meta.url, { interopDefault: true });
      const module = (await jiti.import(entry)) as {
        webSearch?: LoadedSearch["webSearch"];
      };
      const { getWebSearchModel } = (await jiti.import(
        require.resolve("pi-web-search/src/utils.ts"),
      )) as LoadedSearch;
      if (!module.webSearch || !getWebSearchModel)
        return { error: "pi-web-search 没有导出 web_search 实现" };
      return { webSearch: module.webSearch, getWebSearchModel };
    } catch (error) {
      return {
        error: `无法加载 pi-web-search 扩展：${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
  })();
  return loaded;
}

/** Minimal ExtensionContext: the extension only needs the model and its auth. */
function extensionContext(context: LeadSearchContext) {
  return {
    model: context.model,
    modelRegistry: context.registry,
    cwd: context.agentDir,
    hasUI: false,
  };
}

/** Resolve the model locally. Do not start a search on another provider silently. */
export async function searchModel(context: LeadSearchContext) {
  const extension = await loadSearch();
  if (!extension.webSearch || !extension.getWebSearchModel)
    throw new Error(extension.error ?? "搜索扩展不可用");
  const model = await extension.getWebSearchModel(extensionContext(context));
  if (!model)
    throw new Error(
      "当前模型不支持联网搜索，或搜索配置不可用，请在设置中检查模型",
    );
  const current = context.model as { provider?: string; id?: string };
  if (model.provider !== current.provider || model.id !== current.id)
    throw new Error("联网搜索与当前模型不一致，请核对搜索配置");
  return {
    provider: model.provider,
    model: model.id,
    label: model.provider + " / " + model.id,
  };
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}
export function collectSources(
  payload: unknown,
  text: string,
): LeadSearchResult[] {
  const details = object(payload);
  const items: LeadSearchResult[] = [];
  const push = (title: unknown, url: unknown, snippet?: unknown) => {
    const link = String(url ?? "").trim();
    if (!/^https?:\/\//i.test(link)) return;
    items.push({
      title: String(title ?? ""),
      url: link,
      snippet: String(snippet ?? ""),
    });
  };
  for (const list of [
    details.searchResults,
    details.citations,
    details.sources,
  ]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const { title, url, citedText } = object(item);
      push(title, url, citedText);
    }
  }
  // Last resort: links printed in the formatted answer.
  for (const match of text.matchAll(/https:\/\/[^\s)\]>"']+/g))
    push("", match[0]);
  const seen = new Set<string>();
  return items
    .sort(
      (a, b) =>
        Number(Boolean(b.snippet.trim())) - Number(Boolean(a.snippet.trim())),
    )
    .filter((item) => {
      const key = item.url.replace(/\/$/, "");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export async function searchWeb(
  context: LeadSearchContext,
  query: string,
  limit: number,
  signal?: AbortSignal,
  groundedOnly = false,
): Promise<LeadSearchResult[]> {
  signal?.throwIfAborted();
  await searchModel(context);
  signal?.throwIfAborted();
  const search = await loadSearch();
  if (!search.webSearch) throw new Error(search.error ?? "搜索扩展不可用");
  const result = await search.webSearch(
    "lead-search",
    { query },
    signal ?? new AbortController().signal,
    undefined,
    extensionContext(context),
  );
  const text = Array.isArray(result?.content)
    ? result.content
        .map((part) => object(part))
        .map((part) =>
          part.type === "text" && typeof part.text === "string"
            ? part.text
            : "",
        )
        .join("\n")
    : "";
  const details = object(result?.details);
  if (details?.error)
    throw new Error(
      typeof details.error === "string"
        ? details.error
        : text.replace(/^Failed:\s*/i, "").slice(0, 300) || "搜索失败",
    );
  const items = collectSources(details, groundedOnly ? "" : text);
  if (!items.length)
    throw new Error(
      text
        .replace(/^Failed:\s*/i, "")
        .trim()
        .slice(0, 300) ||
        "模型没有返回可用的搜索结果，请换一个支持联网搜索的模型",
    );
  return items.slice(0, Math.max(limit, 1));
}
