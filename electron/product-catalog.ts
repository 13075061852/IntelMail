/**
 * Public product feed used as the live source for DawnriseCamp outreach.
 *
 * Uses Electron's net module rather than Node's fetch: it runs on Chromium's
 * network stack, so it honours the system proxy and Windows DNS setup. Node
 * fetch goes direct, which fails on networks where workers.dev is blocked
 * while the rest of the app (mail, model APIs) still works.
 */
import { net } from "electron";
import type { Store } from "./store.js";

export const dawnriseProductCatalogUrl =
  "https://dawnrisecamp-api.743122882.workers.dev/api/bootstrap?lang=en";

export type ProductCatalog = {
  sourceUrl: string;
  fetchedAt: string;
  categories: string[];
  products: string[];
  items: { name: string; category: string; imageUrl?: string }[];
};

type CatalogNode = { name?: unknown; children?: unknown };

function text(value: unknown) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

/** One retry: the feed is a single request and transient DNS/TLS resets are common. */
async function requestCatalog(url: string) {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await net.fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      lastError = error;
      if (attempt === 0) await new Promise((done) => setTimeout(done, 800));
    }
  }
  const cause =
    lastError && typeof lastError === "object"
      ? ((lastError as any).cause?.code ?? (lastError as any).message)
      : String(lastError);
  throw new Error(
    `无法连接产品目录服务（${cause || "网络错误"}）。请检查网络、代理或防火墙后重试。`,
  );
}

/** Fetches the public, read-only catalog once per writing batch. */
export async function fetchDawnriseProductCatalog(): Promise<ProductCatalog> {
  const response = await requestCatalog(dawnriseProductCatalogUrl);
  if (!response.ok)
    throw new Error(`产品目录接口返回 ${response.status}`);
  const data: unknown = await response.json();
  const roots =
    data && typeof data === "object" && Array.isArray((data as any).products)
      ? ((data as any).products as CatalogNode[])
      : [];
  const categories = new Set<string>();
  const products: string[] = [];
  const items: { name: string; category: string; imageUrl?: string }[] = [];
  const profiles =
    data && typeof data === "object" && (data as any).productProfiles
      ? (data as any).productProfiles
      : {};
  const walk = (node: CatalogNode, depth = 0, category = "") => {
    if (depth > 4 || !node || typeof node !== "object") return;
    const name = text(node.name);
    const children = Array.isArray(node.children)
      ? (node.children as CatalogNode[])
      : [];
    if (children.length) {
      if (name) categories.add(name.slice(0, 160));
      children.forEach((child) => walk(child, depth + 1, name || category));
    } else if (name && !products.includes(name)) {
      const slug = text((node as any).slug);
      const image = text(profiles?.[slug]?.gallery?.studio);
      products.push(name.slice(0, 240));
      items.push({
        name: name.slice(0, 240),
        category: category || "其他产品",
        imageUrl: image ? new URL(image, dawnriseProductCatalogUrl).href : undefined,
      });
    }
  };
  roots.forEach((node) => walk(node));
  if (!products.length) throw new Error("产品目录接口未返回可用产品");
  return {
    sourceUrl: dawnriseProductCatalogUrl,
    fetchedAt: new Date().toISOString(),
    categories: [...categories].slice(0, 40),
    products: products.slice(0, 160),
    items: items.slice(0, 160),
  };
}

const catalogKey = "product-catalog-v1";
const freshForMs = 15 * 60 * 1000;

export class ProductCatalogCache {
  private catalog?: ProductCatalog;
  private loaded = false;
  private flight?: Promise<ProductCatalog>;
  private lastAttempt = 0;

  constructor(private store: Pick<Store, "runtimeCache" | "saveRuntimeCache">) {}

  cached() {
    if (!this.loaded) {
      this.loaded = true;
      try {
        const stored = this.store.runtimeCache(catalogKey);
        const parsed = stored ? JSON.parse(stored) as ProductCatalog : undefined;
        if (parsed?.sourceUrl === dawnriseProductCatalogUrl && parsed.items?.length)
          this.catalog = parsed;
      } catch {
        // An unreadable cache can be rebuilt from the feed.
      }
    }
    return this.catalog;
  }

  refresh() {
    this.lastAttempt = Date.now();
    this.flight ??= fetchDawnriseProductCatalog()
      .then((catalog) => {
        this.catalog = catalog;
        this.loaded = true;
        try {
          this.store.saveRuntimeCache(catalogKey, JSON.stringify(catalog));
        } catch {
          // A cache write must not turn a successful refresh into a failure.
        }
        return catalog;
      })
      .finally(() => { this.flight = undefined; });
    return this.flight;
  }

  async forWriting() {
    const catalog = this.cached();
    const timestamp = catalog ? Date.parse(catalog.fetchedAt) : 0;
    const now = Date.now();
    if (now - timestamp > freshForMs && now - this.lastAttempt > 60_000)
      void this.refresh().catch(() => {});
    return catalog;
  }
}
