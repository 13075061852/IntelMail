import {
  websiteNewsTargetLanguages,
  websiteNewsText,
  type WebsiteNewsTargetLanguage,
  type WebsiteNewsDraft,
} from "./news.js";
import { contentLanguageOptions } from "../content-languages.js";

export type NewsTranslationJob = {
  draft: WebsiteNewsDraft;
  pending: boolean;
  message: string;
  error?: boolean;
  completed?: WebsiteNewsTargetLanguage[];
  failed?: WebsiteNewsTargetLanguage[];
};

export function retryLanguages(
  draft: WebsiteNewsDraft,
  job?: NewsTranslationJob,
) {
  if (
    !job?.failed?.length ||
    job.pending ||
    JSON.stringify(websiteNewsText(job.draft, "en")) !==
      JSON.stringify(websiteNewsText(draft, "en"))
  )
    return;
  return job.failed;
}
export function missingLanguages(done: ReadonlySet<WebsiteNewsTargetLanguage>) {
  return websiteNewsTargetLanguages.filter((language) => !done.has(language));
}
export function incompleteJob(
  draft: WebsiteNewsDraft,
  completed: ReadonlySet<WebsiteNewsTargetLanguage>,
  reason?: string,
): NewsTranslationJob {
  const failed = missingLanguages(completed);
  const languages = failed
    .map(
      (code) =>
        contentLanguageOptions.find((item) => item.value === code)?.label ??
        code,
    )
    .join("、");
  const summary = failed.length
    ? `已保留 ${completed.size} 种译文，待重试 ${languages}。`
    : "译文已保留，请重新保存。";
  return {
    draft,
    pending: false,
    error: true,
    completed: [...completed],
    failed,
    message: summary + (reason ?? ""),
  };
}
export function interruptNewsJobs(jobs: Record<string, NewsTranslationJob>) {
  return Object.fromEntries(
    Object.entries(jobs).map(([key, job]) => [
      key,
      job.pending
        ? incompleteJob(job.draft, new Set(job.completed), "网站会话已过期。")
        : job,
    ]),
  );
}
