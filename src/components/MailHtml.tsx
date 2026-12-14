import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { cleanMailTemplateMarkers } from "../../shared/composer/mail-template";
import { websiteImageMimeTypes } from "../../shared/website/admin";

/**
 * Renders sanitized mail HTML in an isolated, script-free frame.
 * The frame keeps each mail's own <style> blocks and presentational
 * attributes working, so table-based newsletters no longer collapse into
 * one-character columns under the app's layout CSS.
 */
const baseCss = `
:root { color-scheme: only light; }
html, body {
  margin: 0;
  padding: 0;
  background: transparent;
}
/* The frame is sized to its content, so it must never scroll on its own:
   nested scroll bars inside the reader kept the toolbar frozen on screen.
   Only the root is clipped; the body stays visible so newsletters that
   overflow a fixed-height cell still paint instead of disappearing. */
html { overflow: hidden; }
body { overflow: visible; }
body {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
    "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif;
  font-size: 15px;
  line-height: 1.75;
  color: #354a64;
  overflow-wrap: break-word;
  word-break: normal;
  -webkit-font-smoothing: antialiased;
}
a { color: #356eba; }
.mail-image-placeholder {
  display: inline-block;
  box-sizing: border-box;
  max-width: 100%;
  padding: 2px 8px;
  border: 1px dashed #c5d3e6;
  border-radius: 5px;
  background: #f6f8fb;
  color: #546980;
  font: 13px/1.6 "Microsoft YaHei", sans-serif;
  white-space: normal;
  overflow-wrap: anywhere;
}
a[href] { text-decoration: underline; }
table { max-width: 100%; }
td, th { overflow-wrap: break-word; word-break: normal; }
h1, h2, h3, h4 { color: #233a57; line-height: 1.45; }
blockquote {
  margin: 12px 0;
  padding-left: 12px;
  border-left: 3px solid #d7e2f0;
  color: #5b7391;
}
pre, code {
  font-family: "Cascadia Mono", Consolas, "Courier New", monospace;
  font-size: 13px;
}
pre { white-space: pre-wrap; overflow-wrap: anywhere; }
img { max-width: 100%; height: auto; }
button[data-news-image-replace] {
  position: relative; max-width: 100%; padding: 0; border: 0;
  background: none; cursor: pointer; vertical-align: middle;
}
button[data-news-image-replace] img { display: block; }
button[data-news-image-replace] span {
  position: absolute; right: 5px; bottom: 5px; padding: 3px 5px; opacity: 0;
  border-radius: 4px; background: #18263bd9; color: #fff; font-size: 11px;
}
button[data-news-image-replace]:is(:hover, :focus-visible) span { opacity: 1; }
`;

function policy(loadRemoteImages: boolean) {
  return (
    "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:" +
    (loadRemoteImages ? " https:" : "") +
    "; font-src data:; media-src 'none'; form-action 'none'; base-uri 'none'"
  );
}

function documentFor(
  html: string,
  loadRemoteImages: boolean,
  article: boolean,
) {
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${policy(loadRemoteImages)}">`,
    `<style>${baseCss}${article ? "body{display:flow-root;font-size:13px} h1,h2,h3,h4{margin:1.1em 0 .35em} h1{font-size:17px} h2{font-size:15px} h3,h4{font-size:13px} p{margin:.4em 0 .85em} body > :last-child{margin-block-end:0}" : ""}</style>`,
    "</head><body>",
    cleanMailTemplateMarkers(html),
    "</body></html>",
  ].join("");
}

export function MailHtml({
  html,
  title = "邮件正文",
  article = false,
  outgoing = false,
  loadRemoteImages = false,
  onReplaceArticleImage,
}: {
  html: string;
  title?: string;
  article?: boolean;
  outgoing?: boolean;
  /** Mailbox messages may load HTTPS images. Draft previews keep them blocked. */
  loadRemoteImages?: boolean;
  onReplaceArticleImage?: (index: number, file: File) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(0);
  const [imageFailureDoc, setImageFailureDoc] = useState<string>();
  const doc = useMemo(
    () => documentFor(html, loadRemoteImages, article),
    [html, loadRemoteImages, article],
  );
  const editableImages = article && !!onReplaceArticleImage;
  const replaceArticleImage = useEffectEvent((index: number, file: File) =>
    onReplaceArticleImage?.(index, file),
  );

  useEffect(() => {
    const node = frame.current;
    if (!node) return;
    let live = true;
    let observer: ResizeObserver | undefined;
    let innerDocument: Document | null = null;
    let detachImageControls: (() => void) | undefined;
    let animation = 0;
    const measure = () => {
      const inner = node.contentDocument;
      if (!live || !inner?.documentElement) return;
      const body = inner.body;
      if (article && body) {
        // Markdown uses normal flow. Measuring the viewport would keep the
        // previous frame height after the article reflows or becomes shorter.
        setHeight(Math.ceil(body.getBoundingClientRect().height));
        return;
      }
      // Body metrics are content-based; documentElement also counts the frame
      // viewport. Newsletters can also overflow a fixed-height cell, which no
      // scrollHeight reports, so the deepest rendered box is measured too.
      let next = body
        ? Math.max(body.scrollHeight, body.offsetHeight)
        : inner.documentElement.scrollHeight;
      next = Math.max(next, inner.documentElement.scrollHeight);
      if (body) {
        const top = body.getBoundingClientRect().top;
        // One Range measurement captures overflowing text/blocks without
        // forcing getBoundingClientRect() on every DOM node in large mails.
        const range = inner.createRange();
        range.selectNodeContents(body);
        const rangeBottom = range.getBoundingClientRect().bottom - top;
        if (rangeBottom > next) next = rangeBottom;
        for (const child of body.children) {
          const box = child.getBoundingClientRect();
          if (box.height > 0) {
            const bottom = box.bottom - top;
            if (bottom > next) next = bottom;
          }
        }
        for (const image of inner.images) {
          const box = image.getBoundingClientRect();
          if (box.height > 0) {
            const bottom = box.bottom - top;
            if (bottom > next) next = bottom;
          }
        }
      }
      if (next > 0) {
        const measured = Math.ceil(next) + (outgoing ? 2 : 1);
        setHeight((current) =>
          Math.abs(current - measured) > 1
            ? Math.min(measured, 40000)
            : current,
        );
      }
    };
    const queueMeasure = () => {
      if (animation) return;
      animation = requestAnimationFrame(() => {
        animation = 0;
        measure();
      });
    };
    const imageChanged = (event: Event) => {
      const image = event.target as HTMLImageElement | null;
      if (image?.tagName !== "IMG") return;
      if (loadRemoteImages && event.type === "error") setImageFailureDoc(doc);
      queueMeasure();
    };
    const detachImages = () => {
      detachImageControls?.();
      detachImageControls = undefined;
      innerDocument?.removeEventListener("error", imageChanged, true);
      innerDocument?.removeEventListener("load", imageChanged, true);
    };
    const attach = () => {
      if (!live) return;
      const inner = node.contentDocument;
      if (!inner?.documentElement) return;
      detachImages();
      innerDocument = inner;
      inner.addEventListener("error", imageChanged, true);
      inner.addEventListener("load", imageChanged, true);
      if (editableImages && inner.body) {
        const fileInput = inner.createElement("input");
        fileInput.type = "file";
        fileInput.accept = websiteImageMimeTypes.join(",");
        fileInput.hidden = true;
        inner.body.append(fileInput);
        let selectedIndex = 0;
        fileInput.onchange = () => {
          const file = fileInput.files?.[0];
          fileInput.value = "";
          if (file) replaceArticleImage(selectedIndex, file);
        };
        const cleanup = Array.from(
          inner.querySelectorAll<HTMLImageElement>(
            "img[data-news-image-index]",
          ),
        ).map((image) => {
          const index = Number(image.dataset.newsImageIndex);
          const label = `替换预览中的正文图片 ${index + 1}`;
          const button = inner.createElement("button");
          button.type = "button";
          button.setAttribute("data-news-image-replace", "");
          button.setAttribute("aria-label", label);
          button.title = "点击或拖放图片替换";
          const hint = inner.createElement("span");
          hint.textContent = "替换图片";
          hint.setAttribute("aria-hidden", "true");
          image.replaceWith(button);
          button.append(image, hint);
          button.onclick = (event) => {
            event.preventDefault();
            event.stopPropagation();
            selectedIndex = index;
            fileInput.click();
          };
          button.ondragover = (event) => {
            event.preventDefault();
          };
          button.ondrop = (event) => {
            event.preventDefault();
            event.stopPropagation();
            const file = event.dataTransfer?.files[0];
            if (file) replaceArticleImage(index, file);
          };
          return () => button.replaceWith(image);
        });
        detachImageControls = () => {
          cleanup.forEach((remove) => remove());
          fileInput.remove();
        };
      }
      if (
        loadRemoteImages &&
        Array.from(inner.images).some(
          (image) =>
            /^https:/i.test(image.src) && image.complete && !image.naturalWidth,
        )
      )
        setImageFailureDoc(doc);
      observer?.disconnect();
      observer = new ResizeObserver(queueMeasure);
      observer.observe(inner.documentElement);
      if (inner.body) observer.observe(inner.body);
      queueMeasure();
    };
    node.addEventListener("load", attach);
    if (node.contentDocument?.readyState === "complete") attach();
    return () => {
      live = false;
      node.removeEventListener("load", attach);
      detachImages();
      cancelAnimationFrame(animation);
      observer?.disconnect();
    };
  }, [article, doc, editableImages, loadRemoteImages, outgoing]);

  return (
    <div className="gmail-message-html">
      {loadRemoteImages && imageFailureDoc === doc && (
        <p className="gmail-image-status" role="status">
          部分图片加载失败
        </p>
      )}
      <iframe
        ref={frame}
        className="gmail-message-frame"
        title={title}
        scrolling="no"
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={doc}
        style={{ height: article || height ? `${height}px` : "320px" }}
      />
    </div>
  );
}
