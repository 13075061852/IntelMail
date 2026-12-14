export type ResearchBlock =
  { type: "paragraph"; text: string } | { type: "list"; items: string[] };
export type ResearchSection = { title: string; blocks: ResearchBlock[] };

const bulletLine = /^(?:[-*•]|\d+[.)、])\s/;

/** A short standalone line that introduces a list is a section title, not a sentence. */
function bareHeading(line: string, next: string | undefined) {
  if (line.length < 2 || line.length > 24 || !next) return;
  if (bulletLine.test(line) || /^https?:\/\//i.test(line)) return;
  if (/[。！？!?；，、,;:：…]$/.test(line) || /[.]$/.test(line)) return;
  if (!bulletLine.test(next)) return;
  return line;
}

/** Display-only formatting for historical plain text as well as Markdown. No HTML execution or factual rewriting. */
export function researchSections(text: string): ResearchSection[] {
  const sections: ResearchSection[] = [];
  let current: ResearchSection = { title: "", blocks: [] };
  let paragraph: string[] = [];
  let items: string[] = [];
  const flush = () => {
    if (paragraph.length) {
      current.blocks.push({ type: "paragraph", text: paragraph.join("\n") });
      paragraph = [];
    }
    if (items.length) {
      current.blocks.push({ type: "list", items });
      items = [];
    }
  };
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const nextContent = (from: number) => {
    for (let i = from; i < lines.length; i++) {
      const value = lines[i].trim();
      if (value) return value;
    }
    return;
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (!line) {
      flush();
      continue;
    }
    const markdown =
      line.match(/^#{1,4}\s+(.+?)\s*#*$/)?.[1] ??
      line.match(/^\*\*(.{2,60}?)\*\*[:：]?$/)?.[1];
    const plain =
      line.length <= 44 &&
      !/[。！？!?]/.test(line) &&
      !bulletLine.test(line) &&
      !/^https?:\/\//i.test(line)
        ? line.match(/^(.{2,42})[:：]$/)?.[1]
        : undefined;
    const heading =
      markdown ?? plain ?? bareHeading(line, nextContent(index + 1));
    if (heading && !/^https?$/i.test(heading)) {
      flush();
      if (current.title || current.blocks.length) sections.push(current);
      current = { title: heading.replace(/[:：]$/, ""), blocks: [] };
      continue;
    }
    const bullet = line.match(/^(?:[-*•]|\d+[.)、])\s+(.+)$/);
    if (bullet) {
      if (paragraph.length) flush();
      items.push(bullet[1]);
    } else if (items.length) items[items.length - 1] += `\n${line}`;
    else paragraph.push(line);
  }
  flush();
  if (current.title || current.blocks.length) sections.push(current);
  return sections;
}
