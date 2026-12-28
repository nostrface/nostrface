/**
 * Relay-backed feed hooks (Discover/Search/Detail) + social helpers.
 *
 * Connects a RelayPool to the configured relays (default ws://127.0.0.1:7777),
 * REQs the relevant kinds, parses + signature-verifies each event via core,
 * and caches results in localStorage (TTL + stale-while-revalidate) so the
 * pages keep working when the relay pool is unreachable (PRD §6 offline-first).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { finalizeEvent, type Event, type EventTemplate } from "nostr-tools";
import {
  RelayPool,
  classifyHealth,
  isValidOapContentId,
  parseModelEvent,
  parseCommentEvent,
  parseReactionEvent,
  parseSeedingStatusEvent,
  buildCommentTags,
  buildReactionTags,
  buildUnlikeDeletionTags,
  buildSeedingStatusTags,
  buildReportTags,
  COMMENT_EVENT_KIND,
  DELETION_EVENT_KIND,
  REACTION_EVENT_KIND,
  SEEDING_STATUS_KIND,
  REPORT_EVENT_KIND,
  SWARM_HEALTH_KIND,
  TRACKER_SCRAPE_SOURCE,
  isNip07Available,
  signWithNip07,
  loadOrCreateLocalKey,
  type ParsedModelEvent,
  type ParsedCommentEvent,
  type ParsedSeedingStatus,
  type ParsedSwarmHealth,
  type CommentInput,
  type ReactionInput,
  type SeedingStatusInput,
  type ReportInput,
  type PublishResult,
} from "@nostrface/core";
import {
  RELAYS_CHANGED_EVENT,
  allowPublicSocialRelays,
  countConfiguredConnected,
  loadRelays,
  reportRelayActivity,
} from "./store";
import { buildHealthIndex, EMPTY_HEALTH_INDEX, type HealthIndex } from "./health";
import { runTimeSlicedSlices, runTimeSliced } from "./incremental";
import { cacheGet, cacheRemove, cacheSet } from "./cache";
import { idbCacheGet, idbCacheSet } from "./idbCache";
import { getSocialRelation, observeSocialGraphEvent, useSocialGraph } from "./socialGraph";
import { getCachedProfileName, rememberProfile } from "./profiles";

/** Compact edge-cached catalog summary (/api/stats.json, ~200 KB gzipped) for
 *  Discover / Search / Swarm / Profile list views. Single-model detail pages always
 *  fetch and Schnorr-verify the full raw signed kind:2003 event via /api/model/:hash.json
 *  and/or WebSocket relays. */
interface HttpStatsArchive {
  modelId: string;
  title: string;
  type: "model" | "dataset";
  infoHashHex: string;
  infoHashV2: string | null;
  oapContentId?: string | null;
  totalSize: number;
  formats: string[];
  license: string | null;
  architecture: string | null;
  quantization: string | null;
  params: string | null;
  baseModel?: string | null;
  revision?: string | null;
  upstream?: string | null;
  pubkey?: string;
  eventId?: string;
  hashesPublished?: boolean;
  filesCount: number;
  ipfsCids?: string[];
  seeders: number;
  leechers: number;
  likes?: number;
  hfLikes?: number;
  trendingScore?: number;
  completed?: number | null;
  scrapedAt?: number | null;
  healthPubkey?: string | null;
  createdAt: number;
}

export interface HttpStats {
  generatedAt: number;
  archives: HttpStatsArchive[];
}

/**
 * Compact columnar catalog index (`/catalog-index.json`, `v: 2`) served by
 * NostrFace relays and edge-cached at `/api/catalog-index.json`. Interns
 * repeated pubkeys, drops redundant field names and standard HF upstream URLs
 * (~2.9× smaller raw JSON, ~7× smaller gzipped over the wire vs `/stats.json`).
 */
export interface CompactCatalogIndex {
  v: 2;
  generatedAt: number;
  totalArchives?: number;
  models?: number;
  datasets?: number;
  totalBytes?: number;
  seeders?: number;
  leechers?: number;
  endangered?: number;
  verifiedCount?: number;
  pubkeys: string[];
  rows: [
    string,
    string | null,
    0 | 1,
    string,
    string | null,
    string | null,
    number,
    string[],
    string | null,
    string | null,
    string | null,
    string | null,
    string | null,
    string | null,
    string | 0 | null,
    number,
    0 | 1,
    number,
    string[] | null,
    number,
    number,
    number | null,
    number | null,
    number,
    number,
    number?,
    number?,
    number?,
  ][];
}

export function rehydrateCompactCatalog(c: CompactCatalogIndex): HttpStats {
  const pubkeys = Array.isArray(c.pubkeys) ? c.pubkeys : [];
  const archives: HttpStatsArchive[] = (Array.isArray(c.rows) ? c.rows : []).map((r) => {
    const modelId = r[0];
    const type: "model" | "dataset" = r[2] === 1 ? "dataset" : "model";
    const upCode = r[14];
    const upstream =
      upCode === 0
        ? type === "dataset"
          ? `https://huggingface.co/datasets/${modelId}`
          : `https://huggingface.co/${modelId}`
        : upCode;
    return {
      modelId,
      title: r[1] ?? modelId,
      type,
      infoHashHex: r[3],
      infoHashV2: r[4],
      oapContentId: r[5],
      totalSize: r[6],
      formats: r[7] ?? [],
      license: r[8],
      architecture: r[9],
      quantization: r[10],
      params: r[11],
      baseModel: r[12],
      revision: r[13],
      upstream,
      pubkey: r[15] >= 0 ? pubkeys[r[15]] : undefined,
      hashesPublished: r[16] === 1,
      filesCount: r[17],
      ...(r[18] && r[18].length > 0 ? { ipfsCids: r[18] } : {}),
      seeders: r[19],
      leechers: r[20],
      likes: typeof r[25] === "number" ? r[25] : 0,
      hfLikes: typeof r[26] === "number" ? r[26] : 0,
      trendingScore: typeof r[27] === "number" ? r[27] : 0,
      completed: r[21],
      scrapedAt: r[22],
      healthPubkey: r[23] >= 0 ? pubkeys[r[23]] ?? null : null,
      createdAt: r[24],
    };
  });
  return { generatedAt: c.generatedAt, archives };
}

/** Normalize either compact `v: 2` or legacy `/stats.json` payloads into `HttpStats`. */
export function normalizeCatalogPayload(raw: unknown): HttpStats | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<CompactCatalogIndex> & Partial<HttpStats>;
  if (obj.v === 2 && Array.isArray(obj.rows) && obj.rows.length > 0) {
    return rehydrateCompactCatalog(obj as CompactCatalogIndex);
  }
  if (Array.isArray(obj.archives) && obj.archives.length > 0) {
    return obj as HttpStats;
  }
  return null;
}

interface HttpSingleModel {
  model: Event;
  health: Event | null;
  likes?: number;
  hfLikes?: number;
  trendingScore?: number;
}

const STATS_CACHE_KEY = "stats:v1";
const CATALOG_IDB_KEY = "catalog:v2";
/** In-memory reference to the latest hydrated catalog so SPA route transitions hydrate synchronously in 0ms. */
let lastHttpStats: HttpStats | null = null;

async function readCachedCatalogStats(): Promise<HttpStats | null> {
  if (lastHttpStats && lastHttpStats.archives.length > 0) return lastHttpStats;
  const idbEntry = await idbCacheGet<unknown>(CATALOG_IDB_KEY);
  const fromIdb = normalizeCatalogPayload(idbEntry?.data);
  if (fromIdb) {
    lastHttpStats = fromIdb;
    return fromIdb;
  }
  const legacy = cacheGet<unknown>(STATS_CACHE_KEY);
  const fromLegacy = normalizeCatalogPayload(legacy?.data);
  if (fromLegacy) {
    lastHttpStats = fromLegacy;
    return fromLegacy;
  }
  return null;
}

function isNostrFaceRelay(url: string): boolean {
  return (
    url.includes("relay.nostrface.co") ||
    url.includes("relay2.nostrface.co") ||
    url.includes("relay3.nostrface.co") ||
    url.includes("relay.nostrface.cx") ||
    url.includes("relay2.nostrface.cx") ||
    url.includes("relay3.nostrface.cx")
  );
}

function isNostrFaceHost(host: string): boolean {
  return (
    host === "nostrface.co" ||
    host.endsWith(".nostrface.co") ||
    host === "nostrface.cx" ||
    host.endsWith(".nostrface.cx")
  );
}

function relayHttpUrl(relayUrl: string, pathname: string): string | null {
  try {
    const u = new URL(relayUrl);
    if (u.protocol !== "wss:") return null;
    u.protocol = "https:";
    u.pathname = pathname;
    u.search = "";
    u.hash = "";
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * True when CORS-enabled HTTP `/stats.json` & `/model/:id.json` bootstrap can be
 * used for configured NostrFace relays (on `nostrface.co`, `localhost` dev,
 * Nsite gateways, or self-hosted clearnet origins — strictly disabled on Tor
 * `.onion` origins so `.onion` visitors never make clearnet HTTP requests).
 */
function canUseEdgeApi(relays: string[]): boolean {
  if (typeof window === "undefined") return false;
  const host = window.location.hostname.toLowerCase();
  if (host.endsWith(".onion")) return false;
  return relays.some(isNostrFaceRelay);
}

function resolveHttpStatsUrls(relays: string[]): string[] {
  if (!canUseEdgeApi(relays)) return [];
  const host = window.location.hostname.toLowerCase();
  const isNostrFaceOrigin = isNostrFaceHost(host);
  const urls: string[] = [];
  // Prefer compact v2 catalog index (~2.9× smaller JSON, ~7× smaller gzipped)
  if (isNostrFaceOrigin) {
    urls.push("/api/catalog-index.json");
  }
  for (const r of relays) {
    if (!isNostrFaceRelay(r)) continue;
    const candidate = relayHttpUrl(r, "/catalog-index.json");
    if (candidate && !urls.includes(candidate)) urls.push(candidate);
  }
  // Automatic fallback to legacy /stats.json if an older relay lacks /catalog-index.json
  if (isNostrFaceOrigin) {
    urls.push("/api/stats.json");
  }
  for (const r of relays) {
    if (!isNostrFaceRelay(r)) continue;
    const candidate = relayHttpUrl(r, "/stats.json");
    if (candidate && !urls.includes(candidate)) urls.push(candidate);
  }
  return urls;
}

function resolveHttpModelUrls(encodedKey: string, relays: string[]): string[] {
  if (!canUseEdgeApi(relays)) return [];
  const host = window.location.hostname.toLowerCase();
  const urls: string[] = [];
  if (isNostrFaceHost(host)) {
    urls.push(`/api/model/${encodedKey}.json`);
  }
  for (const r of relays) {
    if (!isNostrFaceRelay(r)) continue;
    const candidate = relayHttpUrl(r, `/model/${encodedKey}.json`);
    if (candidate && !urls.includes(candidate)) urls.push(candidate);
  }
  return urls;
}

let httpStatsMemo: { key: string; promise: Promise<HttpStats | null> } | null = null;

function fetchDefaultHttpStats(relays: string[]): Promise<HttpStats | null> {
  const urls = resolveHttpStatsUrls(relays);
  if (urls.length === 0) return Promise.resolve(null);
  const key = urls.join("|");
  if (!httpStatsMemo || httpStatsMemo.key !== key) {
    const promise = (async (): Promise<HttpStats | null> => {
      for (const url of urls) {
        try {
          const isAbsolute = !url.startsWith("/");
          const res = await fetch(url, {
            headers: { Accept: "application/json" },
            ...(isAbsolute
              ? { credentials: "omit" as const, referrerPolicy: "no-referrer" as const }
              : {}),
          });
          if (!res.ok) continue;
          const raw = (await res.json()) as unknown;
          const data = normalizeCatalogPayload(raw);
          if (data) {
            lastHttpStats = data;
            // Persist in IndexedDB (no 5 MiB localStorage cap) and reclaim legacy localStorage slot
            void idbCacheSet(CATALOG_IDB_KEY, raw);
            cacheRemove(STATS_CACHE_KEY);
            return data;
          }
        } catch {
          /* fall through to next configured relay origin */
        }
      }
      if (httpStatsMemo?.key === key) httpStatsMemo = null;
      return null;
    })();
    httpStatsMemo = { key, promise };
  }
  return httpStatsMemo.promise;
}

function fetchEdgeModel(
  infoHashOrOapId: string,
  relays: string[],
): Promise<HttpSingleModel | null> {
  const key = infoHashOrOapId.trim().toLowerCase();
  if (!/^[0-9a-f]{40,64}$/.test(key) && !isValidOapContentId(key)) {
    return Promise.resolve(null);
  }
  const urls = resolveHttpModelUrls(encodeURIComponent(key), relays);
  if (urls.length === 0) return Promise.resolve(null);
  return (async (): Promise<HttpSingleModel | null> => {
    for (const url of urls) {
      try {
        const isAbsolute = !url.startsWith("/");
        const res = await fetch(url, {
          headers: { Accept: "application/json" },
          ...(isAbsolute
            ? { credentials: "omit" as const, referrerPolicy: "no-referrer" as const }
            : {}),
        });
        if (!res.ok) continue;
        const single = (await res.json()) as HttpSingleModel;
        if (single?.model) return single;
      } catch {
        /* try next relay origin */
      }
    }
    return null;
  })();
}

/** Module-level live likes/hfLikes cache keyed by lowercase infohash so
 *  Detail <-> List transitions preserve fresh counts without re-fetching. */
const likesByHashCache = new Map<string, { likes: number; hfLikes: number }>();

// ---------------------------------------------------------------------------
// Reference-counted shared RelayPool multiplexer (prevents 9–25+ redundant
// WebSocket handshakes/tear-downs across concurrent hooks on a single page).
// ---------------------------------------------------------------------------
interface SharedPoolEntry {
  key: string;
  pool: RelayPool;
  connectPromise: Promise<void>;
  refs: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

const SHARED_POOL_IDLE_MS = import.meta.env.MODE === "test" ? 0 : 12_000;
const sharedPools = new Map<string, SharedPoolEntry>();

export async function withSharedRelayPool<T>(
  relays: string[],
  timeoutMs: number,
  fn: (pool: RelayPool, opened: number) => Promise<T>,
): Promise<T> {
  const clean = Array.from(new Set(relays.map((r) => r.trim()).filter(Boolean)));
  if (clean.length === 0) {
    const emptyPool = new RelayPool([], { timeoutMs });
    return fn(emptyPool, 0);
  }
  const key = clean.slice().sort().join(",");
  let entry = sharedPools.get(key);
  if (!entry) {
    const pool = new RelayPool(clean, { timeoutMs: Math.max(timeoutMs, 6000) });
    const connectPromise = pool.connect().catch(() => {
      /* partial relay availability is normal; callers check pool.connectedRelays.length */
    });
    entry = { key, pool, connectPromise, refs: 0, idleTimer: null };
    sharedPools.set(key, entry);
  } else if (entry.idleTimer !== null) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
  entry.refs += 1;
  const activeEntry = entry;
  try {
    await activeEntry.connectPromise;
    let opened = activeEntry.pool.connectedRelays.length;
    // If cached pool lost all sockets while idle, reconnect once cleanly
    if (opened === 0 && activeEntry.refs === 1) {
      activeEntry.pool.close();
      const freshPool = new RelayPool(clean, { timeoutMs: Math.max(timeoutMs, 6000) });
      activeEntry.pool = freshPool;
      activeEntry.connectPromise = freshPool.connect().catch(() => {});
      await activeEntry.connectPromise;
      opened = freshPool.connectedRelays.length;
    }
    if (opened > 0) {
      const configured = countConfiguredConnected(activeEntry.pool.connectedRelays);
      if (configured.online > 0) {
        reportRelayActivity(configured.online, configured.total);
      }
    }
    return await fn(activeEntry.pool, opened);
  } finally {
    activeEntry.refs = Math.max(0, activeEntry.refs - 1);
    if (activeEntry.refs === 0) {
      if (SHARED_POOL_IDLE_MS <= 0) {
        sharedPools.delete(key);
        activeEntry.pool.close();
      } else {
        activeEntry.idleTimer = setTimeout(() => {
          if (activeEntry.refs === 0) {
            sharedPools.delete(key);
            activeEntry.pool.close();
          }
        }, SHARED_POOL_IDLE_MS);
      }
    }
  }
}

if (typeof window !== "undefined") {
  window.addEventListener(RELAYS_CHANGED_EVENT, () => {
    for (const [k, e] of sharedPools) {
      if (e.idleTimer !== null) clearTimeout(e.idleTimer);
      if (e.refs === 0) {
        sharedPools.delete(k);
        e.pool.close();
      }
    }
  });
}
let likesCacheVersion = 0;
const likesCacheListeners = new Set<() => void>();

function rememberArchiveLikes(infoHashHex: string, likes?: number, hfLikes?: number): void {
  const h = infoHashHex.toLowerCase();
  if (!h) return;
  const prev = likesByHashCache.get(h);
  const nextLikes = typeof likes === "number" && Number.isFinite(likes) ? Math.max(0, Math.floor(likes)) : (prev?.likes ?? 0);
  const nextHf = typeof hfLikes === "number" && Number.isFinite(hfLikes) ? Math.max(0, Math.floor(hfLikes)) : (prev?.hfLikes ?? 0);
  if (prev && prev.likes === nextLikes && prev.hfLikes === nextHf) return;
  if (nextLikes > 0 || nextHf > 0 || prev) {
    likesByHashCache.set(h, { likes: nextLikes, hfLikes: nextHf });
    likesCacheVersion += 1;
    for (const fn of likesCacheListeners) fn();
  }
}

/** Native NostrFace (NIP-25 kind:7) like count for an archive. */
export function archiveLikes(m: ParsedModelEvent): number {
  const h = m.infoHashHex.toLowerCase();
  const cached = likesByHashCache.get(h);
  if (cached) return cached.likes;
  const raw = m.event.tags.find((t) => t[0] === "ow_likes")?.[1];
  const n = raw ? Number(raw) : 0;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Upstream Hugging Face like count for an archive (from relay hf-metrics sidecar). */
export function archiveHfLikes(m: ParsedModelEvent): number {
  const h = m.infoHashHex.toLowerCase();
  const cached = likesByHashCache.get(h);
  if (cached) return cached.hfLikes;
  const raw = m.event.tags.find((t) => t[0] === "ow_hf_likes")?.[1];
  const n = raw ? Number(raw) : 0;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Upstream Hugging Face trending score for an archive (from relay hf-metrics sidecar). */
export function archiveTrendingScore(m: ParsedModelEvent): number {
  const raw = m.event.tags.find((t) => t[0] === "ow_trending")?.[1];
  const n = raw ? Number(raw) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Combined popularity score used by "Most liked" sort (native NostrFace + upstream HF). */
export function archiveTotalLikes(m: ParsedModelEvent): number {
  return archiveLikes(m) + archiveHfLikes(m);
}

/** Composite live trending score combining HF trendingScore, NostrFace native likes,
 *  active P2P swarm demand (seeders + leechers), and a gentle recency/HF-likes tie-breaker. */
export function trendingRankScore(
  m: ParsedModelEvent,
  seeders = 0,
  leechers = 0,
  nowSec = Math.floor(Date.now() / 1000),
): number {
  const hfTrend = archiveTrendingScore(m);
  const nfLikes = archiveLikes(m);
  const hfLikes = archiveHfLikes(m);
  const ageDays = Math.max(0, (nowSec - (m.event.created_at || 0)) / 86_400);
  const recencyBoost = Math.max(0, 14 - ageDays) * 0.4;
  // HF trendingScore dominates when present (typically 5–600); NostrFace likes & active P2P demand boost cleanly
  return (
    hfTrend * 10 +
    nfLikes * 15 +
    Math.min(seeders, 100) * 1.2 +
    Math.min(leechers, 100) * 2.0 +
    Math.log10(hfLikes + 1) * 3.5 +
    recencyBoost
  );
}

/** Real file count for both full kind:2003 events and compact /stats.json summaries. */
export function archiveFileCount(m: ParsedModelEvent): number {
  const tagVal = m.event.tags.find((t) => t[0] === "files_count")?.[1];
  const fromTag = tagVal ? Number(tagVal) : 0;
  return Math.max(m.files.length, Number.isFinite(fromTag) && fromTag > 0 ? fromTag : 0);
}

/** Convert a compact /api/stats.json archive entry into a list-view ParsedModelEvent.
 *  Never inserted into `cache` (fullModelCache) so ModelDetail always fetches & verifies
 *  the complete signed kind:2003 event with full file list and Schnorr signature. */
function summaryToParsedModel(a: HttpStatsArchive): ParsedModelEvent {
  const pubkey = a.pubkey ?? "";
  const id = a.eventId ?? `summary:${a.infoHashHex.toLowerCase()}`;
  const likes = typeof a.likes === "number" && a.likes > 0 ? Math.floor(a.likes) : 0;
  const hfLikes = typeof a.hfLikes === "number" && a.hfLikes > 0 ? Math.floor(a.hfLikes) : 0;
  const trendingScore = typeof a.trendingScore === "number" && a.trendingScore > 0 ? a.trendingScore : 0;
  rememberArchiveLikes(a.infoHashHex, likes, hfLikes);
  const tags: string[][] = [
    ["x", a.infoHashHex.toLowerCase()],
    ["title", a.title],
    ["d", a.modelId],
    ["type", a.type],
  ];
  if (a.infoHashV2) tags.push(["i", `btmh:1220${a.infoHashV2.toLowerCase()}`]);
  if (a.oapContentId) tags.push(["i", a.oapContentId.toLowerCase()]);
  if (a.baseModel) tags.push(["base_model", a.baseModel]);
  if (a.filesCount > 0) tags.push(["files_count", String(a.filesCount)]);
  if (a.seeders > 0) tags.push(["seeders", String(a.seeders)]);
  if (a.leechers > 0) tags.push(["leechers", String(a.leechers)]);
  if (likes > 0) tags.push(["ow_likes", String(likes)]);
  if (hfLikes > 0) tags.push(["ow_hf_likes", String(hfLikes)]);
  if (trendingScore > 0) tags.push(["ow_trending", String(trendingScore)]);
  return {
    event: {
      id,
      pubkey,
      created_at: a.createdAt,
      kind: 2003,
      tags,
      content: "",
      sig: "",
    },
    title: a.title,
    modelId: a.modelId,
    infoHashHex: a.infoHashHex.toLowerCase(),
    infoHashV2: a.infoHashV2?.toLowerCase() || undefined,
    ...(a.oapContentId ? { oapContentId: a.oapContentId.toLowerCase() } : {}),
    type: a.type,
    revision: a.revision || undefined,
    upstream: a.upstream || undefined,
    formats: Array.isArray(a.formats) ? a.formats : [],
    totalSize: a.totalSize,
    trackers: [],
    license: a.license || undefined,
    architecture: a.architecture || undefined,
    quantization: a.quantization || undefined,
    params: a.params || undefined,
    baseModel: a.baseModel || undefined,
    files: a.hashesPublished
      ? [{ name: "manifest", size: a.totalSize, sha256: "verified" }]
      : [],
    webSeeds: [],
    webSeedEntries: [],
    ipfsCids: Array.isArray(a.ipfsCids) ? a.ipfsCids : [],
    categories: [],
    description: "",
  };
}

function buildHealthIndexFromStats(stats: HttpStats, follows: Iterable<string>): HealthIndex {
  const followSet = new Set(follows);
  const trusted = new Map<string, ParsedSwarmHealth>();
  const claimed = new Map<string, ParsedSwarmHealth>();
  let reports = 0;

  for (const a of stats.archives) {
    const hash = a.infoHashHex.toLowerCase();
    const scrapedAt = a.scrapedAt ?? stats.generatedAt;
    const pubkey = a.healthPubkey ?? a.pubkey ?? "";
    if (!a.scrapedAt && a.seeders === 0 && a.leechers === 0) continue;
    reports += 1;
    const entry: ParsedSwarmHealth = {
      event: {
        id: `health:${hash}`,
        pubkey,
        created_at: scrapedAt,
        kind: SWARM_HEALTH_KIND,
        tags: [],
        content: "",
        sig: "",
      },
      pubkey,
      infoHashHex: hash,
      infoHashV2Hex: a.infoHashV2?.toLowerCase() || undefined,
      modelId: a.modelId,
      seeders: a.seeders,
      leechers: a.leechers,
      completed: a.completed ?? 0,
      trackers: [],
      scrapedAt,
      health: classifyHealth(a.seeders),
    };
    if (pubkey && followSet.has(pubkey)) {
      trusted.set(hash, entry);
    } else {
      claimed.set(hash, entry);
    }
  }
  return { trusted, claimed, reports };
}

function mergeHealthIndexes(base: HealthIndex, delta: HealthIndex): HealthIndex {
  if (delta.reports === 0) return base;
  if (base.reports === 0) return delta;
  const trusted = new Map(base.trusted);
  for (const [k, v] of delta.trusted) {
    const prev = trusted.get(k);
    if (!prev || v.scrapedAt >= prev.scrapedAt) trusted.set(k, v);
  }
  const claimed = new Map(base.claimed);
  for (const [k, v] of delta.claimed) {
    const prev = claimed.get(k);
    if (!prev || v.scrapedAt >= prev.scrapedAt) claimed.set(k, v);
  }
  return { trusted, claimed, reports: Math.max(base.reports, trusted.size + claimed.size) };
}

export type FeedStatus = "connecting" | "open" | "degraded" | "closed" | "error";

/** Full, Schnorr-verified kind:2003 models keyed by infohash (v1 & v2). */
const cache = new Map<string, ParsedModelEvent>();
/** Lightweight list-view summaries from /api/stats.json (used for catalog & link lookups). */
const summaryCache = new Map<string, ParsedModelEvent>();
let summaryCacheVersion = 0;
const summaryCacheListeners = new Set<() => void>();
let summaryNotifyQueued = false;

function notifySummaryCache(): void {
  summaryCacheVersion += 1;
  if (summaryNotifyQueued) return;
  summaryNotifyQueued = true;
  queueMicrotask(() => {
    summaryNotifyQueued = false;
    for (const fn of summaryCacheListeners) fn();
  });
}

export function modelLookupTag(key: string) {
  return isValidOapContentId(key) ? "i" : "x";
}

export function matchesModelKey(model: ParsedModelEvent, key: string) {
  return Boolean(model.event.sig) && (model.infoHashHex.toLowerCase() === key ||
    model.infoHashV2?.toLowerCase() === key || model.oapContentId === key);
}

export function getCachedModel(infoHashHex: string): ParsedModelEvent | undefined {
  return cache.get(infoHashHex.toLowerCase());
}

function storeFullModel(p: ParsedModelEvent): void {
  const hash = p.infoHashHex.toLowerCase();
  const prev = summaryCache.get(hash);
  cache.set(hash, p);
  if (p.oapContentId && p.event.sig) cache.set(p.oapContentId, p);
  if (p.infoHashV2) cache.set(p.infoHashV2.toLowerCase(), p);
  summaryCache.set(hash, p);
  if (!prev || prev.event.id !== p.event.id || !prev.event.sig) {
    notifySummaryCache();
  }
}

function hydrateSummariesFromStats(stats: HttpStats): ParsedModelEvent[] {
  const out: ParsedModelEvent[] = [];
  let changed = false;
  for (const a of stats.archives) {
    const hash = a.infoHashHex.toLowerCase();
    const full = cache.get(hash);
    if (full) {
      out.push(full);
    } else {
      const s = summaryToParsedModel(a);
      if (!summaryCache.has(hash)) changed = true;
      summaryCache.set(hash, s);
      out.push(s);
    }
  }
  if (changed) notifySummaryCache();
  out.sort((a, b) => b.event.created_at - a.event.created_at);
  return out;
}

function isTrustedAuthorityPubkey(pubkey: string | undefined): boolean {
  if (!pubkey) return false;
  try {
    return getSocialRelation(pubkey).isTrustedAuthority;
  } catch {
    return false;
  }
}

/**
 * Determine whether `incoming` should replace `prev` for the same infohash or modelId.
 * Security rule: a WoT-trusted publisher (`isTrustedAuthority`) always beats an
 * untrusted publisher regardless of `created_at`, preventing a stranger from hijacking
 * the primary listing or Publisher Zap button by broadcasting a newer event.
 */
export function isPreferredModelEvent(
  incoming: ParsedModelEvent,
  prev: ParsedModelEvent | undefined,
  isTrusted: (pubkey: string) => boolean = isTrustedAuthorityPubkey,
): boolean {
  if (!prev) return true;
  const incomingTrusted = Boolean(incoming.event.pubkey && isTrusted(incoming.event.pubkey));
  const prevTrusted = Boolean(prev.event.pubkey && isTrusted(prev.event.pubkey));
  if (incomingTrusted !== prevTrusted) return incomingTrusted;

  const incomingFull = Boolean(incoming.event.sig);
  const prevFull = Boolean(prev.event.sig);
  if (incomingFull !== prevFull) return incomingFull;

  return incoming.event.created_at > prev.event.created_at;
}

export function mergeModelLists(
  base: ParsedModelEvent[],
  incoming: ParsedModelEvent[],
  isTrusted: (pubkey: string) => boolean = isTrustedAuthorityPubkey,
): ParsedModelEvent[] {
  const byHash = new Map<string, ParsedModelEvent>();
  for (const m of base) {
    const h = m.infoHashHex.toLowerCase();
    if (isPreferredModelEvent(m, byHash.get(h), isTrusted)) {
      byHash.set(h, m);
    }
  }
  for (const m of incoming) {
    const h = m.infoHashHex.toLowerCase();
    if (isPreferredModelEvent(m, byHash.get(h), isTrusted)) {
      byHash.set(h, m);
    }
  }
  return Array.from(byHash.values()).sort(
    (a, b) => b.event.created_at - a.event.created_at,
  );
}

export interface CatalogIndex {
  byModelId: Map<string, ParsedModelEvent>;
  byRepoName: Map<string, ParsedModelEvent[]>;
  orgs: Set<string>;
  allModelIds: string[];
}

function summarySeedersOf(m: ParsedModelEvent): number {
  const raw = m.event.tags.find((t) => t[0] === "seeders")?.[1];
  const n = raw ? Number(raw) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function buildCatalogIndex(
  models: Iterable<ParsedModelEvent>,
  isTrusted: (pubkey: string) => boolean = isTrustedAuthorityPubkey,
): CatalogIndex {
  const byModelId = new Map<string, ParsedModelEvent>();
  const byRepoName = new Map<string, ParsedModelEvent[]>();
  const orgs = new Set<string>();
  const allModelIds: string[] = [];

  for (const m of models) {
    const id = m.modelId.toLowerCase();
    const prev = byModelId.get(id);
    if (!prev) {
      byModelId.set(id, m);
      continue;
    }
    const mTrusted = Boolean(m.event.pubkey && isTrusted(m.event.pubkey));
    const prevTrusted = Boolean(prev.event.pubkey && isTrusted(prev.event.pubkey));
    if (mTrusted !== prevTrusted) {
      if (mTrusted) byModelId.set(id, m);
      continue;
    }
    const mSeeders = summarySeedersOf(m);
    const prevSeeders = summarySeedersOf(prev);
    if (mSeeders !== prevSeeders) {
      if (mSeeders > prevSeeders) byModelId.set(id, m);
      continue;
    }
    if (isPreferredModelEvent(m, prev, isTrusted)) {
      byModelId.set(id, m);
    }
  }

  for (const [id, m] of byModelId) {
    allModelIds.push(id);
    const slash = id.indexOf("/");
    if (slash > 0) {
      orgs.add(id.slice(0, slash));
      const repo = id.slice(slash + 1);
      const list = byRepoName.get(repo);
      if (list) list.push(m);
      else byRepoName.set(repo, [m]);
    }
  }

  return { byModelId, byRepoName, orgs, allModelIds };
}

function hydrateCacheFromLocalStorage(): void {
  const relays = loadRelays();
  if (canUseEdgeApi(relays)) {
    if (lastHttpStats && lastHttpStats.archives.length > 0) {
      hydrateSummariesFromStats(lastHttpStats);
    } else {
      const cachedStats = cacheGet<unknown>(STATS_CACHE_KEY);
      const normalized = normalizeCatalogPayload(cachedStats?.data);
      if (normalized) {
        lastHttpStats = normalized;
        hydrateSummariesFromStats(normalized);
      }
    }
  }
  const relaysScope = relays.slice().sort().join(",");
  const cachedInit = cacheGet<Event[]>(`models:${FEED_CACHE_VERSION}:null:${relaysScope}`);
  if (cachedInit && Array.isArray(cachedInit.data)) {
    for (const p of parseAll(cachedInit.data)) storeFullModel(p);
  }
}

/**
 * Lightweight catalog index for in-site link resolution (e.g., rewriting Hugging Face
 * URLs inside README.md Model Cards to direct `/model/:infohash` or `/search?q=...` links).
 * Uses the compact edge-cached /api/stats.json (~200 KB) and localStorage SWR cache.
 */
export function useCatalogIndex(): CatalogIndex {
  const [version, setVersion] = useState(() => summaryCacheVersion);

  useEffect(() => {
    const onChange = () => setVersion(summaryCacheVersion);
    summaryCacheListeners.add(onChange);

    if (summaryCache.size < 20) {
      hydrateCacheFromLocalStorage();
    }
    if (summaryCacheVersion !== version) {
      setVersion(summaryCacheVersion);
    }

    let cancelled = false;
    if (summaryCache.size < 20) {
      const relays = loadRelays();
      if (canUseEdgeApi(relays)) {
        void readCachedCatalogStats().then((cached) => {
          if (cancelled || !cached || summaryCache.size >= 20) return;
          hydrateSummariesFromStats(cached);
          setVersion(summaryCacheVersion);
        });
      }
      fetchDefaultHttpStats(relays).then((stats) => {
        if (cancelled || !stats || !Array.isArray(stats.archives) || stats.archives.length === 0) return;
        hydrateSummariesFromStats(stats);
        setVersion(summaryCacheVersion);
      });
    }

    return () => {
      cancelled = true;
      summaryCacheListeners.delete(onChange);
    };
  }, []);

  return useMemo(() => buildCatalogIndex(summaryCache.values()), [version]);
}

/**
 * Feed cache schema version. v1 stored ParsedModelEvent objects, which lack
 * the P2P-slice fields (type/formats/totalSize/trackers/webSeedEntries…).
 * v2 stores the raw signed events and re-parses them on read with the
 * current core parser, so new fields always exist and cached events are
 * re-verified (a tampered localStorage entry fails the signature check).
 */
const FEED_CACHE_VERSION = "v4";

/** Initial REQ `limit`; older events are fetched with an `until` cursor. */
export const FEED_PAGE_LIMIT = 2500;

/**
 * Safe per-REQ page size when streaming full `kind: 2003` manifests directly over
 * WebSocket (Tor `.onion`, self-hosted relays, or non-HTTP fallback). 80 events
 * (~3.0 MB) stays below unpatched relays' 4 MiB WS send-buffer drop threshold.
 */
const WS_SAFE_MODEL_PAGE_LIMIT = 80;

/** Per-page REQ limit; `localStorage["openweights:feedLimit"]` overrides it
 *  (handy for exercising the `until` cursor against a small relay). */
function feedPageLimit(): number {
  try {
    const n = Number(globalThis.localStorage?.getItem("openweights:feedLimit"));
    if (Number.isInteger(n) && n > 0) return n;
  } catch {
    /* no storage */
  }
  return FEED_PAGE_LIMIT;
}

// NIP-01 until is inclusive. Grow a saturated second instead of skipping
// it. Take the newest page across relays so a slower catalog cannot move
// the cursor past unseen events on a busier relay.
export async function queryModelPage(
  pool: Pick<RelayPool, "query">,
  filter: Record<string, unknown>,
  until: number | null,
  count: number,
  seen: ReadonlySet<string>,
) {
  const cap = 5000;
  let limit = Math.min(cap, Math.max(2, count));
  for (;;) {
    const page = await pool.query({ ...filter, ...(until === null ? {} : { until }), limit });
    page.sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id));
    const events = page.slice(0, limit).filter(e => !seen.has(e.id)).slice(0, count);
    const exhausted = page.length < limit && page.filter(e => !seen.has(e.id)).length <= count;
    if (events.length || exhausted) return { events, exhausted };
    if (limit === cap) throw new Error("Relay page saturated at " + until + ". Catalog incomplete.");
    limit = Math.min(cap, limit * 2);
  }
}

function parseAll(events: Event[]): ParsedModelEvent[] {
  const seen = new Set<string>();
  const out: ParsedModelEvent[] = [];
  for (const ev of events) {
    if (!ev || seen.has(ev.id)) continue;
    seen.add(ev.id);
    let p: ParsedModelEvent | null = null;
    try {
      p = parseModelEvent(ev);
    } catch {
      p = null;
    }
    if (p) out.push(p);
  }
  // Recency sort (newest first) — PRD §5.2 Discover.
  out.sort((a, b) => b.event.created_at - a.event.created_at);
  return out;
}

/** Merge pages can stream into the current feed. Replacement pages publish only once. */
export async function readModelPage(
  raw: Event[],
  mergeWithExisting: boolean,
  current: () => ParsedModelEvent[],
  publish: (models: ParsedModelEvent[]) => void,
  isCancelled: () => boolean,
): Promise<ParsedModelEvent[]> {
  const seen = new Set<string>();
  const parsed = await runTimeSlicedSlices<Event, ParsedModelEvent>(
    raw,
    (ev) => {
      if (!ev || seen.has(ev.id)) return null;
      seen.add(ev.id);
      let p: ParsedModelEvent | null = null;
      try {
        p = parseModelEvent(ev);
      } catch {
        p = null;
      }
      return p;
    },
    (batch) => {
      if (isCancelled()) return;
      for (const p of batch) storeFullModel(p);
      if (!mergeWithExisting) return;
      const next = mergeModelLists(current(), batch);
      publish(next);
    },
    { sliceSize: 128, sliceBudgetMs: 8 },
  );
  if (isCancelled()) return current();
  // Publish replacement pages atomically, preserving parseAll ordering and duplicates.
  const next = mergeWithExisting
    ? current()
    : parsed.sort((a, b) => b.event.created_at - a.event.created_at);
  return next;
}

export interface UseModelFeedOptions {
  /** Set false to pause relay/edge subscriptions (e.g. when a cached full event is already loaded). */
  enabled?: boolean;
  /** Explicit dev preview of the public list, isolated from relay and event caches. */
  previewPublicCatalog?: boolean;
  /** narrow the REQ by a tag, e.g. { x: [infohashHex] } */
  tagFilter?: Record<string, string[]>;
  /** REQ limit per page (default FEED_PAGE_LIMIT) */
  limit?: number;
}

export interface UseModelFeedResult {
  models: ParsedModelEvent[];
  status: FeedStatus;
  connectedRelays: number;
  error: string | null;
  /** the last relay page was full, so older events probably exist */
  hasMore: boolean;
  loadingOlder: boolean;
  /** fetch the next page of older events (`until` = oldest cached created_at) */
  loadOlder: () => Promise<number>;
}

export function useModelFeed(
  options: UseModelFeedOptions = {},
): UseModelFeedResult {
  const [models, setModels] = useState<ParsedModelEvent[]>([]);
  const [status, setStatus] = useState<FeedStatus>("connecting");
  const [connectedRelays, setConnectedRelays] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [relaysEpoch, setRelaysEpoch] = useState(0);
  const rawRef = useRef<Event[]>([]);
  const modelsRef = useRef<ParsedModelEvent[]>([]);

  const enabled = options.enabled !== false;
  const limit = options.limit ?? feedPageLimit();
  const tagKey = JSON.stringify(options.tagFilter ?? null);
  const relaysScope = loadRelays().slice().sort().join(",");
  const cacheKey = `models:${FEED_CACHE_VERSION}:${tagKey}:${relaysScope}`;
  const committedTagKeyRef = useRef<string>(tagKey);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onRelaysChanged = () => {
      httpStatsMemo = null;
      setRelaysEpoch((v) => v + 1);
    };
    window.addEventListener(RELAYS_CHANGED_EVENT, onRelaysChanged);
    return () => window.removeEventListener(RELAYS_CHANGED_EVENT, onRelaysChanged);
  }, []);

  const baseFilter = (): Record<string, unknown> => {
    const filter: Record<string, unknown> = { kinds: [2003] };
    const tf = options.tagFilter ?? {};
    for (const [name, values] of Object.entries(tf)) filter[`#${name}`] = values;
    return filter;
  };

  const commit = (raw: Event[], mergeWithExisting = false) => {
    const parsed = parseAll(raw);
    for (const p of parsed) storeFullModel(p);
    const next = mergeWithExisting
      ? mergeModelLists(modelsRef.current, parsed)
      : parsed;
    modelsRef.current = next;
    rawRef.current = next.filter((p) => Boolean(p.event.sig)).map((p) => p.event);
    if (rawRef.current.length > 0 && rawRef.current.length <= 400) {
      cacheSet(cacheKey, rawRef.current);
    }
    committedTagKeyRef.current = tagKey;
    setModels(next);
    return next;
  };

  /**
   * Relay-flood fix: large kind-2003 pages (production relays stream up to
   * FEED_PAGE_LIMIT full signed events, each Schnorr-verified during parse)
   * are parsed + merged in time slices, yielding to the main thread between
   * slices so pointer/keyboard input and rendering stay responsive. Partial
   * batches are committed to React state incrementally instead of one giant
   * synchronous parse-then-render burst.
   */
  const COMMIT_SLICE_THRESHOLD = 300;

  const commitSliced = async (
    raw: Event[],
    mergeWithExisting: boolean,
    isCancelled: () => boolean,
  ): Promise<ParsedModelEvent[]> => {
    if (raw.length < COMMIT_SLICE_THRESHOLD) {
      return commit(raw, mergeWithExisting);
    }
    const next = await readModelPage(raw, mergeWithExisting, () => modelsRef.current, (batch) => {
      modelsRef.current = batch;
      setModels(batch);
    }, isCancelled);
    if (isCancelled()) return modelsRef.current;
    modelsRef.current = next;
    rawRef.current = next.filter((p) => Boolean(p.event.sig)).map((p) => p.event);
    if (rawRef.current.length > 0 && rawRef.current.length <= 400) {
      cacheSet(cacheKey, rawRef.current);
    }
    committedTagKeyRef.current = tagKey;
    setModels(next);
    return next;
  };

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setHasMore(false);

    if (!enabled) {
      modelsRef.current = [];
      rawRef.current = [];
      committedTagKeyRef.current = tagKey;
      setModels([]);
      setStatus("open");
      return;
    }

    if (import.meta.env.DEV && options.previewPublicCatalog) {
      const controller = new AbortController();
      setStatus("connecting");
      setModels([]);
      void fetch("https://nostrface.co/api/stats.json", {
        signal: controller.signal, credentials: "omit", referrerPolicy: "no-referrer",
      }).then(async res => {
        if (!res.ok) throw new Error(`Catalog HTTP ${res.status}`);
        const stats: HttpStats = await res.json();
        if (controller.signal.aborted) return;
        setModels(stats.archives.map(summaryToParsedModel));
        setStatus("open");
      }).catch(err => {
        if (controller.signal.aborted) return;
        setError(`Public catalog unavailable · ${err.message}`);
        setStatus("error");
      });
      return () => controller.abort();
    }

    const relays = loadRelays();
    const useEdge = canUseEdgeApi(relays);
    let initialModels: ParsedModelEvent[] = [];

    // SWR: hydrate immediately from in-memory / legacy localStorage cache (0ms),
    // and asynchronously from IndexedDB when cold-loading a fresh tab.
    if (!options.tagFilter && useEdge) {
      if (lastHttpStats && lastHttpStats.archives.length > 0) {
        initialModels = hydrateSummariesFromStats(lastHttpStats);
      } else {
        const cachedStats = cacheGet<unknown>(STATS_CACHE_KEY);
        const normalized = normalizeCatalogPayload(cachedStats?.data);
        if (normalized) {
          lastHttpStats = normalized;
          initialModels = hydrateSummariesFromStats(normalized);
        }
      }
    }
    if (initialModels.length === 0) {
      const cachedInit = cacheGet<Event[]>(cacheKey);
      const hydrated =
        cachedInit && Array.isArray(cachedInit.data) ? parseAll(cachedInit.data) : [];
      for (const p of hydrated) storeFullModel(p);
      initialModels = hydrated;
    }

    if (initialModels.length > 0) {
      modelsRef.current = initialModels;
      rawRef.current = initialModels.filter((p) => Boolean(p.event.sig)).map((p) => p.event);
      committedTagKeyRef.current = tagKey;
      setModels(initialModels);
      setStatus("degraded");
    } else {
      modelsRef.current = [];
      rawRef.current = [];
      committedTagKeyRef.current = tagKey;
      setModels([]);
      setStatus("connecting");
    }

    const pool = new RelayPool(relays, { timeoutMs: 12000 });
    let hasSnapshot = initialModels.length > 0;
    let edgeStatsGeneratedAt: number | null = null;

    if (initialModels.length === 0 && !options.tagFilter && useEdge) {
      void readCachedCatalogStats().then((cached) => {
        if (cancelled || edgeStatsGeneratedAt !== null || !cached) return;
        const hydrated = hydrateSummariesFromStats(cached);
        if (hydrated.length === 0) return;
        const merged = mergeModelLists(modelsRef.current, hydrated);
        modelsRef.current = merged;
        hasSnapshot = true;
        setModels(merged);
        setStatus((prev) => (prev === "connecting" ? "degraded" : prev));
      });
    }

    // Fast Cloudflare Edge bootstrap (~200 KB gzipped /api/stats.json for lists;
    // ~3 KB Schnorr-verified signed event /api/model/:hash.json for detail views)
    let edgeReady: Promise<void> = Promise.resolve();
    if (!options.tagFilter && useEdge) {
      edgeReady = fetchDefaultHttpStats(relays).then((stats) => {
        if (cancelled || !stats || !Array.isArray(stats.archives) || stats.archives.length === 0) return;
        edgeStatsGeneratedAt = stats.generatedAt;
        const hydrated = hydrateSummariesFromStats(stats);
        const merged = mergeModelLists(modelsRef.current, hydrated);
        modelsRef.current = merged;
        hasSnapshot = true;
        setModels(merged);
        setStatus("open");
        setConnectedRelays((c) => Math.max(c, 1));
        reportRelayActivity(1, relays.length);
      });
    } else if (
      useEdge &&
      (options.tagFilter?.x?.length === 1 || options.tagFilter?.i?.length === 1)
    ) {
      const targetKey = options.tagFilter.x?.[0] ?? options.tagFilter.i?.[0] ?? "";
      edgeReady = fetchEdgeModel(targetKey, relays).then((single) => {
        if (cancelled || !single?.model) return;
        const parsed = parseModelEvent(single.model);
        if (!parsed || !matchesModelKey(parsed, targetKey)) return;
        if (typeof single.likes === "number" || typeof single.hfLikes === "number") {
          rememberArchiveLikes(parsed.infoHashHex, single.likes, single.hfLikes);
        }
        storeFullModel(parsed);
        commit([single.model], true);
        hasSnapshot = true;
        setStatus("open");
        setConnectedRelays((c) => Math.max(c, 1));
        reportRelayActivity(1, relays.length);
      });
    }

    (async () => {
      await edgeReady;
      if (cancelled) return;

      // Single-model view already got a cryptographically verified signed kind:2003 event from edge
      if (
        (options.tagFilter?.x?.length === 1 || options.tagFilter?.i?.length === 1) &&
        rawRef.current.length > 0
      ) {
        return;
      }

      // On clearnet once fresh edge stats loaded from relay.nostrface.co, never
      // re-download 16+ MB over WebSocket from relay.nostrface.co — only fetch a
      // tiny delta (`since`) from it, and query any user-added custom relays separately.
      const customRelays = relays.filter((r) => !isNostrFaceRelay(r));
      const hasEdgeStats = !options.tagFilter && edgeStatsGeneratedAt !== null;

      if (hasEdgeStats) {
        const deltaRelays = relays.filter(isNostrFaceRelay);
        const deltaPool = new RelayPool(deltaRelays, { timeoutMs: 6000 });
        const customPool =
          customRelays.length > 0 ? new RelayPool(customRelays, { timeoutMs: 8000 }) : null;
        try {
          const results: Event[] = [];
          let openedCount = 0;
          await Promise.all([
            (async () => {
              try {
                await deltaPool.connect();
              } catch {
                /* partial */
              }
              openedCount += deltaPool.connectedRelays.length;
              if (deltaPool.connectedRelays.length > 0) {
                const delta = await deltaPool.query({
                  ...baseFilter(),
                  since: Math.max(0, edgeStatsGeneratedAt! - 300),
                  limit: 100,
                });
                results.push(...delta);
              }
            })(),
            ...(customPool
              ? [
                  (async () => {
                    try {
                      await customPool.connect();
                    } catch {
                      /* partial */
                    }
                    openedCount += customPool.connectedRelays.length;
                    if (customPool.connectedRelays.length > 0) {
                      const extra = await customPool.query({
                        ...baseFilter(),
                        limit: 200,
                      });
                      results.push(...extra);
                    }
                  })(),
                ]
              : []),
          ]);
          if (cancelled) return;
          setConnectedRelays((c) => Math.max(c, openedCount));
          if (results.length > 0) {
            commit(results, true);
          }
          setStatus("open");
        } finally {
          deltaPool.close();
          customPool?.close();
        }
        return;
      }

      let connectErr: string | null = null;
      try {
        await pool.connect();
      } catch (err) {
        connectErr = err instanceof Error ? err.message : String(err);
      }
      if (cancelled) return;

      const opened = pool.connectedRelays.length;
      setConnectedRelays((c) => Math.max(c, opened));
      if (opened > 0) {
        const configured = countConfiguredConnected(pool.connectedRelays, relays);
        if (configured.online > 0) reportRelayActivity(configured.online, configured.total);
      }
      if (opened === 0) {
        if (hasSnapshot || modelsRef.current.length > 0) {
          setStatus("degraded");
          if (modelsRef.current.length === 0) {
            setError(
              connectErr ??
                `relay unreachable — showing cached snapshot`,
            );
          }
        } else {
          setStatus("error");
          setError(
            connectErr ??
              `no relay reachable (configured: ${relays.join(", ")}) — add one in Settings`,
          );
        }
        pool.close();
        return;
      }

      if (!options.tagFilter && limit > WS_SAFE_MODEL_PAGE_LIMIT) {
        const seenIds = new Set<string>();
        const collected: Event[] = [];
        let cursor: number | null = null;
        let exhausted = false;
        let pageIndex = 0;

        try {
          while (!cancelled && collected.length < limit) {
            const pageLimit = Math.min(WS_SAFE_MODEL_PAGE_LIMIT, limit - collected.length);
            const { events: page, exhausted: done } = await queryModelPage(
              pool, baseFilter(), cursor, pageLimit, seenIds,
            );
            if (cancelled) return;
            exhausted = done;
            if (!page.length) break;
            cursor = page[page.length - 1].created_at;
            const freshBatch: Event[] = [];
            for (const ev of page) {
              if (!seenIds.has(ev.id)) {
                seenIds.add(ev.id);
                freshBatch.push(ev);
                collected.push(ev);
              }
            }

            if (freshBatch.length > 0) {
              if (pageIndex === 0 && !hasSnapshot) {
                await commitSliced(collected, false, () => cancelled);
              } else {
                await commitSliced(freshBatch, true, () => cancelled);
              }
              pageIndex += 1;
            }

            if (exhausted) break;
          }
        } catch (err) {
          if (!cancelled) {
            setError(String(err));
            setStatus("degraded");
          }
          return;
        } finally {
          pool.close();
        }

        if (cancelled) return;
        if (collected.length === 0 && modelsRef.current.length === 0) {
          commit([]);
        }
        setHasMore(!exhausted && collected.length >= limit);
        setStatus(opened < relays.length ? "degraded" : "open");
        return;
      }

      const events = await pool.query({ ...baseFilter(), limit });
      pool.close();
      if (cancelled) return;

      if (events.length > 0) {
        setHasMore(events.length >= limit);
        const shouldMerge = hasSnapshot || events.length < modelsRef.current.length;
        // Relay-flood fix: time-sliced parse/commit for large pages.
        await commitSliced(events, shouldMerge, () => cancelled);
      } else if (modelsRef.current.length === 0) {
        commit([]);
      }
      setStatus(opened < relays.length ? "degraded" : "open");
    })();

    return () => {
      cancelled = true;
      pool.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, tagKey, limit, options.previewPublicCatalog, relaysEpoch]);

  const loadOlder = async (): Promise<number> => {
    if (loadingOlder) return 0;
    const raw = rawRef.current;
    if (raw.length === 0) return 0;
    const oldest = raw.reduce((min, e) => Math.min(min, e.created_at), Infinity);
    setLoadingOlder(true);
    const relays = loadRelays();
    const pool = new RelayPool(relays, { timeoutMs: 6000 });
    const stepLimit = !options.tagFilter ? Math.min(limit, WS_SAFE_MODEL_PAGE_LIMIT) : limit;
    try {
      try {
        await pool.connect();
      } catch {
        /* partial connect ok */
      }
      if (pool.connectedRelays.length === 0) {
        setHasMore(false);
        return 0;
      }
      const { events: fresh, exhausted } = await queryModelPage(
        pool, baseFilter(), oldest, stepLimit, new Set(raw.map(e => e.id)),
      );
      setHasMore(!exhausted);
      const before = raw.length;
      const merged = commit([...raw, ...fresh]);
      return merged.length - before;
    } catch (err) {
      setError(String(err));
      setStatus("degraded");
      return 0;
    } finally {
      pool.close();
      setLoadingOlder(false);
    }
  };

  const visibleModels = enabled && committedTagKeyRef.current === tagKey ? models : [];
  return { models: visibleModels, status, connectedRelays, error, hasMore, loadingOlder, loadOlder };
}

// ---------------------------------------------------------------------------
// Swarm health (kind 2005 tracker-scrape reports)
// ---------------------------------------------------------------------------

const HEALTH_CACHE_KEY = "health:v1";
const HEALTH_LIMIT = 10_000;

export interface UseSwarmHealthResult {
  index: HealthIndex;
  status: FeedStatus;
}

/**
 * Latest tracker-scrape reports per infohash. Reports are trusted only when
 * the trust classifier rates the reporter "verified" (followed pubkey);
 * everything else is kept as "claimed".
 */
export function useSwarmHealth(): UseSwarmHealthResult {
  const [events, setEvents] = useState<Event[]>([]);
  const [statsHealth, setStatsHealth] = useState<HttpStats | null>(null);
  const [status, setStatus] = useState<FeedStatus>("connecting");
  const [relaysEpoch, setRelaysEpoch] = useState(0);
  const { trustedAuthorities } = useSocialGraph();

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onRelaysChanged = () => {
      httpStatsMemo = null;
      setRelaysEpoch((v) => v + 1);
    };
    window.addEventListener(RELAYS_CHANGED_EVENT, onRelaysChanged);
    return () => window.removeEventListener(RELAYS_CHANGED_EVENT, onRelaysChanged);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const relays = loadRelays();
    const useEdge = canUseEdgeApi(relays);
    const scopedHealthKey = `${HEALTH_CACHE_KEY}:${relays.slice().sort().join(",")}`;

    // SWR: hydrate health immediately from in-memory / legacy cache, or async from IndexedDB
    let hasCached = false;
    let edgeGeneratedAt: number | null = null;
    if (useEdge) {
      if (lastHttpStats && lastHttpStats.archives.length > 0) {
        setStatsHealth(lastHttpStats);
        setStatus("degraded");
        hasCached = true;
      } else {
        const cachedStats = cacheGet<unknown>(STATS_CACHE_KEY);
        const normalized = normalizeCatalogPayload(cachedStats?.data);
        if (normalized) {
          lastHttpStats = normalized;
          setStatsHealth(normalized);
          setStatus("degraded");
          hasCached = true;
        }
      }
    } else {
      setStatsHealth(null);
    }
    const cachedInit = cacheGet<Event[]>(scopedHealthKey);
    if (cachedInit && Array.isArray(cachedInit.data) && cachedInit.data.length > 0) {
      setEvents(cachedInit.data);
      if (!hasCached) setStatus("degraded");
      hasCached = true;
    } else {
      setEvents([]);
    }

    const edgeReady = useEdge
      ? fetchDefaultHttpStats(relays).then((stats) => {
          if (cancelled || !stats || !Array.isArray(stats.archives) || stats.archives.length === 0) return;
          edgeGeneratedAt = stats.generatedAt;
          setStatsHealth(stats);
          setStatus("open");
        })
      : Promise.resolve();

    (async () => {
      await edgeReady;
      if (cancelled) return;

      const customRelays = relays.filter((r) => !isNostrFaceRelay(r));
      const deltaOnly = edgeGeneratedAt !== null && customRelays.length === 0;

      const rawResult = await withSharedRelayPool(relays, 12000, async (sharedPool, opened) => {
        if (cancelled || opened === 0) return { opened, raw: [] as Event[] };
        const filter = deltaOnly
          ? { kinds: [SWARM_HEALTH_KIND], since: Math.max(0, edgeGeneratedAt! - 300), limit: 1000 }
          : { kinds: [SWARM_HEALTH_KIND], limit: HEALTH_LIMIT };
        const raw = await sharedPool.query(filter);
        return { opened, raw };
      });
      if (cancelled) return;
      const { opened, raw } = rawResult;
      if (opened === 0) {
        if (edgeGeneratedAt !== null) {
          setStatus("open");
        } else if (hasCached) {
          setStatus("degraded");
        } else {
          setStatus("error");
        }
        return;
      }

      // Keep only the newest tracker-scrape report per (pubkey, infohash)
      // Relay-flood fix: time-sliced so a burst of kind-2005 reports cannot
      // block the main thread in one long task.
      const latestByPair = new Map<string, Event>();
      await runTimeSliced<Event, null>(
        raw,
        (e) => {
          if (!e.tags.some((t) => t[0] === "source" && t[1] === TRACKER_SCRAPE_SOURCE)) return null;
          const xTag = e.tags.find((t) => t[0] === "x")?.[1]?.toLowerCase();
          if (!xTag) return null;
          const pairKey = `${e.pubkey}:${xTag}`;
          const prev = latestByPair.get(pairKey);
          if (!prev || e.created_at > prev.created_at) {
            latestByPair.set(pairKey, e);
          }
          return null;
        },
        { sliceSize: 256, sliceBudgetMs: 8 },
      );
      if (cancelled) return;
      const reports = Array.from(latestByPair.values());
      if (reports.length > 0) {
        if (!deltaOnly && reports.length <= 1500) cacheSet(scopedHealthKey, reports);
        setEvents(reports);
      }
      setStatus(opened < relays.length && edgeGeneratedAt === null ? "degraded" : "open");
    })();
    return () => {
      cancelled = true;
    };
  }, [relaysEpoch]);

  const index = useMemo(() => {
    const base = statsHealth
      ? buildHealthIndexFromStats(statsHealth, trustedAuthorities)
      : EMPTY_HEALTH_INDEX;
    const wsDelta =
      events.length > 0 ? buildHealthIndex(events, trustedAuthorities) : EMPTY_HEALTH_INDEX;
    return mergeHealthIndexes(base, wsDelta);
  }, [statsHealth, events, trustedAuthorities]);
  return { index, status };
}

// ---------------------------------------------------------------------------
// Signing + publishing helpers (NIP-07 preferred, local key fallback)
// ---------------------------------------------------------------------------

async function signTemplate(template: EventTemplate): Promise<Event> {
  if (isNip07Available()) return signWithNip07(template);
  const { secretKey } = loadOrCreateLocalKey();
  return finalizeEvent(template, secretKey);
}

async function publishEvent(event: Event): Promise<PublishResult> {
  const relays = loadRelays();
  const pool = new RelayPool(relays, { timeoutMs: 4000 });
  try {
    await pool.connect();
  } catch {
    /* partial connect ok */
  }
  if (pool.connectedRelays.length === 0) {
    pool.close();
    throw new Error("no relay reachable — cannot publish");
  }
  const result = await pool.publish(event);
  pool.close();
  return result;
}

/** Post a signed kind-2004 comment on a model event. */
export async function postComment(input: CommentInput): Promise<PublishResult> {
  const template: EventTemplate = {
    kind: COMMENT_EVENT_KIND,
    created_at: Math.floor(Date.now() / 1000),
    tags: buildCommentTags(input),
    content: input.content,
  };
  return publishEvent(await signTemplate(template));
}

/** Publish a signed kind-2005 "I'm seeding this" status. */
export async function publishSeedingStatus(
  input: SeedingStatusInput,
): Promise<PublishResult> {
  const template: EventTemplate = {
    kind: SEEDING_STATUS_KIND,
    created_at: Math.floor(Date.now() / 1000),
    tags: buildSeedingStatusTags(input),
    content: input.note ?? "",
  };
  return publishEvent(await signTemplate(template));
}

/** Publish a signed kind-1984 NIP-56 report and ingest it into the local social graph. */
export async function publishReport(input: ReportInput): Promise<PublishResult> {
  const template: EventTemplate = {
    kind: REPORT_EVENT_KIND,
    created_at: Math.floor(Date.now() / 1000),
    tags: buildReportTags(input),
    content: "",
  };
  const signed = await signTemplate(template);
  observeSocialGraphEvent(signed);
  return publishEvent(signed);
}

/** Publish a signed NIP-25 kind-7 like reaction on an archive. Returns the signed event. */
export async function likeModel(input: ReactionInput): Promise<Event> {
  const template: EventTemplate = {
    kind: REACTION_EVENT_KIND,
    created_at: Math.floor(Date.now() / 1000),
    tags: buildReactionTags(input),
    content: input.content ?? "+",
  };
  const signed = await signTemplate(template);
  await publishEvent(signed);
  return signed;
}

/** Publish a signed NIP-09 kind-5 deletion to unlike a previously published kind-7 reaction. */
export async function unlikeModel(reactionEventId: string): Promise<PublishResult> {
  const template: EventTemplate = {
    kind: DELETION_EVENT_KIND,
    created_at: Math.floor(Date.now() / 1000),
    tags: buildUnlikeDeletionTags(reactionEventId),
    content: "",
  };
  return publishEvent(await signTemplate(template));
}

export interface UseModelLikesResult {
  nativeCount: number;
  hfLikes: number;
  liked: boolean;
  followedLikers: number;
  busy: boolean;
  error: string | null;
  toggleLike: () => Promise<void>;
}

/**
 * Live NIP-25 (`kind: 7`) likes for a single archive (`#x` infohash), merged with
 * cached relay counts & upstream Hugging Face likes (`hfLikes`), WoT-filtered
 * against muted pubkeys, with instant 0ms optimistic like/unlike toggling.
 */
export function useModelLikes(
  model: ParsedModelEvent | null | undefined,
): UseModelLikesResult {
  const infoHash = model?.infoHashHex?.toLowerCase() ?? "";
  const sg = useSocialGraph();
  const [cacheVer, setCacheVer] = useState(() => likesCacheVersion);
  useEffect(() => {
    const onChange = () => setCacheVer(likesCacheVersion);
    likesCacheListeners.add(onChange);
    if (likesCacheVersion !== cacheVer) setCacheVer(likesCacheVersion);
    return () => {
      likesCacheListeners.delete(onChange);
    };
  }, []);
  void cacheVer;
  const initialNative = model ? archiveLikes(model) : 0;
  const initialHf = model ? archiveHfLikes(model) : 0;
  const initialHfRef = useRef(initialHf);
  initialHfRef.current = initialHf;

  const [likersByPubkey, setLikersByPubkey] = useState<Map<string, string>>(() => new Map());
  const [loadedFromRelay, setLoadedFromRelay] = useState(false);
  const [myReactionId, setMyReactionId] = useState<string | null>(null);
  const [myPubkey, setMyPubkey] = useState<string | null>(null);
  const [optimisticLiked, setOptimisticLiked] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Resolve current viewer pubkey without triggering an unsolicited NIP-07 prompt
  const knownViewerPubkey = useMemo(() => {
    if (myPubkey) return myPubkey;
    if (sg.stats.viewerPubkey) return sg.stats.viewerPubkey.toLowerCase();
    try {
      const { pubkey } = loadOrCreateLocalKey();
      return pubkey.toLowerCase();
    } catch {
      return null;
    }
  }, [myPubkey, sg.stats.viewerPubkey]);
  const viewerPkRef = useRef<string | null>(knownViewerPubkey);
  viewerPkRef.current = knownViewerPubkey;

  // Only reset & query relays when the archive infoHash itself changes (never on signer/hf updates)
  useEffect(() => {
    setLikersByPubkey(new Map());
    setLoadedFromRelay(false);
    setMyReactionId(null);
    setOptimisticLiked(null);
    setError(null);
    if (!infoHash) return;

    let cancelled = false;
    const relays = loadRelays();

    (async () => {
      const raw = await withSharedRelayPool(relays, 5000, async (sharedPool, opened) => {
        if (cancelled || opened === 0) return null;
        return sharedPool.query({
          kinds: [REACTION_EVENT_KIND],
          "#x": [infoHash],
          limit: 500,
        });
      });
      if (cancelled || !raw) return;

      const byPk = new Map<string, { id: string; createdAt: number; isDislike: boolean }>();
      for (const ev of raw) {
        const parsed = parseReactionEvent(ev);
        if (!parsed || parsed.infoHashHex !== infoHash) continue;
        const pk = ev.pubkey.toLowerCase();
        const prev = byPk.get(pk);
        if (!prev || ev.created_at > prev.createdAt) {
          byPk.set(pk, { id: ev.id, createdAt: ev.created_at, isDislike: parsed.isDislike });
        }
      }
      const active = new Map<string, string>();
      for (const [pk, entry] of byPk) {
        if (!entry.isDislike) active.set(pk, entry.id);
      }
      setLikersByPubkey((prev) => {
        // Preserve any reaction the viewer just published while this query was in flight
        const merged = new Map(active);
        const vpk = viewerPkRef.current;
        if (vpk && prev.has(vpk) && !merged.has(vpk)) {
          merged.set(vpk, prev.get(vpk)!);
        }
        rememberArchiveLikes(infoHash, merged.size, initialHfRef.current);
        return merged;
      });
      setLoadedFromRelay(true);
      const vpk = viewerPkRef.current;
      if (vpk && active.has(vpk)) {
        setMyReactionId((cur) => cur ?? active.get(vpk) ?? null);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [infoHash]);

  const { visibleCount, followedLikers, viewerLiked } = useMemo(() => {
    let count = 0;
    let followed = 0;
    for (const pk of likersByPubkey.keys()) {
      const rel = getSocialRelation(pk);
      if (rel.isMuted || rel.isOvermuted) continue;
      count += 1;
      if (rel.isFollowed) followed += 1;
    }
    const relayLiked =
      Boolean(myReactionId) ||
      Boolean(knownViewerPubkey && likersByPubkey.has(knownViewerPubkey));
    const likedNow = optimisticLiked !== null ? optimisticLiked : relayLiked;
    let baseCount = loadedFromRelay ? count : Math.max(initialNative, count);
    if (optimisticLiked === true && !relayLiked) baseCount += 1;
    if (optimisticLiked === false && relayLiked) baseCount = Math.max(0, baseCount - 1);
    return {
      visibleCount: baseCount,
      followedLikers: followed,
      viewerLiked: likedNow,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [likersByPubkey, loadedFromRelay, initialNative, myReactionId, knownViewerPubkey, optimisticLiked, sg.version]);

  const toggleLike = async () => {
    if (!model || !infoHash || busy) return;
    setBusy(true);
    setError(null);
    const existingId =
      myReactionId ?? (knownViewerPubkey ? likersByPubkey.get(knownViewerPubkey) ?? null : null);
    const wasLiked = viewerLiked;

    if (wasLiked) {
      // Instant 0ms optimistic unlike
      setOptimisticLiked(false);
      try {
        if (existingId && existingId !== "pending") {
          await unlikeModel(existingId);
        }
        setMyReactionId(null);
        setLikersByPubkey((prev) => {
          const next = new Map(prev);
          if (knownViewerPubkey) next.delete(knownViewerPubkey);
          if (existingId) {
            for (const [pk, id] of next) if (id === existingId) next.delete(pk);
          }
          rememberArchiveLikes(infoHash, next.size, initialHfRef.current);
          return next;
        });
        setOptimisticLiked(null);
      } catch (err) {
        setOptimisticLiked(null);
        setError(err instanceof Error ? err.message : "Failed to unlike");
      } finally {
        setBusy(false);
      }
      return;
    }

    // Instant 0ms optimistic like — UI flips immediately before relay round-trip
    setOptimisticLiked(true);
    try {
      const signed = await likeModel({
        targetEventId: model.event.id,
        infoHashHex: infoHash,
        publisherPubkey: model.event.pubkey,
        modelId: model.modelId,
      });
      const pk = signed.pubkey.toLowerCase();
      setMyPubkey(pk);
      setMyReactionId(signed.id);
      setLoadedFromRelay(true);
      setLikersByPubkey((prev) => {
        const next = new Map(prev);
        next.set(pk, signed.id);
        rememberArchiveLikes(infoHash, next.size, initialHfRef.current);
        return next;
      });
      setOptimisticLiked(null);
    } catch (err) {
      setOptimisticLiked(null);
      setError(err instanceof Error ? err.message : "Failed to publish like");
    } finally {
      setBusy(false);
    }
  };

  return {
    nativeCount: visibleCount,
    hfLikes: initialHf,
    liked: viewerLiked,
    followedLikers,
    busy,
    error,
    toggleLike,
  };
}

// ---------------------------------------------------------------------------
// Comments (kind 2004) — newest first, cached
// ---------------------------------------------------------------------------

export interface UseCommentsResult {
  comments: ParsedCommentEvent[];
  status: FeedStatus;
}

export function useComments(rootEventId: string): UseCommentsResult {
  const [comments, setComments] = useState<ParsedCommentEvent[]>([]);
  const [status, setStatus] = useState<FeedStatus>("connecting");

  useEffect(() => {
    if (!rootEventId) return;
    let cancelled = false;
    const cacheKey = `comments:${rootEventId}`;
    const relays = loadRelays();

    (async () => {
      const { opened, events } = await withSharedRelayPool(relays, 4000, async (sharedPool, count) => {
        if (cancelled || count === 0) return { opened: count, events: [] as Event[] };
        const evs = await sharedPool.query({
          kinds: [COMMENT_EVENT_KIND],
          "#e": [rootEventId],
        });
        return { opened: count, events: evs };
      });
      if (cancelled) return;
      if (opened === 0) {
        const cached = cacheGet<ParsedCommentEvent[]>(cacheKey);
        if (cached) {
          setComments(cached.data);
          setStatus("degraded");
        } else {
          setStatus("error");
        }
        return;
      }
      const parsed = events
        .map(parseCommentEvent)
        .filter((e): e is ParsedCommentEvent => e !== null);
      parsed.sort((a, b) => b.event.created_at - a.event.created_at);
      cacheSet(cacheKey, parsed);
      setComments(parsed);
      setStatus(opened < relays.length ? "degraded" : "open");
    })();

    return () => {
      cancelled = true;
    };
  }, [rootEventId]);

  return { comments, status };
}

// ---------------------------------------------------------------------------
// Seeding status (kind 2005) — newest first, cached
// ---------------------------------------------------------------------------

export interface UseSeedingStatusResult {
  statuses: ParsedSeedingStatus[];
  status: FeedStatus;
}

export function useSeedingStatus(infoHashHex: string): UseSeedingStatusResult {
  const [statuses, setStatuses] = useState<ParsedSeedingStatus[]>([]);
  const [status, setStatus] = useState<FeedStatus>("connecting");

  useEffect(() => {
    if (!infoHashHex) return;
    let cancelled = false;
    const cacheKey = `seeding:v2:${infoHashHex}`;
    const relays = loadRelays();

    (async () => {
      const { opened, events } = await withSharedRelayPool(relays, 4000, async (sharedPool, count) => {
        if (cancelled || count === 0) return { opened: count, events: [] as Event[] };
        const evs = await sharedPool.query({
          kinds: [SEEDING_STATUS_KIND],
          "#x": [infoHashHex],
        });
        return { opened: count, events: evs };
      });
      if (cancelled) return;
      if (opened === 0) {
        const cached = cacheGet<ParsedSeedingStatus[]>(cacheKey);
        if (cached) {
          setStatuses(cached.data);
          setStatus("degraded");
        } else {
          setStatus("error");
        }
        return;
      }
      const parsed = events
        .filter(
          (e) => !e.tags.some((t) => t[0] === "source" && t[1] === TRACKER_SCRAPE_SOURCE),
        )
        .map(parseSeedingStatusEvent)
        .filter((e): e is ParsedSeedingStatus => e !== null);
      parsed.sort((a, b) => b.event.created_at - a.event.created_at);
      cacheSet(cacheKey, parsed);
      setStatuses(parsed);
      setStatus(opened < relays.length ? "degraded" : "open");
    })();

    return () => {
      cancelled = true;
    };
  }, [infoHashHex]);

  return { statuses, status };
}

/**
 * Fetch recent signed `kind:2005` `seed-status` events across the catalog so
 * `/seed` credits real `nf pledge` / `nf seed` guardians alongside publishers.
 */
export function useCatalogSeedingStatuses(limit = 1000): ParsedSeedingStatus[] {
  const [statuses, setStatuses] = useState<ParsedSeedingStatus[]>([]);
  const [relaysEpoch, setRelaysEpoch] = useState(0);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onRelaysChanged = () => setRelaysEpoch((v) => v + 1);
    window.addEventListener(RELAYS_CHANGED_EVENT, onRelaysChanged);
    return () => window.removeEventListener(RELAYS_CHANGED_EVENT, onRelaysChanged);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const relays = loadRelays();
    (async () => {
      const events = await withSharedRelayPool(relays, 6000, async (sharedPool, opened) => {
        if (cancelled || opened === 0) return [] as Event[];
        return sharedPool.query({ kinds: [SEEDING_STATUS_KIND], limit }).catch(() => [] as Event[]);
      });
      if (cancelled || events.length === 0) return;
      const parsed = events
        .filter((e) => !e.tags.some((t) => t[0] === "source" && t[1] === TRACKER_SCRAPE_SOURCE))
        .map(parseSeedingStatusEvent)
        .filter((e): e is ParsedSeedingStatus => e !== null);
      if (!cancelled) setStatuses(parsed);
    })();
    return () => {
      cancelled = true;
    };
  }, [limit, relaysEpoch]);

  return statuses;
}

// ---------------------------------------------------------------------------
// Publisher profile & NIP-05 verification (kind 0 profile)
// ---------------------------------------------------------------------------

export interface PublisherLightning {
  lud16: string | null;
  name: string | null;
  displayName: string | null;
  about: string | null;
  website: string | null;
  nip05: string | null;
  /** Pretty display form (e.g. "nostrface.co" for "_@nostrface.co") when verified. */
  nip05Display: string | null;
  nip05Verified: boolean;
  picture: string | null;
}

const profileCache = new Map<string, PublisherLightning | null>();
const profileLookups = new Map<string, Promise<PublisherLightning | null>>();

async function verifyNip05(nip05: string, pubkey: string): Promise<boolean> {
  if (typeof window !== "undefined" && window.location.hostname.endsWith(".onion")) {
    return false;
  }
  const parts = nip05.trim().toLowerCase().split("@");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  const [name, domain] = parts;
  if (!/^[a-z0-9._-]+$/i.test(name) || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) {
    return false;
  }
  try {
    const res = await fetch(
      `https://${domain}/.well-known/nostr.json?name=${encodeURIComponent(name)}`,
      { headers: { Accept: "application/json" } },
    );
    if (!res.ok) return false;
    const data = (await res.json()) as { names?: Record<string, string> };
    return data?.names?.[name]?.toLowerCase() === pubkey.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * One kind-0 lookup per pubkey at a time: concurrent callers share it. Two
 * parallel lookups for one key can finish in either order, and one that reached
 * fewer relays then cached `null` over the profile the other one found.
 */
export function fetchPublisherLightning(
  pubkey: string,
): Promise<PublisherLightning | null> {
  const key = pubkey.toLowerCase();
  if (profileCache.has(key)) return Promise.resolve(profileCache.get(key) ?? null);
  let lookup = profileLookups.get(key);
  if (!lookup) {
    lookup = loadPublisherLightning(pubkey).finally(() => profileLookups.delete(key));
    profileLookups.set(key, lookup);
  }
  return lookup;
}

async function loadPublisherLightning(
  pubkey: string,
): Promise<PublisherLightning | null> {
  const key = pubkey.toLowerCase();
  if (profileCache.has(key)) return profileCache.get(key) ?? null;

  const relays = loadRelays();
  const socialRelays = allowPublicSocialRelays(relays)
    ? [...new Set([...relays, "wss://relay.damus.io", "wss://relay.primal.net"])]
    : relays;
  const events = await withSharedRelayPool(socialRelays, 4000, async (sharedPool, opened) => {
    if (opened === 0) return null;
    return sharedPool.query({ kinds: [0], authors: [pubkey] });
  });
  if (!events) return null;
  const latest = events
    .filter((e) => e.pubkey.toLowerCase() === key)
    .sort((a, b) => b.created_at - a.created_at)[0];
  if (!latest) {
    profileCache.set(key, null);
    return null;
  }
  try {
    const profile = JSON.parse(latest.content);
    const nip05 = typeof profile.nip05 === "string" ? profile.nip05.trim() : null;
    const nip05Verified = nip05 ? await verifyNip05(nip05, pubkey) : false;
    const nip05Display = nip05
      ? nip05.startsWith("_@")
        ? nip05.slice(2)
        : nip05
      : null;
    const result: PublisherLightning = {
      lud16: typeof profile.lud16 === "string" ? profile.lud16 : null,
      name: typeof profile.name === "string" ? profile.name : null,
      displayName:
        typeof profile.display_name === "string" ? profile.display_name : null,
      about: typeof profile.about === "string" ? profile.about : null,
      website: typeof profile.website === "string" ? profile.website : null,
      nip05,
      nip05Display,
      nip05Verified,
      picture: typeof profile.picture === "string" ? profile.picture : null,
    };
    profileCache.set(key, result);
    rememberProfile(
      key,
      {
        name: result.displayName || result.name,
        picture: result.picture,
        nip05: result.nip05,
      },
      latest.created_at,
    );
    return result;
  } catch {
    return null;
  }
}

/** Batch-resolve display names (kind 0) for up to 24 pubkeys (used for "Followed by" chips). */
export async function fetchProfileNames(
  pubkeys: string[],
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const missing: string[] = [];
  const seen = new Set<string>();

  for (const raw of pubkeys) {
    const pk = raw.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(pk) || seen.has(pk)) continue;
    seen.add(pk);
    if (profileCache.has(pk)) {
      const cached = profileCache.get(pk);
      const label = cached?.displayName || cached?.name;
      if (label) result.set(pk, label);
    } else {
      const storedName = getCachedProfileName(pk);
      if (storedName) {
        result.set(pk, storedName);
      } else if (missing.length < 24) {
        missing.push(pk);
      }
    }
  }

  if (missing.length === 0) return result;

  const relays = loadRelays();
  const socialRelays = allowPublicSocialRelays(relays)
    ? [...new Set([...relays, "wss://relay.damus.io", "wss://relay.primal.net"])]
    : relays;
  const events = await withSharedRelayPool(socialRelays, 4500, async (sharedPool, opened) => {
    if (opened === 0) return [] as Event[];
    return sharedPool.query({ kinds: [0], authors: missing, limit: missing.length * 2 });
  });
  if (events.length > 0) {
    const latestByAuthor = new Map<string, Event>();
    for (const ev of events) {
      const pk = ev.pubkey.toLowerCase();
      const prev = latestByAuthor.get(pk);
      if (!prev || ev.created_at > prev.created_at) latestByAuthor.set(pk, ev);
    }
    for (const [pk, ev] of latestByAuthor) {
      try {
        const parsed = JSON.parse(ev.content);
        const name = typeof parsed.name === "string" ? parsed.name.trim() : null;
        const displayName =
          typeof parsed.display_name === "string" ? parsed.display_name.trim() : null;
        const label = displayName || name;
        const picture = typeof parsed.picture === "string" ? parsed.picture : null;
        const nip05 = typeof parsed.nip05 === "string" ? parsed.nip05.trim() : null;
        if (label) result.set(pk, label);
        if (label || picture) {
          rememberProfile(pk, { name: label, picture, nip05 }, ev.created_at);
        }
        if (!profileCache.has(pk)) {
          profileCache.set(pk, {
            lud16: typeof parsed.lud16 === "string" ? parsed.lud16 : null,
            name,
            displayName,
            about: typeof parsed.about === "string" ? parsed.about : null,
            website: typeof parsed.website === "string" ? parsed.website : null,
            nip05: typeof parsed.nip05 === "string" ? parsed.nip05.trim() : null,
            nip05Display: null,
            nip05Verified: false,
            picture: typeof parsed.picture === "string" ? parsed.picture : null,
          });
        }
      } catch {
        /* malformed kind:0 JSON */
      }
    }
  }
  return result;
}

/**
 * Lightweight background relay query discovering all signed kind:2003 publishers
 * for a given canonical infohash (`#x`) and/or repository id (`#d`).
 * Preserves distinct `(pubkey, infoHashHex)` entries so ModelDetail can promote
 * cryptographically verified Official Labs and display reproducible co-signers.
 */
export function useModelPublishers(
  infoHashHex: string | undefined,
  modelId: string | undefined,
): ParsedModelEvent[] {
  const [events, setEvents] = useState<ParsedModelEvent[]>([]);
  const hash = (infoHashHex ?? "").trim().toLowerCase();
  const id = (modelId ?? "").trim();

  useEffect(() => {
    setEvents([]);
    if (!hash && !id) return;
    let cancelled = false;
    const relays = loadRelays();

    (async () => {
      const batches = await withSharedRelayPool(relays, 6000, async (sharedPool, opened) => {
        if (cancelled || opened === 0) return null;
        const queries: Promise<Event[]>[] = [];
        if (hash) {
          queries.push(sharedPool.query({ kinds: [2003], ["#" + modelLookupTag(hash)]: [hash], limit: 25 }).catch(() => []));
        }
        if (id) {
          queries.push(sharedPool.query({ kinds: [2003], "#d": [id], limit: 25 }).catch(() => []));
        }
        return Promise.all(queries);
      });
      if (cancelled || !batches) return;
      const raw = batches.flat();
      const parsed = parseAll(raw).filter((m) => Boolean(m.event.sig));
      if (parsed.length === 0) return;

      // Keep newest signed event per (pubkey, infoHashHex)
      const byPair = new Map<string, ParsedModelEvent>();
      for (const m of parsed) {
        const key = `${m.event.pubkey.toLowerCase()}:${m.infoHashHex.toLowerCase()}`;
        const prev = byPair.get(key);
        if (!prev || m.event.created_at > prev.event.created_at) {
          byPair.set(key, m);
        }
      }
      if (!cancelled) {
        setEvents(Array.from(byPair.values()));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [hash, id]);

  return events;
}
