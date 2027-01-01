/**
 * Flagship Drops & 3-Ring Ecosystem Shockwaves Engine.
 *
 * Powers:
 *   1. The 3D Botanical Forest EoY Time-Lapse (`/discover/3d?timelapse=1`) —
 *      choreographing tree eruptions, canopy branch blooms, ground shockwave
 *      rings, and camera sweeps across the Month of Open Weights.
 *   2. The Flagship Shockwaves Deck on `/` (`Home.tsx`) and
 *      `/trending?mode=flagships` (`Trending.tsx`) — bundling each frontier lab
 *      drop with its 3-ring community shockwave:
 *        Ring 1: Official Base Checkpoint (BEP-52 + Schnorr-signed)
 *        Ring 2: Best Runnable Local Quant ("Fits Your Rig" + `nf run`)
 *        Ring 3: Uncensored / Abliterated Fork ("Open weights are free speech")
 */
import type { ParsedModelEvent } from "@nostrface/core";
import type { Row } from "./facets";
import { downloadCommandFor } from "./format";
import { minHardwareTierFor, type HardwareTier } from "./hardware";
import { classifyLineageRole, normalizeModelRef } from "./lineage";
import { inspectManifestSecurity } from "./manifestSecurity";

export interface FlagshipDropSpec {
  id: string;
  dateIso: string;
  dayOfMonth: number;
  dateLabel: string;
  displayName: string;
  lab: string;
  archSummary: string;
  /** Total parameters in billions (e.g. 1100 for 1.1T, 560 for 560B). */
  totalParamsB: number;
  /** Active parameters per token in billions (equals totalParamsB for dense). */
  activeParamsB: number;
  isMoe: boolean;
  scaleLabel: string;
  activeLabel: string;
  contextLabel: string;
  licenseLabel: string;
  isOpenLicense: boolean;
  isNew?: boolean;
  /** Canonical official `org/repo` candidates (lowercase). */
  canonicalRepos: readonly string[];
  /** Lowercase substring tokens identifying community quants & forks of this drop. */
  shockwaveTokens: readonly string[];
}

export interface RunnableQuantMatch {
  row: Row;
  tier: HardwareTier | null;
  isGguf: boolean;
  command: string;
}

export interface FlagshipShockwave {
  spec: FlagshipDropSpec;
  baseRow: Row | null;
  runnableQuant: RunnableQuantMatch | null;
  uncensoredFork: Row | null;
  derivatives: Row[];
  forkCount: number;
  quantCount: number;
  uncensoredCount: number;
  totalSeeders: number;
  totalBytes: number;
  pickleSafe: boolean;
}

const UNCENSORED_FORK_RE =
  /\b(uncensored|abliterated|obliterated|obliteratus|heretic|lorablated|refusal[-_]?direction|derisked)\b/i;

const RUNNABLE_QUANT_RE =
  /(?:^|[-_./])(?:gguf|mlx|awq|gptq|exl2|exl3|fp8|mxfp8|nvfp4|mxfp4|int4|int8|q4_k|q5_k|q6_k|q8_0|iq4)(?:$|[-_./])/i;

const OFFICIAL_FRONTIER_ORGS = new Set([
  "amazon-fmr",
  "qwen",
  "deepseek-ai",
  "perplexity-ai",
  "mistralai",
  "meta-models",
  "meta-llama",
  "primeintellect",
  "nvidia",
  "zai-org",
  "tencent",
  "inclusionai",
  "riverai-org",
  "google",
  "openai",
  "allenai",
  "moonshotai",
  "minimaxai",
  "xai-org",
  "stepfun-ai",
  "bytedance-seed",
]);

/**
 * December 2026 — "Month of Open Weights" (13 frontier flagships, 12 labs,
 * 100% 1M-token context, 6/13 MIT or Apache-2.0, capped by 2.66T River-1-Base).
 */
export const DECEMBER_2026_FLAGSHIPS: readonly FlagshipDropSpec[] = [
  {
    id: "ergo-1.0",
    dateIso: "2026-12-01",
    dayOfMonth: 1,
    dateLabel: "DEC 01",
    displayName: "Ergo 1.0",
    lab: "Amazon FMR",
    archSummary: "1.1T total · 55B active",
    totalParamsB: 1100,
    activeParamsB: 55,
    isMoe: true,
    scaleLabel: "1.1T",
    activeLabel: "55B active",
    contextLabel: "1M",
    licenseLabel: "CUSTOM",
    isOpenLicense: false,
    canonicalRepos: ["amazon-fmr/ergo"],
    shockwaveTokens: ["amazon-fmr/ergo", "/ergo-1", "ergo-gguf", "ergo-abliterated"],
  },
  {
    id: "qwen4-35b-a3b",
    dateIso: "2026-12-03",
    dayOfMonth: 3,
    dateLabel: "DEC 03",
    displayName: "Qwen4-35B-A3B",
    lab: "Alibaba Qwen",
    archSummary: "35B MoE · 3B active",
    totalParamsB: 35,
    activeParamsB: 3,
    isMoe: true,
    scaleLabel: "35B",
    activeLabel: "3B active",
    contextLabel: "1M",
    licenseLabel: "APACHE 2.0",
    isOpenLicense: true,
    canonicalRepos: ["qwen/qwen4-35b-a3b"],
    shockwaveTokens: ["qwen4-35b-a3b", "qwen4-35b"],
  },
  {
    id: "deepseek-v4.1-flash-1214",
    dateIso: "2026-12-14",
    dayOfMonth: 14,
    dateLabel: "DEC 14",
    displayName: "DeepSeek-V4.1-Flash-1214",
    lab: "DeepSeek",
    archSummary: "552B MoE · 16B active",
    totalParamsB: 552,
    activeParamsB: 16,
    isMoe: true,
    scaleLabel: "552B",
    activeLabel: "16B active",
    contextLabel: "1M",
    licenseLabel: "MIT",
    isOpenLicense: true,
    canonicalRepos: [
      "deepseek-ai/deepseek-v4.1-flash-1214",
      "deepseek-ai/deepseek-v4.1-flash",
    ],
    shockwaveTokens: ["deepseek-v4.1-flash"],
  },
  {
    id: "hydra-1-flash",
    dateIso: "2026-12-16",
    dayOfMonth: 16,
    dateLabel: "DEC 16",
    displayName: "Hydra 1 Flash",
    lab: "Perplexity",
    archSummary: "321B MoE · Multi-agent RL",
    totalParamsB: 321,
    activeParamsB: 32,
    isMoe: true,
    scaleLabel: "321B",
    activeLabel: "Multi-agent RL",
    contextLabel: "1M",
    licenseLabel: "MIT",
    isOpenLicense: true,
    canonicalRepos: ["perplexity-ai/hydra-1-flash"],
    shockwaveTokens: ["hydra-1-flash", "perplexity-ai/hydra"],
  },
  {
    id: "mistral-5-flash",
    dateIso: "2026-12-17",
    dayOfMonth: 17,
    dateLabel: "DEC 17",
    displayName: "Mistral 5 Flash",
    lab: "Mistral × NV",
    archSummary: "422B MoE · 24B active",
    totalParamsB: 422,
    activeParamsB: 24,
    isMoe: true,
    scaleLabel: "422B",
    activeLabel: "24B active",
    contextLabel: "1M",
    licenseLabel: "MISTRAL 5",
    isOpenLicense: false,
    canonicalRepos: [
      "mistralai/nemochonk-flash-422b-a24b-preview",
      "mistralai/mistral-5-flash",
    ],
    shockwaveTokens: ["nemochonk-flash", "mistral-5-flash"],
  },
  {
    id: "mistral-5-nano",
    dateIso: "2026-12-17",
    dayOfMonth: 17,
    dateLabel: "DEC 17",
    displayName: "Mistral 5 Nano",
    lab: "Mistral × NV",
    archSummary: "95B MoE · 6.7B active",
    totalParamsB: 95,
    activeParamsB: 6.7,
    isMoe: true,
    scaleLabel: "95B",
    activeLabel: "6.7B active",
    contextLabel: "1M",
    licenseLabel: "MISTRAL 5",
    isOpenLicense: false,
    canonicalRepos: [
      "mistralai/nemochonk-nano-95b-a7b-preview",
      "mistralai/mistral-5-nano",
    ],
    shockwaveTokens: ["nemochonk-nano", "mistral-5-nano"],
  },
  {
    id: "muse-glimmer-1.5",
    dateIso: "2026-12-18",
    dayOfMonth: 18,
    dateLabel: "DEC 18",
    displayName: "Muse Glimmer 1.5",
    lab: "Meta",
    archSummary: "29.8B Dense VL · On-device",
    totalParamsB: 29.8,
    activeParamsB: 29.8,
    isMoe: false,
    scaleLabel: "30B",
    activeLabel: "29.8B Dense VL",
    contextLabel: "1M",
    licenseLabel: "APACHE 2.0",
    isOpenLicense: true,
    canonicalRepos: ["meta-models/muse-glimmer-1.5-30b"],
    shockwaveTokens: ["muse-glimmer-1.5"],
  },
  {
    id: "intellect-4",
    dateIso: "2026-12-18",
    dayOfMonth: 18,
    dateLabel: "DEC 18",
    displayName: "INTELLECT-4",
    lab: "Prime Intel.",
    archSummary: "284B MoE · 13B active",
    totalParamsB: 284,
    activeParamsB: 13,
    isMoe: true,
    scaleLabel: "284B",
    activeLabel: "13B active",
    contextLabel: "1M",
    licenseLabel: "MIT",
    isOpenLicense: true,
    canonicalRepos: ["primeintellect/intellect-4"],
    shockwaveTokens: ["intellect-4"],
  },
  {
    id: "nemotron-cascade-3",
    dateIso: "2026-12-18",
    dayOfMonth: 18,
    dateLabel: "DEC 18",
    displayName: "Nemotron Cascade-3",
    lab: "NVIDIA",
    archSummary: "30B MoE · 3B active",
    totalParamsB: 30,
    activeParamsB: 3,
    isMoe: true,
    scaleLabel: "30B",
    activeLabel: "3B active",
    contextLabel: "1M",
    licenseLabel: "OPENMDW-1.1",
    isOpenLicense: false,
    canonicalRepos: ["nvidia/nemotron-labs-cascade-3-30b-a3b"],
    shockwaveTokens: ["cascade-3-30b", "nemotron-labs-cascade-3"],
  },
  {
    id: "glm-5.4",
    dateIso: "2026-12-23",
    dayOfMonth: 23,
    dateLabel: "DEC 23",
    displayName: "GLM-5.4",
    lab: "Z.ai",
    archSummary: "754B MoE · Full weights",
    totalParamsB: 754,
    activeParamsB: 75,
    isMoe: true,
    scaleLabel: "754B",
    activeLabel: "Full weights",
    contextLabel: "1M",
    licenseLabel: "GLM-5.4 LIC",
    isOpenLicense: false,
    canonicalRepos: ["zai-org/glm-5.4"],
    shockwaveTokens: ["glm-5.4"],
  },
  {
    id: "hy4.1-flash",
    dateIso: "2026-12-24",
    dayOfMonth: 24,
    dateLabel: "DEC 24",
    displayName: "Hy4.1-flash",
    lab: "Tencent",
    archSummary: "220B MoE · 12B active",
    totalParamsB: 220,
    activeParamsB: 12,
    isMoe: true,
    scaleLabel: "220B",
    activeLabel: "12B active",
    contextLabel: "1M",
    licenseLabel: "HY v1.0",
    isOpenLicense: false,
    canonicalRepos: ["tencent/hy4.1-flash"],
    shockwaveTokens: ["hy4.1-flash", "hy-4.1-flash"],
  },
  {
    id: "ling-3.3-flash",
    dateIso: "2026-12-26",
    dayOfMonth: 26,
    dateLabel: "DEC 26",
    displayName: "Ling-3.3-flash",
    lab: "Ant Group",
    archSummary: "560B MoE · 25B active · VL",
    totalParamsB: 560,
    activeParamsB: 25,
    isMoe: true,
    scaleLabel: "560B",
    activeLabel: "25B active · VL",
    contextLabel: "1M",
    licenseLabel: "MIT",
    isOpenLicense: true,
    canonicalRepos: ["inclusionai/ling-3.3-flash"],
    shockwaveTokens: ["ling-3.3-flash"],
  },
  {
    id: "river-1-base",
    dateIso: "2026-12-31",
    dayOfMonth: 31,
    dateLabel: "DEC 31",
    displayName: "River-1-Base",
    lab: "River AI",
    archSummary: "2.66T MoE · 52.8B active · Engram",
    totalParamsB: 2660,
    activeParamsB: 52.8,
    isMoe: true,
    scaleLabel: "2.66T",
    activeLabel: "52.8B active",
    contextLabel: "1M",
    licenseLabel: "RIVER LIC",
    isOpenLicense: false,
    isNew: true,
    canonicalRepos: ["riverai-org/river-1-base"],
    shockwaveTokens: ["river-1-base", "riverai-org/river-1"],
  },
] as const;

export const DECEMBER_DROP_DAYS: readonly number[] = Array.from(
  new Set(DECEMBER_2026_FLAGSHIPS.map((f) => f.dayOfMonth)),
).sort((a, b) => a - b);

const CANONICAL_FLAGSHIP_BY_REPO = new Map<string, FlagshipDropSpec>();
for (const spec of DECEMBER_2026_FLAGSHIPS) {
  for (const repo of spec.canonicalRepos) {
    CANONICAL_FLAGSHIP_BY_REPO.set(repo.toLowerCase(), spec);
  }
}

export function findCuratedFlagshipSpec(modelId: string): FlagshipDropSpec | null {
  const norm = normalizeModelRef(modelId);
  if (!norm) return null;
  return CANONICAL_FLAGSHIP_BY_REPO.get(norm) ?? null;
}

/**
 * Botanical mass floor for frontier flagship checkpoints in the 3D Forest.
 * Ensures a brand-new 1.1T `Ergo` or 560B `Ling-3.3-flash` with 1 archive
 * grows as a towering inner-grove landmark tree rather than a 1-meter sapling,
 * while leaving small or synthetic single-node models untouched (`1`).
 */
export function flagshipVirtualLeafMass(
  modelId: string,
  totalSizeBytes?: number,
): number {
  const spec = findCuratedFlagshipSpec(modelId);
  if (spec) {
    if (spec.totalParamsB >= 2000) return 15;
    if (spec.totalParamsB >= 700) return 13;
    if (spec.totalParamsB >= 400) return 11;
    if (spec.totalParamsB >= 200) return 8;
    return 6;
  }
  if (
    typeof totalSizeBytes === "number" &&
    Number.isFinite(totalSizeBytes) &&
    totalSizeBytes >= 180 * 1e9
  ) {
    return 7;
  }
  return 1;
}

export function isUncensoredArchive(m: Pick<ParsedModelEvent, "modelId" | "title">): boolean {
  return UNCENSORED_FORK_RE.test(`${m.modelId} ${m.title}`);
}

export function isRunnableQuantArchive(m: ParsedModelEvent): boolean {
  if (m.type === "dataset") return false;
  const fmts = (m.formats ?? []).map((f) => f.toLowerCase());
  if (fmts.some((f) => ["gguf", "mlx", "awq", "gptq", "exl2", "exl3"].includes(f))) {
    return true;
  }
  if (m.quantization && !/^(bf16|fp16|f16|fp32|f32)$/i.test(m.quantization.trim())) {
    return true;
  }
  return RUNNABLE_QUANT_RE.test(m.modelId);
}

function isGgufArchive(m: ParsedModelEvent): boolean {
  return (
    (m.formats ?? []).some((f) => f.toLowerCase() === "gguf") ||
    /(?:^|[-_.])gguf(?:$|[-_.])/i.test(m.modelId)
  );
}

function rowSwarmScore(r: Row): number {
  return r.health.seeders * 100 + r.health.leechers * 10 + (r.m.infoHashV2 ? 5 : 0);
}

const CONSUMER_TIER_BONUS: Record<string, number> = {
  "16g": 60,
  "32g": 75, // sweet spot for consumer GPUs & Apple Silicon
  "96g": 55,
  "128g": 45,
  "256g": 25,
  datacenter: 5,
};

function quantCandidateScore(r: Row): number {
  const tier = minHardwareTierFor(r.m);
  const tierBonus = tier ? (CONSUMER_TIER_BONUS[tier.id] ?? 0) : 0;
  const ggufBonus = isGgufArchive(r.m) ? 35 : 0;
  const uncensoredPenalty = isUncensoredArchive(r.m) ? -8 : 0; // keep Ring 2 focused on faithful quant when available
  return tierBonus + ggufBonus + uncensoredPenalty + Math.min(80, r.health.seeders * 8);
}

function matchesShockwave(m: ParsedModelEvent, spec: FlagshipDropSpec): boolean {
  const normId = normalizeModelRef(m.modelId);
  const normBase = normalizeModelRef(m.baseModel);
  for (const canonical of spec.canonicalRepos) {
    if (normId === canonical || normBase === canonical) return true;
  }
  const hay = `${normId} ${normBase}`;
  return spec.shockwaveTokens.some((tok) => hay.includes(tok));
}

const POST_DEC_2026_CUTOFF_SEC = Math.floor(Date.parse("2027-01-01T00:00:00Z") / 1000);
const MONTHS_SHORT = [
  "JAN",
  "FEB",
  "MAR",
  "APR",
  "MAY",
  "JUN",
  "JUL",
  "AUG",
  "SEP",
  "OCT",
  "NOV",
  "DEC",
] as const;

function parseParamsBillionsTag(raw: string | undefined, totalSize: number): number {
  if (raw) {
    const m = raw.trim().match(/^(\d+(?:\.\d+)?)\s*([tbm])$/i);
    if (m) {
      const val = Number(m[1]);
      const unit = m[2].toLowerCase();
      if (Number.isFinite(val) && val > 0) {
        if (unit === "t") return val * 1000;
        if (unit === "b") return val;
        return val / 1000;
      }
    }
  }
  // Estimate ~2 bytes/param for BF16/FP16 safetensors
  return Math.max(10, Math.round(totalSize / 2e9));
}

/**
 * Auto-discovers brand-new official frontier lab base checkpoints archived after
 * Dec 26, 2026 so the Flagship Shockwaves feed stays fresh in 2027+ without manual edits.
 */
function discoverFutureFlagshipSpecs(rows: readonly Row[]): FlagshipDropSpec[] {
  const seenRepos = new Set<string>(CANONICAL_FLAGSHIP_BY_REPO.keys());
  const out: FlagshipDropSpec[] = [];

  for (const r of rows) {
    const m = r.m;
    if (m.type !== "model") continue;
    if ((m.event?.created_at ?? 0) < POST_DEC_2026_CUTOFF_SEC) continue;
    if (m.totalSize < 25 * 1e9) continue;
    const norm = normalizeModelRef(m.modelId);
    if (!norm || seenRepos.has(norm)) continue;
    const slash = norm.indexOf("/");
    if (slash <= 0) continue;
    const org = norm.slice(0, slash);
    if (!OFFICIAL_FRONTIER_ORGS.has(org)) continue;
    if (classifyLineageRole(m, false) !== "base") continue;
    if (isRunnableQuantArchive(m) || isUncensoredArchive(m)) continue;

    seenRepos.add(norm);
    const dt = new Date((m.event?.created_at ?? 0) * 1000);
    const monthLabel = MONTHS_SHORT[dt.getUTCMonth()] ?? "NEW";
    const day = dt.getUTCDate();
    const paramsB = parseParamsBillionsTag(m.params, m.totalSize);
    const scaleLabel =
      paramsB >= 1000 ? `${(paramsB / 1000).toFixed(1)}T` : `${Math.round(paramsB)}B`;
    const licRaw = (m.license ?? "CUSTOM").trim().toUpperCase();
    const isOpen = /\b(MIT|APACHE)\b/i.test(licRaw);
    const repoSlug = norm.slice(slash + 1);

    out.push({
      id: `auto-${norm.replace(/[^a-z0-9.-]+/g, "-")}`,
      dateIso: dt.toISOString().slice(0, 10),
      dayOfMonth: day,
      dateLabel: `${monthLabel} ${String(day).padStart(2, "0")}`,
      displayName: m.title || repoSlug,
      lab: m.modelId.split("/")[0] || org,
      archSummary: `${scaleLabel} · Official Base`,
      totalParamsB: paramsB,
      activeParamsB: paramsB,
      isMoe: /moe|-a\d+b\b/i.test(m.modelId),
      scaleLabel,
      activeLabel: scaleLabel,
      contextLabel: "128K+",
      licenseLabel: licRaw.slice(0, 14),
      isOpenLicense: isOpen,
      isNew: true,
      canonicalRepos: [norm],
      shockwaveTokens: [repoSlug.length >= 6 ? repoSlug : norm],
    });
  }

  out.sort((a, b) => a.dateIso.localeCompare(b.dateIso));
  return out;
}

/**
 * Resolve all flagship drops and their 3-ring ecosystem shockwaves in one pass.
 * Returned in chronological order (`DEC 01` -> `DEC 26` -> future drops); UI views
 * can reverse when displaying newest-first.
 */
export function resolveFlagshipShockwaves(rows: readonly Row[]): FlagshipShockwave[] {
  const modelRows = rows.filter((r) => r.m.type !== "dataset");
  const allSpecs: FlagshipDropSpec[] = [
    ...DECEMBER_2026_FLAGSHIPS,
    ...discoverFutureFlagshipSpecs(modelRows),
  ];

  // Deduplicate rows by lowercase modelId (prefer healthiest swarm)
  const byRepo = new Map<string, Row>();
  for (const r of modelRows) {
    const key = normalizeModelRef(r.m.modelId);
    if (!key) continue;
    const prev = byRepo.get(key);
    if (
      !prev ||
      rowSwarmScore(r) > rowSwarmScore(prev) ||
      (rowSwarmScore(r) === rowSwarmScore(prev) &&
        (r.m.event?.created_at ?? 0) > (prev.m.event?.created_at ?? 0))
    ) {
      byRepo.set(key, r);
    }
  }
  const uniqueRows = Array.from(byRepo.values());

  return allSpecs.map((spec) => {
    let baseRow: Row | null = null;
    for (const canonical of spec.canonicalRepos) {
      const hit = byRepo.get(canonical);
      if (hit) {
        baseRow = hit;
        break;
      }
    }

    const matched = uniqueRows.filter((r) => matchesShockwave(r.m, spec));
    if (!baseRow && matched.length > 0) {
      const baseCandidates = matched
        .filter((r) => !isRunnableQuantArchive(r.m) && !isUncensoredArchive(r.m))
        .sort((a, b) => b.m.totalSize - a.m.totalSize || rowSwarmScore(b) - rowSwarmScore(a));
      baseRow = baseCandidates[0] ?? matched[0];
    }

    const baseKey = baseRow ? normalizeModelRef(baseRow.m.modelId) : "";
    const derivatives = matched
      .filter((r) => normalizeModelRef(r.m.modelId) !== baseKey)
      .sort((a, b) => rowSwarmScore(b) - rowSwarmScore(a) || b.m.totalSize - a.m.totalSize);

    const quantRows = derivatives.filter((r) => isRunnableQuantArchive(r.m));
    const uncensoredRows = derivatives.filter((r) => isUncensoredArchive(r.m));

    const bestQuantRow =
      [...quantRows].sort(
        (a, b) => quantCandidateScore(b) - quantCandidateScore(a) || rowSwarmScore(b) - rowSwarmScore(a),
      )[0] ?? null;

    const runnableQuant: RunnableQuantMatch | null = bestQuantRow
      ? {
          row: bestQuantRow,
          tier: minHardwareTierFor(bestQuantRow.m),
          isGguf: isGgufArchive(bestQuantRow.m),
          command: isGgufArchive(bestQuantRow.m)
            ? `nf run ${bestQuantRow.m.modelId}`
            : downloadCommandFor(bestQuantRow.m, true),
        }
      : null;

    const uncensoredFork =
      [...uncensoredRows].sort(
        (a, b) => rowSwarmScore(b) - rowSwarmScore(a) || b.m.totalSize - a.m.totalSize,
      )[0] ?? null;

    let totalSeeders = baseRow ? baseRow.health.seeders : 0;
    let totalBytes = baseRow ? baseRow.m.totalSize : 0;
    for (const d of derivatives) {
      totalSeeders += d.health.seeders;
      totalBytes += d.m.totalSize;
    }

    const pickleSafe = baseRow
      ? inspectManifestSecurity(baseRow.m.files ?? []).pickleFiles.length === 0
      : true;

    return {
      spec,
      baseRow,
      runnableQuant,
      uncensoredFork,
      derivatives,
      forkCount: derivatives.length,
      quantCount: quantRows.length,
      uncensoredCount: uncensoredRows.length,
      totalSeeders,
      totalBytes,
      pickleSafe,
    };
  });
}

/* =========================================================================
 * 3D Forest EoY Time-Lapse Schedule & Botanical Growth Curve Engine
 * ========================================================================= */

export interface TimelapseTreeInput {
  treeIdx: number;
  rootLabel: string;
  memberModelIds: readonly string[];
  memberHashes: readonly string[];
  earliestCreatedAt: number;
}

export interface TimelapseBeat {
  beatIndex: number;
  treeIdx: number;
  shockwave: FlagshipShockwave;
  /** Normalized timeline position in [0..1] when this flagship erupts. */
  eruptAt: number;
  /** Normalized timeline position when camera transitions to next beat. */
  holdUntil: number;
}

export interface TimelapseSchedule {
  beats: readonly TimelapseBeat[];
  /** Per-tree birth timestamp in [0..1], indexed by `treeIdx`. */
  treeBirthAt: Float32Array;
  /** Set of flagship `treeIdx` values for spotlight halo/shockwave ring FX. */
  flagshipTreeSet: ReadonlySet<number>;
  /** Start of the Grand Finale wide-forest panoramic pullback. */
  finaleStart: number;
}

export interface TimelapseFrameEvaluation {
  playhead: number;
  isFinale: boolean;
  activeBeat: TimelapseBeat | null;
  unlockedCount: number;
  totalFlagships: number;
  unlockedOpenLicenseCount: number;
  unlockedParamsB: number;
  unlockedBytes: number;
  currentDayOfMonth: number;
}

const BEAT_SPAN_START = 0.03;
const BEAT_SPAN_END = 0.85;
const FINALE_START = 0.88;

export function computeTimelapseSchedule(
  trees: readonly TimelapseTreeInput[],
  shockwaves: readonly FlagshipShockwave[],
): TimelapseSchedule {
  const treeCount = trees.length;
  const treeBirthAt = new Float32Array(treeCount);
  const flagshipTreeSet = new Set<number>();
  const assignedTreeToBeat = new Map<number, number>();

  // 1. Match chronological flagships to their physical 3D tree in `data.trees`
  const matchedPairs: { shockwave: FlagshipShockwave; treeIdx: number }[] = [];
  for (const sw of shockwaves) {
    const baseHash = sw.baseRow?.m.infoHashHex.toLowerCase() ?? "";
    let hitIdx = -1;

    if (baseHash) {
      const byHash = trees.find((t) => t.memberHashes.includes(baseHash));
      if (byHash) hitIdx = byHash.treeIdx;
    }
    if (hitIdx < 0) {
      const canonicals = sw.spec.canonicalRepos;
      const byRepo = trees.find((t) => {
        const rootNorm = normalizeModelRef(t.rootLabel);
        if (canonicals.includes(rootNorm)) return true;
        return t.memberModelIds.some((id) => canonicals.includes(normalizeModelRef(id)));
      });
      if (byRepo) hitIdx = byRepo.treeIdx;
    }
    if (hitIdx < 0) {
      const byToken = trees.find((t) => {
        const hay = `${normalizeModelRef(t.rootLabel)} ${t.memberModelIds.map(normalizeModelRef).join(" ")}`;
        return sw.spec.shockwaveTokens.some((tok) => hay.includes(tok));
      });
      if (byToken) hitIdx = byToken.treeIdx;
    }

    if (hitIdx >= 0) {
      matchedPairs.push({ shockwave: sw, treeIdx: hitIdx });
      flagshipTreeSet.add(hitIdx);
    }
  }

  const beats: TimelapseBeat[] = matchedPairs.map((pair, idx) => {
    const count = Math.max(1, matchedPairs.length);
    const slotWidth = (BEAT_SPAN_END - BEAT_SPAN_START) / count;
    const eruptAt = BEAT_SPAN_START + idx * slotWidth;
    const holdUntil = eruptAt + slotWidth;
    if (!assignedTreeToBeat.has(pair.treeIdx)) {
      assignedTreeToBeat.set(pair.treeIdx, eruptAt);
    }
    return {
      beatIndex: idx,
      treeIdx: pair.treeIdx,
      shockwave: pair.shockwave,
      eruptAt,
      holdUntil,
    };
  });

  // 2. Sort remaining background trees chronologically so the surrounding
  //    meadow sprouts continuously between flagship beats.
  const nonFlagship = trees
    .filter((t) => !assignedTreeToBeat.has(t.treeIdx))
    .slice()
    .sort((a, b) => a.earliestCreatedAt - b.earliestCreatedAt || a.treeIdx - b.treeIdx);

  nonFlagship.forEach((t, rank) => {
    const frac = nonFlagship.length <= 1 ? 0 : rank / (nonFlagship.length - 1);
    treeBirthAt[t.treeIdx] = 0.01 + frac * (BEAT_SPAN_END - 0.02);
  });

  for (const [treeIdx, eruptAt] of assignedTreeToBeat) {
    treeBirthAt[treeIdx] = eruptAt;
  }

  return {
    beats,
    treeBirthAt,
    flagshipTreeSet,
    finaleStart: FINALE_START,
  };
}

export function evaluateTimelapseFrame(
  schedule: TimelapseSchedule,
  rawPlayhead: number,
): TimelapseFrameEvaluation {
  const playhead = Math.max(0, Math.min(1, rawPlayhead));
  const beats = schedule.beats;
  const isFinale = playhead >= schedule.finaleStart || beats.length === 0;

  let activeBeat: TimelapseBeat | null = null;
  let unlockedCount = 0;
  let unlockedOpenLicenseCount = 0;
  let unlockedParamsB = 0;
  let unlockedBytes = 0;
  let currentDayOfMonth = beats[0]?.shockwave.spec.dayOfMonth ?? 1;

  for (const b of beats) {
    if (playhead >= b.eruptAt - 0.002) {
      unlockedCount += 1;
      if (b.shockwave.spec.isOpenLicense) unlockedOpenLicenseCount += 1;
      unlockedParamsB += b.shockwave.spec.totalParamsB;
      unlockedBytes += b.shockwave.baseRow?.m.totalSize ?? 0;
      currentDayOfMonth = b.shockwave.spec.dayOfMonth;
      activeBeat = b;
    }
  }

  if (!activeBeat && beats.length > 0) {
    activeBeat = beats[0];
  }

  return {
    playhead,
    isFinale,
    activeBeat: isFinale ? null : activeBeat,
    unlockedCount,
    totalFlagships: beats.length,
    unlockedOpenLicenseCount,
    unlockedParamsB,
    unlockedBytes,
    currentDayOfMonth: isFinale
      ? (beats[beats.length - 1]?.shockwave.spec.dayOfMonth ?? 31)
      : currentDayOfMonth,
  };
}

/** Smooth cubic ease-out in [0..1] for trunk height emergence. */
export function easeOutCubic(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  const inv = 1 - x;
  return 1 - inv * inv * inv;
}

/** Gentle botanical crown unfurl with slight 5% organic overshoot. */
export function easeOutCrown(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const c1 = 0.85;
  const c3 = c1 + 1;
  const xm1 = x - 1;
  return 1 + c3 * xm1 * xm1 * xm1 + c1 * xm1 * xm1;
}

export function formatParamTotal(paramsB: number): string {
  if (paramsB >= 1000) return `${(paramsB / 1000).toFixed(2)}T`;
  return `${Math.round(paramsB)}B`;
}
