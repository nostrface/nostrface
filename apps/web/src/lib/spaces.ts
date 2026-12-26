/**
 * Decentralized Static Spaces (NIP-5A kind:35128) + Mirror-First / Claim-Later Handoff
 * + OpenEvals/local-llm-leaderboard Local Index integration.
 */
import { verifyEvent, type Event as NostrEvent } from "nostr-tools/pure";
import { SimplePool } from "nostr-tools/pool";
import { loadRelays } from "./store";
import { extractDeclaredLabPubkeys, fetchUpstreamLabClaim } from "./publishers";

export const NAMED_NSITE_KIND = 35128;
export const DEFAULT_NSITE_HOST = "nsite.lol";
export const DEFAULT_BLOSSOM_HOST = "https://blossom.primal.net";
const HF_HOST = "huggingface.co";
const HF_ORIGIN = `https://${HF_HOST}`;

const D_TAG_RE = /^[a-z0-9-]{1,13}$/;
const HEX64_RE = /^[0-9a-f]{64}$/i;

export interface SpaceFileEntry {
  path: string;
  sha256: string;
}

export interface ParsedSpaceEvent {
  eventId: string;
  pubkey: string;
  createdAt: number;
  dTag: string;
  source: string | null;
  hfRepoId: string | null;
  hfOrg: string | null;
  mirror: boolean;
  title: string;
  description: string;
  lastModified: string | null;
  revision: string | null;
  snapshotMode?: "docker-readonly";
  servers: string[];
  files: SpaceFileEntry[];
  nsiteUrl: string;
}

export interface PilotSpaceSeed {
  repoId: string;
  org: string;
  dTag: string;
  title: string;
  description: string;
  highlightFiles: string[];
  category: "leaderboard" | "eval" | "tool";
  hfUrl: string;
  snapshotMode?: "docker-readonly";
}

export const PILOT_SPACES: PilotSpaceSeed[] = [
  {
    repoId: "OpenEvals/local-llm-leaderboard",
    org: "OpenEvals",
    dTag: "local-llm-lb",
    title: "Local LLM Leaderboard",
    description:
      "OpenEvals local coding & agentic LLM leaderboard (50% DeepSWE + 50% Terminal-Bench 2.1), filterable by 16–96 GB VRAM / Unified Memory.",
    highlightFiles: ["index.json", "results.json", "tb21.json", "tb41.json", "ple.json"],
    category: "leaderboard",
    hfUrl: `${HF_ORIGIN}/spaces/OpenEvals/local-llm-leaderboard`,
  },
  {
    repoId: "AxiomicLabs/Open_SLM_Leaderboard",
    org: "AxiomicLabs",
    dTag: "open-slm-lb",
    title: "Open SLM Leaderboard",
    description:
      "Open Small Language Model Leaderboard tracking compact local-first models across reasoning, coding, and edge efficiency.",
    highlightFiles: ["index.html", "data.json"],
    category: "leaderboard",
    hfUrl: `${HF_ORIGIN}/spaces/AxiomicLabs/Open_SLM_Leaderboard`,
  },
  {
    repoId: "agent-memory-leaderboard/leaderboard",
    org: "agent-memory-leaderboard",
    dTag: "agent-mem-lb",
    title: "Agent Memory Leaderboard",
    description:
      "Benchmark leaderboard evaluating long-horizon AI agent memory across three memory tracks.",
    highlightFiles: ["index.html", "data"],
    category: "leaderboard",
    hfUrl: `${HF_ORIGIN}/spaces/agent-memory-leaderboard/leaderboard`,
  },
  {
    repoId: "webgpu-kernels/diffusers.js",
    org: "webgpu-kernels",
    dTag: "diffusers-js",
    title: "Diffusers.js (WebGPU)",
    description:
      "Pure in-browser image, video, and music generation running locally on WebGPU with zero backend.",
    highlightFiles: ["index.html", "assets"],
    category: "tool",
    hfUrl: `${HF_ORIGIN}/spaces/webgpu-kernels/diffusers.js`,
  },
  {
    repoId: "multimodalart/jev-decision-index",
    org: "multimodalart",
    dTag: "jev-index",
    title: "Jev Decision Index",
    description:
      "Interactive benchmark tracker and news index comparing open reproductions of Jev.",
    highlightFiles: ["index.html", "data"],
    category: "eval",
    hfUrl: `${HF_ORIGIN}/spaces/multimodalart/jev-decision-index`,
  },
  {
    repoId: "Heronetic/ObviousQA-leaderboard",
    org: "Heronetic",
    dTag: "obviousqa-lb",
    title: "ObviousQA Leaderboard",
    description:
      "Leaderboard, interactive quiz, and explorer for the ObviousQA commonsense benchmark.",
    highlightFiles: ["index.html", "data"],
    category: "leaderboard",
    hfUrl: `${HF_ORIGIN}/spaces/Heronetic/ObviousQA-leaderboard`,
  },
  {
    repoId: "harness-hub/harness-leaderboard",
    org: "harness-hub",
    dTag: "harness-lb",
    title: "Harness Leaderboard",
    description:
      "Read-only static snapshot of the Harness Hub coding-agent leaderboard (board.html + logos + latest JSON snapshot; OAuth voting/community disabled).",
    highlightFiles: ["index.html", "api/latest", "page-data", "logos"],
    category: "leaderboard",
    hfUrl: `${HF_ORIGIN}/spaces/harness-hub/harness-leaderboard`,
    snapshotMode: "docker-readonly",
  },
];

export interface ResolvedSpace {
  key: string;
  repoId: string | null;
  org: string | null;
  dTag: string;
  title: string;
  description: string;
  status: "verified_lab" | "mirrored" | "pilot_pending";
  activeEvent: ParsedSpaceEvent | null;
  mirrorFallback: ParsedSpaceEvent | null;
  nsiteUrl: string | null;
  hfUrl: string | null;
  files: SpaceFileEntry[];
  highlightFiles: string[];
  lastModified: string | null;
  snapshotMode?: "docker-readonly";
  servers: string[];
}

export interface LocalEvalVariant {
  modelId: string;
  quant: string | null;
  localIndex: number;
  deepSwe?: number;
  terminalBench?: number;
  fileGb?: number;
  vramGb?: number;
  unifiedGb?: number;
}

export interface LocalIndexEntry {
  modelId: string;
  displayName: string;
  localIndex: number;
  deepSwe?: number;
  terminalBench?: number;
  fileGb?: number;
  vramGb?: number;
  unifiedGb?: number;
  /** Lowest measured memory (min of VRAM/Unified GB) across evaluated local quants for this model */
  minMemoryGb?: number;
  /** Quantization tag corresponding to minMemoryGb (e.g. "UD-IQ1_S", "UD-Q4_K_XL") */
  minQuant?: string;
  quant?: string;
  exactQuant?: boolean;
  variants?: LocalEvalVariant[];
  source: "nsite_blossom" | "hf_fallback";
}

export function isValidNsiteDTag(dTag: string): boolean {
  return D_TAG_RE.test(dTag) && !dTag.endsWith("-");
}

export function pubkeyHexToBase36(pubkeyHex: string): string {
  const clean = pubkeyHex.trim().toLowerCase();
  if (!HEX64_RE.test(clean)) {
    throw new Error(`Invalid hex pubkey: ${pubkeyHex}`);
  }
  return BigInt("0x" + clean).toString(36).padStart(50, "0");
}

export function namedNsiteUrl(
  pubkeyHex: string,
  dTag: string,
  host: string = DEFAULT_NSITE_HOST,
): string {
  if (!isValidNsiteDTag(dTag)) {
    throw new Error(`Invalid NIP-5A d tag: ${dTag}`);
  }
  return `https://${pubkeyHexToBase36(pubkeyHex)}${dTag}.${host}/`;
}

export function parseHfSourceTag(source: string | null): { repoId: string; org: string } | null {
  if (!source) return null;
  const trimmed = source.trim();
  const m = trimmed.match(/^hf:([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)$/i);
  if (!m) return null;
  const repoId = m[1];
  const org = repoId.split("/")[0];
  return { repoId, org };
}

export function parseSpaceEvent(ev: NostrEvent): ParsedSpaceEvent | null {
  if (!ev || ev.kind !== NAMED_NSITE_KIND || !HEX64_RE.test(ev.pubkey || "")) return null;
  if (!ev.id || !HEX64_RE.test(ev.id) || !ev.sig || ev.sig.length !== 128) return null;
  const tags = Array.isArray(ev.tags) ? ev.tags : [];
  try {
    // Strip nostr-tools cached [verifiedSymbol] so mutated/deserialized events always undergo real Schnorr verification
    const rawForVerify: NostrEvent = {
      id: ev.id,
      pubkey: ev.pubkey,
      created_at: ev.created_at,
      kind: ev.kind,
      tags,
      content: typeof ev.content === "string" ? ev.content : "",
      sig: ev.sig,
    };
    if (!verifyEvent(rawForVerify)) return null;
  } catch {
    return null;
  }
  const first = (name: string): string | null => {
    const hit = tags.find((t) => t[0] === name && typeof t[1] === "string" && t[1].trim() !== "");
    return hit ? hit[1].trim() : null;
  };

  const dTag = first("d");
  if (!dTag || !isValidNsiteDTag(dTag)) return null;

  const files: SpaceFileEntry[] = [];
  const servers: string[] = [];
  for (const t of tags) {
    if (t[0] === "path" && typeof t[1] === "string" && typeof t[2] === "string" && HEX64_RE.test(t[2])) {
      files.push({ path: t[1].startsWith("/") ? t[1] : `/${t[1]}`, sha256: t[2].toLowerCase() });
    } else if (t[0] === "server" && typeof t[1] === "string" && /^https?:\/\//i.test(t[1])) {
      servers.push(t[1].replace(/\/+$/, ""));
    }
  }
  if (files.length === 0) return null;

  const source = first("source");
  const hf = parseHfSourceTag(source);
  const mirror = (first("mirror") || "").toLowerCase() === "true";
  const snapshotMode = first("snapshot_mode") === "docker-readonly" ? "docker-readonly" : undefined;
  const title = first("title") || hf?.repoId || dTag;
  const description = first("description") || "";

  return {
    eventId: ev.id,
    pubkey: ev.pubkey.toLowerCase(),
    createdAt: ev.created_at,
    dTag,
    source,
    hfRepoId: hf?.repoId ?? null,
    hfOrg: hf?.org ?? null,
    mirror,
    title,
    description,
    lastModified: first("last_modified"),
    revision: first("revision"),
    snapshotMode,
    servers: servers.length > 0 ? servers : [DEFAULT_BLOSSOM_HOST],
    files,
    nsiteUrl: namedNsiteUrl(ev.pubkey, dTag),
  };
}

export function resolveSpacesWithClaimHandoff(
  events: ParsedSpaceEvent[],
  verifiedLabPubkeysByOrg: Record<string, Set<string>> = {},
  pilots: PilotSpaceSeed[] = PILOT_SPACES,
  trustedPublisherPubkeys?: ReadonlySet<string>,
): ResolvedSpace[] {
  const bySource = new Map<string, ParsedSpaceEvent[]>();
  for (const ev of events) {
    // Only include AI Spaces tagged with `source: hf:<org>/<space>` so unrelated
    // kind:35128 Nsites on shared relays never pollute /spaces.
    if (!ev.hfRepoId || !ev.source) continue;
    const key = ev.source.toLowerCase();
    const list = bySource.get(key) ?? [];
    list.push(ev);
    bySource.set(key, list);
  }

  const out: ResolvedSpace[] = [];
  const seenKeys = new Set<string>();

  const buildFromGroup = (key: string, group: ParsedSpaceEvent[], pilot?: PilotSpaceSeed): ResolvedSpace => {
    const sorted = [...group].sort((a, b) => b.createdAt - a.createdAt);
    const orgLower = (sorted[0]?.hfOrg || pilot?.org || "").toLowerCase();
    const claimedSet = orgLower ? verifiedLabPubkeysByOrg[orgLower] : undefined;

    const claimedEvents = claimedSet
      ? sorted.filter((e) => claimedSet.has(e.pubkey.toLowerCase()) && !e.mirror)
      : [];
    const claimedAny =
      claimedEvents.length > 0
        ? claimedEvents
        : claimedSet
          ? sorted.filter((e) => claimedSet.has(e.pubkey.toLowerCase()))
          : [];

    const mirrorEvents = sorted.filter((e) => e.mirror || !claimedSet?.has(e.pubkey.toLowerCase()));
    const trustedMirrors = trustedPublisherPubkeys?.size
      ? mirrorEvents.filter((e) => trustedPublisherPubkeys.has(e.pubkey.toLowerCase()))
      : mirrorEvents;
    const active = claimedAny[0] ?? trustedMirrors[0] ?? sorted[0];
    const isVerifiedLab = claimedAny.length > 0;
    const repoId = active.hfRepoId || pilot?.repoId || null;

    return {
      key,
      repoId,
      org: active.hfOrg || pilot?.org || null,
      dTag: active.dTag,
      title: active.title || pilot?.title || active.dTag,
      description: active.description || pilot?.description || "",
      status: isVerifiedLab ? "verified_lab" : "mirrored",
      activeEvent: active,
      mirrorFallback: isVerifiedLab ? trustedMirrors[0] ?? mirrorEvents[0] ?? null : null,
      nsiteUrl: active.nsiteUrl,
      hfUrl: repoId ? `${HF_ORIGIN}/spaces/${repoId}` : pilot?.hfUrl ?? null,
      files: active.files,
      highlightFiles: pilot?.highlightFiles ?? active.files.slice(0, 6).map((f) => f.path.replace(/^\/+/, "")),
      lastModified: active.lastModified,
      snapshotMode: active.snapshotMode ?? pilot?.snapshotMode,
      servers: active.servers,
    };
  };

  for (const pilot of pilots) {
    const key = `hf:${pilot.repoId.toLowerCase()}`;
    seenKeys.add(key);
    const group = bySource.get(key);
    if (group && group.length > 0) {
      out.push(buildFromGroup(key, group, pilot));
    } else {
      out.push({
        key,
        repoId: pilot.repoId,
        org: pilot.org,
        dTag: pilot.dTag,
        title: pilot.title,
        description: pilot.description,
        status: "pilot_pending",
        activeEvent: null,
        mirrorFallback: null,
        nsiteUrl: null,
        hfUrl: pilot.hfUrl,
        files: [],
        highlightFiles: pilot.highlightFiles,
        lastModified: null,
        snapshotMode: pilot.snapshotMode,
        servers: [DEFAULT_BLOSSOM_HOST],
      });
    }
  }

  for (const [key, group] of bySource.entries()) {
    if (seenKeys.has(key)) continue;
    const orgLower = (group[0]?.hfOrg || "").toLowerCase();
    const claimedSet = orgLower ? verifiedLabPubkeysByOrg[orgLower] : undefined;
    const hasTrustedOrClaimed = group.some(
      (e) =>
        claimedSet?.has(e.pubkey.toLowerCase()) ||
        (trustedPublisherPubkeys ? trustedPublisherPubkeys.has(e.pubkey.toLowerCase()) : true),
    );
    if (!hasTrustedOrClaimed) continue;
    out.push(buildFromGroup(key, group));
  }

  return out;
}

export async function fetchLiveSpaceEvents(relays: string[] = loadRelays()): Promise<ParsedSpaceEvent[]> {
  if (!relays.length) return [];
  const pool = new SimplePool();
  try {
    const raw = await Promise.race([
      pool.querySync(relays, { kinds: [NAMED_NSITE_KIND], limit: 100 }),
      new Promise<NostrEvent[]>((resolve) => setTimeout(() => resolve([]), 5000)),
    ]);
    const parsed: ParsedSpaceEvent[] = [];
    const seen = new Set<string>();
    for (const ev of raw) {
      if (seen.has(ev.id)) continue;
      seen.add(ev.id);
      const p = parseSpaceEvent(ev);
      if (p) parsed.push(p);
    }
    return parsed;
  } catch {
    return [];
  } finally {
    try {
      pool.close(relays);
    } catch {
      /* ignore */
    }
  }
}

/**
 * Fetch the live upstream Hugging Face Space README (`spaces/<org>/<space>/resolve/main/README.md`)
 * via our edge `/api/file-preview` proxy (disabled on `.onion`) and extract declared Lab pubkeys.
 */
export async function fetchUpstreamSpaceClaim(repoId: string): Promise<string[]> {
  if (!repoId || !/^[^/\s]+\/[^/\s]+$/.test(repoId.trim())) return [];
  if (typeof window !== "undefined" && window.location.hostname.toLowerCase().endsWith(".onion")) {
    return [];
  }
  const sourceUrl = `${HF_ORIGIN}/spaces/${repoId.trim()}/resolve/main/README.md`;
  const endpoint = import.meta.env.DEV
    ? sourceUrl
    : `/api/file-preview?url=${encodeURIComponent(sourceUrl)}`;
  try {
    const res = await fetch(endpoint, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    const text = await res.text();
    return extractDeclaredLabPubkeys(text);
  } catch {
    return [];
  }
}

export async function resolveSpaceOrgClaims(
  orgs: string[],
  spaceRepoIds: string[] = [],
): Promise<Record<string, Set<string>>> {
  const uniqueOrgs = [...new Set(orgs.map((o) => o.trim()).filter(Boolean))];
  const uniqueSpaces = [...new Set(spaceRepoIds.map((s) => s.trim()).filter(Boolean))];
  const out: Record<string, Set<string>> = {};
  const addKeys = (org: string, keys: string[]) => {
    if (!keys.length) return;
    const k = org.toLowerCase();
    const set = out[k] ?? new Set<string>();
    for (const pk of keys) set.add(pk.toLowerCase());
    out[k] = set;
  };
  await Promise.all([
    ...uniqueOrgs.map(async (org) => {
      try {
        const claim = await fetchUpstreamLabClaim({ modelId: `${org}/README`, type: "model" });
        if (claim?.pubkeys?.length) addKeys(org, claim.pubkeys);
      } catch {
        /* ignore network errors */
      }
    }),
    ...uniqueSpaces.map(async (repoId) => {
      try {
        const org = repoId.split("/")[0];
        if (!org) return;
        const keys = await fetchUpstreamSpaceClaim(repoId);
        if (keys.length) addKeys(org, keys);
      } catch {
        /* ignore network errors */
      }
    }),
  ]);
  return out;
}

const QUANT_OR_RUNTIME_SUFFIX_RE =
  /(?:^|[\s_-])(?:ud-)?(?:i?q\d(?:_[a-z0-9]+)*|fp\d+|bf16|fp16|int[48]|nvfp4|mxfp4|exl[23]|awq|gptq|gguf|mlx|gsq-rco|quasar|magnitude|qad|preview|instruct|chat|it|base|\d+(?:\.\d+)?\s*bpw|\d{4})$/i;

const EXPLICIT_QUANT_TOKEN_RE =
  /(?:^|[\s_-])(nvfp4|mxfp4|fp8|bf16|fp16|int4|int8|exl3|exl2|awq|gptq|(?:ud-)?(?:i?q\d(?:_[a-z0-9]+)*))(?=$|[\s_./-])/i;

/** Canonical aliases between short leaderboard labels and HF catalog repo names. */
const MODEL_LOOKUP_ALIASES: Record<string, string[]> = {
  qwen4: ["qwen435ba3b"],
  qwen435ba3b: ["qwen4"],
  museglimmer15: ["museglimmer1530b"],
  museglimmer1530b: ["museglimmer15"],
};

interface ResultsMemInfo {
  fileGb?: number;
  vramGb?: number;
  unifiedGb?: number;
  quant?: string;
}

function parseResultsMemoryMap(rawResults: unknown): {
  byModel: Map<string, ResultsMemInfo>;
  byBaseQuant: Map<string, ResultsMemInfo>;
} {
  const byModel = new Map<string, ResultsMemInfo>();
  const byBaseQuant = new Map<string, ResultsMemInfo>();
  const root = rawResults && typeof rawResults === "object" ? (rawResults as Record<string, unknown>) : null;
  const rows: unknown[] = Array.isArray(rawResults)
    ? rawResults
    : Array.isArray(root?.rows)
      ? (root.rows as unknown[])
      : [];

  for (const item of rows) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const fileGb = Number(obj.file_gb);
    const vramGb = Number(obj.min_vram_gb ?? obj.vram_gb);
    const unifiedGb = Number(obj.min_unified_gb ?? obj.unified_gb);
    const hasMem =
      (Number.isFinite(vramGb) && vramGb > 0) ||
      (Number.isFinite(unifiedGb) && unifiedGb > 0) ||
      (Number.isFinite(fileGb) && fileGb > 0);
    if (!hasMem) continue;

    const quantStr = typeof obj.quant === "string" && obj.quant.trim() ? obj.quant.trim() : undefined;
    const info: ResultsMemInfo = {
      ...(Number.isFinite(fileGb) && fileGb > 0 ? { fileGb: Math.round(fileGb * 10) / 10 } : {}),
      ...(Number.isFinite(vramGb) && vramGb > 0 ? { vramGb: Math.round(vramGb * 10) / 10 } : {}),
      ...(Number.isFinite(unifiedGb) && unifiedGb > 0 ? { unifiedGb: Math.round(unifiedGb * 10) / 10 } : {}),
      ...(quantStr ? { quant: quantStr } : {}),
    };

    const modelStr = String(obj.model ?? "").trim().toLowerCase();
    if (modelStr && !byModel.has(modelStr)) byModel.set(modelStr, info);

    const baseKey = normalizeModelLookupKey(String(obj.base_model ?? obj.model ?? ""));
    const qKey = extractQuantKey(quantStr ?? String(obj.model ?? ""));
    if (baseKey && qKey) {
      for (const k of [baseKey, ...(MODEL_LOOKUP_ALIASES[baseKey] ?? [])]) {
        const bq = `${k}::${qKey}`;
        if (!byBaseQuant.has(bq)) byBaseQuant.set(bq, info);
      }
    }
  }
  return { byModel, byBaseQuant };
}

export function extractQuantKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = String(raw).replace(/\s*\([^)]*\)\s*/g, " ");
  const m = cleaned.match(EXPLICIT_QUANT_TOKEN_RE);
  if (!m) return null;
  return m[1].toLowerCase().replace(/^ud-/, "").replace(/[^a-z0-9]+/g, "");
}

export function normalizeModelLookupKey(raw: string): string {
  let clean = String(raw || "").trim().toLowerCase();
  const prefix = `${HF_ORIGIN}/`;
  if (clean.startsWith(prefix)) clean = clean.slice(prefix.length);
  // Strip parenthetical runner/harness annotations e.g. "(llama.cpp, default)" or "(API, xhigh)"
  clean = clean.replace(/\s*\([^)]*\)\s*/g, " ").trim();
  // Iteratively strip trailing quantization / packaging / release date suffixes
  for (let i = 0; i < 6; i++) {
    const next = clean.replace(QUANT_OR_RUNTIME_SUFFIX_RE, "").trim();
    if (!next || next === clean) break;
    clean = next;
  }
  return clean.replace(/[^a-z0-9/]+/g, "");
}

export function parseLocalLeaderboardIndex(
  raw: unknown,
  source: "nsite_blossom" | "hf_fallback" = "nsite_blossom",
  rawResults?: unknown,
): Map<string, LocalIndexEntry> {
  const out = new Map<string, LocalIndexEntry>();
  const memLookup = rawResults ? parseResultsMemoryMap(rawResults) : null;
  const objRoot = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  const rows: unknown[] = Array.isArray(raw)
    ? raw
    : Array.isArray(objRoot?.rows)
      ? (objRoot.rows as unknown[])
      : Array.isArray(objRoot?.models)
        ? (objRoot.models as unknown[])
        : Array.isArray(objRoot?.entries)
          ? (objRoot.entries as unknown[])
          : Array.isArray(objRoot?.data)
            ? (objRoot.data as unknown[])
            : [];

  const variantsByKey = new Map<string, LocalEvalVariant[]>();

  const upsert = (key: string, entry: LocalIndexEntry) => {
    if (!key) return;
    const prev = out.get(key);
    if (!prev || entry.localIndex > prev.localIndex) {
      out.set(key, entry);
    }
  };

  for (const item of rows) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const rawId = String(
      obj.model_id ?? obj.modelId ?? obj.hf_id ?? obj.repo ?? obj.id ?? obj.model ?? obj.name ?? "",
    ).trim();
    if (!rawId) continue;

    const scoreRaw =
      obj.local_index ??
      obj.localIndex ??
      obj.index ??
      obj.index_score ??
      obj.score ??
      obj.overall ??
      obj.average;
    const localIndex = typeof scoreRaw === "number" ? scoreRaw : Number(scoreRaw);
    if (!Number.isFinite(localIndex) || localIndex <= 0) continue;

    const deepSwe = Number(obj.deepswe ?? obj.deep_swe ?? obj.deepSwe);
    const terminalBench = Number(obj.tb21 ?? obj.terminal_bench ?? obj.terminalBench);
    const quant = extractQuantKey(rawId);

    const fullKey = normalizeModelLookupKey(rawId);
    const shortName = rawId.includes("/") ? rawId.split("/").slice(1).join("/") : rawId;
    const shortKey = normalizeModelLookupKey(shortName);

    // Join measured VRAM / Unified Memory from OpenEvals results.json when available
    const deepsweModelKey = String(obj.deepswe_model ?? "").trim().toLowerCase();
    const mem =
      (deepsweModelKey ? memLookup?.byModel.get(deepsweModelKey) : undefined) ??
      memLookup?.byModel.get(rawId.toLowerCase()) ??
      (quant ? memLookup?.byBaseQuant.get(`${shortKey}::${quant}`) : undefined);

    const directVram = Number(obj.min_vram_gb ?? obj.vram_gb ?? obj.vram ?? obj.memory_gb ?? obj.fits_gb);
    const directUnified = Number(obj.min_unified_gb ?? obj.unified_gb);
    const vramGb = mem?.vramGb ?? (Number.isFinite(directVram) && directVram > 0 ? Math.round(directVram * 10) / 10 : undefined);
    const unifiedGb =
      mem?.unifiedGb ?? (Number.isFinite(directUnified) && directUnified > 0 ? Math.round(directUnified * 10) / 10 : undefined);
    const fileGb = mem?.fileGb;
    const minMemVals = [vramGb, unifiedGb].filter((v): v is number => typeof v === "number" && v > 0);
    const rowMinMemGb = minMemVals.length > 0 ? Math.min(...minMemVals) : undefined;

    const entry: LocalIndexEntry = {
      modelId: rawId,
      displayName: String(obj.name ?? obj.title ?? rawId).trim(),
      localIndex: Math.round(localIndex * 10) / 10,
      ...(Number.isFinite(deepSwe) ? { deepSwe: Math.round(deepSwe * 10) / 10 } : {}),
      ...(Number.isFinite(terminalBench) ? { terminalBench: Math.round(terminalBench * 10) / 10 } : {}),
      ...(fileGb !== undefined ? { fileGb } : {}),
      ...(vramGb !== undefined ? { vramGb } : {}),
      ...(unifiedGb !== undefined ? { unifiedGb } : {}),
      ...(rowMinMemGb !== undefined ? { minMemoryGb: rowMinMemGb } : {}),
      ...(mem?.quant ? { minQuant: mem.quant } : {}),
      ...(quant ? { quant } : {}),
      source,
    };

    const variant: LocalEvalVariant = {
      modelId: rawId,
      quant: mem?.quant ?? quant,
      localIndex: entry.localIndex,
      ...(entry.deepSwe !== undefined ? { deepSwe: entry.deepSwe } : {}),
      ...(entry.terminalBench !== undefined ? { terminalBench: entry.terminalBench } : {}),
      ...(fileGb !== undefined ? { fileGb } : {}),
      ...(vramGb !== undefined ? { vramGb } : {}),
      ...(unifiedGb !== undefined ? { unifiedGb } : {}),
    };

    const keys = [...new Set([fullKey, shortKey, ...(MODEL_LOOKUP_ALIASES[shortKey] ?? [])].filter(Boolean))];
    for (const k of keys) {
      upsert(k, entry);
      const list = variantsByKey.get(k) ?? [];
      list.push(variant);
      variantsByKey.set(k, list);
      if (quant) {
        upsert(`${k}::${quant}`, { ...entry, exactQuant: true });
      }
    }
  }

  // Attach full sorted variant list and lowest measured memory across quants to each base-model entry
  for (const [k, list] of variantsByKey.entries()) {
    const base = out.get(k);
    if (!base) continue;
    list.sort((a, b) => b.localIndex - a.localIndex);
    let bestMinGb = base.minMemoryGb;
    let bestMinQuant = base.minQuant;
    for (const v of list) {
      const mVals = [v.vramGb, v.unifiedGb].filter((n): n is number => typeof n === "number" && n > 0);
      if (mVals.length === 0) continue;
      const m = Math.min(...mVals);
      if (bestMinGb === undefined || m < bestMinGb) {
        bestMinGb = m;
        bestMinQuant = v.quant ?? bestMinQuant;
      }
    }
    out.set(k, {
      ...base,
      ...(bestMinGb !== undefined ? { minMemoryGb: bestMinGb } : {}),
      ...(bestMinQuant ? { minQuant: bestMinQuant } : {}),
      variants: list,
    });
  }

  return out;
}

/** Pick the highest-scoring evaluated quant variant that fits within `maxRamGb` (or top variant when null). */
export function bestEvalVariantForBudget(
  entry: LocalIndexEntry,
  maxRamGb: number | null,
): LocalEvalVariant | null {
  const variants = entry.variants;
  if (!variants || variants.length === 0) return null;
  if (maxRamGb === null) return variants[0];
  for (const v of variants) {
    const vals = [v.vramGb, v.unifiedGb].filter((n): n is number => typeof n === "number" && n > 0);
    if (vals.length > 0 && Math.min(...vals) <= maxRamGb) {
      return v;
    }
  }
  return null;
}

export function matchLocalIndexScore(
  modelId: string,
  indexMap: Map<string, LocalIndexEntry>,
  quantization?: string | null,
): LocalIndexEntry | null {
  if (!modelId || indexMap.size === 0) return null;
  const fullKey = normalizeModelLookupKey(modelId);
  const repoPart = modelId.includes("/") ? modelId.split("/").slice(1).join("/") : modelId;
  const shortKey = normalizeModelLookupKey(repoPart);
  const quantKey = extractQuantKey(modelId) ?? extractQuantKey(quantization);
  const candidateKeys = [
    fullKey,
    shortKey,
    ...(MODEL_LOOKUP_ALIASES[shortKey] ?? []),
  ].filter(Boolean);

  // 1. Prefer exact (model + quant) match so e.g. NVFP4 doesn't inherit Q8_0's score
  if (quantKey) {
    for (const k of candidateKeys) {
      const exact = indexMap.get(`${k}::${quantKey}`);
      if (exact) return exact;
    }
  }

  // 2. Fallback to base-model best score (with all quant variants + minMemoryGb attached)
  for (const k of candidateKeys) {
    const base = indexMap.get(k);
    if (base) return base;
  }
  return null;
}

export function formatLocalIndexTooltip(entry: LocalIndexEntry): string {
  const parts: string[] = [`OpenEvals Local Index ${entry.localIndex}`];
  const sub: string[] = [];
  if (entry.deepSwe !== undefined) sub.push(`DeepSWE ${entry.deepSwe}`);
  if (entry.terminalBench !== undefined) sub.push(`TB 2.1 ${entry.terminalBench}`);
  if (entry.vramGb !== undefined) sub.push(`${entry.vramGb} GB VRAM`);
  else if (entry.minMemoryGb !== undefined) {
    sub.push(`from ${entry.minMemoryGb} GB${entry.minQuant ? ` (${entry.minQuant})` : ""}`);
  }
  if (entry.unifiedGb !== undefined) sub.push(`${entry.unifiedGb} GB Unified`);
  if (sub.length > 0) parts.push(`(${sub.join(" · ")})`);
  if (entry.displayName) parts.push(`— ${entry.displayName}`);
  return parts.join(" ");
}

let cachedIndexPromise: Promise<Map<string, LocalIndexEntry>> | null = null;

async function fetchJsonSafe(url: string, timeoutMs = 6000): Promise<unknown | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export function loadLocalLeaderboardIndex(
  liveSpace?: ResolvedSpace | null,
): Promise<Map<string, LocalIndexEntry>> {
  if (cachedIndexPromise && !liveSpace) return cachedIndexPromise;

  const task = (async (): Promise<Map<string, LocalIndexEntry>> => {
    const idxFile = liveSpace?.files.find((f) => f.path === "/index.json" || f.path === "index.json");
    const resFile = liveSpace?.files.find((f) => f.path === "/results.json" || f.path === "results.json");
    if (idxFile && liveSpace?.servers?.length) {
      for (const srv of liveSpace.servers) {
        const base = srv.replace(/\/+$/, "");
        const [idxJson, resJson] = await Promise.all([
          fetchJsonSafe(`${base}/${idxFile.sha256}`),
          resFile ? fetchJsonSafe(`${base}/${resFile.sha256}`) : Promise.resolve(null),
        ]);
        if (idxJson) {
          const parsed = parseLocalLeaderboardIndex(idxJson, "nsite_blossom", resJson);
          if (parsed.size > 0) return parsed;
        }
      }
    }

    if (typeof window !== "undefined" && window.location.hostname.toLowerCase().endsWith(".onion")) {
      return new Map();
    }
    const hfUrl = (file: string) => {
      const raw = `${HF_ORIGIN}/spaces/OpenEvals/local-llm-leaderboard/resolve/main/${file}`;
      return import.meta.env.DEV ? raw : `/api/file-preview?url=${encodeURIComponent(raw)}`;
    };
    const [idxJson, resJson] = await Promise.all([
      fetchJsonSafe(hfUrl("index.json")),
      fetchJsonSafe(hfUrl("results.json")),
    ]);
    if (idxJson) {
      return parseLocalLeaderboardIndex(idxJson, "hf_fallback", resJson);
    }
    return new Map();
  })();

  if (!liveSpace) cachedIndexPromise = task;
  return task;
}
