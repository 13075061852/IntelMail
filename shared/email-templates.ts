import { z } from "zod";

export const emailTemplateSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(200),
  subject: z.string().trim().max(300),
  body: z.string().trim().min(1).max(20000),
  enabled: z.boolean(),
  updatedAt: z.string().datetime(),
});
export type EmailTemplate = z.infer<typeof emailTemplateSchema>;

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
