import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bold,
  Code,
  Eye,
  ImagePlus,
  Italic,
  Link,
  List,
  Loader2,
  Minus,
  Newspaper,
  Pencil,
  Plus,
  Quote,
  Save,
  Search,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { ModelSelection } from "../../../shared/auth";
import { contentLanguageOptions } from "../../../shared/content-languages";
import {
  websiteNewsDraftKey,
  websiteNewsImageUrl,
  websiteNewsLanguage,
  websiteNewsPublicationDay,
  websiteNewsSave,
  websiteNewsTargetLanguages,
  websiteNewsText,
  withWebsiteNewsText,
  type WebsiteNewsArticle,
  type WebsiteNewsDraft,
  type WebsiteNewsLanguage,
  type WebsiteNewsTranslation,
} from "../../../shared/website/news";
import { api } from "../../bridge";
import {
  retryLanguages,
  type NewsTranslationJob,
} from "../../../shared/website/news-jobs";
import { Dialog } from "../../components/Dialog";
import { Select } from "../../components/Select";
import { WebsiteNewsWriter } from "./WebsiteNewsWriter";
import { WebsiteNewsPreviewPane } from "./WebsiteNewsPreview";
import { websiteAdminError } from "./WebsiteAdminError";
import {
  websiteImageMaxBytes,
  websiteImageMimeTypes,
} from "../../../shared/website/admin";
import {
  newsBodyImages,
  newsImageMarkdown,
  replaceNewsBodyImage,
} from "../../../shared/website/news-editor";
import { WebsiteNewsImagePicker } from "./WebsiteNewsImagePicker";
import "./website-news.css";

const editorLanguages = contentLanguageOptions.flatMap((option) =>
  option.value === "zh"
    ? []
    : [
        option.value === "en"
          ? { ...option, label: "English（主稿）" }
          : option,
      ],
);
const markdownTools = [
  {
    label: "一级标题",
    before: "# ",
    after: "",
    placeholder: "标题",
    block: true,
    icon: "H1",
  },
  {
    label: "二级标题",
    before: "## ",
    after: "",
    placeholder: "标题",
    block: true,
    icon: "H2",
  },
  {
    label: "加粗",
    before: "**",
    after: "**",
    placeholder: "文字",
    icon: <Bold size={15} />,
  },
  {
    label: "斜体",
    before: "*",
    after: "*",
    placeholder: "文字",
    icon: <Italic size={15} />,
  },
  {
    label: "引用",
    before: "> ",
    after: "",
    placeholder: "引用内容",
    block: true,
    icon: <Quote size={15} />,
  },
  {
    label: "列表",
    before: "- ",
    after: "",
    placeholder: "列表项",
    block: true,
    icon: <List size={15} />,
  },
  {
    label: "插入链接",
    before: "[",
    after: "](https://)",
    placeholder: "链接文字",
    icon: <Link size={15} />,
  },
  {
    label: "分隔线",
    before: "\n\n---\n\n",
    after: "",
    placeholder: "",
    divider: true,
    icon: <Minus size={15} />,
  },
  {
    label: "行内代码",
    before: "`",
    after: "`",
    placeholder: "code",
    icon: <Code size={15} />,
  },
];
type NewsImageTarget = "cover" | "insert" | number;

function newDraft(): WebsiteNewsDraft {
  return {
    status: "draft",
    slug: "",
    publishedAt: websiteNewsPublicationDay(),
    coverUrl: "",
    titleZh: "",
    excerptZh: "",
    markdownZh: "",
    titleEn: "",
    excerptEn: "",
    markdownEn: "",
  };
}

export function WebsiteNewsPanel({
  articles,
  draft,
  baseline,
  busy,
  defaultModel,
  translationJobs,
  select,
  change,
  translate,
  save,
  remove,
}: {
  articles: WebsiteNewsArticle[];
  draft?: WebsiteNewsDraft;
  baseline?: WebsiteNewsDraft;
  busy: boolean;
  defaultModel: ModelSelection;
  translationJobs: Record<string, NewsTranslationJob>;
  select: (article: WebsiteNewsDraft, baseline?: WebsiteNewsDraft) => void;
  change: (article: WebsiteNewsDraft) => void;
  translate: (
    article: WebsiteNewsDraft,
    baseline?: WebsiteNewsDraft,
  ) => Promise<void>;
  save: (article: WebsiteNewsDraft) => Promise<boolean>;
  remove: (slug: string) => Promise<boolean>;
}) {
  const [search, setSearch] = useState("");
  const [preview, setPreview] = useState(false);
  const [deletion, setDeletion] = useState<WebsiteNewsArticle>();
  const [aiOpen, setAiOpen] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [language, setLanguage] = useState<WebsiteNewsLanguage>("en");
  const [cloudText, setCloudText] = useState<{
    article: WebsiteNewsArticle;
    language: WebsiteNewsLanguage;
    text?: WebsiteNewsTranslation | null;
    error?: string;
  }>();
  const [cloudRetry, setCloudRetry] = useState(0);
  const [uploadingImage, setUploadingImage] = useState(false);
  const imageJob = useRef<AbortController | undefined>(undefined);
  const markdownInput = useRef<HTMLTextAreaElement>(null);
  useEffect(
    () => () => {
      imageJob.current?.abort();
    },
    [],
  );
  const draftKey = draft && websiteNewsDraftKey(draft);
  const translationJob = draftKey ? translationJobs[draftKey] : undefined;
  const retry = draft && retryLanguages(draft, translationJob);
  const completedLanguages = contentLanguageOptions
    .filter(
      ({ value }) =>
        value !== "zh" &&
        value !== "en" &&
        translationJob?.completed?.includes(value),
    )
    .map(({ label }) => label);
  const navigatingLocked = busy || uploadingImage;
  const locked = navigatingLocked || !!translationJob?.pending;
  const source = draft && websiteNewsText(draft, "en");
  const query = search.trim().toLowerCase();
  const rows = [
    ...articles,
    ...Object.values(translationJobs).flatMap((job) =>
      job.draft.id ? [] : [job.draft],
    ),
  ]
    .filter((article) =>
      [article.titleZh, article.titleEn, article.slug].some((value) =>
        value.toLowerCase().includes(query),
      ),
    )
    .toSorted(
      (a, b) =>
        b.publishedAt.localeCompare(a.publishedAt) || (b.id ?? 0) - (a.id ?? 0),
    );
  const changed = draft !== baseline;
  const savedArticle = articles.find((article) => article.id === draft?.id);
  const published =
    savedArticle?.status === "published" ? savedArticle : undefined;
  const localText = draft && websiteNewsText(draft, language);
  const originalText = baseline && websiteNewsText(baseline, language);
  const hasLocalEdit =
    localText &&
    originalText &&
    (localText.title !== originalText.title ||
      localText.excerpt !== originalText.excerpt ||
      localText.markdown !== originalText.markdown);
  const cloud =
    cloudText?.article === published && cloudText?.language === language
      ? cloudText
      : undefined;
  // The public endpoint may lag behind the admin draft or return English
  // instead of the requested language. Only look up missing translations.
  const needsCloud =
    !!published &&
    language !== "en" &&
    !draft?.translations?.[language] &&
    !hasLocalEdit;
  const readingCloud = needsCloud && !cloud;
  const cloudError = needsCloud ? cloud?.error : undefined;
  const missingTranslation = needsCloud && cloud?.text === null;
  const localized =
    needsCloud && !missingTranslation ? (cloud?.text ?? undefined) : localText;
  const localizationStatus = readingCloud
    ? "正在读取官网内容…"
    : missingTranslation
      ? "官网暂无该语言译文，可在这里填写。"
      : cloudError;
  const bodyImages = useMemo(
    () => (localized?.markdown ? newsBodyImages(localized.markdown) : []),
    [localized?.markdown],
  );

  useEffect(() => {
    if (!published || !needsCloud) return;
    let ignore = false;
    void api
      .websiteInquiries({
        type: "read-news-translation",
        slug: published.slug,
        language,
      })
      .then((result) => {
        if (ignore) return;
        if (!result.connected) throw new Error("网站会话已过期，请重新登录。");
        if (!("publishedNewsText" in result))
          throw new Error("未收到官网新闻内容。");
        setCloudText({
          article: published,
          language,
          text: result.publishedNewsText,
        });
      })
      .catch((cause) => {
        if (!ignore)
          setCloudText({
            article: published,
            language,
            error: websiteAdminError(cause),
          });
      });
    return () => {
      ignore = true;
    };
  }, [published, language, cloudRetry, needsCloud]);

  const publicationDate =
    draft?.status === "published"
      ? (savedArticle?.publishedAt ?? draft.publishedAt).slice(0, 10)
      : undefined;

  async function deleteArticle(article: WebsiteNewsArticle) {
    setDeletion(undefined);
    setError("");
    setNotice("");
    if (await remove(article.slug)) {
      setPreview(false);
      setNotice("文章已删除");
    }
  }

  function open(article: WebsiteNewsDraft, previous?: WebsiteNewsDraft) {
    if (
      navigatingLocked ||
      (changed &&
        !translationJob?.pending &&
        !window.confirm("放弃当前文章的未保存修改？"))
    )
      return;
    setLanguage("en");
    setPreview(false);
    setError("");
    setNotice("");
    select(article, previous);
  }

  async function submit(status: WebsiteNewsDraft["status"]) {
    if (!draft || locked) return;
    setError("");
    setNotice("");
    const article = websiteNewsSave.safeParse({ ...draft, status });
    if (!article.success) {
      setError(article.error.issues[0].message);
      return;
    }
    if (await save(article.data))
      setNotice(status === "draft" ? "草稿已保存" : "文章已发布到网站");
  }

  function editSlug(slug: string) {
    if (!draft) return;
    change({ ...draft, slug });
    setError("");
    setNotice("");
  }

  function editText(field: keyof WebsiteNewsTranslation, value: string) {
    if (!draft || !localized) return;
    change(
      withWebsiteNewsText(draft, language, { ...localized, [field]: value }),
    );
    setError("");
    setNotice("");
  }

  function updateMarkdown(markdown: string, selection?: [number, number]) {
    editText("markdown", markdown);
    if (selection)
      requestAnimationFrame(() => {
        markdownInput.current?.focus();
        markdownInput.current?.setSelectionRange(...selection);
      });
  }

  function formatMarkdown(tool: (typeof markdownTools)[number]) {
    if (!localized || locked || !markdownInput.current) return;
    const { selectionStart: start, selectionEnd: end } = markdownInput.current;
    const markdown = localized.markdown;
    if (tool.divider) {
      const cursor = end + tool.before.length;
      updateMarkdown(
        markdown.slice(0, end) + tool.before + markdown.slice(end),
        [cursor, cursor],
      );
      return;
    }
    const selected = markdown.slice(start, end) || tool.placeholder;
    const prefix =
      tool.block && start > 0 && markdown[start - 1] !== "\n"
        ? "\n" + tool.before
        : tool.before;
    const next =
      markdown.slice(0, start) +
      prefix +
      selected +
      tool.after +
      markdown.slice(end);
    updateMarkdown(next, [
      start + prefix.length,
      start + prefix.length + selected.length,
    ]);
  }

  async function uploadImage(file: File, target: NewsImageTarget) {
    if (
      !draft ||
      locked ||
      imageJob.current ||
      (target !== "cover" && !localized)
    )
      return;
    const mime = websiteImageMimeTypes.find((type) => type === file.type);
    if (!mime || file.size < 1 || file.size > websiteImageMaxBytes) {
      setError("请选择不超过 20 MB 的 JPG、PNG 或 WebP 图片。");
      return;
    }
    const job = new AbortController();
    imageJob.current = job;
    setUploadingImage(true);
    setError("");
    setNotice("");
    const markdown = localized?.markdown ?? "";
    const cursor = markdownInput.current?.selectionEnd ?? markdown.length;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (job.signal.aborted) return;
      const result = await api.websiteInquiries({
        type: "news-image",
        name: file.name.slice(-200),
        mime,
        bytes,
      });
      if (job.signal.aborted) return;
      if (!result.connected) throw new Error("网站会话已过期，请重新登录。");
      if (!("newsImage" in result)) throw new Error("网站未返回图片地址。");
      const url = result.newsImage;
      if (target === "cover") {
        change({ ...draft, coverUrl: url });
      } else if (target === "insert") {
        const image = newsImageMarkdown(url, file.name.replace(/\.[^.]+$/, ""));
        const before = markdown.slice(0, cursor);
        const after = markdown.slice(cursor);
        const block =
          (before
            ? before.endsWith("\n\n")
              ? ""
              : before.endsWith("\n")
                ? "\n"
                : "\n\n"
            : "") +
          image +
          (after.startsWith("\n\n")
            ? ""
            : after.startsWith("\n")
              ? "\n"
              : "\n\n");
        const end = cursor + block.length;
        updateMarkdown(before + block + after, [end, end]);
      } else {
        const next = replaceNewsBodyImage(markdown, target, url);
        if (next === undefined) throw new Error("找不到要替换的正文图片。");
        updateMarkdown(next);
      }
      setNotice(
        target === "cover"
          ? "封面已更新"
          : target === "insert"
            ? "已插入正文图片"
            : "正文图片已替换",
      );
    } catch (cause) {
      if (!job.signal.aborted) setError(websiteAdminError(cause));
    } finally {
      if (imageJob.current === job) {
        imageJob.current = undefined;
        if (!job.signal.aborted) setUploadingImage(false);
      }
    }
  }

  function generateTranslations() {
    if (!draft || !source?.title.trim() || !source.markdown.trim() || locked)
      return;
    setError("");
    setNotice("");
    const valid = websiteNewsSave.safeParse(draft);
    if (!valid.success) {
      setError(valid.error.issues[0].message);
      return;
    }
    void translate(draft, baseline);
  }

  function applyNews(article: WebsiteNewsDraft) {
    const target = draft ?? newDraft();
    const merged = websiteNewsTargetLanguages.reduce(
      (updated, language) => {
        const text = websiteNewsText(article, language);
        return text.title.trim()
          ? withWebsiteNewsText(updated, language, text)
          : updated;
      },
      withWebsiteNewsText(
        {
          ...target,
          slug: target.slug || article.slug,
          coverUrl: article.coverUrl,
        },
        "en",
        websiteNewsText(article, "en"),
      ),
    );
    change(merged);
    setPreview(false);
    setLanguage("en");
    setError("");
    setNotice("已填入英文定稿和生成的译文");
    setAiOpen(false);
  }

  return (
    <div
      className="website-news-layout"
      aria-busy={navigatingLocked}
      data-preview={preview}
    >
      <aside className="website-news-library" aria-label="文章库">
        <div className="website-news-library-tools">
          <label className="website-inquiries-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              aria-label="搜索文章"
              placeholder="搜索标题或 SEO 地址"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
        </div>
        <ul className="website-news-list">
          {rows.map((article) => {
            const cover = websiteNewsImageUrl(article.coverUrl);
            const title = article.titleEn || article.slug;
            const date = article.publishedAt.slice(0, 10);
            const key = websiteNewsDraftKey(article);
            const job = translationJobs[key];
            const selected = draftKey === key;
            return (
              <li key={key}>
                <button
                  type="button"
                  disabled={navigatingLocked}
                  aria-pressed={selected}
                  onClick={() => {
                    if (selected) return;
                    const saved = { ...article, publishedAt: date };
                    open(
                      job?.pending || job?.error ? job.draft : saved,
                      article.id ? saved : undefined,
                    );
                  }}
                >
                  <span className="website-news-list-cover" aria-hidden="true">
                    <Newspaper size={18} />
                    {cover && (
                      <img
                        src={cover}
                        alt=""
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        onError={(event) => {
                          event.currentTarget.hidden = true;
                        }}
                        key={cover}
                      />
                    )}
                  </span>
                  <span className="website-news-list-copy">
                    <strong title={title}>{title}</strong>
                    <span className="website-news-list-meta">
                      {article.status === "published" && date && (
                        <time dateTime={date}>{date}</time>
                      )}
                      <span
                        className="website-news-status"
                        data-status={article.status}
                      >
                        {article.status === "published" ? "已发布" : "草稿"}
                      </span>
                      {(job?.pending || job?.error) && (
                        <span
                          className="website-news-status"
                          title={job.message}
                        >
                          {job.pending
                            ? `${job.completed?.length ?? 0}/${websiteNewsTargetLanguages.length}`
                            : "待处理"}
                        </span>
                      )}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
          {!rows.length && (
            <li className="website-news-list-empty">
              {busy
                ? "正在读取文章…"
                : articles.length
                  ? "没有匹配的文章"
                  : "暂无文章"}
            </li>
          )}
        </ul>
        <footer className="website-news-library-count">
          {rows.length} 篇文章
        </footer>
      </aside>
      <section className="website-news-editor" aria-label="文章编辑器">
        <header className="website-news-editor-bar">
          <h2>编辑文章</h2>
          <div className="website-news-actions">
            <button
              type="button"
              className="button"
              disabled={locked}
              onClick={() => setAiOpen(true)}
            >
              <Sparkles size={15} aria-hidden="true" /> AI 写新闻
            </button>
            {draft && (
              <button
                type="button"
                className="button website-news-preview-toggle"
                aria-pressed={preview}
                onClick={() => setPreview(!preview)}
              >
                {preview ? (
                  <Pencil size={15} aria-hidden="true" />
                ) : (
                  <Eye size={15} aria-hidden="true" />
                )}
                {preview ? "继续编辑" : "预览"}
              </button>
            )}
          </div>
        </header>
        {draft ? (
          <div className="website-news-editor-scroll">
            <div className="website-news-fields">
              <label>
                SEO 地址
                <input
                  value={draft.slug}
                  maxLength={200}
                  disabled={locked}
                  placeholder="例如 outdoor-product-news"
                  onChange={(event) => editSlug(event.target.value)}
                />
              </label>
              <div className="website-news-language-bar">
                <Select
                  ariaLabel="编辑语言"
                  options={editorLanguages}
                  value={language}
                  disabled={uploadingImage}
                  onChange={(value) =>
                    setLanguage(websiteNewsLanguage.parse(value))
                  }
                />
                <button
                  type="button"
                  className="button primary website-news-translate-button"
                  disabled={
                    locked || !source?.title.trim() || !source.markdown.trim()
                  }
                  aria-busy={translationJob?.pending}
                  onClick={generateTranslations}
                >
                  <span aria-hidden={translationJob?.pending}>
                    <Sparkles size={15} aria-hidden="true" />{" "}
                    {retry
                      ? `仅重试 ${retry.length} 种未完成语言`
                      : "一键生成其他语言"}
                  </span>
                  {translationJob?.pending && (
                    <span>
                      <Loader2 size={15} className="spin" aria-hidden="true" />{" "}
                      {translationJob.message}
                    </span>
                  )}
                </button>
              </div>
              {translationJob?.pending && (
                <div
                  className="website-news-translation-progress"
                  role="status"
                >
                  {completedLanguages.length > 0 && (
                    <>已生成 · {completedLanguages.join("、")}</>
                  )}
                </div>
              )}
              {localizationStatus && (
                <div className="website-news-language-status">
                  <span role={cloudError ? "alert" : "status"}>
                    {localizationStatus}
                  </span>
                  {cloudError && (
                    <button
                      type="button"
                      className="button"
                      onClick={() => {
                        setCloudText(undefined);
                        setCloudRetry((count) => count + 1);
                      }}
                    >
                      重新读取
                    </button>
                  )}
                </div>
              )}
              {localized && (
                <div className="website-news-language-fields">
                  <label>
                    标题
                    <input
                      value={localized.title}
                      disabled={locked}
                      onChange={(event) =>
                        editText("title", event.target.value)
                      }
                    />
                  </label>
                  <label>
                    摘要
                    <textarea
                      rows={2}
                      value={localized.excerpt}
                      disabled={locked}
                      onChange={(event) =>
                        editText("excerpt", event.target.value)
                      }
                    />
                  </label>
                  <div className="website-news-body-editor">
                    <div className="website-news-body-label">
                      <span id="website-news-body-title">正文（Markdown）</span>
                      <span className="website-news-word-count">
                        {localized.markdown.length.toLocaleString("zh-CN")} 字符
                      </span>
                    </div>
                    <div
                      className="website-news-markdown-toolbar"
                      role="group"
                      aria-label="正文格式"
                    >
                      {markdownTools.slice(0, 7).map((tool) => (
                        <button
                          key={tool.label}
                          type="button"
                          title={tool.label}
                          aria-label={tool.label}
                          disabled={locked}
                          onClick={() => formatMarkdown(tool)}
                        >
                          {tool.icon}
                        </button>
                      ))}
                      <WebsiteNewsImagePicker
                        className="website-news-toolbar-image"
                        label="插入正文图片"
                        disabled={locked}
                        onFile={(file) => void uploadImage(file, "insert")}
                      >
                        <ImagePlus size={15} />
                      </WebsiteNewsImagePicker>
                      {markdownTools.slice(7).map((tool) => (
                        <button
                          key={tool.label}
                          type="button"
                          title={tool.label}
                          aria-label={tool.label}
                          disabled={locked}
                          onClick={() => formatMarkdown(tool)}
                        >
                          {tool.icon}
                        </button>
                      ))}
                    </div>
                    {bodyImages.length > 0 && (
                      <div
                        className="website-news-body-images"
                        aria-label="正文图片"
                      >
                        {bodyImages.map((image, index) => {
                          const url = websiteNewsImageUrl(image.href);
                          if (!url) return null;
                          const label = `正文图片 ${index + 1}`;
                          return (
                            <WebsiteNewsImagePicker
                              key={index}
                              className="website-news-body-image"
                              label={`替换${label}`}
                              disabled={locked}
                              onFile={(file) => void uploadImage(file, index)}
                            >
                              <img
                                src={url}
                                alt=""
                                loading="lazy"
                                referrerPolicy="no-referrer"
                              />
                              <span>
                                <strong>{label}</strong>
                                <small>点击替换</small>
                              </span>
                            </WebsiteNewsImagePicker>
                          );
                        })}
                      </div>
                    )}
                    <label>
                      <textarea
                        ref={markdownInput}
                        id="website-news-markdown"
                        aria-labelledby="website-news-body-title"
                        key={language}
                        rows={12}
                        value={localized.markdown}
                        disabled={locked}
                        onChange={(event) =>
                          editText("markdown", event.target.value)
                        }
                      />
                    </label>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="website-inquiries-empty website-news-editor-empty">
            <Newspaper size={24} aria-hidden="true" />
            <p>选择或新建一篇文章</p>
          </div>
        )}
        <footer className="website-news-editor-bar">
          <span
            className="website-news-feedback"
            role={error || translationJob?.error ? "alert" : "status"}
          >
            {(uploadingImage ? "正在上传图片…" : "") ||
              error ||
              notice ||
              (!translationJob?.pending &&
                (translationJob?.message || (changed ? "有未保存的修改" : "")))}
          </span>
          <div className="website-news-actions">
            <button
              type="button"
              className="button"
              disabled={navigatingLocked}
              onClick={() => {
                const article = newDraft();
                open(article, article);
              }}
            >
              <Plus size={15} aria-hidden="true" /> 新建文章
            </button>
            {savedArticle && (
              <button
                type="button"
                className="button danger"
                disabled={locked}
                onClick={() => setDeletion(savedArticle)}
              >
                <Trash2 size={15} aria-hidden="true" /> 删除文章
              </button>
            )}
            {draft?.status === "draft" && (
              <button
                type="button"
                className="button"
                disabled={locked}
                onClick={() => void submit("draft")}
              >
                <Save size={15} aria-hidden="true" /> 保存草稿
              </button>
            )}
            {draft && (
              <button
                type="button"
                className="button primary"
                disabled={locked}
                onClick={() => void submit("published")}
              >
                <Send size={15} aria-hidden="true" />{" "}
                {draft.status === "published" ? "发布更新" : "发布到网站"}
              </button>
            )}
          </div>
        </footer>
      </section>
      {draft && (
        <WebsiteNewsPreviewPane
          article={draft}
          publicationDate={publicationDate}
          busy={locked}
          selectedLanguage={language}
          onLanguageChange={setLanguage}
          editorText={localized}
          emptyMessage={localizationStatus}
          onReplaceCover={(file) => void uploadImage(file, "cover")}
          onReplaceImage={(index, file) => void uploadImage(file, index)}
        />
      )}
      {aiOpen && (
        <WebsiteNewsWriter
          articles={articles}
          editingId={draft?.id}
          draft={draft ?? newDraft()}
          publicationDate={publicationDate}
          defaultModel={defaultModel}
          close={() => setAiOpen(false)}
          apply={applyNews}
        />
      )}
      {deletion && (
        <Dialog title="删除文章" close={() => setDeletion(undefined)}>
          <p className="confirm-copy">
            确定删除「{deletion.titleEn || deletion.slug}」？
            {deletion.status === "published"
              ? "删除后，网站上的这篇文章也会移除。"
              : "删除后无法恢复。"}
            {changed && "当前未保存的修改也会丢失。"}
          </p>
          <div className="dialog-footer">
            <button
              type="button"
              className="button"
              onClick={() => setDeletion(undefined)}
            >
              取消
            </button>
            <button
              type="button"
              className="button danger"
              disabled={busy}
              onClick={() => void deleteArticle(deletion)}
            >
              确认删除
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
