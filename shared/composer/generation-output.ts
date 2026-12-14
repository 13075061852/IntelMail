/** The agent is asked for one JSON object; models still drift, so parsing is forgiving. */
export type GenerationReply = {
  research: string;
  subject: string;
  body: string;
  greeting?: string;
  zhSubject?: string;
  zhBody?: string;
  zhGreeting?: string;
};

const limit = { research: 8000, subject: 300, body: 20000 };

const clip = (value: string, max: number) =>
  value.length > max ? value.slice(0, max) : value;

/** Paragraph-ish model output: strings, string arrays and nested report objects. */
function text(value: unknown, depth = 0): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  if (depth > 3) return "";
  if (Array.isArray(value))
    return value
      .map((item) => text(item, depth + 1))
      .filter(Boolean)
      .join("\n\n");
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const entries = Object.entries(record);
    if (!entries.length) return "";
    // A single wrapper key is peeled; sections are kept as labelled blocks.
    if (entries.length === 1) return text(entries[0][1], depth + 1);
    for (const key of ["markdown", "text", "content"])
      if (typeof record[key] === "string") return text(record[key], depth + 1);
    return entries
      .map(([key, item]) => {
        const body = text(item, depth + 1);
        return body ? `**${key}**\n\n${body}` : "";
      })
      .filter(Boolean)
      .join("\n\n");
  }
  return "";
}

function jsonValue(raw: string): unknown {
  const trimmed = raw
    .replace(/^\uFEFF/, "")
    .replace(/^\s*```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "")
    .trim();
  const candidates = [trimmed];
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) candidates.push(trimmed.slice(start, end + 1));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try the next candidate.
    }
  }
  return undefined;
}

function pick(record: Record<string, unknown>, keys: string[]) {
  for (const key of keys) if (key in record) return record[key];
  return undefined;
}

/** Unwrap `{"result": {...}}` / `{"draft": {...}}` style answers. */
function unwrap(
  value: unknown,
  depth = 0,
): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const record = value as Record<string, unknown>;
  if (
    pick(record, [
      "subject",
      "Subject",
      "主题",
      "body",
      "Body",
      "research",
      "Research",
    ])
  )
    return record;
  if (depth > 2) return;
  for (const item of Object.values(record)) {
    const inner = unwrap(item, depth + 1);
    if (inner) return inner;
  }
  return;
}

/** Parse a model answer into the fields the app stores, or explain why it failed. */
export function parseGenerationReply(
  raw: string,
  savedResearch?: string,
): GenerationReply {
  const record = unwrap(jsonValue(raw));
  if (!record) throw new Error("AI 没有返回可用的结果，请重试一次");
  const research =
    savedResearch ??
    clip(
      text(pick(record, ["research", "Research", "研究", "researchReport"])),
      limit.research,
    );
  const subject = clip(
    text(pick(record, ["subject", "Subject", "主题", "邮件主题"])).trim(),
    limit.subject,
  );
  const body = clip(
    text(pick(record, ["body", "Body", "正文", "content"])).trim(),
    limit.body,
  );
  const greeting =
    typeof record.greeting === "string" ? record.greeting.trim() : "";
  const zhSubject = clip(
    text(pick(record, ["zhSubject", "zh_subject", "中文主题"])).trim(),
    limit.subject,
  );
  const zhBody = clip(
    text(pick(record, ["zhBody", "zh_body", "中文正文"])).trim(),
    limit.body,
  );
  const zhGreeting =
    typeof record.zhGreeting === "string" ? record.zhGreeting.trim() : "";
  if (/[\r\n]/.test(greeting) || /[\r\n]/.test(zhGreeting))
    throw new Error("称呼必须单独写在一行，正文内容请放在正文段落内。");
  if (!subject) throw new Error("AI 没有给出邮件主题，请重试一次");
  if (!body) throw new Error("AI 没有给出邮件正文，请重试一次");
  if (!research) throw new Error("AI 没有给出研究内容，请重试一次");
  return {
    research,
    subject,
    body,
    ...(greeting ? { greeting } : {}),
    ...(zhSubject && zhBody
      ? { zhSubject, zhBody, ...(zhGreeting ? { zhGreeting } : {}) }
      : {}),
  };
}
