import { z } from "zod";
import { contentLanguage } from "../content-languages.js";
import { websiteSourceLocale } from "./contact-source.js";
import {
  websiteNewsSave,
  type WebsiteNewsArticle,
  type WebsiteNewsTranslation,
} from "./news.js";
import { websiteAdminActions, type WebsiteAdminResult } from "./admin.js";

export const websiteInquiryStatuses = ["待处理", "已回复", "已合作"] as const;
const inquiryId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const websiteVisitRanges = [7, 30, 365] as const;
const visitRange = z.literal(websiteVisitRanges);
export type WebsiteVisitRange = z.infer<typeof visitRange>;
export const websiteInquiriesRequest = z.discriminatedUnion("type", [
  ...websiteAdminActions,
  z.object({ type: z.literal("session") }),
  z.object({
    type: z.literal("login"),
    password: z.string().trim().min(1).max(4096),
    remember: z.boolean().optional(),
  }),
  z.object({ type: z.literal("list") }),
  z.object({ type: z.literal("subscriptions") }),
  z.object({ type: z.literal("analytics"), days: visitRange }),
  z.object({ type: z.literal("news") }),
  z.object({
    type: z.literal("read-news-translation"),
    slug: z
      .string()
      .min(1)
      .max(200)
      .refine((slug) => slug !== "." && slug !== ".."),
    language: contentLanguage,
  }),
  z.object({ type: z.literal("save-news"), article: websiteNewsSave }),
  z.object({
    type: z.literal("delete-news"),
    slug: z
      .string()
      .min(1)
      .max(200)
      .refine((slug) => slug !== "." && slug !== ".."),
  }),
  z.object({ type: z.literal("logout") }),
  z.object({ type: z.literal("mark-replied"), id: inquiryId }),
  z.object({ type: z.literal("translate"), id: inquiryId }),
]);

export const websiteInquiryList = z.object({
  inquiries: z.array(
    z.object({
      id: inquiryId,
      name: z.string(),
      email: z.string(),
      phone: z.string().nullish(),
      company: z.string().nullish(),
      category_slug: z.string().nullish(),
      country: z.string().nullish(),
      city: z.string().nullish(),
      source_page: z.string().nullish(),
      source_button: z.string().nullish(),
      wholesale_email_status: z.string().nullish(),
      message: z.string(),
      message_zh: z.string().nullish(),
      message_zh_source: z.string().nullish(),
      locale: websiteSourceLocale,
      status: z.enum(websiteInquiryStatuses).nullish(),
      created_at: z.string(),
    }),
  ),
  summary: z.object({
    total: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative().optional(),
  }),
});

export const websiteSubscriptions = z.object({
  subscriptions: z.array(
    z.object({
      id: inquiryId,
      email: z.string(),
      locale: websiteSourceLocale,
      source: z.string().nullish(),
      status: z.enum(websiteInquiryStatuses).nullish(),
      created_at: z.string(),
    }),
  ),
});

const visitMetric = z.object({
  pageViews: z.number().int().nonnegative(),
  visitors: z.number().int().nonnegative(),
});
export const websiteAnalytics = z.object({
  summary: z.object({
    total: visitMetric,
    week: visitMetric,
    month: visitMetric,
    year: visitMetric,
  }),
  daily: z.array(visitMetric.extend({ date: z.string() })),
  rangeDays: visitRange,
  timezone: z.literal("Asia/Shanghai"),
});

export type WebsiteInquiry = z.infer<
  typeof websiteInquiryList
>["inquiries"][number];
export type WebsiteInquiryList = z.infer<typeof websiteInquiryList>;
export const websiteInquiryStatus = (row: WebsiteInquiry) =>
  row.status ?? "待处理";
export const websitePendingCount = (list: WebsiteInquiryList) =>
  list.summary.pending ??
  list.inquiries.filter((row) => websiteInquiryStatus(row) === "待处理").length;
export type WebsiteSubscriptions = z.infer<
  typeof websiteSubscriptions
>["subscriptions"];
export type WebsiteAnalytics = z.infer<typeof websiteAnalytics>;
export type WebsiteInquiriesRequest = z.infer<typeof websiteInquiriesRequest>;
export type WebsiteInquiriesResult =
  | WebsiteAdminResult
  | { connected: false }
  | { connected: true; editorScope: string }
  | { connected: true; list: WebsiteInquiryList }
  | { connected: true; subscriptions: WebsiteSubscriptions }
  | { connected: true; analytics: WebsiteAnalytics }
  | { connected: true; articles: WebsiteNewsArticle[] }
  | { connected: true; publishedNewsText: WebsiteNewsTranslation | null }
  | { connected: true; article: WebsiteNewsArticle }
  | { connected: true; deletedSlug: string };
