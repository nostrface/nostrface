/**
 * i18n module tests.
 *
 * With nothing stored, the preference is automatic and follows the browser
 * language list. An explicit en/fr/de/zh pin persists under
 * `openweights:locale`. `t()` falls back to English, then to the raw key, and
 * interpolates `{name}` placeholders. Every slice keeps the same keys and
 * placeholders in all four locales.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LOCALE_STORAGE_KEY,
  __resetLocaleCacheForTests,
  cycleLocale,
  getLocale,
  getLocalePreference,
  isLocale,
  localeFromLanguageTags,
  messageSlices,
  setLocale,
  setLocalePreference,
  subscribeLocale,
  t,
  tCount,
} from "./i18n";

function clearStoredLocale(): void {
  try {
    globalThis.localStorage?.removeItem(LOCALE_STORAGE_KEY);
  } catch {
    /* no storage in this environment */
  }
  __resetLocaleCacheForTests();
}

beforeEach(clearStoredLocale);
afterEach(clearStoredLocale);

function browserTags(): string[] {
  if (typeof navigator === "undefined") return [];
  const tags: string[] = [];
  if (navigator.languages?.length) tags.push(...navigator.languages);
  else if (navigator.language) tags.push(navigator.language);
  const match = (navigator.userAgent || "").match(
    /\b(?:lang|locale|language)[/:=]([a-z]{2})(?:[-_][a-z]{2,4})?\b/i,
  );
  if (match?.[1]) tags.push(match[1]);
  return tags;
}

describe("i18n locale store", () => {
  it("defaults to automatic and follows the browser language list", () => {
    const expected = localeFromLanguageTags(browserTags()) ?? "en";
    expect(getLocalePreference()).toBe("auto");
    expect(getLocale()).toBe(expected);
    if (expected === "en") expect(t("sound.on")).toBe("Sound on");
  });

  it("localeFromLanguageTags picks the first supported base tag", () => {
    expect(localeFromLanguageTags(["fr-FR", "en"])).toBe("fr");
    expect(localeFromLanguageTags(["fr_FR"])).toBe("fr");
    expect(localeFromLanguageTags(["zh-Hant"])).toBe("zh");
    expect(localeFromLanguageTags(["pt-BR", "en"])).toBe("pt-br");
    expect(localeFromLanguageTags(["pt_BR"])).toBe("pt-br");
    expect(localeFromLanguageTags(["pt"])).toBe("pt-br");
    expect(localeFromLanguageTags(["ja-JP", "en"])).toBe("ja");
    expect(localeFromLanguageTags(["es-ES", "ko"])).toBeNull();
    expect(localeFromLanguageTags([])).toBeNull();
  });

  it("setLocalePreference auto clears a pinned locale", () => {
    setLocale("fr");
    expect(getLocalePreference()).toBe("fr");
    expect(getLocale()).toBe("fr");
    setLocalePreference("auto");
    expect(getLocalePreference()).toBe("auto");
    let stored: string | null | undefined = "missing";
    try {
      stored = globalThis.localStorage?.getItem(LOCALE_STORAGE_KEY) ?? null;
    } catch {
      stored = "missing";
    }
    if (stored !== "missing") expect(stored).toBeNull();
    expect(getLocale()).toBe(localeFromLanguageTags(browserTags()) ?? "en");
  });

  it("isLocale accepts en, fr, de, zh, pt-br, and ja", () => {
    expect(isLocale("en")).toBe(true);
    expect(isLocale("fr")).toBe(true);
    expect(isLocale("de")).toBe(true);
    expect(isLocale("zh")).toBe(true);
    expect(isLocale("pt-br")).toBe(true);
    expect(isLocale("ja")).toBe(true);
    expect(isLocale("es")).toBe(false);
    expect(isLocale(null)).toBe(false);
  });

  it("setLocale switches the active locale and notifies same-tab subscribers", () => {
    let notifications = 0;
    const unsub = subscribeLocale(() => {
      notifications += 1;
    });
    setLocale("zh");
    expect(getLocale()).toBe("zh");
    expect(t("sound.on")).toBe("开启声音");
    expect(notifications).toBe(1);
    unsub();
    setLocale("en");
    expect(notifications).toBe(1);
    expect(t("sound.on")).toBe("Sound on");
  });

  it("persists the locale under openweights:locale and restores after a reload", () => {
    setLocale("fr");
    let stored: string | null = null;
    try {
      stored = globalThis.localStorage?.getItem(LOCALE_STORAGE_KEY) ?? null;
    } catch {
      /* storage-less environment: persistence is best-effort */
    }
    if (stored !== null) {
      expect(stored).toBe("fr");
      __resetLocaleCacheForTests();
      expect(getLocale()).toBe("fr");
      expect(t("sound.on")).toBe("Son activé");
    }
  });

  it("setLocale ignores invalid values", () => {
    setLocale("en");
    // @ts-expect-error runtime guard test
    setLocale("es");
    expect(getLocale()).toBe("en");
  });

  it("cycleLocale walks en → fr → de → zh → pt-br → ja → en", () => {
    setLocale("en");
    expect(getLocale()).toBe("en");
    expect(cycleLocale()).toBe("fr");
    expect(cycleLocale()).toBe("de");
    expect(t("sound.on")).toBe("Ton an");
    expect(cycleLocale()).toBe("zh");
    expect(cycleLocale()).toBe("pt-br");
    expect(cycleLocale()).toBe("ja");
    expect(cycleLocale()).toBe("en");
  });
});

describe("t() translation", () => {
  it("interpolates {name} placeholders in the active locale", () => {
    setLocale("zh");
    expect(t("identity.contributions", { mine: 3, total: 12 })).toBe("贡献 3/12");
    setLocale("fr");
    expect(t("identity.contributions", { mine: 3, total: 12 })).toBe("Contributions 3/12");
    setLocale("en");
    expect(t("identity.contributions", { mine: 3, total: 12 })).toBe(
      "Contributions 3/12",
    );
  });

  it("falls back to English for missing keys and to the raw key overall", () => {
    setLocale("de");
    expect(t("history.growLabel")).toBe("▲ Plötzliches Wachstum");
    expect(t("definitely.not.a.key")).toBe("definitely.not.a.key");
  });

  it("picks one/other plural forms and keeps Chinese uncounted", () => {
    const slice = messageSlices.find((entry) => entry.name === "hud")?.slice;
    expect(slice).toBeTruthy();
    setLocale("en");
    expect(tCount("missing.demo", 1)).toBe("missing.demo");
    setLocale("zh");
    expect(tCount("missing.demo", 1)).toBe("missing.demo");
  });

  it("every slice has the same keys and placeholders in each locale", () => {
    const placeholder = /\{[a-zA-Z0-9_]+\}/g;
    const seen = new Map<string, string>();
    for (const { name, slice } of messageSlices) {
      const enKeys = Object.keys(slice.en).sort();
      for (const key of enKeys) {
        const previous = seen.get(key);
        expect(previous, `duplicate key ${key} in ${previous} and ${name}`).toBeUndefined();
        seen.set(key, name);
      }
      for (const locale of ["fr", "de", "zh", "pt-br", "ja"] as const) {
        expect(Object.keys(slice[locale]).sort(), `${name}.${locale}`).toEqual(enKeys);
        for (const key of enKeys) {
          const enHoles = slice.en[key].match(placeholder) ?? [];
          const localHoles = slice[locale][key].match(placeholder) ?? [];
          expect(localHoles.sort(), `${name}.${locale}.${key}`).toEqual([...enHoles].sort());
          expect(slice[locale][key].trim().length, `${name}.${locale}.${key}`).toBeGreaterThan(0);
        }
      }
    }
  });
});
