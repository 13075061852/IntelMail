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

type LoadedSearch = {
  webSearch?: (
    id: string,
    params: { query: string; urls?: string[] },
    signal: AbortSignal,
    onUpdate: undefined,
    ctx: unknown,
    thinkingLevel?: unknown,
  ) => Promise<{ content?: unknown; details?: unknown }>;
  error?: string;
};

let loaded: Promise<LoadedSearch> | undefined;

/**
 * Load the extension's own search implementation instead of the registered
 * tool: the tool wrapper asks the pi session for its thinking level, and this
 * app calls the extension outside an interactive agent turn.
 */
async function loadSearch(agentDir: string): Promise<LoadedSearch> {
  loaded ??= (async () => {
    try {
      const require = createRequire(import.meta.url);
      const entry = require.resolve("pi-web-search/src/web_search.ts");
      const jiti = createJiti(import.meta.url, { interopDefault: true });
      const module = (await jiti.import(entry)) as {
        webSearch?: LoadedSearch["webSearch"];
      };
      if (!module.webSearch)
        return { error: "pi-web-search 没有导出 web_search 实现" };
      return { webSearch: module.webSearch };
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
  const callbacks: Array<(tone: string, text: string) => void> = [];
  return {
    model: context.model,
    modelRegistry: context.registry,
    scopedModels: [],
    cwd: context.agentDir,
    mode: "rpc",
    hasUI: false,
    ui: {
      notify: (text: string) => callbacks.push(() => text),
      setStatus: () => {},
      setWorkingMessage: () => {},
      confirm: async () => true,
      select: async () => undefined,
      input: async () => undefined,
    },
    isIdle: () => true,
    isProjectTrusted: () => true,
    signal: undefined,
    abort: () => {},
    hasPendingMessages: () => false,
    shutdown: () => {},
    getContextUsage: () => undefined,
  } as unknown;
}

function collectSources(details: any, text: string): LeadSearchResult[] {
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
  for (const result of Array.isArray(details?.searchResults)
    ? details.searchResults
    : [])
    push(result?.title, result?.url, result?.citedText);
  for (const citation of Array.isArray(details?.citations) ? details.citations : [])
    push(citation?.title, citation?.url, citation?.citedText);
  for (const source of Array.isArray(details?.sources) ? details.sources : [])
    push(source?.title, source?.url);
  // Last resort: links printed in the formatted answer.
  for (const match of text.matchAll(/https:\/\/[^\s)\]>"']+/g)) push("", match[0]);
  const seen = new Set<string>();
  return items.sort((a, b) => Number(Boolean(b.snippet.trim())) - Number(Boolean(a.snippet.trim()))).filter((item) => {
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
  const search = await loadSearch(context.agentDir);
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
        .map((part: any) => (part?.type === "text" ? part.text : ""))
        .join("\n")
    : "";
  const details: any = result?.details;
  if (details?.error)
    throw new Error(
      typeof details.error === "string"
        ? details.error
        : text.replace(/^Failed:\s*/i, "").slice(0, 300) || "搜索失败",
    );
  const items = collectSources(details, groundedOnly ? "" : text);
  if (!items.length)
    throw new Error(
      text.replace(/^Failed:\s*/i, "").trim().slice(0, 300) ||
        "模型没有返回可用的搜索结果，请换一个支持联网搜索的模型",
    );
  return items.slice(0, Math.max(limit, 1));
}
