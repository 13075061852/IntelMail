import { Lexer, walkTokens, type Tokens } from "marked";

export function newsBodyImages(markdown: string) {
  const images: Tokens.Image[] = [];
  walkTokens(Lexer.lex(markdown), (token) => {
    if (token.type === "image") images.push(token as Tokens.Image);
  });
  return images;
}

export function newsImageMarkdown(
  url: string,
  alt: string,
  title?: string | null,
) {
  const label = alt.replace(/([\\[\]])/g, "\\$1").replace(/\s+/g, " ");
  const caption = title ? ' "' + title.replace(/([\\"])/g, "\\$1") + '"' : "";
  return "![" + label + "](" + url + caption + ")";
}

export function replaceNewsBodyImage(
  markdown: string,
  index: number,
  url: string,
) {
  const source = markdown.replace(/\r\n?/g, "\n");
  const images = newsBodyImages(source);
  const image = images[index];
  if (!image) return;
  const crop = image.href.indexOf("#crop=");
  const href = url + (crop === -1 ? "" : image.href.slice(crop));
  const replacement = newsImageMarkdown(href, image.text, image.title);
  // The same image syntax can also appear in a code example or a repeated
  // reference. Re-lex each candidate to verify which rendered image it changes.
  for (
    let start = source.indexOf(image.raw);
    start !== -1;
    start = source.indexOf(image.raw, start + image.raw.length)
  ) {
    const updated =
      source.slice(0, start) +
      replacement +
      source.slice(start + image.raw.length);
    const next = newsBodyImages(updated);
    if (
      next.length === images.length &&
      next.every(
        (item, position) =>
          item.href === (position === index ? href : images[position].href),
      )
    )
      return updated;
  }
  return undefined;
}
