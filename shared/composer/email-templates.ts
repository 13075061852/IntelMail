import { z } from "zod";
import type { GenerationReply } from "./generation-output.js";

export const emailTemplateSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(200),
  subject: z.string().trim().max(300),
  body: z.string().trim().min(1).max(20000),
  enabled: z.boolean(),
  updatedAt: z.string().datetime(),
});
export type EmailTemplate = z.infer<typeof emailTemplateSchema>;

export function selectedTemplateReferences(templates: EmailTemplate[]) {
  return templates.map(({ name, subject, body }) => ({ name, subject, body }));
}

export function templateRules(
  template?: Pick<EmailTemplate, "name" | "subject" | "body">,
) {
  const body = template?.body ?? "";
  const count = body.match(
    /(?:分成|分为|共|正文(?:为|是)?)[ \t]*([一二三四五六七八九1-9])[ \t]*(?:个)?(?:正文)?段(?:落)?|\b(?:exactly|in|into)\s+([1-9]|one|two|three|four|five|six|seven|eight|nine)\s+(?:body\s+)?paragraphs?\b/i,
  );
  const countText = (count?.[1] ?? count?.[2] ?? "").toLowerCase();
  const paragraphs =
    Number(countText) ||
    "一二三四五六七八九".split("").indexOf(countText) + 1 ||
    [
      "one",
      "two",
      "three",
      "four",
      "five",
      "six",
      "seven",
      "eight",
      "nine",
    ].indexOf(countText) + 1;
  const range = body.match(
    /\b(\d{1,4})\s*(?:[-–—~～]|至|到|\bto\b)\s*(\d{1,4})\s*(?:words\b|个?词)/i,
  );
  const signOff = body.match(
    /^\s*(?:\d+[.)、]\s*)?(?:落款|结束语|sign[ -]?off|closing)\s*[:：]\s*([\p{L} ]{1,40}[,，])\s*$/imu,
  )?.[1];
  const placeholders = [
    ...`${template?.subject ?? ""}\n${body}`.matchAll(
      /\[([^\[\]\n]{2,50})\]|【([^【】\n]{2,50})】|\{\{([^{}\n]{2,50})\}\}/g,
    ),
  ].map(([token]) => token);
  return {
    paragraphs,
    wordRange:
      range && Number(range[1]) <= Number(range[2])
        ? { min: Number(range[1]), max: Number(range[2]) }
        : undefined,
    signOff,
    placeholders,
    englishGreeting: body.match(
      /^\s*(?:\d+[.)、]\s*)?(?:开头|称呼|greeting|salutation)\s*[:：]\s*(Hi|Hello|Dear)\b/im,
    )?.[1],
    followUp: /第二封|跟进|follow[ -]?up/i.test(
      `${template?.name ?? ""} ${template?.subject ?? ""}`,
    ),
    followUpSubject: /跟进|后续|再次|follow[ -]?up/i.test(
      template?.subject ?? "",
    ),
    mentionsPreviousMail:
      /(?:上次|前次|此前|之前|一[个個]月前).{0,25}(?:联系|邮件|发过|发信)|(?:previous|earlier|last) (?:e-?mail|message|note)/i.test(
        body,
      ),
  };
}

export const trailingMailSignOff =
  /\n[\t \n]*(?:best regards|kind regards|warm regards|regards|sincerely|yours sincerely|此致|敬礼)[,:：]?[ \t]*(?:\n[\s\S]*)?$/i;
const salutation =
  /^(?:(?:hi|hello|dear|bonjour|hola|olá|hallo)\b[^\n]{0,90}|(?:您好|你好|尊敬的)[^\n]{0,45}|[^\n]{1,45}(?:様|님))[ \t]*(?:\n[ \t]*\n+|\n(?<=[,，.!！。:：]\n))/i;
const englishPastMail =
  /\b(?:(?:i|we)\s+(?:already\s+|previously\s+)?(?:sent|emailed|wrote|contacted|reached out)|(?:my|our)\s+(?:previous|last|earlier)\s+(?:e-?mail|message|note)|following up on (?:my|our) (?:e-?mail|message|note))\b/i;
const chinesePastMail =
  /(?:之前|此前|上次|一[个個]月前).{0,14}(?:发过|发给|发了|联系过|发邮件|发信)|(?:之前|此前|上次|此前的|先前的|上一封)(?:的)?(?:邮件|来信)/;
const englishFollowUp =
  /\b(?:follow[ -]?up|following up|check(?:ing)? in|check(?:ing)? back|quick check|reconnect|touch base|next steps|revisiting|reaching out again|picking up|continuing)\b/i;
const chineseFollowUp = /跟进|後續|后续|再次|接续|重谈|再聊|继续沟通|再沟通/;

export function templateDraftIssues(
  rules: ReturnType<typeof templateRules>,
  draft: Omit<GenerationReply, "research">,
  sentDates: string[],
  language = "",
) {
  const issues: string[] = [];
  const mainText = (body: string, greeting?: string) => {
    const text = body
      .replace(/\r\n/g, "\n")
      .trim()
      .replace(trailingMailSignOff, "");
    return (greeting ? text : text.replace(salutation, "")).trim();
  };
  const body = mainText(draft.body, draft.greeting);
  const english = /^(en(?:glish)?\b|英语|英文)/i.test(language);
  const chinese = /^(zh\b|chinese\b|中文|简体中文)/i.test(language);
  if (
    rules.englishGreeting &&
    english &&
    (draft.greeting ?? draft.body)
      .trim()
      .match(/^\p{L}+/u)?.[0]
      .toLowerCase() !== rules.englishGreeting.toLowerCase()
  )
    issues.push(`开头请按模板使用「${rules.englishGreeting} + 客户姓名」。`);
  if (rules.paragraphs) {
    for (const [label, text] of [
      ["正文", body],
      ["中文译文", draft.zhBody && mainText(draft.zhBody, draft.zhGreeting)],
    ] as const) {
      if (!text) continue;
      const actual = text.split(/\n[ \t]*\n+/).length;
      if (actual !== rules.paragraphs)
        issues.push(
          `${label}要求 ${rules.paragraphs} 段正文，实际 ${actual} 段。称呼与落款单独成段，不计入正文。`,
        );
    }
  }
  if (rules.wordRange) {
    const { min, max } = rules.wordRange;
    const actual = [
      ...new Intl.Segmenter(undefined, { granularity: "word" }).segment(body),
    ].filter(({ isWordLike }) => isWordLike).length;
    if (actual < min || actual > max)
      issues.push(`正文要求 ${min}–${max} 词，实际 ${actual} 词。`);
  }
  const email = [
    draft.subject,
    draft.greeting,
    draft.body,
    draft.zhSubject,
    draft.zhGreeting,
    draft.zhBody,
  ].join("\n");
  if (
    rules.placeholders.some((placeholder) =>
      email.toLowerCase().includes(placeholder.toLowerCase()),
    ) ||
    /这里留变量|[（(]空一行[）)]/u.test(email)
  )
    issues.push("邮件中仍有模板占位符或排版提示。");
  if (
    rules.followUp &&
    !sentDates.length &&
    (englishPastMail.test(email) || chinesePastMail.test(email))
  )
    issues.push("缺少已确认的发信记录，不能声称之前已经发过邮件。");
  if (rules.followUp && rules.mentionsPreviousMail && sentDates.length) {
    const first = body.split(/\n[ \t]*\n+/, 1)[0];
    if (
      (english && !englishPastMail.test(first)) ||
      (chinese && !chinesePastMail.test(first))
    )
      issues.push("请在首段提到已确认发送的上一封邮件，保持跟进信开头。");
  }
  if (
    rules.followUp &&
    sentDates.length &&
    /(?:\b(?:a|one) month ago\b|一[个個]月前)/i.test(email)
  ) {
    const month = new Date();
    month.setUTCMonth(month.getUTCMonth() - 1);
    if (
      !sentDates.some(
        (date) =>
          Math.abs(Date.parse(date) - month.getTime()) <= 7 * 86_400_000,
      )
    )
      issues.push(
        "已确认的上次发信日期与「一个月前」不符，请使用实际发信日期。",
      );
  }
  if (
    rules.followUpSubject &&
    ((english && !englishFollowUp.test(draft.subject)) ||
      (chinese && !chineseFollowUp.test(draft.subject)) ||
      (draft.zhSubject && !chineseFollowUp.test(draft.zhSubject)))
  )
    issues.push("主题及中文译文须保留跟进意图。");
  return issues;
}

/** Rank locally, then bound context size so a growing library cannot flood a prompt. */
export function templateReferences(
  templates: EmailTemplate[] = [],
  context = "",
) {
  const words = new Set(
    context.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [],
  );
  return templates
    .filter((t) => t.enabled)
    .map((t, index) => {
      const text = `${t.name} ${t.subject} ${t.body}`.toLowerCase();
      return {
        t,
        index,
        score: [...words].filter((word) => text.includes(word)).length,
      };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 5)
    .map(({ t }) => ({
      name: t.name,
      subject: t.subject,
      body: t.body.slice(0, 6000),
    }));
}
