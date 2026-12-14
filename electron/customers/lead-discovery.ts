import { getDomain } from "tldts";
import { research } from "./research.js";
import { customerInput } from "../../shared/customers/profile.js";
import { searchWeb, type LeadSearchContext } from "./lead-search.js";
import type {
  LeadCandidate,
  LeadStage,
  LeadSite,
  LeadRequest,
} from "../../shared/customers/lead-jobs.js";

export type LeadProgress = {
  stage: LeadStage;
  message: string;
  query?: string;
  found?: number;
  sites?: LeadSite[];
  /** Log entries are appended in order by the job service. */
  log?: string;
};

const mailPattern = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

/**
 * Directories, data brokers and social platforms are never the prospect. They
 * pollute results with template pages (and their own contact addresses), so
 * they are dropped before the crawl.
 */
const blockedHosts =
  /(^|\.)(facebook|instagram|linkedin|twitter|x|youtube|pinterest|wikipedia|amazon|alibaba|aliexpress|reddit|tiktok|quora|medium|glassdoor|indeed|datanyze|pitchbook|zoominfo|crunchbase|rocketreach|apollo|owler|dnb|kompass|bloomberg|yelp|tripadvisor|trustpilot|bbb|manta|yellowpages|prnewswire|globenewswire|businesswire|similarweb|semrush|g2|capterra|clutch|goodfirms|upwork|fiverr|etsy|ebay|walmart|made-in-china|globalsources|tradekey|ec21|indiamart|thomasnet|europages|opencorporates|zaubacorp|companieshouse|bizapedia|signalhire|leadiq|lusha|hunter|markitdigital|globaldata|researchandmarkets|marketresearch|statista|ibisworld|euromonitor|grandviewresearch|fortunebusinessinsights|mordorintelligence|verifiedmarketresearch|rootsanalysis|marketwatch|ft|reuters|forbes|businessinsider|nasdaq|nyse|sec|comparably|builtin|levelsfyi|payscale|ziprecruiter|monster|careerbuilder|simplyhired)(\.|$)/i;

/** Words that mark a page title as a directory or listing template. */
const junkTitle =
  /(company (profile|name|overview|information)|profile$|overview$|market (data|report|research|size)|research (&|and) tools|top \d+|best \d+|list of|directory|contact us|home ?page|login|sign in|annual report|press release|industry report|business data)/i;

/** Titles that carry no company identity and fall back to the domain. */
const genericTitle =
  /^(home|homepage|index|welcome|about( us)?|contact( us)?|products?|services?|solutions?|markets?|news|blog|shop|store|overview|company|companies|site|website|page|menu|search|support|careers?|login|sign in|register|insights?|resources?|catalog(ue)?|collections?|brands?)$/i;

function bareHost(host: string) {
  return host.replace(/^www\./i, "").toLowerCase();
}

/** "shop.example.co.uk" and "example.co.uk" share the registrable domain. */
function registrable(host: string) {
  const name = bareHost(host);
  return getDomain(name, { allowPrivateDomains: true }) ?? name;
}

export function isBlockedHost(host: string) {
  return blockedHosts.test(host);
}

/** Clean company name from a crawled page title, falling back to the domain. */
export function companyNameFrom(title: string | undefined, host: string) {
  const raw = (title ?? "")
    .replace(/^[#\s>*\-–—]+/, "")
    .replace(/\s+/g, " ")
    .trim();
  const head = raw.split(/[|•·:–—]/)[0]?.trim() ?? "";
  const usable =
    head.length >= 2 &&
    head.length <= 60 &&
    /[a-z]{2}/i.test(head) &&
    !genericTitle.test(head) &&
    !/#|\{|\}|<|>|https?:|www\.|\.com|\.net|\.org/i.test(head) &&
    !junkTitle.test(head) &&
    head.split(" ").length <= 7;
  if (usable) return head;
  return registrable(host)
    .split(".")[0]
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

/** Only an address on the prospect's own domain counts as its contact. */
export function contactEmail(text: string, host: string) {
  const site = bareHost(host);
  const matches = text.match(mailPattern) ?? [];
  const companyDomain = registrable(site);
  let fallback = "";
  for (const match of matches) {
    const email = match.toLowerCase();
    const domain = email.split("@")[1];
    if (!domain || !customerInput.shape.email.safeParse(email).success)
      continue;
    if (junkTitle.test(domain)) continue;
    if (isBlockedHost(domain)) continue;
    if (domain === site) return email;
    if (!fallback && registrable(domain) === companyDomain) fallback = email;
  }
  return fallback;
}

/** Crawled text arrives with markdown headings and stray spaces. */
export function cleanSnippet(text: string, limit = 160) {
  let cleaned = text
    .replace(/^[#>\s*-]+/, "")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/company (profile|overview|name|information)/gi, " ")
    .replace(/\b(profile|overview)\b\s*(\.\.\.|…)?/gi, " ")
    .replace(/\.{2,}\s*/g, " ")
    .replace(/[*_`#]+/g, " ")
    .replace(/-{2,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // "Acme - Acme is a …" reads as a stutter once the template text is gone.
  const repeat = cleaned.match(/^(.{4,60}?)\s+-\s+\1/i);
  if (repeat) cleaned = cleaned.slice(repeat[1].length).replace(/^\s*-\s*/, "");
  const kept: string[] = [];
  const seenSentence = new Set<string>();
  for (const sentence of cleaned.split(/(?<=[.!?])\s+/)) {
    const key = sentence
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "")
      .slice(0, 40);
    if (!key || seenSentence.has(key)) continue;
    seenSentence.add(key);
    kept.push(sentence);
  }
  cleaned = kept.join(" ").trim();
  if (cleaned.length <= limit) return cleaned;
  const cut = cleaned.slice(0, limit);
  const boundary = cut.lastIndexOf(" ");
  return `${(boundary > limit * 0.6 ? cut.slice(0, boundary) : cut).trim()}…`;
}

/** Public search APIs give clean results; scraping search engines is blocked. */
export async function discoverLeads(
  request: LeadRequest,
  config: LeadSearchContext,
  signal?: AbortSignal,
  onProgress?: (progress: LeadProgress) => void,
): Promise<LeadCandidate[]> {
  const report = (progress: LeadProgress) => onProgress?.(progress);
  const query = [
    request.need,
    request.industry,
    request.country,
    "companies official website",
  ]
    .filter(Boolean)
    .join(" ");
  report({
    stage: "search",
    message: "正在通过搜索服务查找目标客户…",
    query,
    log: `搜索词：${query}`,
  });
  const limit = Math.min(Math.max(request.limit ?? 10, 1), 20);
  const found = await searchWeb(config, query, limit, signal);
  report({
    stage: "filter",
    message: `搜索到 ${found.length} 条公开结果，正在筛选可用官网…`,
    found: found.length,
    log: `搜索返回 ${found.length} 条结果`,
  });

  const sites: LeadSite[] = [];
  const seen = new Set<string>();
  const snippets = new Map<string, string>();
  for (const result of found) {
    try {
      const url = new URL(result.url);
      if (url.protocol !== "https:") continue;
      if (isBlockedHost(url.hostname)) continue;
      if (seen.has(url.origin)) continue;
      seen.add(url.origin);
      snippets.set(url.origin, result.snippet);
      sites.push({
        host: bareHost(url.hostname),
        url: url.origin,
        status: "pending",
      });
    } catch {
      // Malformed result URLs are dropped instead of guessed.
    }
  }
  const targets = sites.slice(0, limit);
  report({
    stage: "filter",
    message: `确认 ${targets.length} 个候选网站，准备读取官网`,
    sites: targets,
    log: `筛除平台、数据商与重复域名后剩余 ${targets.length} 个网站`,
  });

  const results: LeadCandidate[] = [];
  for (const [index, site] of targets.entries()) {
    signal?.throwIfAborted();
    site.status = "reading";
    site.startedAt = Date.now();
    report({
      stage: "crawl",
      message: `正在读取 ${site.host}（${index + 1} / ${targets.length}）`,
      sites: targets,
      log: `读取 ${site.host}`,
    });
    try {
      const sources = await research(site.url, signal);
      const text = sources.map((source) => source.excerpt).join(" ");
      const email = contactEmail(text, site.host);
      const name = companyNameFrom(sources[0]?.title, site.host);
      const snippet = snippets.get(site.url);
      results.push({
        name,
        website: site.url,
        country: request.country ?? "",
        industry: request.industry ?? "",
        email,
        reason: snippet
          ? cleanSnippet(snippet)
          : `搜索摘要显示与“${request.need}”相关，请人工确认。`,
        sources,
      });
      site.status = "done";
      site.note = email ? `找到公开邮箱 ${email}` : "已读取，官网未公开邮箱";
    } catch (error) {
      signal?.throwIfAborted();
      site.status = "skipped";
      site.note =
        error instanceof Error ? error.message.slice(0, 120) : "网站无法读取";
    }
    site.endedAt = Date.now();
    report({
      stage: "crawl",
      message: `已完成 ${index + 1} / ${targets.length}`,
      sites: targets,
      log:
        site.status === "done"
          ? `${site.host} 已读取`
          : `${site.host} 跳过：${site.note ?? "无法读取"}`,
    });
  }

  report({
    stage: "finish",
    message: `整理 ${results.length} 个候选客户`,
    sites: targets,
    log: `共获得 ${results.length} 个候选客户`,
  });
  return results;
}
