/**
 * Faceted search: filter / sort / paginate the cached kind-2003 feed.
 *
 * All state lives in the URL query string so result links are shareable:
 *   q, type (all|model|dataset), wot (all|follows|network|extended),
 *   format, size, license, health, arch, quant, family, org
 *   (comma-separated, OR within a facet, AND across facets), sort, per, page.
 */
import type { ModelType, ParsedModelEvent } from "@nostrface/core";
import { archiveTotalLikes } from "./feed";
import { canonicalOrgOf, canonicalOrgSlug, classifyFamily } from "./families";
import {
  HARDWARE_TIERS,
  fitsHardwareTier,
  isHardwareTierId,
  type HardwareTierId,
} from "./hardware";
import { healthBucket, type HealthBucket, type ModelHealth } from "./health";
import type { SocialRelation } from "./socialGraph";

export const GIB = 1024 ** 3;

export type SizeBucket = "lt10" | "10-50" | "50-250" | "250+";
/** `label` is a `browse.*` message key. Render with `t(label)`; `value` stays URL state. */
export const SIZE_BUCKETS: { value: SizeBucket; label: string }[] = [
  { value: "lt10", label: "browse.size.lt10" },
  { value: "10-50", label: "browse.size.10-50" },
  { value: "50-250", label: "browse.size.50-250" },
  { value: "250+", label: "browse.size.250plus" },
];

export function sizeBucket(bytes: number): SizeBucket {
  const gb = bytes / GIB;
  if (gb < 10) return "lt10";
  if (gb < 50) return "10-50";
  if (gb < 250) return "50-250";
  return "250+";
}

/** Format facet values: the three common payload formats + multimodal + other. */
export const FORMAT_FACETS = ["safetensors", "gguf", "parquet", "multimodal", "other"] as const;
export type FormatFacet = (typeof FORMAT_FACETS)[number];
const MAIN_FORMATS = new Set(["safetensors", "gguf", "parquet"]);
const MULTIMODAL_RE = /multimodal|vision|image|audio|video|speech|vlm/i;

export function formatFacets(m: ParsedModelEvent): FormatFacet[] {
  const out = new Set<FormatFacet>();
  for (const f of m.formats) {
    if (MAIN_FORMATS.has(f)) out.add(f as FormatFacet);
    else out.add("other");
  }
  if (m.categories.some((c) => MULTIMODAL_RE.test(c))) out.add("multimodal");
  return [...out];
}

export const HEALTH_FACETS: HealthBucket[] = ["immortal", "vulnerable", "endangered", "unknown"];

export type WotFacet = "all" | "follows" | "network" | "extended";
/** `label` is a `browse.*` message key. Render with `t(label)`; `value` stays URL state. */
export const WOT_FACETS: { value: WotFacet; label: string; maxDistance: number | null }[] = [
  { value: "all", label: "browse.wot.all", maxDistance: null },
  { value: "follows", label: "browse.wot.follows", maxDistance: 1 },
  { value: "network", label: "browse.wot.network", maxDistance: 2 },
  { value: "extended", label: "browse.wot.extended", maxDistance: 3 },
];

export type SortKey = "relevance" | "trust" | "newest" | "largest" | "smallest" | "seeded" | "liked" | "name";
/** `label` is a `browse.*` message key. Render with `t(label)`; `value` stays URL state. */
export const SORTS: { value: SortKey; label: string }[] = [
  { value: "relevance", label: "browse.sort.relevance" },
  { value: "trust", label: "browse.sort.trust" },
  { value: "newest", label: "browse.sort.newest" },
  { value: "largest", label: "browse.sort.largest" },
  { value: "smallest", label: "browse.sort.smallest" },
  { value: "seeded", label: "browse.sort.seeded" },
  { value: "liked", label: "browse.sort.liked" },
  { value: "name", label: "browse.sort.name" },
];

export const PAGE_SIZES = [25, 50, 100] as const;

export type FacetType = "all" | ModelType;

export interface FacetState {
  q: string;
  type: FacetType;
  wot: WotFacet;
  ipfs: boolean;
  hw?: HardwareTierId | null;
  format: string[];
  size: string[];
  license: string[];
  health: string[];
  arch: string[];
  quant: string[];
  family: string[];
  org: string[];
  sort: SortKey;
  per: number;
  page: number;
}

const LIST_KEYS = ["format", "size", "license", "health", "arch", "quant", "family", "org"] as const;
export type ListFacetKey = (typeof LIST_KEYS)[number];

function list(params: URLSearchParams, key: string): string[] {
  const raw = params.get(key);
  if (!raw) return [];
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

export function readFacetState(params: URLSearchParams): FacetState {
  const typeRaw = params.get("type");
  const wotRaw = params.get("wot") as WotFacet | null;
  const ipfsRaw = params.get("ipfs");
  const hwRaw = params.get("hw")?.trim().toLowerCase() ?? null;
  const sortRaw = params.get("sort") as SortKey | null;
  const perRaw = Number(params.get("per"));
  const pageRaw = Number(params.get("page"));
  return {
    q: params.get("q") ?? "",
    type: typeRaw === "model" || typeRaw === "dataset" ? typeRaw : "all",
    wot: wotRaw && WOT_FACETS.some((w) => w.value === wotRaw) ? wotRaw : "all",
    ipfs: ipfsRaw === "1" || ipfsRaw === "true",
    hw: isHardwareTierId(hwRaw) ? hwRaw : null,
    format: list(params, "format"),
    size: list(params, "size"),
    license: list(params, "license"),
    health: list(params, "health"),
    arch: list(params, "arch"),
    quant: list(params, "quant"),
    family: list(params, "family").map((v) => v.toLowerCase()),
    org: [...new Set(list(params, "org").map((v) => canonicalOrgSlug(v)).filter(Boolean))],
    sort: sortRaw && SORTS.some((s) => s.value === sortRaw) ? sortRaw : "relevance",
    per: (PAGE_SIZES as readonly number[]).includes(perRaw) ? perRaw : 25,
    page: Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1,
  };
}

/** Serialize, omitting defaults so URLs stay short. */
export function writeFacetState(s: FacetState): URLSearchParams {
  const p = new URLSearchParams();
  if (s.q.trim()) p.set("q", s.q);
  if (s.type !== "all") p.set("type", s.type);
  if (s.wot !== "all") p.set("wot", s.wot);
  if (s.ipfs) p.set("ipfs", "1");
  if (s.hw) p.set("hw", s.hw);
  for (const k of LIST_KEYS) if (s[k].length > 0) p.set(k, s[k].join(","));
  if (s.sort !== "relevance") p.set("sort", s.sort);
  if (s.per !== 25) p.set("per", String(s.per));
  if (s.page !== 1) p.set("page", String(s.page));
  return p;
}

export interface Row {
  m: ParsedModelEvent;
  health: ModelHealth;
  social?: SocialRelation;
}

export function matchesWot(r: Row, wot: WotFacet): boolean {
  if (wot === "all") return true;
  const dist = r.social?.distance;
  if (dist === null || dist === undefined) return false;
  if (wot === "follows") return dist <= 1;
  if (wot === "network") return dist <= 2;
  if (wot === "extended") return dist <= 3;
  return true;
}

/** Value(s) a row contributes to each facet. */
export function facetValues(r: Row, key: ListFacetKey): string[] {
  const m = r.m;
  switch (key) {
    case "format":
      return formatFacets(m);
    case "size":
      return [sizeBucket(m.totalSize)];
    case "license":
      return m.license ? [m.license] : [];
    case "health":
      return [healthBucket(r.health)];
    case "arch":
      return m.architecture ? [m.architecture] : [];
    case "quant":
      return m.quantization ? [m.quantization] : [];
    case "family": {
      const fam = classifyFamily(m);
      return fam ? [fam] : [];
    }
    case "org": {
      const org = canonicalOrgOf(m.modelId);
      return org ? [org] : [];
    }
  }
}

function tokens(q: string): string[] {
  return q.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/** Text score: 0 = no match. Infohash/title/id hits weigh more than description. */
export function textScore(m: ParsedModelEvent, q: string): number {
  const toks = tokens(q);
  if (toks.length === 0) return 1;
  const title = m.title.toLowerCase();
  const id = m.modelId.toLowerCase();
  const hash = m.infoHashHex.toLowerCase();
  const hashV2 = (m.infoHashV2 ?? "").toLowerCase();
  const meta = [m.type, m.architecture, m.quantization, m.params, m.license, ...m.formats, ...m.categories]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const desc = (m.description ?? "").toLowerCase();
  let score = 0;
  for (const t of toks) {
    let s = 0;
    if (hash.includes(t) || (hashV2 && hashV2.includes(t))) s += 6;
    if (title.includes(t)) s += 4;
    if (id.includes(t)) s += 3;
    if (meta.includes(t)) s += 2;
    if (desc.includes(t)) s += 1;
    if (s === 0) return 0;
    score += s;
  }
  return score;
}

function matchesFacets(r: Row, s: FacetState, skip?: ListFacetKey): boolean {
  for (const k of LIST_KEYS) {
    if (k === skip) continue;
    const want = s[k];
    if (want.length === 0) continue;
    const have = facetValues(r, k);
    if (!have.some((v) => want.includes(v))) return false;
  }
  return true;
}

/** Rows of the selected type + WoT + IPFS + Hardware Fit scope that match the text query (pre-facet). */
export function baseRows(rows: Row[], s: FacetState, skipIpfs = false, skipHw = false): Row[] {
  return rows.filter(
    (r) =>
      (s.type === "all" || r.m.type === s.type) &&
      matchesWot(r, s.wot) &&
      (skipIpfs || !s.ipfs || r.m.ipfsCids.length > 0) &&
      (skipHw || !s.hw || fitsHardwareTier(r.m, s.hw)) &&
      textScore(r.m, s.q) > 0,
  );
}

export function applyFacets(rows: Row[], s: FacetState): Row[] {
  const out = baseRows(rows, s).filter((r) => matchesFacets(r, s));
  return sortRows(out, s);
}

function socialOrderDistance(r: Row): number {
  if (r.social?.isOvermuted) return 2000;
  return r.social?.distance ?? 1000;
}

function compareSocialTrust(a: Row, b: Row): number {
  return (
    socialOrderDistance(a) - socialOrderDistance(b) ||
    (b.social?.followedByFriendsCount ?? 0) - (a.social?.followedByFriendsCount ?? 0)
  );
}

export function sortRows(rows: Row[], s: FacetState): Row[] {
  const byNewest = (a: Row, b: Row) => b.m.event.created_at - a.m.event.created_at;
  const out = [...rows];
  switch (s.sort) {
    case "relevance":
      if (!s.q.trim()) return out.sort((a, b) => compareSocialTrust(a, b) || byNewest(a, b));
      return out.sort(
        (a, b) =>
          textScore(b.m, s.q) - textScore(a.m, s.q) ||
          compareSocialTrust(a, b) ||
          byNewest(a, b),
      );
    case "trust":
      return out.sort(
        (a, b) =>
          compareSocialTrust(a, b) ||
          b.health.seeders - a.health.seeders ||
          byNewest(a, b),
      );
    case "newest":
      return out.sort(byNewest);
    case "largest":
      return out.sort((a, b) => b.m.totalSize - a.m.totalSize || byNewest(a, b));
    case "smallest":
      return out.sort((a, b) => a.m.totalSize - b.m.totalSize || byNewest(a, b));
    case "seeded":
      return out.sort(
        (a, b) =>
          // trusted numbers outrank claimed ones at equal seeders
          b.health.seeders - a.health.seeders ||
          Number(b.health.source === "trusted") - Number(a.health.source === "trusted") ||
          byNewest(a, b),
      );
    case "liked":
      return out.sort(
        (a, b) =>
          archiveTotalLikes(b.m) - archiveTotalLikes(a.m) ||
          b.health.seeders - a.health.seeders ||
          byNewest(a, b),
      );
    case "name":
      return out.sort((a, b) => a.m.title.localeCompare(b.m.title) || byNewest(a, b));
  }
}

/**
 * Option counts for one facet, computed with every OTHER facet applied
 * (standard disjunctive faceting), so counts show what a click would yield.
 */
export function facetCounts(
  rows: Row[],
  s: FacetState,
  key: ListFacetKey,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const r of baseRows(rows, s)) {
    if (!matchesFacets(r, s, key)) continue;
    for (const v of new Set(facetValues(r, key))) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return counts;
}

/** Counts per WoT scope holding type + text query + IPFS + list facets constant. */
export function wotCounts(rows: Row[], s: FacetState): Record<WotFacet, number> {
  const counts: Record<WotFacet, number> = { all: 0, follows: 0, network: 0, extended: 0 };
  for (const r of rows) {
    if (s.type !== "all" && r.m.type !== s.type) continue;
    if (s.ipfs && r.m.ipfsCids.length === 0) continue;
    if (textScore(r.m, s.q) <= 0) continue;
    if (!matchesFacets(r, s)) continue;
    counts.all += 1;
    if (matchesWot(r, "follows")) counts.follows += 1;
    if (matchesWot(r, "network")) counts.network += 1;
    if (matchesWot(r, "extended")) counts.extended += 1;
  }
  return counts;
}

/** Count of rows carrying at least one verified IPFS CID under all other active facets. */
export function ipfsCount(rows: Row[], s: FacetState): number {
  let n = 0;
  for (const r of baseRows(rows, s, true)) {
    if (!matchesFacets(r, s)) continue;
    if (r.m.ipfsCids.length > 0) n += 1;
  }
  return n;
}

/** Count of models fitting each hardware rig tier under all other active facets. */
export function hardwareCounts(rows: Row[], s: FacetState): Record<HardwareTierId, number> {
  const counts: Record<HardwareTierId, number> = {
    "16g": 0,
    "32g": 0,
    "96g": 0,
    "128g": 0,
    "256g": 0,
    datacenter: 0,
  };
  for (const r of baseRows(rows, s, false, true)) {
    if (!matchesFacets(r, s)) continue;
    if (r.m.type !== "model") continue;
    for (const tier of HARDWARE_TIERS) {
      if (fitsHardwareTier(r.m, tier.id)) counts[tier.id] += 1;
    }
  }
  return counts;
}

export function paginate<T>(items: T[], per: number, page: number): { slice: T[]; pages: number; page: number } {
  const pages = Math.max(1, Math.ceil(items.length / per));
  const p = Math.min(Math.max(1, page), pages);
  return { slice: items.slice((p - 1) * per, p * per), pages, page: p };
}
