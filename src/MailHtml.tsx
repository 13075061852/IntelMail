import { useEffect, useMemo, useRef, useState } from "react";
import { cleanMailTemplateMarkers } from "../shared/mail-template";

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
`;

function policy(loadRemoteImages: boolean) {
  return (
    "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:" +
    (loadRemoteImages ? " https:" : "") +
    "; font-src data:; media-src 'none'; form-action 'none'; base-uri 'none'"
  );
}

function documentFor(html: string, loadRemoteImages: boolean) {
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${policy(loadRemoteImages)}">`,
    `<style>${baseCss}</style>`,
    "</head><body>",
    cleanMailTemplateMarkers(html),
    "</body></html>",
  ].join("");
}

export function MailHtml({
  html,
  outgoing = false,
  loadRemoteImages = false,
}: {
  html: string;
  outgoing?: boolean;
  /** Mailbox messages may load HTTPS images. Draft previews keep them blocked. */
  loadRemoteImages?: boolean;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(0);
  const [imageFailureDoc, setImageFailureDoc] = useState<string>();
  const doc = useMemo(
    () => documentFor(html, loadRemoteImages),
    [html, loadRemoteImages],
  );

  useEffect(() => {
    const node = frame.current;
    if (!node) return;
    let live = true;
    let observer: ResizeObserver | undefined;
    let innerDocument: Document | null = null;
    let animation = 0;
    const measure = () => {
      const inner = node.contentDocument;
      if (!live || !inner?.documentElement) return;
      // Body metrics are content-based; documentElement also counts the frame
      // viewport. Newsletters can also overflow a fixed-height cell, which no
      // scrollHeight reports, so the deepest rendered box is measured too.
      const body = inner.body;
      let next = body
        ? Math.max(body.scrollHeight, body.offsetHeight)
        : inner.documentElement.scrollHeight;
      next = Math.max(next, inner.documentElement.scrollHeight);
      if (body) {
        const top = body.getBoundingClientRect().top;
        for (const node of body.querySelectorAll("*")) {
          const box = node.getBoundingClientRect();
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
      if (loadRemoteImages && Array.from(inner.images).some((image) =>
        /^https:/i.test(image.src) && image.complete && !image.naturalWidth,
      )) setImageFailureDoc(doc);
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
  }, [doc, loadRemoteImages, outgoing]);

  return (
    <div className="gmail-message-html">
      {loadRemoteImages && imageFailureDoc === doc && (
        <p className="gmail-image-status" role="status">部分邮件图片加载失败</p>
      )}
      <iframe
        ref={frame}
        className="gmail-message-frame"
        title="邮件正文"
        scrolling="no"
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={doc}
        style={{ height: height ? `${height}px` : "320px" }}
      />
    </div>
  );
}
