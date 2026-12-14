import { Lexer } from "marked";
import { websiteNewsImageUrl, type WebsiteNewsWritten } from "./news.js";

const roles = ["cover", "usage", "detail", "comparison"] as const;
export const newsImageLabels = {
  cover: "封面图",
  usage: "使用场景示意",
  detail: "结构细节示意",
  comparison: "选购要点示意",
} as const;
const imageAltText = {
  usage: "Product in use",
  detail: "Construction detail",
  comparison: "Buying considerations",
};

export type NewsShot = {
  role: (typeof roles)[number];
  section: string;
  context: string;
};
export type NewsInlineImage = { shot: NewsShot; url: string };
export type NewsWriterImages = {
  coverUrl?: string;
  productUrl?: string;
  inline?: NewsInlineImage[];
};

const topics = {
  usage:
    /\b(use|uses|setup|layout|terrain|scenarios?|applications?|camping)\b|场景|使用|搭建|布局/i,
  detail:
    /material|construction|frame|fabric|detail|design|structure|结构|材质|细节|面料|工艺/i,
  comparison:
    /buy|check|choose|compare|quality|inspect|pack|stor|选购|检查|比较|验收|收纳|包装/i,
};

function sections(markdown: string) {
  const tokens = Lexer.lex(markdown);
  const result: { title: string; context: string; end: number }[] = [];
  let offset = 0;
  for (const token of tokens) {
    if (token.type === "heading" && "depth" in token && token.depth === 2) {
      result.push({ title: token.text as string, context: "", end: offset });
    } else if (result.length) {
      result[result.length - 1].context += token.raw;
    }
    offset += token.raw.length;
    if (result.length) result[result.length - 1].end = offset;
  }
  return result;
}

export function planNewsShots(
  draft: WebsiteNewsWritten,
  count: number,
): NewsShot[] {
  const articleSections = sections(draft.markdownEn.replace(/\r\n?/g, "\n"));
  const unused = new Set(articleSections.map((_, index) => index));
  const requested = roles.slice(0, count);
  const targeted = new Map<NewsShot["role"], number>();
  for (const role of requested) {
    if (role === "cover") continue;
    const index = [...unused].find((i) =>
      topics[role].test(articleSections[i].title),
    );
    if (index !== undefined) {
      unused.delete(index);
      targeted.set(role, index);
    }
  }
  return requested.map((role) => {
    if (role === "cover")
      return { role, section: "", context: draft.excerptEn };
    const indices = [...unused];
    const index =
      targeted.get(role) ??
      indices.find(
        (i) => !/intro|conclusion|引言|总结/i.test(articleSections[i].title),
      ) ??
      indices[0];
    if (index !== undefined) unused.delete(index);
    return {
      role,
      section: articleSections[index]?.title.slice(0, 300) ?? "",
      context: (
        articleSections[index]?.context.trim() || draft.markdownEn
      ).slice(0, 1800),
    };
  });
}

export function placeNewsImages(markdown: string, images: NewsInlineImage[]) {
  const source = markdown.replace(/\r\n?/g, "\n");
  const articleSections = sections(source);
  const positions = new Map<number, string[]>();
  for (const { shot, url } of images) {
    const safeUrl = websiteNewsImageUrl(url);
    if (!safeUrl || shot.role === "cover") continue;
    const title = shot.section;
    const end =
      (title &&
        articleSections.find((section) => section.title === title)?.end) ||
      source.length;
    const label = imageAltText[shot.role];
    const line = `![${label}](${safeUrl.replace(/\(/g, "%28").replace(/\)/g, "%29")})`;
    positions.set(end, [...(positions.get(end) ?? []), line]);
  }
  let result = source;
  for (const [end, lines] of [...positions].sort(([a], [b]) => b - a)) {
    const tail = result.slice(end).trimStart();
    result = `${result.slice(0, end).trimEnd()}\n\n${lines.join("\n\n")}${tail ? `\n\n${tail}` : ""}`;
  }
  return result;
}

export function applyNewsMedia(
  suggestion: WebsiteNewsWritten,
  fallbackCover: string,
  images: NewsWriterImages,
) {
  const coverUrl = images.coverUrl || fallbackCover || images.productUrl || "";
  const original =
    images.productUrl && websiteNewsImageUrl(coverUrl) !== images.productUrl
      ? images.productUrl.replace(/\(/g, "%28").replace(/\)/g, "%29")
      : undefined;
  const markdownEn = placeNewsImages(
    suggestion.markdownEn,
    images.inline ?? [],
  );
  return {
    coverUrl,
    markdownEn: original
      ? `${markdownEn}\n\n![Original product photo](${original})`
      : markdownEn,
  };
}
