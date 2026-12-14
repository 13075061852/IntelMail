export type GenerationStage =
  | "preparing"
  | "reading"
  | "fetching"
  | "drafting"
  | "saving"
  | "completed"
  | "failed"
  | "skipped";
export const MAX_GENERATION_CONCURRENCY = 5;
export const DEFAULT_GENERATION_CONCURRENCY = 3;
export function generationConcurrency(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(1, Math.min(MAX_GENERATION_CONCURRENCY, Math.floor(value)))
    : DEFAULT_GENERATION_CONCURRENCY;
}
export type GenerationCustomerProgress = {
  customerId: string;
  customerName: string;
  index: number;
  stage: GenerationStage;
  message: string;
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
};
/** Customers that are planned for this batch but have not started yet. */
export type GenerationPendingCustomer = {
  customerId: string;
  customerName: string;
  index: number;
};
export type GenerationProgress = {
  retryIds?: string[];
  concurrency: number;
  active: GenerationCustomerProgress[];
  pending: GenerationPendingCustomer[];
  recent: GenerationCustomerProgress[];
  jobId: string;
  revision: number;
  running: boolean;
  total: number;
  processed: number;
  succeeded: number;
  failed: number;
  currentIndex: number;
  customerId?: string;
  customerName?: string;
  stage: GenerationStage;
  message: string;
  startedAt: number;
  updatedAt: number;
  events: {
    at: number;
    customerId?: string;
    customerName?: string;
    stage: GenerationStage;
    message: string;
  }[];
};
export const generationStageLabels: Record<GenerationStage, string> = {
  preparing: "准备任务",
  reading: "整理客户资料",
  fetching: "读取公开网页",
  drafting: "AI 分析与撰写",
  saving: "校验并保存草稿",
  completed: "处理完成",
  failed: "处理失败",
  skipped: "跳过客户",
};
