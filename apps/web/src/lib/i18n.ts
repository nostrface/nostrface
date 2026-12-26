/**
 * Lightweight i18n for the NostrFace web UI.
 *
 * Locales: English (default), French, German, and Chinese. French and German
 * are the largest non-English audiences. Chinese stays because the 3D HUD
 * already shipped it. Dictionaries live in ./i18n/slices, one slice per
 * surface, each with the same keys in every locale.
 *
 * No extra dependency. `t(key, vars?)` resolves the active locale, falls
 * back to English, then to the raw key. `{name}` placeholders are
 * interpolated. `useT()` subscribes a component so it re-renders on switch.
 *
 * The choice persists under `openweights:locale`. With nothing stored, the
 * site follows the browser language list (`navigator.languages`), then a
 * language tag in the user agent, then English.
 */

import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  LOCALE_IDS,
  LOCALE_META,
  type Locale,
  type MessageSlice,
} from "./i18n-locales";
import { account } from "./i18n/slices/account";
import { catalog } from "./i18n/slices/catalog";
import { chat } from "./i18n/slices/chat";
import { detail } from "./i18n/slices/detail";
import { flagships } from "./i18n/slices/flagships";
import { guide } from "./i18n/slices/guide";
import { home } from "./i18n/slices/home";
import { hud } from "./i18n/slices/hud";
import { persistence } from "./i18n/slices/persistence";
import { scene } from "./i18n/slices/scene";
import { shell } from "./i18n/slices/shell";

export type { Locale, MessageSlice };
export { LOCALE_IDS, LOCALE_META };

export const LOCALE_STORAGE_KEY = "openweights:locale";

/** `auto` follows the browser. A locale value is an explicit override. */
export type LocalePreference = "auto" | Locale;

const UA_LANG = /\b(?:lang|locale|language)[/:=]([a-z]{2})(?:[-_][a-z]{2,4})?\b/i;

export const messageSlices: { name: string; slice: MessageSlice }[] = [
  { name: "hud", slice: hud },
  { name: "shell", slice: shell },
  { name: "chat", slice: chat },
  { name: "home", slice: home },
  { name: "catalog", slice: catalog },
  { name: "detail", slice: detail },
  { name: "account", slice: account },
  { name: "guide", slice: guide },
  { name: "scene", slice: scene },
  { name: "persistence", slice: persistence },
  { name: "flagships", slice: flagships },
];

function buildDict(locale: Locale): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { slice } of messageSlices) Object.assign(out, slice[locale]);
  return out;
}

const DICTS: Record<Locale, Record<string, string>> = {
  en: buildDict("en"),
  fr: buildDict("fr"),
  de: buildDict("de"),
  zh: buildDict("zh"),
  "pt-br": buildDict("pt-br"),
  ja: buildDict("ja"),
};

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALE_IDS as readonly string[]).includes(value);
}

function applyDocumentLang(locale: Locale): void {
  if (typeof document === "undefined") return;
  document.documentElement.lang = LOCALE_META[locale].htmlLang;
}

/** First supported language in `tags`, or null. `zh-Hant`, `fr_FR`, `pt-BR`, `pt`, and `ja-JP` count. */
export function localeFromLanguageTags(tags: readonly string[]): Locale | null {
  for (const tag of tags) {
    const norm = String(tag ?? "")
      .trim()
      .toLowerCase()
      .replace(/_/g, "-");
    if (!norm) continue;
    if (isLocale(norm)) return norm;
    const base = norm.split("-")[0];
    if (base === "pt") return "pt-br";
    if (base && isLocale(base)) return base;
  }
  return null;
}

function browserLanguageTags(): string[] {
  if (typeof navigator === "undefined") return [];
  const tags: string[] = [];
  if (navigator.languages?.length) tags.push(...navigator.languages);
  else if (navigator.language) tags.push(navigator.language);
  const ua = navigator.userAgent || "";
  const match = ua.match(UA_LANG);
  if (match?.[1]) tags.push(match[1]);
  return tags;
}

/** Locale the browser would use when the preference is automatic. */
export function detectedLocale(): Locale {
  return localeFromLanguageTags(browserLanguageTags()) ?? "en";
}

function detectLocale(): Locale {
  return detectedLocale();
}

function readStoredPreference(): LocalePreference {
  try {
    const raw = globalThis.localStorage?.getItem(LOCALE_STORAGE_KEY);
    if (raw == null || raw === "" || raw === "auto") return "auto";
    return isLocale(raw) ? raw : "auto";
  } catch {
    return "auto";
  }
}

let currentPreference: LocalePreference | null = null;
let currentLocale: Locale | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of [...listeners]) fn();
}

function ensureLocale(): void {
  if (currentPreference !== null && currentLocale !== null) return;
  currentPreference = readStoredPreference();
  currentLocale = currentPreference === "auto" ? detectLocale() : currentPreference;
  applyDocumentLang(currentLocale);
}

/** `auto` when nothing is stored. An explicit locale is a user override. */
export function getLocalePreference(): LocalePreference {
  ensureLocale();
  return currentPreference ?? "auto";
}

export function getLocale(): Locale {
  ensureLocale();
  return currentLocale ?? "en";
}

export function setLocalePreference(preference: LocalePreference): void {
  if (preference !== "auto" && !isLocale(preference)) return;
  currentPreference = preference;
  currentLocale = preference === "auto" ? detectLocale() : preference;
  applyDocumentLang(currentLocale);
  try {
    if (preference === "auto") globalThis.localStorage?.removeItem(LOCALE_STORAGE_KEY);
    else globalThis.localStorage?.setItem(LOCALE_STORAGE_KEY, preference);
  } catch {
    /* storage unavailable — session-only switch */
  }
  notify();
}

export function setLocale(locale: Locale): void {
  if (!isLocale(locale)) return;
  setLocalePreference(locale);
}

/** Advance en → fr → de → zh → pt-br → ja → en. */
export function cycleLocale(): Locale {
  const i = LOCALE_IDS.indexOf(getLocale());
  const next = LOCALE_IDS[(i + 1) % LOCALE_IDS.length] ?? "en";
  setLocale(next);
  return next;
}

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  let out = template;
  for (const [name, value] of Object.entries(vars)) {
    out = out.split(`{${name}}`).join(String(value));
  }
  return out;
}

/**
 * Translate `key` in the active locale with English fallback, then the raw
 * key. `{name}` placeholders are replaced from `vars`.
 */
export function t(key: string, vars?: Record<string, string | number>): string {
  const locale = getLocale();
  const template = DICTS[locale][key] ?? DICTS.en[key] ?? key;
  return interpolate(template, vars);
}

/**
 * Plural form. Looks up `key.one` when count is 1, otherwise `key.other`.
 * Chinese and Japanese always use `key.other`. `{count}` is interpolated along with `vars`.
 */
export function tCount(
  key: string,
  count: number,
  vars?: Record<string, string | number>,
): string {
  const locale = getLocale();
  const form = locale === "zh" || locale === "ja" ? "other" : count === 1 ? "one" : "other";
  const dict = DICTS[locale];
  const template =
    dict[`${key}.${form}`] ??
    dict[`${key}.other`] ??
    DICTS.en[`${key}.${form}`] ??
    DICTS.en[`${key}.other`] ??
    DICTS.en[key] ??
    key;
  return interpolate(template, { ...vars, count });
}

/**
 * Subscribe to locale changes from cross-tab `storage` events and same-tab
 * `setLocale()` calls (the storage event only fires in other tabs).
 */
export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  const handler = (e: StorageEvent) => {
    if (e.key === LOCALE_STORAGE_KEY || e.key === null) {
      currentPreference = readStoredPreference();
      currentLocale = currentPreference === "auto" ? detectLocale() : currentPreference;
      applyDocumentLang(currentLocale);
      listener();
    }
  };
  globalThis.addEventListener?.("storage", handler);
  return () => {
    listeners.delete(listener);
    globalThis.removeEventListener?.("storage", handler);
  };
}

/** React hook: current locale, re-renders on locale switches. */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribeLocale, getLocale, getLocale);
}

/** `auto` or a pinned locale. Re-renders when the preference changes. */
export function useLocalePreference(): LocalePreference {
  return useSyncExternalStore(subscribeLocale, getLocalePreference, getLocalePreference);
}

/** Bound translator. Calling it subscribes the component to locale changes. */
export function useT(): (key: string, vars?: Record<string, string | number>) => string {
  const locale = useLocale();
  return useMemo(() => {
    return (key: string, vars?: Record<string, string | number>) => {
      void locale;
      return t(key, vars);
    };
  }, [locale]);
}

/** Set `document.title` and refresh it when the locale changes. */
export function usePageTitle(title: string): void {
  const locale = useLocale();
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.title = title;
  }, [title, locale]);
}

/** Test helper: reset the in-memory locale cache (does not touch storage). */
export function __resetLocaleCacheForTests(): void {
  currentPreference = null;
  currentLocale = null;
}
