/** Supported web UI locales. English is the default. */
export const LOCALE_IDS = ["en", "fr", "de", "zh", "pt-br", "ja"] as const;

export type Locale = (typeof LOCALE_IDS)[number];

export type MessageSlice = Record<Locale, Record<string, string>>;

export const LOCALE_META: Record<
  Locale,
  { short: string; endonym: string; htmlLang: string }
> = {
  en: { short: "EN", endonym: "English", htmlLang: "en" },
  fr: { short: "FR", endonym: "Français", htmlLang: "fr" },
  de: { short: "DE", endonym: "Deutsch", htmlLang: "de" },
  zh: { short: "中文", endonym: "中文", htmlLang: "zh-Hans" },
  "pt-br": { short: "PT-BR", endonym: "Português (BR)", htmlLang: "pt-BR" },
  ja: { short: "日本語", endonym: "日本語", htmlLang: "ja" },
};
