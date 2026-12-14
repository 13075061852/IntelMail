import { useMemo, useState } from "react";
import { ImageOff } from "lucide-react";
import { MailHtml } from "../../components/MailHtml";
import "./received-html.css";

/** Use an inert document fragment. Do not create a network-capable image until
 * permission is given. Preserve meaningful alt text, skip tracking pixels. */
function withoutRemoteImages(html: string) {
  if (!/<img\b/i.test(html)) return { html, count: 0 };
  const template = document.createElement("template");
  template.innerHTML = html;
  let count = 0;
  for (const image of template.content.querySelectorAll("img[src]")) {
    if (!/^https:\/\//i.test(image.getAttribute("src")?.trim() ?? "")) continue;
    count++;
    const alt = image.getAttribute("alt")?.trim();
    const hidden =
      image.getAttribute("aria-hidden") === "true" ||
      ["width", "height"].some((name) =>
        /^[01](?:px)?$/i.test(image.getAttribute(name) ?? ""),
      );
    if (!alt || hidden) {
      image.remove();
      continue;
    }
    const label = template.ownerDocument.createElement("span");
    label.className = "mail-image-placeholder";
    label.setAttribute("role", "img");
    label.setAttribute("aria-label", "外部图片 · " + alt);
    label.textContent = alt;
    image.replaceWith(label);
  }
  return { html: count ? template.innerHTML : html, count };
}

/** Parent keys this component by mailbox context and message. Never remember
 * the user's choice for another account, sender, or future session. */
export function ReceivedHtml({ html }: { html: string }) {
  const [allowedHtml, setAllowedHtml] = useState<string>();
  const preview = useMemo(() => withoutRemoteImages(html), [html]);
  const allowed = allowedHtml === html;
  return (
    <>
      {preview.count > 0 && !allowed && (
        <div className="received-images">
          <ImageOff size={15} aria-hidden="true" />
          <span>
            已阻止 {preview.count} 张外部图片。加载后发件人可能知道你已阅读。
          </span>
          <button
            className="text-button"
            type="button"
            onClick={() => setAllowedHtml(html)}
          >
            显示本封图片
          </button>
        </div>
      )}
      <MailHtml
        key={allowed ? "allowed" : "blocked"}
        html={allowed ? html : preview.html}
        loadRemoteImages={allowed}
      />
    </>
  );
}
