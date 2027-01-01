import { describe, expect, it } from "vitest";
import type { ParsedModelEvent } from "@nostrface/core";
import type { Row } from "../src/lib/facets";
import {
  DECEMBER_2026_FLAGSHIPS,
  DECEMBER_DROP_DAYS,
  computeTimelapseSchedule,
  evaluateTimelapseFrame,
  flagshipVirtualLeafMass,
  resolveFlagshipShockwaves,
} from "../src/lib/flagshipDrops";
import { setLocale, t } from "../src/lib/i18n";

function mockRow(
  modelId: string,
  opts: {
    sizeGb?: number;
    seeders?: number;
    formats?: string[];
    quantization?: string;
    baseModel?: string;
    createdAt?: number;
    params?: string;
    license?: string;
  } = {},
): Row {
  const hash = modelId
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .padEnd(40, "a")
    .slice(0, 40);
  const seeders = opts.seeders ?? 5;
  const m: ParsedModelEvent = {
    event: {
      id: hash.padEnd(64, "0"),
      pubkey: "b".repeat(64),
      created_at: opts.createdAt ?? 1798000000,
      kind: 2003,
      tags: [],
      content: "",
      sig: "c".repeat(128),
    },
    type: "model",
    title: modelId.split("/")[1] ?? modelId,
    modelId,
    infoHashHex: hash,
    infoHashV2: hash.padEnd(64, "d"),
    totalSize: Math.round((opts.sizeGb ?? 40) * 1e9),
    files: [{ name: "model.safetensors", size: Math.round((opts.sizeGb ?? 40) * 1e9), sha256: "e".repeat(64) }],
    trackers: [],
    webseeds: [],
    formats: opts.formats ?? ["safetensors"],
    quantization: opts.quantization,
    baseModel: opts.baseModel,
    params: opts.params,
    license: opts.license,
  };
  return {
    m,
    health: {
      seeders,
      leechers: 1,
      health: seeders >= 10 ? "immortal" : seeders >= 3 ? "vulnerable" : "endangered",
      source: "tracker",
    },
  };
}

describe("Flagship Shockwaves & 3D Forest EoY Time-Lapse Engine", () => {
  it("defines all 13 December 2026 flagships across 12 labs and 10 drop days with 6/13 MIT or Apache-2.0", () => {
    expect(DECEMBER_2026_FLAGSHIPS).toHaveLength(13);
    expect(DECEMBER_DROP_DAYS).toEqual([1, 3, 14, 16, 17, 18, 23, 24, 26, 31]);
    const openCount = DECEMBER_2026_FLAGSHIPS.filter((f) => f.isOpenLicense).length;
    expect(openCount).toBe(6);
    const labs = new Set(DECEMBER_2026_FLAGSHIPS.map((f) => f.lab));
    expect(labs.size).toBe(12);
  });

  it("resolves 3-ring shockwaves (official base, runnable local quant, uncensored fork) and auto-discovers 2027 drops", () => {
    const rows: Row[] = [
      mockRow("Qwen/Qwen4-35B-A3B", { sizeGb: 70, seeders: 18 }),
      mockRow("unsloth/Qwen4-35B-A3B-GGUF", {
        sizeGb: 21,
        seeders: 14,
        formats: ["gguf"],
        quantization: "Q4_K_M",
        baseModel: "Qwen/Qwen4-35B-A3B",
      }),
      mockRow("OBLITERATUS/Qwen4-35B-A3B-OBLITERATED", {
        sizeGb: 70,
        seeders: 9,
        baseModel: "Qwen/Qwen4-35B-A3B",
      }),
      mockRow("mistralai/NemoChonk-Flash-422B-A24B-Preview", { sizeGb: 840, seeders: 6 }),
      mockRow("zai-org/GLM-5.4", { sizeGb: 1500, seeders: 11 }),
      mockRow("OpenUncensored/GLM-5.4-Uncensored", { sizeGb: 1500, seeders: 7 }),
      mockRow("inclusionAI/Ling-3.3-flash", { sizeGb: 1120, seeders: 4 }),
      mockRow("riverai-org/River-1-Base", { sizeGb: 5323, seeders: 8 }),
      mockRow("BrantleyRob/River-1-Base-NVFP4-MXFP8", {
        sizeGb: 2350,
        seeders: 5,
        baseModel: "riverai-org/River-1-Base",
      }),
      // Future Jan 2027 official lab drop auto-discovery
      mockRow("deepseek-ai/DeepSeek-V5-Base", {
        sizeGb: 680,
        seeders: 12,
        createdAt: Math.floor(Date.parse("2027-01-15T00:00:00Z") / 1000),
        params: "685B",
        license: "MIT",
      }),
    ];

    const shockwaves = resolveFlagshipShockwaves(rows);
    expect(shockwaves).toHaveLength(14); // 13 curated Dec 2026 + 1 auto-discovered Jan 2027

    const qwen = shockwaves.find((s) => s.spec.id === "qwen4-35b-a3b")!;
    expect(qwen.baseRow?.m.modelId).toBe("Qwen/Qwen4-35B-A3B");
    expect(qwen.runnableQuant?.row.m.modelId).toBe("unsloth/Qwen4-35B-A3B-GGUF");
    expect(qwen.runnableQuant?.command).toBe("nf run unsloth/Qwen4-35B-A3B-GGUF");
    expect(qwen.runnableQuant?.tier?.id).toBe("32g");
    expect(qwen.uncensoredFork?.m.modelId).toBe("OBLITERATUS/Qwen4-35B-A3B-OBLITERATED");
    expect(qwen.forkCount).toBe(2);

    const mistral = shockwaves.find((s) => s.spec.id === "mistral-5-flash")!;
    expect(mistral.baseRow?.m.modelId).toBe("mistralai/NemoChonk-Flash-422B-A24B-Preview");

    const glm = shockwaves.find((s) => s.spec.id === "glm-5.4")!;
    expect(glm.uncensoredFork?.m.modelId).toBe("OpenUncensored/GLM-5.4-Uncensored");

    const river = shockwaves.find((s) => s.spec.id === "river-1-base")!;
    expect(river.baseRow?.m.modelId).toBe("riverai-org/River-1-Base");
    expect(river.runnableQuant?.row.m.modelId).toBe("BrantleyRob/River-1-Base-NVFP4-MXFP8");

    const future = shockwaves[shockwaves.length - 1];
    expect(future.spec.displayName).toBe("DeepSeek-V5-Base");
    expect(future.spec.isOpenLicense).toBe(true);
  });

  it("elevates botanical tree mass for frontier flagships without altering synthetic small test models", () => {
    expect(flagshipVirtualLeafMass("Amazon-FMR/Ergo")).toBeGreaterThanOrEqual(12);
    expect(flagshipVirtualLeafMass("riverai-org/River-1-Base")).toBeGreaterThanOrEqual(15);
    expect(flagshipVirtualLeafMass("inclusionAI/Ling-3.3-flash")).toBeGreaterThanOrEqual(10);
    expect(flagshipVirtualLeafMass("lab/Qwen3")).toBe(1);
  });

  it("schedules 3D EoY time-lapse beats chronologically and transitions cleanly into Grand Finale", () => {
    const rows: Row[] = DECEMBER_2026_FLAGSHIPS.map((spec, idx) =>
      mockRow(spec.canonicalRepos[0], {
        sizeGb: spec.totalParamsB * 2,
        createdAt: 1796100000 + idx * 86400,
      }),
    );
    const shockwaves = resolveFlagshipShockwaves(rows);
    const treeInputs = rows.map((r, treeIdx) => ({
      treeIdx,
      rootLabel: r.m.modelId,
      memberModelIds: [r.m.modelId],
      memberHashes: [r.m.infoHashHex.toLowerCase()],
      earliestCreatedAt: r.m.event.created_at,
    }));

    const schedule = computeTimelapseSchedule(treeInputs, shockwaves);
    expect(schedule.beats).toHaveLength(13);
    expect(schedule.beats[0].shockwave.spec.id).toBe("ergo-1.0");
    expect(schedule.beats[11].shockwave.spec.id).toBe("ling-3.3-flash");
    expect(schedule.beats[12].shockwave.spec.id).toBe("river-1-base");

    const startEval = evaluateTimelapseFrame(schedule, 0.04);
    expect(startEval.isFinale).toBe(false);
    expect(startEval.unlockedCount).toBe(1);
    expect(startEval.activeBeat?.shockwave.spec.id).toBe("ergo-1.0");

    const finaleEval = evaluateTimelapseFrame(schedule, 0.95);
    expect(finaleEval.isFinale).toBe(true);
    expect(finaleEval.unlockedCount).toBe(13);
    expect(finaleEval.unlockedOpenLicenseCount).toBe(6);
    expect(finaleEval.currentDayOfMonth).toBe(31);
  });

  it("translates flagship and time-lapse strings across all 6 supported locales", () => {
    try {
      for (const locale of ["en", "fr", "de", "zh", "pt-br", "ja"] as const) {
        setLocale(locale);
        expect(t("flagship.deckTitle")).not.toBe("flagship.deckTitle");
        expect(t("timelapse.btn")).not.toBe("timelapse.btn");
        expect(t("timelapse.finaleTitle")).not.toBe("timelapse.finaleTitle");
      }
    } finally {
      setLocale("en");
    }
  });
});
