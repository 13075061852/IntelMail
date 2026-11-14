import type { ReactNode } from "react";
import "./linkified-text.css";

const URL_PATTERN = /(https?:\/\/[^\s<]+)/g;
function label(url: string) {
  try {
    const parsed = new URL(url);
    const path = `${parsed.pathname}${parsed.search}`;
    return `${parsed.host}${path.length > 28 ? `${path.slice(0, 28)}…` : path}`;
  } catch {
    return url.length > 48 ? `${url.slice(0, 48)}…` : url;
  }
}
export function LinkifiedText({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <>
      {lines.map((line, lineIndex) => {
        const parts = line.split(URL_PATTERN);
        const content: ReactNode[] = parts.map((part, index) =>
          /^https?:\/\//i.test(part) ? (
            <a
              className="mail-link"
              href={part.replace(/[),.;:!?]+$/, "")}
              title={part}
              target="_blank"
              rel="noreferrer"
              key={`${lineIndex}-${index}`}
            >
              {label(part.replace(/[),.;:!?]+$/, ""))}
            </a>
          ) : (
            part
          ),
        );
        return (
          <span className="mail-text-line" key={lineIndex}>
            {content}
            {lineIndex < lines.length - 1 && <br />}
          </span>
        );
      })}
    </>
  );
}
