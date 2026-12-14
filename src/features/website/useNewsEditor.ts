import { useCallback, useRef, useState } from "react";
import { api } from "../../bridge";
import type { ModelSelection } from "../../../shared/auth";
import type { WebsiteInquiriesRequest } from "../../../shared/website/inquiries";
import {
  websiteNewsDraftKey,
  websiteNewsText,
  websiteNewsTargetLanguages,
  websiteNewsSave,
  withWebsiteNewsText,
  websiteNewsTranslationChanges,
  websiteNewsPublicationDay,
  type WebsiteNewsArticle,
  type WebsiteNewsDraft,
  type WebsiteNewsTargetLanguage,
  type WebsiteNewsTranslation,
} from "../../../shared/website/news";
import {
  incompleteJob,
  interruptNewsJobs,
  missingLanguages,
  retryLanguages,
  type NewsTranslationJob,
} from "../../../shared/website/news-jobs";
import { websiteAdminError } from "./WebsiteAdminError";

type Editor = { draft?: WebsiteNewsDraft; baseline?: WebsiteNewsDraft };

export function useNewsEditor(
  modelSelection: ModelSelection,
  expired: () => void,
) {
  const [articles, setArticles] = useState<WebsiteNewsArticle[]>([]);
  const [editor, setEditor] = useState<Editor>({});
  const [jobs, setJobs] = useState<Record<string, NewsTranslationJob>>({});
  const flights = useRef(new Map<string, symbol>());
  const revision = useRef(0);
  const clear = useCallback((discard: boolean) => {
    revision.current++;
    flights.current.clear();
    setArticles([]);
    if (discard) {
      setJobs({});
      setEditor({});
    } else setJobs(interruptNewsJobs);
  }, []);

  function saveAction(
    article: WebsiteNewsDraft,
    baseline?: WebsiteNewsDraft,
  ): WebsiteInquiriesRequest {
    const translations = websiteNewsTranslationChanges(article, baseline);
    const existing = articles.find((row) => row.id === article.id);
    const publishedAt =
      existing?.status === "published"
        ? existing.publishedAt.slice(0, 10)
        : article.status === "published"
          ? websiteNewsPublicationDay()
          : article.publishedAt;
    return {
      type: "save-news",
      article: {
        ...article,
        publishedAt,
        translations: Object.keys(translations).length
          ? translations
          : undefined,
      },
    };
  }
  const remove = useCallback((slug: string) => {
    revision.current++;
    setArticles((previous) =>
      previous.filter((article) => article.slug !== slug),
    );
    setJobs((previous) =>
      Object.fromEntries(
        Object.entries(previous).filter(([, job]) => job.draft.slug !== slug),
      ),
    );
    setEditor({});
  }, []);

  const saved = useCallback(
    (
      article: WebsiteNewsArticle,
      original: WebsiteNewsDraft,
      automatic = false,
    ) => {
      const key = websiteNewsDraftKey(original);
      const draft = {
        ...article,
        publishedAt: article.publishedAt.slice(0, 10),
      };
      revision.current++;
      setArticles((previous) => [
        article,
        ...previous.filter((row) => row.id !== article.id),
      ]);
      setEditor((current) =>
        current.draft && websiteNewsDraftKey(current.draft) === key
          ? { draft, baseline: draft }
          : current,
      );
      setJobs((previous) => {
        const { [key]: job, ...others } = previous;
        const newKey = websiteNewsDraftKey(article);
        if (!automatic) {
          return retryLanguages(draft, job)
            ? { ...others, [newKey]: { ...job, draft } }
            : others;
        }
        return {
          ...others,
          [newKey]: {
            draft,
            pending: false,
            message: `已自动保存 ${websiteNewsTargetLanguages.length} 种译文到云端`,
          },
        };
      });
    },
    [],
  );

  async function translate(
    article: WebsiteNewsDraft,
    baseline?: WebsiteNewsDraft,
  ) {
    const key = websiteNewsDraftKey(article);
    if (flights.current.has(key)) return;
    const job = Symbol();
    flights.current.set(key, job);
    const active = () => flights.current.get(key) === job;
    const retry = retryLanguages(article, jobs[key]);
    const languages = retry ?? websiteNewsTargetLanguages;
    const completed = new Set<WebsiteNewsTargetLanguage>(
      retry ? jobs[key].completed : [],
    );
    let updated = article;
    const notify = (entry: NewsTranslationJob) => {
      setJobs((previous) => ({ ...previous, [key]: entry }));
      setEditor((current) =>
        current.draft && websiteNewsDraftKey(current.draft) === key
          ? { ...current, draft: entry.draft }
          : current,
      );
    };
    const progress = (message?: string) =>
      notify({
        draft: updated,
        pending: true,
        completed: [...completed],
        message:
          message ??
          `生成中 ${completed.size}/${websiteNewsTargetLanguages.length}`,
      });
    function accept(
      language: WebsiteNewsTargetLanguage,
      text: WebsiteNewsTranslation,
    ) {
      if (!active() || !languages.includes(language) || completed.has(language))
        return;
      completed.add(language);
      updated = withWebsiteNewsText(updated, language, text);
      progress();
    }
    progress();
    try {
      const requestId = crypto.randomUUID();
      const stop = api.onWebsiteNewsProgress((event) => {
        if (
          event.stage === "translation-ready" &&
          event.requestId === requestId
        )
          accept(event.language, event.text);
      });
      const batch = await api
        .translateWebsiteNewsBatch({
          requestId,
          modelSelection,
          source: websiteNewsText(article, "en"),
          languages,
        })
        .finally(stop);
      if (!active()) return;
      for (const language of languages) {
        const text = batch.translations[language];
        if (text) accept(language, text);
      }
      const missing = missingLanguages(completed);
      if (missing.length) {
        notify(incompleteJob(updated, completed, batch.errors[missing[0]]));
        return;
      }
      const result = websiteNewsSave.parse(updated);
      progress("正在保存译文…");
      const response = await api.websiteInquiries(saveAction(result, baseline));
      if (!active()) return;
      if (!response.connected) {
        expired();
        return;
      }
      if (!("article" in response)) throw new Error("网站未确认保存，请重试。");
      for (const language of websiteNewsTargetLanguages) {
        const confirmed = websiteNewsText(response.article, language),
          expected = websiteNewsText(updated, language);
        if (
          confirmed.title !== expected.title ||
          confirmed.excerpt !== expected.excerpt ||
          confirmed.markdown !== expected.markdown
        )
          throw new Error("网站未确认全部译文，请刷新核对。");
      }
      saved(response.article, article, true);
    } catch (error) {
      if (active())
        notify(incompleteJob(updated, completed, websiteAdminError(error)));
    } finally {
      if (active()) flights.current.delete(key);
    }
  }
  return {
    editor,
    setEditor,
    jobs,
    articles,
    setArticles,
    revision,
    clear,
    remove,
    saved,
    saveAction,
    translate,
  };
}
