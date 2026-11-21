import https from "node:https";
import { lookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";
import { load } from "cheerio";
import { createRequire } from "node:module";
const robotsParser = createRequire(import.meta.url)("robots-parser") as (
  url: string,
  text: string,
) => {
  isAllowed(url: string, agent: string): boolean | undefined;
  getCrawlDelay(agent: string): number | undefined;
};
import type { Source } from "../shared/domain.js";

export async function publicAddress(host: string) {
  const addresses = await lookup(host, { all: true });
  if (
    !addresses.length ||
    addresses.some((a) => ipaddr.process(a.address).range() !== "unicast")
  )
    throw new Error("仅允许访问公网网站");
  return addresses[0];
}
async function download(
  url: URL,
  redirects = 0,
  signal?: AbortSignal,
): Promise<{ text: string; url: URL; status: number }> {
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443")
  )
    throw new Error("客户网站需为标准 HTTPS 公网地址");
  signal?.throwIfAborted();
  const address = await publicAddress(url.hostname);
  return new Promise((resolve, reject) => {
    const options: https.RequestOptions & { autoSelectFamily: boolean } = {
      signal,
      autoSelectFamily: false,
      headers: {
        "User-Agent": "IntelMailResearch/0.1",
        Accept: "text/html,text/plain",
      },
      lookup: (_host, _opts, cb) => cb(null, address.address, address.family),
    };
    const req = https.get(
      url,
      options,
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode ?? 0)) {
          res.resume();
          const location = res.headers.location;
          if (!location || redirects >= 3)
            return reject(new Error("网站重定向过多"));
          const next = new URL(location, url);
          if (next.origin !== url.origin)
            return reject(
              new Error("网站跳转到其他域名，请更新客户网站后重试"),
            );
          download(next, redirects + 1, signal).then(resolve, reject);
          return;
        }
        if (!/text\/(html|plain)/i.test(res.headers["content-type"] || "")) {
          res.resume();
          reject(new Error("网站没有返回可读取文本"));
          return;
        }
        let size = 0;
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size > 1_000_000) {
            req.destroy(new Error("页面超过读取上限"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () =>
          resolve({
            text: Buffer.concat(chunks).toString("utf8"),
            url,
            status: res.statusCode ?? 0,
          }),
        );
        res.on("error", reject);
      },
    );
    req.setTimeout(15_000, () => req.destroy(new Error("网站读取超时")));
    req.on("error", reject);
  });
}
export async function research(
  website: string,
  signal?: AbortSignal,
  maxRelatedPages = 2,
): Promise<Source[]> {
  if (!website.trim()) return [];
  const url = new URL(website);
  const robotsUrl = new URL("/robots.txt", url);
  const response = await download(robotsUrl, 0, signal);
  if (response.status !== 404 && response.status !== 200)
    throw new Error("无法确认网站抓取规则");
  const robots = robotsParser(
    robotsUrl.href,
    response.status === 200 ? response.text : "",
  );
  if (robots.isAllowed(url.href, "IntelMailResearch") === false)
    throw new Error("网站不允许自动读取");
  const home = await download(url, 0, signal);
  if (home.status !== 200)
    throw new Error(`网站返回 ${home.status}，未绕过访问限制`);
  const sources: Source[] = [];
  function extract(page: typeof home) {
    const $ = load(page.text);
    const title = $("title").text().trim().slice(0, 200);
    $("script,style,nav,footer,header,noscript,iframe,svg").remove();
    const excerpt = $("body")
      .text()
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 14000);
    if (excerpt.length < 80)
      throw new Error("网页资料不足，可能需要登录或浏览器渲染");
    sources.push({
      url: page.url.href,
      title: title || page.url.hostname,
      excerpt,
      fetchedAt: new Date().toISOString(),
    });
  }
  extract(home);
  if (!maxRelatedPages) return sources;
  const $ = load(home.text);
  const links = new Set<string>();
  $("a[href]").each((_i, el) => {
    try {
      const next = new URL($(el).attr("href")!, url);
      if (
        next.origin === url.origin &&
        /about|product|service|solution/i.test(next.pathname) &&
        !next.hash &&
        next.href !== url.href &&
        robots.isAllowed(next.href, "IntelMailResearch") !== false
      )
        links.add(next.href);
    } catch {}
  });
  const crawlDelay = Math.max(
    1,
    robots.getCrawlDelay("IntelMailResearch") ?? 1,
  );
  if (crawlDelay > 30) return sources;
  for (const link of [...links].slice(0, maxRelatedPages)) {
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", abort);
        resolve();
      }, crawlDelay * 1000);
      signal?.addEventListener("abort", abort, { once: true });
    });
    try {
      const page = await download(new URL(link), 0, signal);
      if (page.status === 200) extract(page);
    } catch {
      signal?.throwIfAborted();
      /* The source list contains only pages actually fetched. */
    }
  }
  return sources;
}
