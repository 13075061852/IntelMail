import { useDeferredValue, useMemo, useState } from "react";
import { FileText, ImagePlus } from "lucide-react";
import { Marked, Renderer } from "marked";
import {
  websiteNewsImageUrl,
  websiteNewsLanguage,
  websiteNewsText,
  type WebsiteNewsLanguage,
  type WebsiteNewsDraft,
  type WebsiteNewsTranslation,
} from "../../../shared/website/news";
import { contentLanguageOptions } from "../../../shared/content-languages";
import { MailHtml } from "../../components/MailHtml";
import { Select } from "../../components/Select";
import { WebsiteNewsImagePicker } from "./WebsiteNewsImagePicker";

type PreviewArticle = Pick<
  WebsiteNewsDraft,
  | "titleZh"
  | "titleEn"
  | "excerptZh"
  | "excerptEn"
  | "markdownZh"
  | "markdownEn"
  | "coverUrl"
  | "translations"
>;

export function WebsiteNewsPreviewPane({
  article,
  publicationDate,
  writer = false,
  busy,
  localImages,
  selectedLanguage,
  onLanguageChange,
  editorText,
  emptyMessage,
  onReplaceCover,
  onReplaceImage,
}: {
  article?: PreviewArticle;
  publicationDate?: string;
  writer?: boolean;
  busy: boolean;
  localImages?: ReadonlyMap<string, string>;
  selectedLanguage?: WebsiteNewsLanguage;
  onLanguageChange?: (language: WebsiteNewsLanguage) => void;
  editorText?: WebsiteNewsTranslation;
  emptyMessage?: string;
  onReplaceCover?: (file: File) => void;
  onReplaceImage?: (index: number, file: File) => void;
}) {
  const [previewLanguage, setPreviewLanguage] =
    useState<WebsiteNewsLanguage>("en");
  const options = contentLanguageOptions.filter(
    ({ value }) =>
      value !== "zh" &&
      (!writer ||
        value === "en" ||
        (article && websiteNewsText(article, value).title.trim())),
  );
  const language =
    selectedLanguage ??
    (options.some(({ value }) => value === previewLanguage)
      ? previewLanguage
      : "en");
  const text =
    article && (writer ? websiteNewsText(article, language) : editorText);
  const hasContent =
    text && (text.title.trim() || text.excerpt.trim() || text.markdown.trim());

  return (
    <section
      className={
        writer ? "website-news-writer-preview" : "website-news-preview-pane"
      }
      aria-label={writer ? "文章预览" : "实时预览"}
    >
      <header className="website-news-editor-bar">
        {writer ? <h3>文章预览</h3> : <h2>实时预览</h2>}
        {(!writer || options.length > 1) && (
          <Select
            className="website-news-preview-language"
            ariaLabel="预览语言"
            options={options}
            value={language}
            disabled={busy}
            onChange={(value) =>
              (onLanguageChange ?? setPreviewLanguage)(
                websiteNewsLanguage.parse(value),
              )
            }
          />
        )}
      </header>
      <div
        className={
          writer
            ? "website-news-writer-preview-scroll"
            : "website-news-preview-scroll"
        }
      >
        {article && (hasContent || onReplaceCover) && (
          <WebsiteNewsPreview
            article={article}
            publicationDate={publicationDate}
            text={hasContent ? text : undefined}
            language={language}
            localImages={localImages}
            busy={busy}
            onReplaceCover={onReplaceCover}
            onReplaceImage={onReplaceImage}
          />
        )}
        {!hasContent && (
          <div className="website-news-workbench-empty">
            <FileText size={23} aria-hidden="true" />
            <span>
              {emptyMessage ??
                (writer && !article
                  ? "正文生成后可预览图文排版"
                  : "当前语言暂无内容")}
            </span>
          </div>
        )}
      </div>
    </section>
  );
}

function WebsiteNewsPreview({
  article,
  publicationDate,
  text,
  language,
  localImages,
  busy,
  onReplaceCover,
  onReplaceImage,
}: {
  article: PreviewArticle;
  publicationDate?: string;
  text?: WebsiteNewsTranslation;
  language: WebsiteNewsLanguage;
  localImages?: ReadonlyMap<string, string>;
  busy: boolean;
  onReplaceCover?: (file: File) => void;
  onReplaceImage?: (index: number, file: File) => void;
}) {
  const body = useDeferredValue(text?.markdown ?? "");
  const html = useMemo(() => {
    let index = 0;
    return new Marked({
      renderer: {
        html: () => "",
        link({ tokens }) {
          return this.parser.parseInline(tokens);
        },
        image(token) {
          const imageIndex = index++;
          const url = websiteNewsImageUrl(token.href);
          if (!url) return "";
          const href = localImages?.get(url) ?? url;
          return Renderer.prototype.image
            .call(this, { ...token, href })
            .replace(/^<img\b/, `<img data-news-image-index="${imageIndex}"`);
        },
      },
    }).parse(body, { async: false });
  }, [body, localImages]);
  const coverUrl = websiteNewsImageUrl(article.coverUrl);
  const cover = coverUrl && (localImages?.get(coverUrl) ?? coverUrl);
  return (
    <article className="website-news-preview" lang={language}>
      {onReplaceCover ? (
        <WebsiteNewsImagePicker
          className="website-news-preview-cover"
          label={cover ? "替换封面图片" : "添加封面图片"}
          disabled={busy}
          onFile={onReplaceCover}
        >
          {cover ? (
            <img src={cover} alt="文章封面" referrerPolicy="no-referrer" />
          ) : (
            <ImagePlus size={18} />
          )}
          <span>{cover ? "替换封面" : "添加封面"}</span>
        </WebsiteNewsImagePicker>
      ) : (
        cover && <img src={cover} alt="文章封面" referrerPolicy="no-referrer" />
      )}
      {text && (
        <>
          {publicationDate && (
            <time dateTime={publicationDate}>{publicationDate}</time>
          )}
          <h3>{text.title || "未填写标题"}</h3>
          <p>{text.excerpt}</p>
          {body.trim() && (
            <MailHtml
              html={html}
              title="文章正文预览"
              loadRemoteImages
              article
              onReplaceArticleImage={
                !busy && body === text.markdown ? onReplaceImage : undefined
              }
            />
          )}
        </>
      )}
    </article>
  );
}
