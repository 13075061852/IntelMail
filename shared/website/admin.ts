import { z } from "zod";
import { chatRegionSampleLimit } from "./chat-regions.js";
import { productTranslations } from "./product-languages.js";

export const chatThread = z.object({
  id: z.string(),
  locale: z.string(),
  status: z.enum(["open", "closed"]),
  visitorName: z.string(),
  lastMessage: z.string(),
  lastMessageAt: z.string(),
  adminUnreadCount: z.number(),
  createdAt: z.string(),
  visitorSample: z
    .string()
    .transform((sample) => sample.trim().slice(0, chatRegionSampleLimit))
    .optional(),
});
export const chatThreads = z.object({
  threads: z.array(chatThread),
  unreadCount: z.number(),
});
export const chatConversation = z.object({
  thread: chatThread,
  messages: z.array(
    z.object({
      id: z.number(),
      sender: z.enum(["admin", "visitor"]),
      body: z.string(),
      originalBody: z.string(),
      translatedBody: z.string(),
      createdAt: z.string(),
    }),
  ),
});
export type ChatThreads = z.infer<typeof chatThreads>;
export type ChatConversation = z.infer<typeof chatConversation>;

const slug = z.string().min(1).max(200);
export const productRow = z.object({
  slug,
  parent_slug: slug.nullable(),
  sort_order: z.number(),
  name_en: z.string(),
  name_zh: z.string(),
  is_listed: z.number(),
});
export const productProfile = z.object({
  slug,
  code: z.string(),
  subtitle_en: z.string(),
  subtitle_zh: z.string(),
  highlights_en: z.string(),
  highlights_zh: z.string(),
  feature_title_en: z.string(),
  feature_title_zh: z.string(),
  feature_body_en: z.string(),
  feature_body_zh: z.string(),
  specs_en: z.string(),
  specs_zh: z.string(),
  gallery_json: z.string(),
  translations: productTranslations.optional(),
  translationFallbacks: productTranslations.optional(),
});
export const websiteCatalog = z.object({
  products: z.array(productRow),
  profiles: z.array(productProfile),
});
function validCatalogReferences({ products, profiles }: WebsiteCatalog) {
  // A PUT replaces the entire catalog. Never turn an inconsistent snapshot
  // into a write that silently drops a duplicate or orphaned profile.
  const parents = new Map(products.map((row) => [row.slug, row.parent_slug]));
  if (
    parents.size !== products.length ||
    new Set(profiles.map((row) => row.slug)).size !== profiles.length ||
    profiles.some((row) => !parents.has(row.slug))
  )
    return false;
  return products.every((row) => {
    const visited = new Set([row.slug]);
    let parent = row.parent_slug;
    while (parent) {
      if (visited.has(parent) || !parents.has(parent)) return false;
      visited.add(parent);
      parent = parents.get(parent) ?? null;
    }
    return true;
  });
}
export const websiteCatalogSaved = z.object({
  ok: z.literal(true),
  slugRenames: z.record(slug, slug).optional(),
});
export const catalogEntry = z
  .object({ product: productRow, profile: productProfile.optional() })
  .refine(({ product, profile }) => !profile || profile.slug === product.slug);
export type WebsiteCatalog = z.infer<typeof websiteCatalog>;
export type CatalogEntry = z.infer<typeof catalogEntry>;
export type ProductProfile = z.infer<typeof productProfile>;

const threadId = z.string().regex(/^[a-zA-Z0-9._:-]{12,120}$/);
export const websiteImageMimeTypes = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;
export const websiteImageMaxBytes = 20 * 1024 * 1024;
const websiteImageUpload = z.object({
  name: z.string().min(1).max(200),
  mime: z.enum(websiteImageMimeTypes),
  bytes: z
    .instanceof(Uint8Array)
    .refine(
      (value) =>
        value.byteLength > 0 && value.byteLength <= websiteImageMaxBytes,
    ),
});
export const websiteAdminActions = [
  z.object({
    type: z.literal("chat-threads"),
    visitorSamples: z.boolean().optional(),
  }),
  z.object({ type: z.literal("chat-messages"), threadId }),
  z.object({
    type: z.literal("chat-reply"),
    threadId,
    body: z.string().trim().min(1).max(2000),
  }),
  z.object({
    type: z.literal("chat-rename"),
    threadId,
    name: z.string().trim().max(80),
  }),
  z.object({
    type: z.literal("chat-delete"),
    threadId,
    messageId: z.number().int().positive(),
  }),
  z.object({ type: z.literal("chat-clear"), threadId }),
  z.object({ type: z.literal("product-catalog") }),
  z.object({
    type: z.literal("product-save"),
    previous: catalogEntry.nullable(),
    entry: catalogEntry,
  }),
  z.object({ type: z.literal("product-delete"), previous: catalogEntry }),
  websiteImageUpload.extend({ type: z.literal("product-image") }),
  websiteImageUpload.extend({ type: z.literal("news-image") }),
] as const;
export type WebsiteAdminAction = z.infer<(typeof websiteAdminActions)[number]>;
export type WebsiteAdminResult =
  | { connected: false }
  | { connected: true; chats: ChatThreads }
  | { connected: true; conversation: ChatConversation }
  | { connected: true; renamedThread: z.infer<typeof chatThread> }
  | {
      connected: true;
      catalog: WebsiteCatalog;
      slugRenames?: Record<string, string>;
    }
  | { connected: true; productImage: string }
  | { connected: true; newsImage: string };

export function catalogEntryFor(
  catalog: WebsiteCatalog,
  slug: string,
): CatalogEntry | null {
  const product = catalog.products.find((row) => row.slug === slug);
  if (!product) return null;
  return {
    product,
    profile: catalog.profiles.find((row) => row.slug === slug),
  };
}

/** The Worker may replace placeholder slugs, including those of parent categories. */
export function savedWebsiteCatalog(
  catalog: WebsiteCatalog,
  slugRenames?: Record<string, string>,
): WebsiteCatalog {
  if (!slugRenames) return catalog;
  const renamed = new Map(Object.entries(slugRenames));
  const resolve = (slug: string) => renamed.get(slug) ?? slug;
  const result = {
    products: catalog.products.map((row) => ({
      ...row,
      slug: resolve(row.slug),
      parent_slug: row.parent_slug && resolve(row.parent_slug),
    })),
    profiles: catalog.profiles.map((row) => ({
      ...row,
      slug: resolve(row.slug),
    })),
  };
  if (!validCatalogReferences(result))
    throw new Error("网站已保存，但返回的商品地址有冲突，请刷新目录核对。");
  return result;
}

export function updateWebsiteCatalog(
  catalog: WebsiteCatalog,
  previous: CatalogEntry | null,
  entry: CatalogEntry | null,
): WebsiteCatalog {
  if (!validCatalogReferences(catalog))
    throw new Error(
      "官网目录存在重复、缺失或循环引用，已阻止保存，请在网站后台核对。",
    );
  const slug = previous?.product.slug ?? entry?.product.slug;
  if (!slug || (entry && slug !== entry.product.slug))
    throw new Error("商品 SEO 地址创建后不可更改。");
  const savedFields = (record: CatalogEntry | null) => {
    if (!record?.profile) return record;
    const { translationFallbacks: _fallbacks, ...profile } = record.profile;
    return { ...record, profile };
  };
  const current = catalogEntryFor(catalog, slug);
  if (
    JSON.stringify(savedFields(current)) !==
    JSON.stringify(savedFields(previous))
  )
    throw new Error(
      "这条记录已在网站后台更新，或 SEO 地址已被占用。请刷新后重试。",
    );

  const hasChildren = catalog.products.some((row) => row.parent_slug === slug);
  if (!entry && hasChildren)
    throw new Error("请先移走此分类下的商品，再删除分类。");
  if (entry) {
    // The Worker removes category_content (SEO, FAQs, guides) when a profile
    // is created. A category name must never be translated via a new profile.
    const wasCategory =
      previous &&
      !previous.profile &&
      (hasChildren ||
        !previous.product.parent_slug ||
        catalog.products.some(
          (row) =>
            row.slug === previous.product.parent_slug && !row.parent_slug,
        ));
    if (wasCategory && entry.profile)
      throw new Error("分类译名由官网自动更新，不能将分类改为商品。");
    if (previous?.profile && !entry.profile)
      throw new Error("商品详情缺失，请刷新目录后重试。");
    const parents = new Map(
      catalog.products.map((row) => [row.slug, row.parent_slug]),
    );
    const visited = new Set([slug]);
    let parent = entry.product.parent_slug;
    while (parent) {
      if (visited.has(parent) || !parents.has(parent))
        throw new Error("请选择有效的上级分类。");
      visited.add(parent);
      parent = parents.get(parent) ?? null;
    }
    if (!entry.product.name_en.trim()) throw new Error("请填写英文名称。");
    if (
      !previous &&
      !entry.profile &&
      entry.product.parent_slug &&
      parents.get(entry.product.parent_slug)
    )
      throw new Error("二级分类的上级必须是一级分类。");
    const name = entry.product.name_en.trim();
    entry = {
      ...entry,
      ...(entry.profile &&
        current?.profile?.translations && {
          profile: {
            ...entry.profile,
            translations: {
              ...current.profile.translations,
              ...entry.profile.translations,
            },
          },
        }),
      product: {
        ...entry.product,
        name_en: name,
        name_zh: entry.product.name_zh.trim() || name,
      },
    };
  }

  return {
    products: previous
      ? catalog.products.flatMap((row) =>
          row.slug !== slug ? [row] : entry ? [entry.product] : [],
        )
      : [...catalog.products, ...(entry ? [entry.product] : [])],
    profiles: [
      ...catalog.profiles.filter((row) => row.slug !== slug),
      ...(entry?.profile ? [entry.profile] : []),
    ],
  };
}
