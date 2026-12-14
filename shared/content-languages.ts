import { z } from "zod";

export const contentLanguage = z.enum([
  "zh",
  "en",
  "fr",
  "es",
  "de",
  "pt",
  "it",
  "ja",
  "ko",
]);
export type ContentLanguage = z.infer<typeof contentLanguage>;

const languages = {
  zh: { label: "简体中文", name: "简体中文" },
  en: { label: "英语", name: "English" },
  fr: { label: "法语", name: "Français" },
  es: { label: "西班牙语", name: "Español" },
  de: { label: "德语", name: "Deutsch" },
  pt: { label: "葡萄牙语", name: "Português" },
  it: { label: "意大利语", name: "Italiano" },
  ja: { label: "日语", name: "日本語" },
  ko: { label: "韩语", name: "한국어" },
} satisfies Record<ContentLanguage, { label: string; name: string }>;

export const contentLanguageOptions = contentLanguage.options.map((code) => ({
  value: code,
  label: languages[code].label,
}));
export const mailLanguageOptions = Object.values(languages).map(
  ({ name, label }) => ({ value: name, label }),
);
export function contentLanguageName(code: ContentLanguage) {
  return languages[code].name;
}
