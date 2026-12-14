import { z } from "zod";
import type { InboxMessage } from "./gmail.js";
export const mailSearchSchema = z.object({
  folder: z.enum(["inbox", "sent"]),
  text: z.string().trim().max(300).default(""),
  from: z.string().trim().max(320).default(""),
  to: z.string().trim().max(320).default(""),
  after: z
    .string()
    .regex(/^$|^\d{4}-\d{2}-\d{2}$/)
    .default(""),
  before: z
    .string()
    .regex(/^$|^\d{4}-\d{2}-\d{2}$/)
    .default(""),
  cursor: z.string().max(2000).optional(),
});
export type MailSearch = z.infer<typeof mailSearchSchema>;
export type MailSearchResult = {
  messages: InboxMessage[];
  cursor?: string;
  limited?: boolean;
};
export function gmailQuery(input: MailSearch) {
  const quote = (value: string) => `"${value.replace(/["\\\r\n]/g, " ")}"`;
  return [
    input.text ? quote(input.text) : "",
    input.from ? `from:${quote(input.from)}` : "",
    input.to ? `to:${quote(input.to)}` : "",
    input.after ? `after:${input.after}` : "",
    input.before ? `before:${input.before}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}
