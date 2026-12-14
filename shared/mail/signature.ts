import { templateRules } from "../composer/email-templates.js";
import type { Draft } from "../models.js";

/** Templates can supply a closing without changing the sender's name or address. */
export function applicationSignature(signature: string, signOff?: string) {
  const saved = signature.trim();
  const signatureDetails = signOff
    ? saved.replace(
        /^(?:best regards|kind regards|warm regards|regards|sincerely|yours sincerely|此致|敬礼)[,:：]?[ \t]*(?:\r?\n[\t \r\n]*|$)/i,
        "",
      )
    : saved;
  return signOff
    ? [signOff, signatureDetails].filter(Boolean).join("\n\n")
    : saved;
}

export function draftSignOff(draft?: Draft) {
  const origin = draft?.origin;
  if (origin?.signOff) return origin.signOff;
  const template = origin?.templates?.[0];
  return template && templateRules(template).signOff;
}

/** Treat only a separate, complete trailing block as an application signature. */
export function hasSignature(text: string, suffix: string) {
  return !!suffix && (text === suffix || text.endsWith("\n" + suffix));
}
