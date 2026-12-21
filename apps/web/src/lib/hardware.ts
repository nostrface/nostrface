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
  /** i18n key for rig subtitle (e.g. "Mac mini / Laptop") */
  labelKey: string;
  /** i18n key for short pill label */
  shortKey: string;
  /** Maximum weight bytes that fit comfortably (~15% headroom for KV cache); null for datacenter (> 220 GiB) */
  maxWeightBytes: number | null;
  /** Minimum weight bytes for exclusive/datacenter matching (0 for cumulative consumer tiers) */
  minWeightBytes: number;
}

export const HARDWARE_TIERS: readonly HardwareTier[] = [
  {
    id: "16g",
    ramLabel: "16 GB",
    labelKey: "browse.hw.16g",
    shortKey: "browse.hw.short.16g",
    maxWeightBytes: 13 * GIB,
    minWeightBytes: 0,
  },
  {
    id: "32g",
    ramLabel: "24–32 GB",
    labelKey: "browse.hw.32g",
    shortKey: "browse.hw.short.32g",
    maxWeightBytes: 26 * GIB,
    minWeightBytes: 0,
  },
  {
    id: "96g",
    ramLabel: "64–96 GB",
    labelKey: "browse.hw.96g",
    shortKey: "browse.hw.short.96g",
    maxWeightBytes: 76 * GIB,
    minWeightBytes: 0,
  },
  {
    id: "128g",
    ramLabel: "128 GB",
    labelKey: "browse.hw.128g",
    shortKey: "browse.hw.short.128g",
    maxWeightBytes: 110 * GIB,
    minWeightBytes: 0,
  },
  {
    id: "256g",
    ramLabel: "256 GB",
    labelKey: "browse.hw.256g",
    shortKey: "browse.hw.short.256g",
    maxWeightBytes: 220 * GIB,
    minWeightBytes: 0,
  },
  {
    id: "datacenter",
    ramLabel: "256 GB+",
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

/** True when a model archive fits on `tierId` (datasets always return false). */
export function fitsHardwareTier(m: ParsedModelEvent, tierId: HardwareTierId): boolean {
  if (m.type !== "model") return false;
  if (!Number.isFinite(m.totalSize) || m.totalSize <= 0) return false;
  const tier = HARDWARE_TIER_BY_ID[tierId];
  if (!tier) return false;
  if (tier.maxWeightBytes === null) {
    return m.totalSize > tier.minWeightBytes;
  }
  return m.totalSize <= tier.maxWeightBytes;
}

/** Smallest hardware rig tier that can run this model archive (null for datasets or unknown size). */
export function minHardwareTierFor(m: ParsedModelEvent): HardwareTier | null {
  if (m.type !== "model" || !Number.isFinite(m.totalSize) || m.totalSize <= 0) return null;
  for (const tier of HARDWARE_TIERS) {
    if (tier.maxWeightBytes === null) return tier;
    if (m.totalSize <= tier.maxWeightBytes) return tier;
  }
  return HARDWARE_TIER_BY_ID.datacenter;
}
