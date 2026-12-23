/**
 * Hardware Fit tiers ("Fits Your Rig"): maps archive weight size (`totalSize`)
 * with ~15% KV-cache / runtime headroom to real-world local inference rigs.
 *
 * Consumer & workstation tiers are cumulative (`<= maxWeightBytes`), so picking
 * "DGX Spark · 128 GB" shows every model that fits on a 128 GB unified rig.
 * "Datacenter" (`datacenter`) shows frontier weights > 220 GiB.
 */
import type { ParsedModelEvent } from "@nostrface/core";

const GIB = 1024 ** 3;

export type HardwareTierId = "16g" | "32g" | "96g" | "128g" | "256g" | "datacenter";

export interface HardwareTier {
  id: HardwareTierId;
  /** Concise hardware label (e.g. "16 GB") */
  ramLabel: string;
  /** Target VRAM / unified memory ceiling in GB for measured runtime memory (null for datacenter > 256 GB) */
  ramGb: number | null;
  /** i18n key for rig subtitle (e.g. "Mac mini / Laptop") */
  labelKey: string;
  /** i18n key for short pill label */
  shortKey: string;
  /** Maximum weight bytes that fit comfortably (~15% headroom for KV cache); null for datacenter (> 220 GiB) */
  maxWeightBytes: number | null;
  /** Minimum weight bytes for exclusive/datacenter matching (0 for cumulative consumer tiers) */
  minWeightBytes: number;
}

export interface MeasuredMemoryHint {
  vramGb?: number;
  unifiedGb?: number;
  minMemoryGb?: number;
  exactQuant?: boolean;
}

export const HARDWARE_TIERS: readonly HardwareTier[] = [
  {
    id: "16g",
    ramLabel: "16 GB",
    ramGb: 16,
    labelKey: "browse.hw.16g",
    shortKey: "browse.hw.short.16g",
    maxWeightBytes: 13 * GIB,
    minWeightBytes: 0,
  },
  {
    id: "32g",
    ramLabel: "24–32 GB",
    ramGb: 32,
    labelKey: "browse.hw.32g",
    shortKey: "browse.hw.short.32g",
    maxWeightBytes: 26 * GIB,
    minWeightBytes: 0,
  },
  {
    id: "96g",
    ramLabel: "64–96 GB",
    ramGb: 96,
    labelKey: "browse.hw.96g",
    shortKey: "browse.hw.short.96g",
    maxWeightBytes: 76 * GIB,
    minWeightBytes: 0,
  },
  {
    id: "128g",
    ramLabel: "128 GB",
    ramGb: 128,
    labelKey: "browse.hw.128g",
    shortKey: "browse.hw.short.128g",
    maxWeightBytes: 110 * GIB,
    minWeightBytes: 0,
  },
  {
    id: "256g",
    ramLabel: "256 GB",
    ramGb: 256,
    labelKey: "browse.hw.256g",
    shortKey: "browse.hw.short.256g",
    maxWeightBytes: 220 * GIB,
    minWeightBytes: 0,
  },
  {
    id: "datacenter",
    ramLabel: "256 GB+",
    ramGb: null,
    labelKey: "browse.hw.datacenter",
    shortKey: "browse.hw.short.datacenter",
    maxWeightBytes: null,
    minWeightBytes: 220 * GIB,
  },
] as const;

export const HARDWARE_TIER_BY_ID: Record<HardwareTierId, HardwareTier> = Object.fromEntries(
  HARDWARE_TIERS.map((t) => [t.id, t]),
) as Record<HardwareTierId, HardwareTier>;

export function isHardwareTierId(raw: string | null | undefined): raw is HardwareTierId {
  return Boolean(raw && raw in HARDWARE_TIER_BY_ID);
}

/** Parse parameter count strings like "35B", "95B", "7.5B", "500M" into billions of parameters. */
function parseParamsBillions(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = String(raw).trim().match(/^(\d+(?:\.\d+)?)\s*([bm])$/i);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  return m[2].toLowerCase() === "m" ? n / 1000 : n;
}

/** True when a GGUF repo bundles multiple quants (so totalSize is the sum of many quants, not one runnable weight). */
export function isMultiQuantGgufBundle(m: ParsedModelEvent): boolean {
  if (m.type !== "model") return false;
  const isGguf =
    m.formats.some((f) => f.toLowerCase() === "gguf") || /-gguf(?:$|--)/i.test(m.modelId);
  if (!isGguf) return false;
  // Explicit single-quant repo (e.g. "...-Q4_K_M") is not a multi-quant bundle
  if (/(?:^|[-_])(?:ud-)?(?:i?q\d(?:_[a-z0-9]+)*|bf16|f16|fp16|f32)(?:$|--)/i.test(m.modelId)) {
    return false;
  }
  const paramsB = parseParamsBillions(m.params);
  if (paramsB !== null) {
    // A single FP16 weight is ~2 GiB/B; anything > 2.2x FP16 is definitely a multi-quant bundle
    return m.totalSize > paramsB * 2.2 * GIB;
  }
  return m.totalSize > 100 * GIB;
}

/** Resolve effective minimum runtime memory (GB) when OpenEvals measured data is available. */
export function measuredMemoryGbFor(
  m: ParsedModelEvent,
  hint?: MeasuredMemoryHint | null,
): number | null {
  if (!hint) return null;
  const multiQuant = isMultiQuantGgufBundle(m);
  if (multiQuant && typeof hint.minMemoryGb === "number" && Number.isFinite(hint.minMemoryGb) && hint.minMemoryGb > 0) {
    return hint.minMemoryGb;
  }
  if (hint.exactQuant) {
    const vals = [hint.vramGb, hint.unifiedGb].filter(
      (v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0,
    );
    if (vals.length > 0) return Math.min(...vals);
  }
  if (multiQuant) {
    const vals = [hint.minMemoryGb, hint.vramGb, hint.unifiedGb].filter(
      (v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0,
    );
    if (vals.length > 0) return Math.min(...vals);
  }
  return null;
}

/** Estimate single-quant weight bytes for multi-quant GGUF bundles lacking measured eval data. */
function effectiveWeightBytesFor(m: ParsedModelEvent): number {
  if (isMultiQuantGgufBundle(m)) {
    const paramsB = parseParamsBillions(m.params);
    if (paramsB !== null) {
      // Q4_K_M single quant is ~0.62 GiB per billion parameters
      return Math.min(m.totalSize, Math.round(paramsB * 0.62 * GIB));
    }
  }
  return m.totalSize;
}

/** True when a model archive fits on `tierId` (datasets always return false). */
export function fitsHardwareTier(
  m: ParsedModelEvent,
  tierId: HardwareTierId,
  hint?: MeasuredMemoryHint | null,
): boolean {
  if (m.type !== "model") return false;
  const tier = HARDWARE_TIER_BY_ID[tierId];
  if (!tier) return false;

  const measuredGb = measuredMemoryGbFor(m, hint);
  if (measuredGb !== null) {
    if (tier.ramGb === null) return measuredGb > 256;
    return measuredGb <= tier.ramGb;
  }

  if (!Number.isFinite(m.totalSize) || m.totalSize <= 0) return false;
  const weightBytes = effectiveWeightBytesFor(m);
  if (tier.maxWeightBytes === null) {
    return weightBytes > tier.minWeightBytes;
  }
  return weightBytes <= tier.maxWeightBytes;
}

/** Smallest hardware rig tier that can run this model archive (null for datasets or unknown size). */
export function minHardwareTierFor(
  m: ParsedModelEvent,
  hint?: MeasuredMemoryHint | null,
): HardwareTier | null {
  if (m.type !== "model") return null;
  const measuredGb = measuredMemoryGbFor(m, hint);
  if (measuredGb !== null) {
    for (const tier of HARDWARE_TIERS) {
      if (tier.ramGb === null) return tier;
      if (measuredGb <= tier.ramGb) return tier;
    }
    return HARDWARE_TIER_BY_ID.datacenter;
  }
  if (!Number.isFinite(m.totalSize) || m.totalSize <= 0) return null;
  const weightBytes = effectiveWeightBytesFor(m);
  for (const tier of HARDWARE_TIERS) {
    if (tier.maxWeightBytes === null) return tier;
    if (weightBytes <= tier.maxWeightBytes) return tier;
  }
  return HARDWARE_TIER_BY_ID.datacenter;
}
