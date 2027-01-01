import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  findGuide,
  GUIDE_CATEGORIES,
  GUIDES,
  HERO_MISSION_GOALS,
} from "../src/lib/guides";
import { localizeGuide } from "../src/lib/guideI18n";
import { setLocale } from "../src/lib/i18n";

describe("Operator Field Manual (16 dossiers)", () => {
  it("starts with fundamentals and contains 16 unique dossiers with sequential DOC codes", () => {
    const validCategories = new Set(
      GUIDE_CATEGORIES.filter((c) => c.id !== "all").map((c) => c.id),
    );
    const seenSlugs = new Set<string>();
    const seenCodes = new Set<string>();
    expect(GUIDES.length).toBeGreaterThanOrEqual(16);
    expect(GUIDES[0].slug).toBe("what-are-open-weights");
    expect(GUIDES[1].slug).toBe("why-decentralization");
    expect(GUIDES[2].slug).toBe("what-is-nostr");
    expect(GUIDES[3].slug).toBe("what-is-nsite");

    GUIDES.forEach((g, idx) => {
      const expectedCode = `DOC-${String(idx + 1).padStart(2, "0")}`;
      expect(g.docCode).toBe(expectedCode);
      expect(seenCodes.has(g.docCode)).toBe(false);
      seenCodes.add(g.docCode);

      expect(g.slug).toMatch(/^[a-z0-9-]+$/);
      expect(seenSlugs.has(g.slug)).toBe(false);
      seenSlugs.add(g.slug);

      expect(validCategories.has(g.category)).toBe(true);
      expect(g.title.trim().length).toBeGreaterThan(10);
      expect(g.summary.trim().length).toBeGreaterThan(20);
      expect(g.oneLiner.trim().length).toBeGreaterThan(8);
      expect(g.highlights.length).toBeGreaterThanOrEqual(3);
      expect(g.steps.length).toBeGreaterThanOrEqual(2);
      expect(g.cta.to.startsWith("/")).toBe(true);
    });
  });

  it("wires every hero mission goal to a real dossier", () => {
    expect(HERO_MISSION_GOALS.length).toBeGreaterThanOrEqual(6);
    for (const goal of HERO_MISSION_GOALS) {
      const match = findGuide(goal.slug);
      expect(match).not.toBeNull();
      expect(match?.docCode).toBe(goal.docCode);
    }
  });

  it("finds dossiers case-insensitively, supports tor-opsec alias, and returns null for unknown slugs", () => {
    const doc01 = findGuide("what-are-open-weights");
    expect(doc01?.docCode).toBe("DOC-01");
    expect(doc01?.steps[1].callout?.body).toContain("35B-A3B");
    expect(doc01?.steps[1].callout?.body).toContain("-00001-of-00003.gguf");
    expect(doc01?.quickRef).toHaveLength(7);
    expect(findGuide("quickstart")?.docCode).toBe("DOC-05");
    expect(findGuide("  QUICKSTART ")?.slug).toBe("quickstart");
    expect(findGuide("tor-opsec")?.slug).toBe("relay-mirror");
    expect(findGuide("non-existent-guide")).toBeNull();
    expect(findGuide(undefined)).toBeNull();
  });

  it("keeps every dossier slug registered in worker.ts SSR metadata", () => {
    const workerSrc = readFileSync(resolve(__dirname, "../worker.ts"), "utf8");
    for (const g of GUIDES) {
      expect(
        workerSrc.includes(`"${g.slug}":`) || workerSrc.includes(`${g.slug}:`),
      ).toBe(true);
    }
  });

  it("documents NKIP-0002 Monero Xaps and nkips.org across DOC-14, DOC-17, Hero Mission Goals, and all 6 locales", () => {
    const zapsGuide = findGuide("zaps-bounties");
    expect(zapsGuide).not.toBeNull();
    expect(zapsGuide?.title).toContain("NKIP-0002");
    expect(zapsGuide?.summary).toContain("nkips.org");
    expect(zapsGuide?.steps).toHaveLength(3);
    expect(zapsGuide?.steps[2].commands?.[0].cmd).toBe("https://nkips.org");
    expect(zapsGuide?.steps[2].body).toContain("https://nkips.org/nkip-0002/");

    const labGuide = findGuide("lab-self-publishing");
    expect(labGuide?.highlights.join(" ")).toContain("NKIP-0002");
    expect(labGuide?.steps[1].commands?.[1].cmd).toContain("--xmr");
    expect(labGuide?.steps[1].commands?.[1].note).toContain("nkips.org");

    const zapsHero = HERO_MISSION_GOALS.find((g) => g.id === "zaps");
    expect(zapsHero?.badges.map((b) => b.label)).toContain("NKIP-0002 XAPS");
    expect(zapsHero?.badges.map((b) => b.label)).toContain("NKIPS.ORG");

    try {
      for (const locale of ["en", "fr", "de", "zh", "pt-br", "ja"] as const) {
        setLocale(locale);
        const localized = localizeGuide(zapsGuide!);
        expect(localized.title).toContain("NKIP-0002");
        expect(localized.summary).toContain("nkips.org");
        expect(localized.steps[2].body).toContain("https://nkips.org");
        expect(localized.steps[2].body).toContain("https://nkips.org/nkip-0002/");
      }
    } finally {
      setLocale("en");
    }
  });

  it("includes Windows PowerShell install.ps1 and fixes non-existent install-go.sh across DOC-05 and DOC-18", () => {
    const quickstart = findGuide("quickstart");
    expect(quickstart).not.toBeNull();
    const rustCmds = quickstart?.steps[0].tabs?.[0].commands.map((c) => c.cmd) ?? [];
    const goCmds = quickstart?.steps[0].tabs?.[1].commands.map((c) => c.cmd) ?? [];
    expect(rustCmds).toContain("irm https://nostrface.co/install.ps1 | iex");
    expect(goCmds.some((c) => c.includes("install.ps1"))).toBe(true);
    expect(goCmds.some((c) => c.includes("install-go.sh"))).toBe(false);

    const beginners = findGuide("beginners");
    expect(beginners?.steps[3].commands?.[0].cmd).toBe(
      "irm https://nostrface.co/install.ps1 | iex",
    );
  });

  it("documents /api/catalog.jsonl in DOC-15 (lineage-3d-api) across all 6 locales", () => {
    const apiGuide = findGuide("lineage-3d-api");
    expect(apiGuide).not.toBeNull();
    const cmds = apiGuide?.steps[1].commands?.map((c) => c.cmd) ?? [];
    expect(cmds).toContain("curl -fsSL https://nostrface.co/api/catalog.jsonl");

    try {
      for (const locale of ["en", "fr", "de", "zh", "pt-br", "ja"] as const) {
        setLocale(locale);
        const localized = localizeGuide(apiGuide!);
        expect(localized.summary).toContain("catalog.jsonl");
        expect(localized.steps[1].commands).toHaveLength(4);
        expect(localized.steps[1].commands?.[1].label).toContain("NDJSON");
      }
    } finally {
      setLocale("en");
    }
  });
});
