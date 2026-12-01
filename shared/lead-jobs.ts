import { z } from "zod";

export const leadRequestSchema = z
  .object({
    need: z.string().trim().min(1, "请填写开发需求").max(1000),
    country: z.string().trim().max(120).optional(),
    industry: z.string().trim().max(120).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();

export type LeadCandidate = {
  name: string;
  website: string;
  country: string;
  industry: string;
  email: string;
  reason: string;
  sources: {
    url: string;
    title: string;
    excerpt: string;
    fetchedAt: string;
  }[];
};

export type LeadRequest = {
  need: string;
  country?: string;
  industry?: string;
  limit?: number;
};

export type LeadSiteStatus = "pending" | "reading" | "done" | "skipped";

export type LeadSite = {
  host: string;
  url: string;
  status: LeadSiteStatus;
  /** Set when the site produced a candidate or was rejected. */
  note?: string;
  startedAt?: number;
  endedAt?: number;
};

export type LeadLogEntry = { at: number; text: string };

export type LeadStage = "search" | "filter" | "crawl" | "finish";

/** A customer-discovery run that survives closing its dialog. */
export type LeadJob = {
  jobId: string;
  running: boolean;
  stage: LeadStage;
  phase: "search" | "crawl" | "done" | "error" | "cancelled";
  message: string;
  current: number;
  total: number;
  startedAt: string;
  finishedAt?: string;
  updatedAt: number;
  revision: number;
  request: LeadRequest;
  query: string;
  found: number;
  sites: LeadSite[];
  log: LeadLogEntry[];
  results: LeadCandidate[];
  error?: string;
};

export const leadStageLabels: Record<LeadStage, string> = {
  search: "搜索客户",
  filter: "筛选网站",
  crawl: "读取官网",
  finish: "整理结果",
};

export const leadSiteStatusLabels: Record<LeadSiteStatus, string> = {
  pending: "等待读取",
  reading: "正在读取",
  done: "已读取",
  skipped: "已跳过",
};
