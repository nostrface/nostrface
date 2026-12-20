/**
 * Canonical Model Families & Independent Labs Atlas classifier and live telemetry.
 *
 * Rolls up base checkpoints, fine-tunes, abliterations, and community quantizations
 * under their parent architectural family using explicit NIP-35 `baseModel`,
 * `modelId` prefixes, and `extractFamilyStem()`.
 */
import type { ParsedModelEvent } from "@nostrface/core";
import { healthBucket, type ModelHealth } from "./health";
import { extractFamilyStem, normalizeModelRef } from "./lineage";

export type FamilyId =
  | "deepseek"
  | "qwen"
  | "llama"
  | "mistral"
  | "gemma"
  | "glm"
  | "flux"
  | "phi";

export type AtlasAccent = "primary" | "info" | "warn";

export interface FamilySchematic {
  root: string;
  midTop: string;
  midBot: string;
  leafTop: string;
  leafBot: string;
}

export interface FamilyDefinition {
  id: FamilyId;
  name: string;
  archBadge: string;
  accent: AtlasAccent;
  blurbKey: string;
  schematic: FamilySchematic;
  /** Default 3D forest search query for this family */
  forestQuery: string;
}

export const MAJOR_FAMILIES: readonly FamilyDefinition[] = [
  {
    id: "deepseek",
    name: "DeepSeek",
    archBadge: "MOE · MLA",
    accent: "primary",
    blurbKey: "browse.families.family.deepseek",
    schematic: {
      root: "V3-BASE",
      midTop: "INSTRUCT",
      midBot: "R1-REASON",
      leafTop: "GGUF / FP8",
      leafBot: "Q4_K_M",
    },
    forestQuery: "deepseek",
  },
  {
    id: "qwen",
    name: "Qwen",
    archBadge: "DENSE · CODER",
    accent: "info",
    blurbKey: "browse.families.family.qwen",
    schematic: {
      root: "Q2.5-B",
      midTop: "INSTRUCT",
      midBot: "QWQ-32B",
      leafTop: "AWQ / MLX",
      leafBot: "IMATRIX",
    },
    forestQuery: "qwen",
  },
  {
    id: "llama",
    name: "Llama",
    archBadge: "FOUNDATION · GQA",
    accent: "warn",
    blurbKey: "browse.families.family.llama",
    schematic: {
      root: "L3.3-B",
      midTop: "INSTRUCT",
      midBot: "MERGES",
      leafTop: "Q4_K_M",
      leafBot: "EXL2 / Q8",
    },
    forestQuery: "llama",
  },
  {
    id: "mistral",
    name: "Mistral",
    archBadge: "SPARSE MOE · SWA",
    accent: "primary",
    blurbKey: "browse.families.family.mistral",
    schematic: {
      root: "M-BASE",
      midTop: "INSTRUCT",
      midBot: "CODESTRAL",
      leafTop: "Q5_K_M",
      leafBot: "GGUF",
    },
    forestQuery: "mistral",
  },
  {
    id: "gemma",
    name: "Gemma",
    archBadge: "EDGE · MULTIMODAL",
    accent: "info",
    blurbKey: "browse.families.family.gemma",
    schematic: {
      root: "G3-PT",
      midTop: "IT-TUNED",
      midBot: "VISION",
      leafTop: "QAT-INT4",
      leafBot: "GGUF",
    },
    forestQuery: "gemma",
  },
  {
    id: "glm",
    name: "GLM",
    archBadge: "AGENTIC · 128K",
    accent: "warn",
    blurbKey: "browse.families.family.glm",
    schematic: {
      root: "GLM-4",
      midTop: "CHAT-9B",
      midBot: "Z1-THINK",
      leafTop: "Q4_K_M",
      leafBot: "FP8",
    },
    forestQuery: "glm",
  },
  {
    id: "flux",
    name: "Flux",
    archBadge: "DIT · DIFFUSION",
    accent: "primary",
    blurbKey: "browse.families.family.flux",
    schematic: {
      root: "F1-DEV",
      midTop: "SCHNELL",
      midBot: "FILL-LORA",
      leafTop: "FP8 / NF4",
      leafBot: "GGUF-Q8",
    },
    forestQuery: "flux",
  },
  {
    id: "phi",
    name: "Phi",
    archBadge: "SYNTHETIC · SLM",
    accent: "info",
    blurbKey: "browse.families.family.phi",
    schematic: {
      root: "PHI-4",
      midTop: "REASONING",
      midBot: "MINI-MM",
      leafTop: "ONNX / Q4",
      leafBot: "GGUF",
    },
    forestQuery: "phi",
  },
] as const;

export const FAMILY_BY_ID: Record<FamilyId, FamilyDefinition> = Object.fromEntries(
  MAJOR_FAMILIES.map((f) => [f.id, f]),
) as Record<FamilyId, FamilyDefinition>;

export type LabId =
  | "mia"
  | "tensorfold"
  | "unsloth"
  | "bartowski"
  | "huihui-ai"
  | "obliteratus"
  | "mlx-community"
  | "ggml-org";

export interface LabDefinition {
  id: LabId;
  name: string;
  specialty: string;
  accent: AtlasAccent;
  /** Normalized org prefixes that roll up to this lab */
  orgAliases: readonly string[];
}

export const INDEPENDENT_LABS: readonly LabDefinition[] = [
  {
    id: "mia",
    name: "Mia-AiLab",
    specialty: "EXL3 QUANT",
    accent: "primary",
    orgAliases: ["mia", "mia-ai", "mia-ailab", "mia_ailab", "miaproject"],
  },
  {
    id: "tensorfold",
    name: "TensorFold",
    specialty: "MLX / TFQ",
    accent: "info",
    orgAliases: ["tensorfold", "tensorfold-ai"],
  },
  {
    id: "unsloth",
    name: "Unsloth",
    specialty: "DYNAMIC 4-BIT",
    accent: "primary",
    orgAliases: ["unsloth"],
  },
  {
    id: "bartowski",
    name: "Bartowski",
    specialty: "IMATRIX GGUF",
    accent: "warn",
    orgAliases: ["bartowski"],
  },
  {
    id: "huihui-ai",
    name: "Huihui AI",
    specialty: "ABLITERATED",
    accent: "info",
    orgAliases: ["huihui-ai", "huihui_ai"],
  },
  {
    id: "obliteratus",
    name: "OBLITERATUS",
    specialty: "ORTHOGONALIZED",
    accent: "warn",
    orgAliases: ["obliteratus", "elder-plinius"],
  },
  {
    id: "mlx-community",
    name: "mlx-community",
    specialty: "APPLE SILICON",
    accent: "info",
    orgAliases: ["mlx-community"],
  },
  {
    id: "ggml-org",
    name: "ggml-org",
    specialty: "UPSTREAM GGML",
    accent: "primary",
    orgAliases: ["ggml-org", "ggerganov"],
  },
] as const;

export const LAB_BY_ID: Record<LabId, LabDefinition> = Object.fromEntries(
  INDEPENDENT_LABS.map((l) => [l.id, l]),
) as Record<LabId, LabDefinition>;

const ALIAS_TO_LAB = new Map<string, LabId>();
for (const lab of INDEPENDENT_LABS) {
  ALIAS_TO_LAB.set(lab.id, lab.id);
  for (const alias of lab.orgAliases) {
    ALIAS_TO_LAB.set(alias.toLowerCase(), lab.id);
  }
}

/** Extract the raw normalized org prefix from `org/repo` (or `""` if none). */
export function orgOf(modelId?: string | null): string {
  const norm = normalizeModelRef(modelId);
  const slash = norm.indexOf("/");
  return slash > 0 ? norm.slice(0, slash) : "";
}

/** Canonicalize a raw org slug (lowercased, rolling known lab aliases like `Mia-AiLab` -> `mia`). */
export function canonicalOrgSlug(rawOrg?: string | null): string {
  const norm = (rawOrg ?? "").trim().toLowerCase();
  if (!norm) return "";
  return ALIAS_TO_LAB.get(norm) ?? norm;
}

/** Canonical org slug for faceting (normalizes known lab aliases like `huihui_ai` -> `huihui-ai`). */
export function canonicalOrgOf(modelId?: string | null): string {
  const raw = orgOf(modelId);
  if (!raw) return "";
  return ALIAS_TO_LAB.get(raw) ?? raw;
}

/** Match a model event to one of the 8 featured independent labs, or null. */
export function matchIndependentLab(m: ParsedModelEvent): LabId | null {
  const org = orgOf(m.modelId);
  if (!org) return null;
  return ALIAS_TO_LAB.get(org) ?? null;
}

const FAMILY_RULES: readonly { id: FamilyId; orgs: readonly string[]; re: RegExp }[] = [
  {
    id: "deepseek",
    orgs: ["deepseek-ai"],
    re: /(?:^|[^a-z0-9])deepseek(?:[-_.]?[a-z0-9]|$)/i,
  },
  {
    id: "qwen",
    orgs: ["qwen"],
    re: /(?:^|[^a-z0-9])(?:qwen\d*(?:\.\d+)?|qwq)(?:[-_.]|$)/i,
  },
  {
    id: "llama",
    orgs: ["meta-llama"],
    re: /(?:^|[^a-z0-9])(?:meta[-_.]?)?(?:code|tiny)?llama(?:[-_.]?\d|$|[^a-z])/i,
  },
  {
    id: "mistral",
    orgs: ["mistralai"],
    re: /(?:^|[^a-z0-9])(?:mistral|mixtral|ministral|codestral|mathstral|pixtral|devstral|magistral|voxtral)(?:[-_.]|\d|$)/i,
  },
  {
    id: "gemma",
    orgs: ["gemma"],
    re: /(?:^|[^a-z0-9])(?:pali|code|shield|med|recurrent)?gemma(?:[-_.]?\d|$|[^a-z])/i,
  },
  {
    id: "glm",
    orgs: ["zai-org", "thudm"],
    re: /(?:^|[^a-z0-9])(?:chat)?glm(?:[-_.]?\d|$|[^a-z])/i,
  },
  {
    id: "flux",
    orgs: ["black-forest-labs"],
    re: /(?:^|[^a-z0-9])flux(?:[-_.]?\d|$|[^a-z])/i,
  },
  {
    id: "phi",
    orgs: [],
    re: /(?:^|[^a-z0-9])phi[-_.]?(?:[1-5](?:\.\d+)?|mini|medium|small|vision|reasoning|abacus)(?:$|[^a-z])/i,
  },
];

function matchFamilyText(text: string, org: string): FamilyId | null {
  for (const rule of FAMILY_RULES) {
    if (org && rule.orgs.includes(org)) return rule.id;
  }
  for (const rule of FAMILY_RULES) {
    if (rule.re.test(text)) return rule.id;
  }
  return null;
}

/**
 * Classify a model into one of the 8 canonical major families.
 * Checks modelId & family stem first, then declared NIP-35 `baseModel`,
 * then `title` and `architecture`.
 */
export function classifyFamily(m: ParsedModelEvent): FamilyId | null {
  const idNorm = normalizeModelRef(m.modelId);
  const idOrg = orgOf(idNorm);
  const idStem = extractFamilyStem(m.modelId);

  const fromId = matchFamilyText(`${idNorm} ${idStem}`, idOrg);
  if (fromId) return fromId;

  if (m.baseModel) {
    const baseNorm = normalizeModelRef(m.baseModel);
    const baseOrg = orgOf(baseNorm);
    const baseStem = extractFamilyStem(m.baseModel);
    const fromBase = matchFamilyText(`${baseNorm} ${baseStem}`, baseOrg);
    if (fromBase) return fromBase;
  }

  const fallbackText = `${m.title || ""} ${m.architecture || ""}`.toLowerCase();
  if (fallbackText.trim()) {
    return matchFamilyText(fallbackText, "");
  }

  return null;
}

export interface TelemetryBreakdown {
  count: number;
  totalBytes: number;
  seeded: number;
  partial: number;
  atRisk: number;
  unknown: number;
  seededPct: number;
  partialPct: number;
  atRiskPct: number;
  /** 0–100 weighted survival score across archives with known swarm health, or null when none reported. */
  healthScorePct: number | null;
}

export interface FamilyTelemetry extends TelemetryBreakdown {
  family: FamilyDefinition;
}

export interface LabFlagship {
  title: string;
  modelId: string;
  infoHashHex: string;
}

export interface LabTelemetry extends TelemetryBreakdown {
  lab: LabDefinition;
  flagship: LabFlagship | null;
}

export interface AtlasRow {
  m: ParsedModelEvent;
  health: ModelHealth;
}

export interface AtlasSummary {
  totalArchives: number;
  totalModels: number;
  totalBytes: number;
  families: FamilyTelemetry[];
  labs: LabTelemetry[];
}

interface BucketAcc {
  count: number;
  totalBytes: number;
  seeded: number;
  partial: number;
  atRisk: number;
  unknown: number;
}

function emptyAcc(): BucketAcc {
  return { count: 0, totalBytes: 0, seeded: 0, partial: 0, atRisk: 0, unknown: 0 };
}

function addRowToAcc(acc: BucketAcc, r: AtlasRow): void {
  acc.count += 1;
  acc.totalBytes += Math.max(0, r.m.totalSize || 0);
  const b = healthBucket(r.health);
  if (b === "immortal") acc.seeded += 1;
  else if (b === "vulnerable") acc.partial += 1;
  else if (b === "endangered") acc.atRisk += 1;
  else acc.unknown += 1;
}

function finalizeAcc(acc: BucketAcc): TelemetryBreakdown {
  const known = acc.seeded + acc.partial + acc.atRisk;
  const denom = acc.count || 1;
  const seededPct = acc.count > 0 ? Math.round((acc.seeded / denom) * 100) : 0;
  const partialPct = acc.count > 0 ? Math.round((acc.partial / denom) * 100) : 0;
  const atRiskPct = acc.count > 0 ? Math.round((acc.atRisk / denom) * 100) : 0;
  const healthScorePct =
    known > 0 ? Math.round(((acc.seeded + acc.partial * 0.5) / known) * 100) : null;
  return {
    ...acc,
    seededPct,
    partialPct,
    atRiskPct,
    healthScorePct,
  };
}

/**
 * Compute live, deduplicated (by infohash) telemetry for all 8 major families
 * and 8 independent labs from the active catalog feed.
 */
export function computeAtlasSummary(rows: readonly AtlasRow[]): AtlasSummary {
  const seen = new Set<string>();
  const unique: AtlasRow[] = [];
  for (const r of rows) {
    const key = r.m.infoHashHex.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(r);
  }

  const familyAcc = new Map<FamilyId, BucketAcc>(
    MAJOR_FAMILIES.map((f) => [f.id, emptyAcc()]),
  );
  const labAcc = new Map<LabId, BucketAcc>(
    INDEPENDENT_LABS.map((l) => [l.id, emptyAcc()]),
  );
  const labBest = new Map<LabId, AtlasRow>();

  let totalModels = 0;
  let totalBytes = 0;

  for (const r of unique) {
    totalBytes += Math.max(0, r.m.totalSize || 0);
    if (r.m.type === "model") {
      totalModels += 1;
      const fam = classifyFamily(r.m);
      if (fam) {
        addRowToAcc(familyAcc.get(fam)!, r);
      }
    }

    const lab = matchIndependentLab(r.m);
    if (lab) {
      addRowToAcc(labAcc.get(lab)!, r);
      const prev = labBest.get(lab);
      if (
        !prev ||
        r.health.seeders > prev.health.seeders ||
        (r.health.seeders === prev.health.seeders && r.m.totalSize > prev.m.totalSize) ||
        (r.health.seeders === prev.health.seeders &&
          r.m.totalSize === prev.m.totalSize &&
          r.m.event.created_at > prev.m.event.created_at)
      ) {
        labBest.set(lab, r);
      }
    }
  }

  const families: FamilyTelemetry[] = MAJOR_FAMILIES.map((family) => ({
    family,
    ...finalizeAcc(familyAcc.get(family.id)!),
  }));

  const labs: LabTelemetry[] = INDEPENDENT_LABS.map((lab) => {
    const best = labBest.get(lab.id);
    const flagship: LabFlagship | null = best
      ? {
          title: best.m.title || best.m.modelId,
          modelId: best.m.modelId,
          infoHashHex: best.m.infoHashHex,
        }
      : null;
    return {
      lab,
      flagship,
      ...finalizeAcc(labAcc.get(lab.id)!),
    };
  });

  return {
    totalArchives: unique.length,
    totalModels,
    totalBytes,
    families,
    labs,
  };
}
