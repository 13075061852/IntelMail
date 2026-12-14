/**
 * Public product feed used as the live source for DawnriseCamp outreach.
 *
 * Uses Electron's net module rather than Node's fetch: it runs on Chromium's
 * network stack, so it honours the system proxy and Windows DNS setup. Node
 * fetch goes direct, which fails on networks where workers.dev is blocked
 * while the rest of the app (mail, model APIs) still works.
 */
import { net } from "electron";
import { websiteNewsImageUrl } from "../../shared/website/news.js";
import type { Store } from "../store.js";
import {
  catalogNamesBySlug,
  type CatalogProduct,
  type ProductCatalog,
} from "../../shared/website/product-catalog.js";
export type {
  CatalogProduct,
  ProductCatalog,
} from "../../shared/website/product-catalog.js";

export const dawnriseProductCatalogUrl =
  "https://dawnrisecamp-api.743122882.workers.dev/api/bootstrap?lang=en";

const chineseProductCatalogUrl = dawnriseProductCatalogUrl.replace(
  "lang=en",
  "lang=zh&lite=1",
);
type CatalogNode = { name?: unknown; slug?: unknown; children?: unknown };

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
  const detail = lastError instanceof Error ? lastError.cause : undefined;
  const cause =
    detail && typeof detail === "object" && "code" in detail
      ? String(detail.code)
      : lastError instanceof Error
        ? lastError.message
        : String(lastError);
  throw new Error(
    `无法连接产品目录服务（${cause || "网络错误"}）。请检查网络、代理或防火墙后重试。`,
  );
}

async function readCatalog(url: string) {
  const response = await requestCatalog(url);
  if (!response.ok) throw new Error(`产品目录接口返回 ${response.status}`);
  const data = (await response.json()) as {
    products?: unknown;
    productProfiles?: Record<string, CatalogProfile>;
  } | null;
  return {
    roots: Array.isArray(data?.products)
      ? (data.products as CatalogNode[])
      : [],
    profiles: data?.productProfiles ?? {},
  };
}

type CatalogProfile = {
  gallery?: { studio?: unknown; images?: unknown[]; lifestyle?: unknown };
  subtitle?: unknown;
  featureTitle?: unknown;
  featureBody?: unknown;
  highlights?: unknown[];
  specs?: unknown[];
};

function profileDetails(profile?: CatalogProfile) {
  return (
    [
      text(profile?.subtitle),
      text(profile?.featureTitle),
      text(profile?.featureBody),
      ...(Array.isArray(profile?.highlights)
        ? profile.highlights.slice(0, 12).map(text)
        : []),
      ...(Array.isArray(profile?.specs)
        ? profile.specs
            .slice(0, 16)
            .map((spec) =>
              typeof spec === "object" && spec !== null
                ? Object.values(spec).map(text).filter(Boolean).join(": ")
                : text(spec),
            )
        : []),
    ]
      .filter(Boolean)
      .join("\n")
      .slice(0, 3000) || undefined
  );
}

/** Both locales use the same stable website product and category slugs. */
export async function fetchDawnriseProductCatalog(
  previous?: ProductCatalog,
): Promise<ProductCatalog> {
  const [{ roots, profiles }, chinese] = await Promise.all([
    readCatalog(dawnriseProductCatalogUrl),
    readCatalog(chineseProductCatalogUrl).catch(() => undefined),
  ]);
  const chineseNames = catalogNamesBySlug(chinese?.roots);
  const hasChinese = chineseNames.size > 0;
  const cachedItems = new Map(previous?.items.map((item) => [item.slug, item]));
  const categories = new Set<string>();
  const products: string[] = [];
  const items: CatalogProduct[] = [];
  const walk = (
    node: CatalogNode,
    depth = 0,
    category = "",
    categorySlug = "",
  ) => {
    if (depth > 4 || !node || typeof node !== "object") return;
    const name = text(node.name);
    const slug = text(node.slug);
    const children = Array.isArray(node.children)
      ? (node.children as CatalogNode[])
      : [];
    if (children.length) {
      if (name) categories.add(name.slice(0, 160));
      children.forEach((child) =>
        walk(child, depth + 1, name || category, name ? slug : categorySlug),
      );
    } else if (name && !products.includes(name)) {
      const profile = profiles?.[slug];
      const image = text(
        profile?.gallery?.studio ||
          profile?.gallery?.images?.[0] ||
          profile?.gallery?.lifestyle,
      );
      const galleryUrls = [
        profile?.gallery?.lifestyle,
        ...(Array.isArray(profile?.gallery?.images)
          ? profile.gallery.images.slice(0, 6)
          : []),
      ].flatMap((value) => {
        const url = websiteNewsImageUrl(text(value));
        return url ? [url] : [];
      });
      const cached = !hasChinese && slug ? cachedItems.get(slug) : undefined;
      products.push(name.slice(0, 240));
      items.push({
        name: name.slice(0, 240),
        category: category || "其他产品",
        slug: slug || undefined,
        nameZh: chineseNames.get(slug)?.slice(0, 240) ?? cached?.nameZh,
        categoryZh:
          chineseNames.get(categorySlug)?.slice(0, 160) ?? cached?.categoryZh,
        detailsZh: profileDetails(chinese?.profiles[slug]) ?? cached?.detailsZh,
        imageUrl: websiteNewsImageUrl(image),
        galleryUrls: [...new Set(galleryUrls)],
        details: profileDetails(profile),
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

  constructor(
    private store: Pick<Store, "runtimeCache" | "saveRuntimeCache">,
  ) {}

  cached() {
    if (!this.loaded) {
      this.loaded = true;
      try {
        const stored = this.store.runtimeCache(catalogKey);
        const parsed = stored
          ? (JSON.parse(stored) as ProductCatalog)
          : undefined;
        if (
          parsed?.sourceUrl === dawnriseProductCatalogUrl &&
          parsed.items?.length
        )
          this.catalog = parsed;
      } catch {
        // An unreadable cache can be rebuilt from the feed.
      }
    }
    return this.catalog;
  }

  refresh() {
    this.lastAttempt = Date.now();
    this.flight ??= fetchDawnriseProductCatalog(this.cached())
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
      .finally(() => {
        this.flight = undefined;
      });
    return this.flight;
  }

  async forWriting() {
    const catalog = this.cached();
    const timestamp = catalog ? Date.parse(catalog.fetchedAt) : 0;
    const now = Date.now();
    if (now - timestamp > freshForMs && now - this.lastAttempt > 60_000)
      void this.refresh().catch(() => {});
    return (
      catalog && {
        sourceUrl: catalog.sourceUrl,
        fetchedAt: catalog.fetchedAt,
        categories: catalog.categories,
        products: catalog.products,
        items: catalog.items.map(({ name, category, imageUrl }) => ({
          name,
          category,
          imageUrl,
        })),
      }
    );
  }

  async forNews(name: string) {
    const cached = this.cached()?.items.find((item) => item.name === name);
    const product =
      cached ?? (await this.refresh()).items.find((item) => item.name === name);
    if (!product) throw new Error("产品已不在目录中，请重新选择");
    const { category, imageUrl, galleryUrls, details } = product;
    return { name: product.name, category, imageUrl, galleryUrls, details };
  }
}
