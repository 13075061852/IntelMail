/**
 * Public product feed used as the live source for DawnriseCamp outreach.
 *
 * Uses Electron's net module rather than Node's fetch: it runs on Chromium's
 * network stack, so it honours the system proxy and Windows DNS setup. Node
 * fetch goes direct, which fails on networks where workers.dev is blocked
 * while the rest of the app (mail, model APIs) still works.
 */
import {
  websiteApiOrigin,
  websiteNewsImageUrl,
} from "../../shared/website/news.js";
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

const catalogUrl = (lang: "en" | "zh") =>
  `${websiteApiOrigin}/api/bootstrap?lang=${lang}&lite=1&categoryPages=0`;
export const dawnriseProductCatalogUrl = catalogUrl("en");
const legacyCatalogUrl = `${websiteApiOrigin}/api/bootstrap?lang=en`;
type CatalogNode = { name?: unknown; slug?: unknown; children?: unknown };

function text(value: unknown) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

/** One retry: the feed is a single request and transient DNS/TLS resets are common. */
async function requestCatalog(url: string) {
  const { net } = await import("electron");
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

async function readCatalog(response: Response) {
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
  gallery?: {
    studio?: unknown;
    images?: unknown[];
    lifestyle?: unknown;
    sceneImages?: unknown[];
    scenes?: unknown[];
    category?: boolean;
  };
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
  request: (url: string) => Promise<Response> = requestCatalog,
): Promise<ProductCatalog> {
  const [{ roots, profiles }, chinese] = await Promise.all([
    request(dawnriseProductCatalogUrl).then(readCatalog),
    request(catalogUrl("zh"))
      .then(readCatalog)
      .catch(() => undefined),
  ]);
  const chineseNames = catalogNamesBySlug(chinese?.roots);
  const hasChinese = chineseNames.size > 0;
  const cachedItems = new Map(previous?.items.map((item) => [item.slug, item]));
  const categories = new Set<string>();
  const seenSlugs = new Set<string>();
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
    } else if (name && slug && !seenSlugs.has(slug)) {
      // Empty categories also have no children; only profiles are products.
      const profile = Object.hasOwn(profiles, slug)
        ? profiles[slug]
        : undefined;
      if (!profile || profile.gallery?.category === true) return;
      seenSlugs.add(slug);
      const gallery = profile.gallery;
      const images = (list: unknown) =>
        Array.isArray(list) ? list.slice(0, 6) : [];
      const urls = (values: unknown[]) =>
        values.flatMap((value) => {
          const url = websiteNewsImageUrl(text(value));
          return url ? [url] : [];
        });
      const details = images(gallery?.images);
      const scenes = [
        ...images(gallery?.sceneImages),
        ...images(gallery?.scenes),
        gallery?.lifestyle,
      ];
      const galleryUrls = urls([...scenes, ...details]);
      const cached = !hasChinese && slug ? cachedItems.get(slug) : undefined;
      products.push(name.slice(0, 240));
      items.push({
        name: name.slice(0, 240),
        category: category || "其他产品",
        slug,
        nameZh: chineseNames.get(slug)?.slice(0, 240) ?? cached?.nameZh,
        categoryZh:
          chineseNames.get(categorySlug)?.slice(0, 160) ?? cached?.categoryZh,
        detailsZh: profileDetails(chinese?.profiles[slug]) ?? cached?.detailsZh,
        imageUrl: urls([gallery?.studio, ...details, ...scenes])[0],
        galleryUrls: [...new Set(galleryUrls)].slice(0, 7),
        details: profileDetails(profile),
      });
    }
  };
  roots.forEach((node) => walk(node));
  if (!products.length) throw new Error("产品目录接口未返回可用产品");
  return {
    sourceUrl: dawnriseProductCatalogUrl,
    fetchedAt: new Date().toISOString(),
    categories: [...categories],
    products,
    items,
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
          (parsed?.sourceUrl === dawnriseProductCatalogUrl ||
            parsed?.sourceUrl === legacyCatalogUrl) &&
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
        // Limit model context only; the operator sees the complete catalog.
        categories: catalog.categories.slice(0, 40),
        products: catalog.products.slice(0, 160),
        items: catalog.items
          .slice(0, 160)
          .map(({ name, category, imageUrl }) => ({
            name,
            category,
            imageUrl,
          })),
      }
    );
  }

  async forNews(name: string, slug?: string) {
    const find = (catalog?: ProductCatalog) => {
      if (slug) return catalog?.items.find((item) => item.slug === slug);
      const matches = catalog?.items.filter((item) => item.name === name);
      if (matches && matches.length > 1)
        throw new Error("有多款同名产品，请重新选择。");
      return matches?.[0];
    };
    const product = find(this.cached()) ?? find(await this.refresh());
    if (!product) throw new Error("产品已不在目录中，请重新选择");
    const { category, imageUrl, galleryUrls, details } = product;
    return { name: product.name, category, imageUrl, galleryUrls, details };
  }
}
