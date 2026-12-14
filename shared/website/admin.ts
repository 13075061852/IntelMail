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
  | { connected: true; catalog: WebsiteCatalog }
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

export function updateWebsiteCatalog(
  catalog: WebsiteCatalog,
  previous: CatalogEntry | null,
  entry: CatalogEntry | null,
): WebsiteCatalog {
  const slug = previous?.product.slug ?? entry?.product.slug;
  if (!slug || (entry && slug !== entry.product.slug))
    throw new Error("商品 SEO 地址创建后不可更改。");
  const savedFields = (record: CatalogEntry | null) => {
    if (!record?.profile) return record;
    const { translationFallbacks: _fallbacks, ...profile } = record.profile;
    return { ...record, profile };
  };
  if (
    JSON.stringify(savedFields(catalogEntryFor(catalog, slug))) !==
    JSON.stringify(savedFields(previous))
  )
    throw new Error(
      "这条记录已在网站后台更新，或 SEO 地址已被占用。请刷新后重试。",
    );

  const hasChildren = catalog.products.some((row) => row.parent_slug === slug);
  if (!entry && hasChildren)
    throw new Error("请先移走此分类下的商品，再删除分类。");
  if (entry) {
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
    if (!entry.product.name_en.trim() && !entry.product.name_zh.trim())
      throw new Error("请填写英文名称。");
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
