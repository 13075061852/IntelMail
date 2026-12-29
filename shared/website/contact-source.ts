import { z } from "zod";
import {
  contentLanguage,
  contentLanguageOptions,
  type ContentLanguage,
} from "../content-languages.js";

// The website may add another language before the desktop client updates.
// Only source metadata accepts new short codes. AI targets remain enumerated.
export const websiteSourceLocale = contentLanguage.or(
  z.string().regex(/^[a-z]{2,3}$/),
);

export function websiteLanguageLabel(locale: string) {
  return (
    contentLanguageOptions.find((item) => item.value === locale)?.label ??
    locale
  );
}

const subjects = {
  zh: "关于您在 Dawnrise Camp 的留言",
  en: "Your inquiry to Dawnrise Camp",
  fr: "Votre demande auprès de Dawnrise Camp",
  es: "Su consulta a Dawnrise Camp",
  de: "Ihre Anfrage bei Dawnrise Camp",
  pt: "Sua consulta à Dawnrise Camp",
  it: "La sua richiesta a Dawnrise Camp",
  ja: "Dawnrise Camp へのお問い合わせについて",
  ko: "Dawnrise Camp에 보내주신 문의에 대한 답변",
} satisfies Record<ContentLanguage, string>;

export function websiteReplySubject(locale: string) {
  return subjects[contentLanguage.safeParse(locale).data ?? "en"];
}
