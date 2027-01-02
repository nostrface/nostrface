#!/usr/bin/env node
/**
 * OpenWeights relay — minimal, self-hostable Nostr relay (PRD §4 "Relays",
 * §5.5 indexer, §9 self-hosting docs).
 *
 * NIP-01 messages: EVENT / REQ / EVENT / EOSE / OK / CLOSE, plus NIP-09
 * deletion (kind 5) propagation. Strict signature verification on ingest
 * (PRD §6): events with a bad signature are rejected with OK false.
 *
 * Filter support: ids, kinds, #e/#x/#d/#p (any single-letter tag), author,
 * since/until, limit — multiple filters per REQ.
 *
 * Self-hosting (see README.md):
 *   node server/relay/dist/index.js --port=7777 [--host=0.0.0.0]
 *       [--data=/var/lib/ow-relay/events.json]
 *
 *   --data <path>  JSON file holding the stored events; loaded at startup
 *                  and rewritten (atomically) after every accepted event, so
 *                  the relay survives restarts. All event kinds persist.
 *
 *   --scrape-interval=15m  periodically scrape the trackers of every stored
 *                  kind-2003 model (newest per id) and publish signed kind-2005
 *                  `tracker-scrape` health events to this relay itself.
 *                  Requires --scrape-nsec=nsec1... (or OW_SCRAPE_NSEC env).
 *
 * Exposed both as a library (startRelay) for e2e tests and as the `ow-relay`
 * bin.
 */

import http from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { getPublicKey, nip19, verifyEvent, type Event } from "nostr-tools";
import { fileURLToPath } from "node:url";
import {
  appendFileSync,
  closeSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { appendFile as appendFileAsync, rename as renameAsync, unlink as unlinkAsync } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import path from "node:path";

import {
  DEFAULT_TRACKERS,
  OAP_LEGACY_MANIFEST_EVENT_KIND,
  OAP_LOCATION_EVENT_KIND,
  OAP_MANIFEST_EVENT_KIND,
  REACTION_EVENT_KIND,
  SWARM_HEALTH_KIND,
  TRACKER_SCRAPE_SOURCE,
  WEIGHT_PATCH_EVENT_KIND,
  isValidOapContentId,
  parseModelEvent,
  parseSwarmHealthEvent,
  parseWeightPatchEvent,
  type ParsedModelEvent,
} from "@nostrface/core/node";

const WIN32_RENAME_RETRY_DELAYS_MS = [25, 75, 150];
const WIN32_SLEEP_SAB = new Int32Array(new SharedArrayBuffer(4));

function sleepSyncMs(ms: number): void {
  try {
    Atomics.wait(WIN32_SLEEP_SAB, 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      /* fallback spin */
    }
  }
}

export function renameSyncWithWin32Retry(
  src: string,
  dest: string,
  platform: NodeJS.Platform = process.platform,
  renameFn: (oldPath: string, newPath: string) => void = renameSync,
): void {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      renameFn(src, dest);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const retryable = code === "EPERM" || code === "EACCES" || code === "EBUSY";
      if (platform !== "win32" || !retryable || attempt === 3) {
        throw err;
      }
      sleepSyncMs(WIN32_RENAME_RETRY_DELAYS_MS[attempt]);
    }
  }
}

export async function renameAsyncWithWin32Retry(
  src: string,
  dest: string,
  platform: NodeJS.Platform = process.platform,
  renameFn: (oldPath: string, newPath: string) => Promise<void> = renameAsync,
): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      await renameFn(src, dest);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const retryable = code === "EPERM" || code === "EACCES" || code === "EBUSY";
      if (platform !== "win32" || !retryable || attempt === 3) {
        throw err;
      }
      await new Promise<void>((r) => setTimeout(r, WIN32_RENAME_RETRY_DELAYS_MS[attempt]));
    }
  }
}

export function isDirectRunEntrypoint(
  metaUrl: string,
  argv1: string | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!argv1) return false;
  const isWin = platform === "win32";
  const pathImpl = isWin ? path.win32 : path;
  let selfPath: string;
  try {
    selfPath =
      platform === process.platform
        ? fileURLToPath(metaUrl)
        : fileURLToPath(metaUrl, { windows: isWin });
  } catch {
    return false;
  }
  if (platform === process.platform) {
    try {
      selfPath = realpathSync.native(selfPath);
    } catch {
      selfPath = pathImpl.resolve(selfPath);
    }
  } else {
    selfPath = pathImpl.resolve(selfPath);
  }
  let entryPath: string;
  if (platform === process.platform) {
    try {
      entryPath = realpathSync.native(argv1);
    } catch {
      entryPath = pathImpl.resolve(argv1);
    }
  } else {
    entryPath = pathImpl.resolve(argv1);
  }
  return isWin ? selfPath.toLowerCase() === entryPath.toLowerCase() : selfPath === entryPath;
}

import {
  healthEventsFromReports,
  latestPerModel,
  parseDuration,
  scrapeModels,
  type ModelScrapeReport,
} from "./scrape.js";

// Independent budgets keep chat, reactions, health updates, Spaces, gift-wraps and native OAP
// copies from displacing kind-2003 archives or kind-2005 swarm health.
const retentionLimits = {
  archive: 20_000,
  catalog: 20_000,
  location: 20_000,
  health: 25_000,
  reactions: 50_000,
  patches: 5_000,
  spaces: 2_000,
  giftwrap: 2_000,
  chat: 2_000,
  other: 10_000,
};
function retentionGroup(kind: number): keyof typeof retentionLimits {
  if (kind === 2003) return "archive";
  if (kind === OAP_MANIFEST_EVENT_KIND || kind === OAP_LEGACY_MANIFEST_EVENT_KIND) return "catalog";
  if (kind === OAP_LOCATION_EVENT_KIND) return "location";
  if (kind === SWARM_HEALTH_KIND) return "health";
  if (kind === REACTION_EVENT_KIND) return "reactions";
  if (kind === WEIGHT_PATCH_EVENT_KIND) return "patches";
  if (kind === 15128 || kind === 34128 || kind === 35128) return "spaces";
  if (kind === 1059) return "giftwrap";
  if (kind === 40 || kind === 41 || kind === 42) return "chat";
  return "other";
}

function trimHistory(events: Event[], limits: typeof retentionLimits): Event[] {
  const remaining = { ...limits };
  const kept: Event[] = [];
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (remaining[retentionGroup(e.kind)]-- > 0) kept.push(e);
  }
  return kept.reverse();
}
/** Reject oversized frames (ws default is ~100 MB). */
const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;
/** Reject single serialized non-manifest events above 512 KiB; 5,500+ file manifests allow up to ~2 MiB. */
const MAX_EVENT_BYTES = 512 * 1024;
const MAX_MANIFEST_EVENT_BYTES = MAX_PAYLOAD_BYTES - 4096;
function maxEventBytesForKind(kind: number): number {
  return kind === 2003 ||
    kind === WEIGHT_PATCH_EVENT_KIND ||
    kind === OAP_MANIFEST_EVENT_KIND ||
    kind === OAP_LEGACY_MANIFEST_EVENT_KIND
    ? MAX_MANIFEST_EVENT_BYTES
    : MAX_EVENT_BYTES;
}
/** Reject events dated more than 10 minutes in the future (prevents newest-wins hijacking). */
const MAX_FUTURE_SKEW_SEC = 600;
const MAX_FILTERS_PER_REQ = 10;
const MAX_FILTER_VALUES = 256;
const MAX_SUBS_PER_CONN = 20;
const MAX_REQ_LIMIT = 10_000;
const MAX_WS_BUFFERED_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_STORE_BYTES = 128 * 1024 * 1024;
const VIEW_REBUILD_COALESCE_MS = 1500;
const DELETION_KIND = 5;

function isPlainObject(v: unknown): v is Record<string, any> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/** Validate and cap REQ filter array lengths to prevent O(N*M) CPU DoS. */
function isSafeFilter(filter: Record<string, any>): boolean {
  if (!isPlainObject(filter)) return false;
  let tagKeyCount = 0;
  for (const [key, val] of Object.entries(filter)) {
    if (Array.isArray(val) && val.length > MAX_FILTER_VALUES) return false;
    if (key.startsWith("#")) {
      tagKeyCount += 1;
      if (tagKeyCount > 16) return false;
    }
  }
  return true;
}

interface CompiledFilter {
  ids?: Set<string>;
  kinds?: Set<number>;
  author?: string;
  authors?: Set<string>;
  since?: number;
  until?: number;
  tags: Array<[string, Set<string>]>;
}

function compileFilter(filter: Record<string, any>): CompiledFilter {
  const compiled: CompiledFilter = { tags: [] };
  if (Array.isArray(filter.ids)) compiled.ids = new Set(filter.ids);
  if (Array.isArray(filter.kinds)) compiled.kinds = new Set(filter.kinds);
  if (typeof filter.author === "string") compiled.author = filter.author;
  if (Array.isArray(filter.authors) && filter.authors.length > 0) {
    compiled.authors = new Set(filter.authors);
  }
  if (typeof filter.since === "number") compiled.since = filter.since;
  if (typeof filter.until === "number") compiled.until = filter.until;
  for (const [key, values] of Object.entries(filter)) {
    if (!key.startsWith("#") || !Array.isArray(values)) continue;
    compiled.tags.push([key.slice(1), new Set(values)]);
  }
  return compiled;
}

function matchesCompiledFilter(event: Event, f: CompiledFilter): boolean {
  if (f.ids && !f.ids.has(event.id)) return false;
  if (f.kinds && !f.kinds.has(event.kind)) return false;
  if (f.author !== undefined && event.pubkey !== f.author) return false;
  if (f.authors && !f.authors.has(event.pubkey)) return false;
  if (f.since !== undefined && event.created_at < f.since) return false;
  if (f.until !== undefined && event.created_at > f.until) return false;
  for (const [tagName, allowed] of f.tags) {
    let hit = false;
    for (const t of event.tags) {
      if (Array.isArray(t) && t[0] === tagName && allowed.has(t[1])) {
        hit = true;
        break;
      }
    }
    if (!hit) return false;
  }
  return true;
}

/** POSIX-safe shell token quoting for generated CLI commands (prevents copy-paste shell injection). */
function shellQuote(arg: string): string {
  if (/^[A-Za-z0-9._/@:+-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

function matchesFilter(event: Event, filter: Record<string, any>): boolean {
  if (!isPlainObject(filter)) return false;
  return matchesCompiledFilter(event, compileFilter(filter));
}

/** Apply NIP-09 deletion: remove events addressed by a kind-5 event ONLY when signed by the same pubkey. */
function applyDeletion(store: Event[], del: Event): Event[] {
  const eIds = new Set(del.tags.filter((t) => t[0] === "e" && typeof t[1] === "string").map((t) => t[1]));
  const dTags = new Set(del.tags.filter((t) => t[0] === "d" && typeof t[1] === "string").map((t) => t[1]));
  const aTags = del.tags.filter((t) => t[0] === "a" && typeof t[1] === "string").map((t) => t[1]); // kind:pubkey:dtag
  return store.filter((ev) => {
    // NIP-09: an author may only delete their own events.
    if (ev.pubkey !== del.pubkey) return true;
    if (eIds.has(ev.id)) return false;
    if (dTags.size > 0 && ev.kind >= 30000 && ev.kind < 40000) {
      const d = ev.tags.find((t) => t[0] === "d")?.[1];
      if (d && dTags.has(d)) return false;
    }
    for (const a of aTags) {
      const parts = a.split(":");
      if (parts.length === 3 && ev.kind === Number(parts[0]) && parts[1] === del.pubkey && ev.pubkey === parts[1]) {
        const d = ev.tags.find((t) => t[0] === "d")?.[1];
        if (d === parts[2]) return false;
      }
    }
    return true;
  });
}

export interface RelayScrapeOptions {
  /** run a scrape cycle every N ms (0/undefined = only via scrapeNow()) */
  intervalMs?: number;
  /** signing key for the kind-2005 health events */
  secretKey: Uint8Array;
  /** extra trackers scraped for every model */
  trackers?: string[];
  /** trackers used for models that publish none (default: core DEFAULT_TRACKERS) */
  fallbackTrackers?: readonly string[];
  /** per-tracker timeout */
  timeoutMs?: number;
  /** delay before the first scheduled cycle (default 5000 ms) */
  initialDelayMs?: number;
  /** when true, ignore untrusted tracker tags on stored events and only scrape extraTrackers + fallbackTrackers */
  allowlistOnly?: boolean;
  /** allow scraping loopback trackers (127.0.0.1 / ::1); default false in production */
  allowLoopback?: boolean;
  /** called after every cycle (logging) */
  onCycle?: (r: ScrapeCycleResult) => void;
}

export interface ScrapeCycleResult {
  models: number;
  published: number;
  reports: ModelScrapeReport[];
  error?: string;
}

export interface RelayOptions {
  /** Maximum retained NIP-28 events, independent of archive capacity. */
  chatLimit?: number;
  /** Total serialized byte budget across all retained events (default: 128 MiB). */
  maxStoreBytes?: number;
  /** JSON file for durable storage of all accepted events */
  dataPath?: string;
  /** Public OAP Bitcoin lineage-state.json file served at GET /oap-lineage.json */
  lineagePath?: string;
  /** Optional Hugging Face popularity metrics sidecar (hf-metrics.json) merged into stats/catalog-index */
  hfMetricsPath?: string;
  /** in-process tracker scraper publishing kind-2005 events to this relay */
  scrape?: RelayScrapeOptions;
}

const DEFAULT_OAP_NAMESPACE = "oap-ns:nostrface.co";
const DEFAULT_OAP_NAMESPACE_HEX = "c1930f20a2b661dd";

const PRE_GENESIS_LINEAGE_JSON = JSON.stringify({
  schema: "oap.bitcoin-lineage@0.6",
  status: "pre_genesis",
  network: "mainnet",
  namespace: DEFAULT_OAP_NAMESPACE,
  namespaceHex: DEFAULT_OAP_NAMESPACE_HEX,
  batonVout: 1,
  genesisTxid: null,
  authorityId: null,
  latestSequence: null,
  latestMode: null,
  latestCheckpointId: null,
  latestTxid: null,
  latestBtih: null,
  latestIpfsCarRootCid: null,
  activeCatalogObjects: null,
  itemCount: null,
  cborBytes: null,
  catalogSuperRootBlake3: null,
  commitmentDigestBlake3: null,
  opReturnHex: null,
  updatedAt: null,
  history: [],
});

export function sanitizePublicLineageJson(raw: unknown): string | null {
  if (!isPlainObject(raw)) return null;
  const genesisTxid =
    typeof raw.genesisTxid === "string" && /^[0-9a-f]{64}$/i.test(raw.genesisTxid.trim())
      ? raw.genesisTxid.trim().toLowerCase()
      : null;
  const latestTxid =
    typeof raw.latestTxid === "string" && /^[0-9a-f]{64}$/i.test(raw.latestTxid.trim())
      ? raw.latestTxid.trim().toLowerCase()
      : genesisTxid;
  if (!genesisTxid || !latestTxid) return null;

  const strOrNull = (v: unknown): string | null =>
    typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
  const numOrNull = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;

  const rawHistory = Array.isArray(raw.history) ? raw.history : [];
  const history = rawHistory
    .filter((h) => isPlainObject(h) && typeof h.txid === "string" && /^[0-9a-f]{64}$/i.test(h.txid.trim()))
    .slice(0, 25)
    .map((h) => ({
      sequence: Number.isInteger(h.sequence) ? h.sequence : 0,
      mode: strOrNull(h.mode) ?? "full",
      txid: String(h.txid).trim().toLowerCase(),
      prevAnchorTxid:
        typeof h.prevAnchorTxid === "string" && /^[0-9a-f]{64}$/i.test(h.prevAnchorTxid.trim())
          ? h.prevAnchorTxid.trim().toLowerCase()
          : null,
      batonVout: 1,
      batonReset: Boolean(h.batonReset),
      checkpointId: strOrNull(h.checkpointId),
      btih:
        typeof h.btih === "string" && /^[0-9a-f]{40}$/i.test(h.btih.trim())
          ? h.btih.trim().toLowerCase()
          : null,
      ipfsCarRootCid: strOrNull(h.ipfsCarRootCid),
      itemCount: numOrNull(h.itemCount),
      activeCatalogObjects: numOrNull(h.activeCatalogObjects),
      cborBytes: numOrNull(h.cborBytes),
      catalogSuperRootBlake3: strOrNull(h.catalogSuperRootBlake3),
      commitmentDigestBlake3: strOrNull(h.commitmentDigestBlake3),
      opReturnHex:
        typeof h.opReturnHex === "string" && /^[0-9a-f]{112,160}$/i.test(h.opReturnHex.trim())
          ? h.opReturnHex.trim().toLowerCase()
          : null,
      anchoredAt: strOrNull(h.anchoredAt),
    }));

  return JSON.stringify({
    schema: "oap.bitcoin-lineage@0.6",
    status: "active",
    network: strOrNull(raw.network) ?? "mainnet",
    namespace: strOrNull(raw.namespace) ?? DEFAULT_OAP_NAMESPACE,
    namespaceHex:
      typeof raw.namespaceHex === "string" && /^[0-9a-f]{16}$/i.test(raw.namespaceHex.trim())
        ? raw.namespaceHex.trim().toLowerCase()
        : DEFAULT_OAP_NAMESPACE_HEX,
    authorityId: strOrNull(raw.authorityId),
    genesisTxid,
    genesisBtih:
      typeof raw.genesisBtih === "string" && /^[0-9a-f]{40}$/i.test(raw.genesisBtih.trim())
        ? raw.genesisBtih.trim().toLowerCase()
        : null,
    genesisCheckpointId: strOrNull(raw.genesisCheckpointId),
    genesisAnchoredAt: strOrNull(raw.genesisAnchoredAt),
    latestSequence: numOrNull(raw.latestSequence) ?? 0,
    latestMode: strOrNull(raw.latestMode) ?? "full",
    latestCheckpointId: strOrNull(raw.latestCheckpointId),
    latestTxid,
    latestBtih:
      typeof raw.latestBtih === "string" && /^[0-9a-f]{40}$/i.test(raw.latestBtih.trim())
        ? raw.latestBtih.trim().toLowerCase()
        : null,
    latestBtmh: strOrNull(raw.latestBtmh),
    latestMagnetUri: strOrNull(raw.latestMagnetUri),
    latestIpfsCarRootCid: strOrNull(raw.latestIpfsCarRootCid),
    prevAnchorTxid:
      typeof raw.prevAnchorTxid === "string" && /^[0-9a-f]{64}$/i.test(raw.prevAnchorTxid.trim())
        ? raw.prevAnchorTxid.trim().toLowerCase()
        : null,
    batonVout: 1,
    batonReset: Boolean(raw.batonReset),
    activeCatalogObjects: numOrNull(raw.activeCatalogObjects),
    itemCount: numOrNull(raw.itemCount),
    cborBytes: numOrNull(raw.cborBytes),
    catalogSuperRootBlake3: strOrNull(raw.catalogSuperRootBlake3),
    catalogSuperRootSha3_256: strOrNull(raw.catalogSuperRootSha3_256),
    commitmentDigestBlake3: strOrNull(raw.commitmentDigestBlake3),
    opReturnHex:
      typeof raw.opReturnHex === "string" && /^[0-9a-f]{112,160}$/i.test(raw.opReturnHex.trim())
        ? raw.opReturnHex.trim().toLowerCase()
        : null,
    updatedAt: strOrNull(raw.updatedAt),
    history,
  });
}

export function createLineageReader(resolvedLineagePath?: string): () => string {
  let cachedLineageMtime = -1;
  let cachedLineageBody = PRE_GENESIS_LINEAGE_JSON;
  return (): string => {
    if (!resolvedLineagePath || !existsSync(resolvedLineagePath)) {
      cachedLineageMtime = -1;
      cachedLineageBody = PRE_GENESIS_LINEAGE_JSON;
      return cachedLineageBody;
    }
    try {
      const st = statSync(resolvedLineagePath);
      if (st.mtimeMs === cachedLineageMtime) return cachedLineageBody;
      const parsed = JSON.parse(readFileSync(resolvedLineagePath, "utf8"));
      cachedLineageBody = sanitizePublicLineageJson(parsed) ?? PRE_GENESIS_LINEAGE_JSON;
      cachedLineageMtime = st.mtimeMs;
      return cachedLineageBody;
    } catch {
      return PRE_GENESIS_LINEAGE_JSON;
    }
  };
}

export interface HfMetricEntry {
  likes: number;
  downloads?: number;
  trendingScore?: number;
}

export interface HfMetricsSnapshot {
  updatedAt: number;
  mtimeMs: number;
  rawJson: string;
  byModelId: Map<string, HfMetricEntry>;
}

const EMPTY_HF_METRICS_JSON = JSON.stringify({ updatedAt: 0, metrics: {} });

/** Hot-reloading reader for optional `hf-metrics.json` sidecar (no kind:2003 churn). */
export function createHfMetricsReader(resolvedPath?: string): () => HfMetricsSnapshot {
  let cached: HfMetricsSnapshot = {
    updatedAt: 0,
    mtimeMs: -1,
    rawJson: EMPTY_HF_METRICS_JSON,
    byModelId: new Map(),
  };
  return (): HfMetricsSnapshot => {
    if (!resolvedPath || !existsSync(resolvedPath)) {
      if (cached.mtimeMs !== -1) {
        cached = { updatedAt: 0, mtimeMs: -1, rawJson: EMPTY_HF_METRICS_JSON, byModelId: new Map() };
      }
      return cached;
    }
    try {
      const st = statSync(resolvedPath);
      if (st.mtimeMs === cached.mtimeMs) return cached;
      const rawText = readFileSync(resolvedPath, "utf8");
      const parsed = JSON.parse(rawText) as {
        updatedAt?: unknown;
        metrics?: Record<string, { likes?: unknown; downloads?: unknown; trendingScore?: unknown } | number>;
      };
      const byModelId = new Map<string, HfMetricEntry>();
      if (parsed && isPlainObject(parsed.metrics)) {
        for (const [k, v] of Object.entries(parsed.metrics)) {
          const key = k.trim().toLowerCase();
          if (!key) continue;
          if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
            byModelId.set(key, { likes: Math.floor(v) });
          } else if (isPlainObject(v)) {
            const likes =
              typeof v.likes === "number" && Number.isFinite(v.likes) && v.likes >= 0
                ? Math.floor(v.likes)
                : 0;
            const downloads =
              typeof v.downloads === "number" && Number.isFinite(v.downloads) && v.downloads >= 0
                ? Math.floor(v.downloads)
                : undefined;
            const trendingScore =
              typeof v.trendingScore === "number" && Number.isFinite(v.trendingScore) && v.trendingScore > 0
                ? Math.round(v.trendingScore * 10) / 10
                : undefined;
            byModelId.set(key, {
              likes,
              ...(downloads !== undefined ? { downloads } : {}),
              ...(trendingScore !== undefined ? { trendingScore } : {}),
            });
          }
        }
      }
      const updatedAt =
        typeof parsed?.updatedAt === "number" && Number.isFinite(parsed.updatedAt)
          ? Math.floor(parsed.updatedAt)
          : Math.floor(st.mtimeMs / 1000);
      cached = {
        updatedAt,
        mtimeMs: st.mtimeMs,
        rawJson: rawText,
        byModelId,
      };
      return cached;
    } catch {
      return cached;
    }
  };
}

export interface RelayHandle {
  port: number;
  url: string;
  eventCount(): number;
  /** run one scrape cycle now (requires options.scrape) */
  scrapeNow(): Promise<ScrapeCycleResult>;
  close(): Promise<void>;
}

/** Event kinds persisted by this NostrFace relay. Ephemeral (20000-29999) are
 * fanned out without storage per NIP-01; unrelated firehose kinds are rejected. */
const ALLOWED_STORED_KINDS = new Set<number>([
  0, // NIP-01 profile metadata (replaceable)
  1, // NIP-01 notes / release posts
  3, // NIP-02 follow list / Web of Trust (replaceable)
  5, // NIP-09 deletion
  7, // NIP-25 archive reactions / likes
  40, // NIP-28 public chat channel creation
  41, // NIP-28 public chat channel metadata (replaceable per channel)
  42, // NIP-28 public chat channel message
  1059, // NIP-59 gift wrap (used by NKIP-0002 encrypted kind:9043 Xap payment proofs)
  1984, // NIP-56 reports
  2003, // NIP-35 open-weight model/dataset manifest
  2004, // model comments
  2005, // seeding status & swarm health
  WEIGHT_PATCH_EVENT_KIND, // inline safetensors weight patches & QR micro-adapters (kind 2006)
  OAP_MANIFEST_EVENT_KIND, // OAP oap.nostr@1.0 append-only catalog record (kind 3420)
  9042, // NKIP-0002 Monero Xap receipt
  9044, // NKIP-0002 Monero Xap recipient confirmation
  9734, // NIP-57 zap request
  9735, // NIP-57 zap receipt
  10002, // NIP-65 relay list (replaceable)
  10063, // BUD-03 Blossom server list (replaceable)
  10133, // NIP-A3 payment address list (replaceable — Monero/BTC Xaps)
  OAP_LEGACY_MANIFEST_EVENT_KIND, // legacy OAP v0.5 catalog record (kind 13420, append-only override)
  15128, // Nsite root site manifest (replaceable)
  OAP_LOCATION_EVENT_KIND, // OAP oap.nostr@1.0 addressable location heartbeat (kind 33420)
  34128, // Nsite legacy per-path manifest (parameterized replaceable)
  35128, // Nsite named site manifest (parameterized replaceable)
]);

function isEphemeralKind(kind: number): boolean {
  return kind >= 20_000 && kind < 30_000;
}

/** Extract the `(pubkey, infohash)` key if `event` is a kind-2005 tracker-scrape report. */
function trackerScrapeKey(event: Event): string | null {
  if (event.kind !== SWARM_HEALTH_KIND) return null;
  const isScrape = event.tags.some(
    (t) => t[0] === "source" && t[1] === TRACKER_SCRAPE_SOURCE,
  );
  if (!isScrape) return null;
  const x = event.tags.find((t) => t[0] === "x")?.[1]?.toLowerCase();
  return x ? `${event.pubkey}:${x}` : null;
}

const HEX64_TAG_RE = /^[0-9a-f]{64}$/i;
const VALID_OAP_RECORD_TYPES = new Set(["manifest", "keyset", "event"]);

/** Structural validator for OAP oap.nostr@1.0 catalog (3420/13420) & location (33420) events. */
function isValidOapRelayEvent(event: Event): boolean {
  const oapVer = event.tags.find((t) => t[0] === "oap")?.[1];
  if (!oapVer || typeof oapVer !== "string") return false;

  if (
    event.kind === OAP_MANIFEST_EVENT_KIND ||
    event.kind === OAP_LEGACY_MANIFEST_EVENT_KIND
  ) {
    const recType = event.tags.find((t) => t[0] === "t_oap")?.[1] ?? "";
    if (!VALID_OAP_RECORD_TYPES.has(recType)) return false;
    const x = event.tags.find((t) => t[0] === "x")?.[1] ?? "";
    if (!HEX64_TAG_RE.test(x)) return false;
    const cOap = event.tags.find((t) => t[0] === "c_oap")?.[1];
    if (recType === "manifest" && (!cOap || !isValidOapContentId(cOap.toLowerCase()))) {
      return false;
    }
    try {
      const parsed = JSON.parse(event.content);
      return isPlainObject(parsed);
    } catch {
      return false;
    }
  }

  if (event.kind === OAP_LOCATION_EVENT_KIND) {
    const d = event.tags.find((t) => t[0] === "d")?.[1] ?? "";
    const cOap = event.tags.find((t) => t[0] === "c_oap")?.[1] ?? "";
    if (!d || !isValidOapContentId(cOap.toLowerCase())) return false;
    try {
      const parsed = JSON.parse(event.content);
      return isPlainObject(parsed) && parsed.type === "location";
    } catch {
      return false;
    }
  }

  return false;
}

const MAX_NIP28_META_CHARS = 8192;
const MAX_NIP28_MSG_CHARS = 2000;

function extractNip28RootChannelId(event: Event): string | null {
  const rootMarked = event.tags.find(
    (t) => t[0] === "e" && typeof t[1] === "string" && HEX64_TAG_RE.test(t[1]) && t[3] === "root",
  )?.[1];
  if (rootMarked) return rootMarked.toLowerCase();
  const firstE = event.tags.find(
    (t) => t[0] === "e" && typeof t[1] === "string" && HEX64_TAG_RE.test(t[1]),
  )?.[1];
  return firstE ? firstE.toLowerCase() : null;
}

/** Structural validator for NIP-28 public chat events (kinds 40, 41, 42). */
function isValidNip28ChatEvent(event: Event): boolean {
  if (typeof event.content !== "string") return false;
  if (event.kind === 40) {
    if (event.content.length > MAX_NIP28_META_CHARS) return false;
    try {
      return isPlainObject(JSON.parse(event.content));
    } catch {
      return false;
    }
  }
  if (event.kind === 41) {
    if (event.content.length > MAX_NIP28_META_CHARS) return false;
    if (!extractNip28RootChannelId(event)) return false;
    try {
      return isPlainObject(JSON.parse(event.content));
    } catch {
      return false;
    }
  }
  if (event.kind === 42) {
    if (!extractNip28RootChannelId(event)) return false;
    const trimmed = event.content.trim();
    return trimmed.length > 0 && event.content.length <= MAX_NIP28_MSG_CHARS;
  }
  return false;
}

const HEX40_OR_64_RE = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/i;

/** Structural validator for NIP-25 archive reaction events (kind 7). */
function isValidReactionEvent(event: Event): boolean {
  if (typeof event.content !== "string" || event.content.length > 16) return false;
  const k = event.tags.find((t) => t[0] === "k")?.[1];
  if (k !== "2003") return false;
  const x = event.tags.find((t) => t[0] === "x")?.[1]?.trim() ?? "";
  return HEX40_OR_64_RE.test(x);
}

const MAX_GIFTWRAP_CONTENT_CHARS = 8192;
const PARTICIPANT_KINDS = new Set<number>([
  2003,
  2004,
  2005,
  WEIGHT_PATCH_EVENT_KIND,
  10133,
  15128,
  34128,
  35128,
  OAP_MANIFEST_EVENT_KIND,
  OAP_LEGACY_MANIFEST_EVENT_KIND,
  OAP_LOCATION_EVENT_KIND,
]);

/**
 * Structural & recipient validator for NIP-59 Gift-Wrap (`kind:1059`), accepted solely
 * for NKIP-0002 encrypted Xap payment proofs (`kind:9043`) addressed to active NostrFace
 * publishers/seeders/Xap recipients. Rejects generic cloud-sync / DM abuse (e.g. `nym-sync`).
 */
function isValidNip59GiftWrap(
  event: Event,
  knownParticipants?: ReadonlySet<string>,
): boolean {
  if (typeof event.content !== "string") return false;
  const trimmed = event.content.trim();
  if (trimmed.length === 0 || event.content.length > MAX_GIFTWRAP_CONTENT_CHARS) {
    return false;
  }
  if (!Array.isArray(event.tags) || event.tags.length < 1 || event.tags.length > 4) {
    return false;
  }
  let hasKnownRecipient = knownParticipants === undefined;
  for (const t of event.tags) {
    if (!Array.isArray(t) || t[0] !== "p" || typeof t[1] !== "string" || !HEX64_TAG_RE.test(t[1])) {
      return false;
    }
    if (!hasKnownRecipient && knownParticipants!.has(t[1].toLowerCase())) {
      hasKnownRecipient = true;
    }
  }
  return hasKnownRecipient;
}

/** Deduplication key for replaceable/singleton-per-key events:
 * - kind:7 -> keep newest per (pubkey, infohash) (1 like per pubkey per archive)
 * - kind:2003 -> keep newest per (pubkey, infohash) (preserves revisions & multi-publisher co-signers)
 * - kind:3420 / kind:13420 -> keep newest per (kind, pubkey, object-digest x) (append-only across distinct OAP objects)
 * - kind:41 -> keep newest per (pubkey, channel root e-tag) per NIP-28
 * - kind:2005 tracker-scrape -> keep newest per (pubkey, infohash)
 * - NIP-01 replaceable (0, 3, 10000..19999) -> keep newest per (kind, pubkey)
 * - NIP-01 addressable (30000..39999) -> keep newest per (kind, pubkey, d-tag)
 */
function replacementKey(event: Event): string | null {
  if (event.kind === REACTION_EVENT_KIND) {
    const x = event.tags.find((t) => t[0] === "x")?.[1]?.trim().toLowerCase();
    return x && HEX40_OR_64_RE.test(x) ? `7:${event.pubkey}:${x}` : null;
  }
  if (event.kind === 41) {
    const rootE = extractNip28RootChannelId(event);
    return rootE ? `nip28:41:${event.pubkey}:${rootE}` : null;
  }
  if (event.kind === 2003) {
    const x = event.tags.find((t) => t[0] === "x")?.[1]?.toLowerCase();
    return x ? `2003:${event.pubkey}:${x}` : null;
  }
  if (
    event.kind === OAP_MANIFEST_EVENT_KIND ||
    event.kind === OAP_LEGACY_MANIFEST_EVENT_KIND
  ) {
    // Append-only per OAP object digest (`x` tag); never collapse across different models per pubkey.
    const x = event.tags.find((t) => t[0] === "x")?.[1]?.toLowerCase();
    return x ? `oap:${event.kind}:${event.pubkey}:${x}` : null;
  }
  const scrape = trackerScrapeKey(event);
  if (scrape) return `scrape:${scrape}`;
  if (
    event.kind === 0 ||
    event.kind === 3 ||
    (event.kind >= 10_000 && event.kind < 20_000)
  ) {
    return `rep:${event.kind}:${event.pubkey}`;
  }
  if (event.kind >= 30_000 && event.kind < 40_000) {
    const d = event.tags.find((t) => t[0] === "d")?.[1] ?? "";
    return `addr:${event.kind}:${event.pubkey}:${d}`;
  }
  return null;
}

/** Filter to allowed kinds and keep only the newest event per replacementKey. */
function compactStoredEvents(events: Event[]): Event[] {
  const newestByKey = new Map<string, Event>();
  const others: Event[] = [];
  for (const ev of events) {
    if (!ALLOWED_STORED_KINDS.has(ev.kind)) continue;
    const key = replacementKey(ev);
    if (!key) {
      others.push(ev);
      continue;
    }
    const prev = newestByKey.get(key);
    if (!prev || ev.created_at > prev.created_at) {
      newestByKey.set(key, ev);
    }
  }
  return [...others, ...newestByKey.values()].sort(
    (a, b) => a.created_at - b.created_at,
  );
}

/** Build read-only signed snapshot, single-model index & parsed stats for HTTP endpoints. */
function buildHttpViews(
  stored: Event[],
  trustedHealthPubkeys?: ReadonlySet<string>,
  hfMetrics?: ReadonlyMap<string, HfMetricEntry>,
) {
  const ordered = [...stored].sort((a, b) => {
    if (trustedHealthPubkeys && trustedHealthPubkeys.size > 0) {
      const aTrusted = trustedHealthPubkeys.has(a.pubkey) ? 1 : 0;
      const bTrusted = trustedHealthPubkeys.has(b.pubkey) ? 1 : 0;
      if (aTrusted !== bTrusted) return bTrusted - aTrusted;
    }
    return b.created_at - a.created_at;
  });
  const modelsRaw: Event[] = [];
  const seenModelHash = new Set<string>();
  const parsedModels: ParsedModelEvent[] = [];
  const modelEventByHash = new Map<string, Event>();

  for (const ev of ordered) {
    if (ev.kind !== 2003) continue;
    const p = parseModelEvent(ev, { skipSignatureVerification: true });
    if (!p) continue;
    const h = p.infoHashHex.toLowerCase();
    if (seenModelHash.has(h)) continue;
    seenModelHash.add(h);
    modelsRaw.push(ev);
    parsedModels.push(p);
    modelEventByHash.set(h, ev);
    if (p.infoHashV2) {
      modelEventByHash.set(p.infoHashV2.toLowerCase(), ev);
    }
    if (p.oapContentId && !modelEventByHash.has(p.oapContentId.toLowerCase())) {
      modelEventByHash.set(p.oapContentId.toLowerCase(), ev);
    }
    if (modelsRaw.length >= 20_000) break;
  }

  const healthByPair = new Map<string, Event>();
  const healthEventByHash = new Map<string, Event>();
  const healthByHash = new Map<
    string,
    { seeders: number; leechers: number; completed?: number | null; scrapedAt: number; pubkey: string }
  >();
  for (const ev of ordered) {
    const key = trackerScrapeKey(ev);
    if (!key || healthByPair.has(key)) continue;
    if (trustedHealthPubkeys && trustedHealthPubkeys.size > 0 && !trustedHealthPubkeys.has(ev.pubkey)) {
      continue;
    }
    healthByPair.set(key, ev);
    const parsed = parseSwarmHealthEvent(ev, { skipSignatureVerification: true });
    if (parsed) {
      const h = parsed.infoHashHex.toLowerCase();
      const prev = healthByHash.get(h);
      if (!prev || ev.created_at > prev.scrapedAt) {
        healthByHash.set(h, {
          seeders: parsed.seeders,
          leechers: parsed.leechers,
          completed: parsed.completed,
          scrapedAt: ev.created_at,
          pubkey: ev.pubkey,
        });
        healthEventByHash.set(h, ev);
      }
    }
  }
  const healthRaw = Array.from(healthByPair.values());

  // Aggregate unique NIP-25 kind-7 likes per archive infohash (1 per pubkey)
  const likePubkeysByHash = new Map<string, Set<string>>();
  for (const ev of ordered) {
    if (ev.kind !== REACTION_EVENT_KIND) continue;
    if ((ev.content ?? "").trim() === "-") continue;
    const x = ev.tags.find((t) => t[0] === "x")?.[1]?.trim().toLowerCase();
    if (!x || !HEX40_OR_64_RE.test(x)) continue;
    let set = likePubkeysByHash.get(x);
    if (!set) {
      set = new Set();
      likePubkeysByHash.set(x, set);
    }
    set.add(ev.pubkey);
  }
  const likesByHash = new Map<string, number>();
  for (const [h, set] of likePubkeysByHash) {
    likesByHash.set(h, set.size);
  }
  const hfLikesByHash = new Map<string, number>();
  const trendingByHash = new Map<string, number>();

  let modelsCount = 0;
  let datasetsCount = 0;
  let totalBytes = 0;
  let totalSeeders = 0;
  let totalLeechers = 0;
  let endangered = 0;
  let verifiedCount = 0;

  const enriched = parsedModels.map((m) => {
    const h = m.infoHashHex.toLowerCase();
    const live = healthByHash.get(h);
    // Only trust signed tracker-scrape health events; never trust unverified self-reported `seeders` tags.
    const seeders = live ? live.seeders : 0;
    const leechers = live ? live.leechers : 0;
    const likes = likesByHash.get(h) ?? 0;
    const hfEntry =
      hfMetrics?.get(`${m.type}:${m.modelId.toLowerCase()}`) ??
      hfMetrics?.get(m.modelId.toLowerCase());
    const hfLikes = hfEntry?.likes ?? 0;
    const trendingScore = hfEntry?.trendingScore ?? 0;
    if (hfLikes > 0) hfLikesByHash.set(h, hfLikes);
    if (trendingScore > 0) trendingByHash.set(h, trendingScore);
    const hashesPublished = m.files.length > 0 && m.files.every((f) => Boolean(f.sha256));
    const pickleRe = /\.(?:pkl|pickle|pt|pth|ckpt|joblib|dill|bin)(?:\.(?:gz|bz2|xz|zst|lz4))?$/i;
    const hasPickle =
      m.files.some((f) => pickleRe.test(f.name.trim())) ||
      m.formats.some((fmt) => /^(?:pickle|pytorch|ckpt|bin)$/i.test(fmt));
    if (m.type === "dataset") datasetsCount += 1;
    else modelsCount += 1;
    totalBytes += m.totalSize;
    totalSeeders += seeders;
    totalLeechers += leechers;
    if (seeders < 3) endangered += 1;
    if (hashesPublished) verifiedCount += 1;
    const rev = m.revision ? ` --revision ${shellQuote(m.revision)}` : "";
    return {
      modelId: m.modelId,
      title: m.title,
      type: m.type,
      infoHashHex: m.infoHashHex,
      infoHashV2: m.infoHashV2 ?? null,
      oapContentId: m.oapContentId ?? null,
      totalSize: m.totalSize,
      formats: m.formats,
      license: m.license ?? null,
      architecture: m.architecture ?? null,
      quantization: m.quantization ?? null,
      params: m.params ?? null,
      baseModel: m.baseModel ?? null,
      revision: m.revision ?? null,
      upstream: m.upstream ?? null,
      pubkey: m.event.pubkey,
      eventId: m.event.id,
      hashesPublished,
      hasPickle,
      filesCount: m.files.length,
      ...(m.ipfsCids.length > 0 ? { ipfsCids: m.ipfsCids } : {}),
      seeders,
      leechers,
      likes,
      hfLikes,
      trendingScore,
      completed: live?.completed ?? null,
      scrapedAt: live?.scrapedAt ?? null,
      healthPubkey: live?.pubkey ?? null,
      pullCmd: `nf pull ${shellQuote(m.modelId)}${rev} --seed`,
      url: `https://nostrface.co/model/${m.infoHashHex}`,
      createdAt: m.event.created_at,
    };
  });

  const sortedBySeeders = [...enriched].sort(
    (a, b) => b.seeders - a.seeders || b.createdAt - a.createdAt,
  );

  const generatedAt = Math.floor(Date.now() / 1000);
  const snapshotObj = {
    generatedAt,
    models: modelsRaw,
    health: healthRaw,
  };
  const statsObj = {
    generatedAt,
    totalArchives: enriched.length,
    models: modelsCount,
    datasets: datasetsCount,
    totalBytes,
    seeders: totalSeeders,
    leechers: totalLeechers,
    endangered,
    verifiedCount,
    topArchives: sortedBySeeders.slice(0, 30),
    archives: enriched,
  };

  const pubkeyIndexMap = new Map<string, number>();
  const internPubkey = (pk?: string | null): number => {
    if (!pk) return -1;
    let idx = pubkeyIndexMap.get(pk);
    if (idx === undefined) {
      idx = pubkeyIndexMap.size;
      pubkeyIndexMap.set(pk, idx);
    }
    return idx;
  };
  const compactRows = enriched.map((a) => {
    const stdHf =
      a.type === "dataset"
        ? `https://huggingface.co/datasets/${a.modelId}`
        : `https://huggingface.co/${a.modelId}`;
    const upstreamCode: string | 0 | null = !a.upstream
      ? null
      : a.upstream === stdHf
        ? 0
        : a.upstream;
    return [
      a.modelId,
      a.title === a.modelId ? null : a.title,
      a.type === "dataset" ? 1 : 0,
      a.infoHashHex,
      a.infoHashV2,
      a.oapContentId,
      a.totalSize,
      a.formats,
      a.license,
      a.architecture,
      a.quantization,
      a.params,
      a.baseModel,
      a.revision,
      upstreamCode,
      internPubkey(a.pubkey),
      a.hashesPublished ? 1 : 0,
      a.filesCount,
      a.ipfsCids && a.ipfsCids.length > 0 ? a.ipfsCids : null,
      a.seeders,
      a.leechers,
      a.completed,
      a.scrapedAt,
      internPubkey(a.healthPubkey),
      a.createdAt,
      a.likes,
      a.hfLikes,
      a.trendingScore,
    ];
  });
  const catalogIndexObj = {
    v: 2 as const,
    generatedAt,
    totalArchives: enriched.length,
    models: modelsCount,
    datasets: datasetsCount,
    totalBytes,
    seeders: totalSeeders,
    leechers: totalLeechers,
    endangered,
    verifiedCount,
    pubkeys: Array.from(pubkeyIndexMap.keys()),
    rows: compactRows,
  };

  // Collect valid kind:2006 weight patches (newest first) and index by base infohash & base model ID
  const patchEvents: Event[] = [];
  const patchesByHash = new Map<string, Event[]>();
  const patchesByBase = new Map<string, Event[]>();
  for (let i = stored.length - 1; i >= 0; i--) {
    const ev = stored[i];
    if (ev.kind !== WEIGHT_PATCH_EVENT_KIND) continue;
    const parsedPatch = parseWeightPatchEvent(ev, { skipSignatureVerification: true });
    if (!parsedPatch) continue;
    patchEvents.push(ev);
    if (parsedPatch.baseInfoHashHex) {
      const list = patchesByHash.get(parsedPatch.baseInfoHashHex) ?? [];
      list.push(ev);
      patchesByHash.set(parsedPatch.baseInfoHashHex, list);
    }
    const baseKey = parsedPatch.baseModelId.toLowerCase();
    const byBase = patchesByBase.get(baseKey) ?? [];
    byBase.push(ev);
    patchesByBase.set(baseKey, byBase);
  }
  const patchesObj = {
    generatedAt,
    totalPatches: patchEvents.length,
    patches: patchEvents,
  };

  let snapshotJsonCache: string | null = null;
  let snapshotGzipCache: Buffer | null = null;
  let statsJsonCache: string | null = null;
  let statsGzipCache: Buffer | null = null;
  let catalogIndexJsonCache: string | null = null;
  let catalogIndexGzipCache: Buffer | null = null;
  let patchesJsonCache: string | null = null;
  let patchesGzipCache: Buffer | null = null;

  const getSnapshotJson = () => (snapshotJsonCache ??= JSON.stringify(snapshotObj));
  const getStatsJson = () => (statsJsonCache ??= JSON.stringify(statsObj));
  const getCatalogIndexJson = () => (catalogIndexJsonCache ??= JSON.stringify(catalogIndexObj));
  const getPatchesJson = () => (patchesJsonCache ??= JSON.stringify(patchesObj));

  return {
    snapshot: snapshotObj,
    stats: statsObj,
    catalogIndex: catalogIndexObj,
    modelEventByHash,
    healthEventByHash,
    likesByHash,
    hfLikesByHash,
    trendingByHash,
    patchesByHash,
    patchesByBase,
    getSnapshotJson,
    getSnapshotGzip: () => (snapshotGzipCache ??= gzipSync(Buffer.from(getSnapshotJson(), "utf8"), { level: 6 })),
    getStatsJson,
    getStatsGzip: () => (statsGzipCache ??= gzipSync(Buffer.from(getStatsJson(), "utf8"), { level: 6 })),
    getCatalogIndexJson,
    getCatalogIndexGzip: () =>
      (catalogIndexGzipCache ??= gzipSync(Buffer.from(getCatalogIndexJson(), "utf8"), { level: 6 })),
    getPatchesJson,
    getPatchesGzip: () => (patchesGzipCache ??= gzipSync(Buffer.from(getPatchesJson(), "utf8"), { level: 6 })),
  };
}

export async function startRelay(
  port = 0,
  host = "127.0.0.1",
  options: RelayOptions = {},
): Promise<RelayHandle> {
  const limits = { ...retentionLimits, chat: options.chatLimit ?? retentionLimits.chat };
  if (!Number.isSafeInteger(limits.chat) || limits.chat < 1) throw new Error("Invalid chat limit");
  const maxStoreBytes =
    typeof options.maxStoreBytes === "number" && options.maxStoreBytes >= 64 * 1024
      ? Math.floor(options.maxStoreBytes)
      : DEFAULT_MAX_STORE_BYTES;
  const storedById = new Map<string, Event>();
  const eventBytesById = new Map<string, number>();
  let totalStoredBytes = 0;
  const storedByRepKey = new Map<string, Event>();
  const knownParticipantPubkeys = new Set<string>();
  const deletedByAuthor = new Set<string>();
  const tombstoneKey = (pubkey: string, eventId: string): string =>
    `${pubkey.toLowerCase()}:${eventId.toLowerCase()}`;
  const recordDeletionTombstones = (ev: Event): void => {
    if (ev.kind !== DELETION_KIND) return;
    for (const t of ev.tags) {
      if (t[0] === "e" && typeof t[1] === "string" && t[1] && t[1] !== ev.id) {
        deletedByAuthor.add(tombstoneKey(ev.pubkey, t[1]));
      }
    }
  };
  const groupCounts: Record<keyof typeof retentionLimits, number> = {
    archive: 0,
    catalog: 0,
    location: 0,
    health: 0,
    reactions: 0,
    patches: 0,
    spaces: 0,
    giftwrap: 0,
    chat: 0,
    other: 0,
  };
  const removeStoredEvent = (evId: string): void => {
    const existing = storedById.get(evId);
    if (!existing) return;
    storedById.delete(evId);
    const sz = eventBytesById.get(evId) ?? 0;
    eventBytesById.delete(evId);
    totalStoredBytes = Math.max(0, totalStoredBytes - sz);
    const g = retentionGroup(existing.kind);
    groupCounts[g] = Math.max(0, groupCounts[g] - 1);
    const rk = replacementKey(existing);
    if (rk && storedByRepKey.get(rk)?.id === evId) {
      storedByRepKey.delete(rk);
    }
  };
  const addStoredEvent = (ev: Event, byteSize?: number): void => {
    const sz = byteSize ?? Buffer.byteLength(JSON.stringify(ev), "utf8");
    storedById.set(ev.id, ev);
    eventBytesById.set(ev.id, sz);
    totalStoredBytes += sz;
    const rk = replacementKey(ev);
    if (rk) storedByRepKey.set(rk, ev);
    if (PARTICIPANT_KINDS.has(ev.kind)) {
      knownParticipantPubkeys.add(ev.pubkey.toLowerCase());
    }
    recordDeletionTombstones(ev);
    groupCounts[retentionGroup(ev.kind)] += 1;
  };
  const rebuildIndexes = (events: Event[]): void => {
    storedById.clear();
    eventBytesById.clear();
    totalStoredBytes = 0;
    storedByRepKey.clear();
    knownParticipantPubkeys.clear();
    deletedByAuthor.clear();
    for (const k of Object.keys(groupCounts) as (keyof typeof retentionLimits)[]) {
      groupCounts[k] = 0;
    }
    for (const ev of events) {
      addStoredEvent(ev);
    }
  };
  let loadedCompacted = false;
  // load persisted events at startup (base snapshot JSON + optional append-only .wal NDJSON;
  // deduplicate by id, replay NIP-09 deletions, and compact tracker-scrape history)
  const walPath = options.dataPath ? `${options.dataPath}.wal` : undefined;
  let loadedFromWal = false;
  if (options.dataPath && (existsSync(options.dataPath) || (walPath && existsSync(walPath)))) {
    try {
      const raw: unknown[] = [];
      if (existsSync(options.dataPath)) {
        const parsedBase = JSON.parse(readFileSync(options.dataPath, "utf8"));
        if (Array.isArray(parsedBase)) raw.push(...parsedBase);
      }
      if (walPath && existsSync(walPath)) {
        const walText = readFileSync(walPath, "utf8");
        for (const line of walText.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            raw.push(JSON.parse(trimmed));
            loadedFromWal = true;
          } catch {
            /* ignore partial trailing WAL line from ungraceful crash */
          }
        }
      }
      if (raw.length > 0) {
        const verifyOnLoad = process.env.NF_VERIFY_ON_LOAD === "1";
        const nowSec = Math.floor(Date.now() / 1000);
        const seenIds = new Set<string>();
        const cleaned: Event[] = [];
        const deletions: Event[] = [];
        for (const item of raw) {
          const e = item as Event;
          if (
            !e ||
            typeof e.id !== "string" ||
            typeof e.pubkey !== "string" ||
            typeof e.sig !== "string" ||
            typeof e.kind !== "number" ||
            typeof e.created_at !== "number" ||
            !Array.isArray(e.tags)
          ) {
            continue;
          }
          if (seenIds.has(e.id)) continue;
          if (!ALLOWED_STORED_KINDS.has(e.kind)) continue;
          if (!Number.isFinite(e.created_at) || e.created_at > nowSec + MAX_FUTURE_SKEW_SEC) {
            continue;
          }
          if (
            e.kind === 2003 &&
            !parseModelEvent(e, { skipSignatureVerification: !verifyOnLoad })
          ) {
            continue;
          }
          if (
            (e.kind === OAP_MANIFEST_EVENT_KIND ||
              e.kind === OAP_LEGACY_MANIFEST_EVENT_KIND ||
              e.kind === OAP_LOCATION_EVENT_KIND) &&
            !isValidOapRelayEvent(e)
          ) {
            continue;
          }
          if (
            e.kind === WEIGHT_PATCH_EVENT_KIND &&
            !parseWeightPatchEvent(e, { skipSignatureVerification: !verifyOnLoad })
          ) {
            continue;
          }
          if ((e.kind === 40 || e.kind === 41 || e.kind === 42) && !isValidNip28ChatEvent(e)) {
            continue;
          }
          if (e.kind === REACTION_EVENT_KIND && !isValidReactionEvent(e)) {
            continue;
          }
          if (e.kind === 1059 && !isValidNip59GiftWrap(e)) {
            continue;
          }
          if (verifyOnLoad && !verifyEvent(e)) continue;
          seenIds.add(e.id);
          cleaned.push(e);
          if (e.kind === DELETION_KIND) deletions.push(e);
        }
        const bootParticipants = new Set<string>();
        for (const e of cleaned) {
          if (PARTICIPANT_KINDS.has(e.kind)) {
            bootParticipants.add(e.pubkey.toLowerCase());
          }
        }
        let reconciled = cleaned.filter(
          (e) => e.kind !== 1059 || isValidNip59GiftWrap(e, bootParticipants),
        );
        for (const del of deletions) {
          reconciled = applyDeletion(reconciled, del);
        }
        const loaded = trimHistory(compactStoredEvents(reconciled), limits);
        rebuildIndexes(loaded);
        if (storedById.size < raw.length || loadedFromWal) loadedCompacted = true;
      }
    } catch {
      // corrupt file: start empty rather than crash
      rebuildIndexes([]);
    }
  }

  let persistTimer: NodeJS.Timeout | null = null;
  let persistDirty = false;
  let persistInFlight = false;
  let walFlushTimer: NodeJS.Timeout | null = null;
  let walFlushInFlight = false;
  let walPendingLines: string[] = [];
  let walAppendedEvents = 0;
  let walAppendedBytes = 0;
  const WAL_COMPACT_EVENTS = 5_000;
  const WAL_COMPACT_BYTES = 16 * 1024 * 1024;

  const flushWalSync = (): void => {
    if (walFlushTimer) {
      clearTimeout(walFlushTimer);
      walFlushTimer = null;
    }
    if (!walPath || walPendingLines.length === 0) return;
    const chunk = walPendingLines.join("");
    walPendingLines = [];
    try {
      mkdirSync(path.dirname(walPath), { recursive: true });
      appendFileSync(walPath, chunk, "utf8");
    } catch {
      /* best-effort durability */
    }
  };

  const flushWalAsync = async (): Promise<void> => {
    if (!walPath || walFlushInFlight || walPendingLines.length === 0) return;
    walFlushInFlight = true;
    try {
      const batch = walPendingLines.join("");
      walPendingLines = [];
      mkdirSync(path.dirname(walPath), { recursive: true });
      await appendFileAsync(walPath, batch, "utf8");
      walAppendedBytes += Buffer.byteLength(batch, "utf8");
    } catch {
      /* best-effort durability */
    } finally {
      walFlushInFlight = false;
      if (walPendingLines.length > 0) scheduleWalFlush();
      else if (walAppendedEvents >= WAL_COMPACT_EVENTS || walAppendedBytes >= WAL_COMPACT_BYTES) {
        scheduleCompaction();
      }
    }
  };

  const scheduleWalFlush = (): void => {
    if (!walPath || walFlushTimer || walFlushInFlight) return;
    walFlushTimer = setTimeout(() => {
      walFlushTimer = null;
      void flushWalAsync();
    }, 100);
    walFlushTimer.unref();
  };

  const persistNowSync = (): void => {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (walFlushTimer) {
      clearTimeout(walFlushTimer);
      walFlushTimer = null;
    }
    if (!options.dataPath) return;
    persistDirty = false;
    walPendingLines = [];
    walAppendedEvents = 0;
    walAppendedBytes = 0;
    try {
      mkdirSync(path.dirname(options.dataPath), { recursive: true });
      const tmp = options.dataPath + ".tmp";
      const fd = openSync(tmp, "w");
      try {
        writeSync(fd, "[");
        let first = true;
        for (const ev of storedById.values()) {
          writeSync(fd, (first ? "" : ",") + JSON.stringify(ev));
          first = false;
        }
        writeSync(fd, "]");
      } finally {
        closeSync(fd);
      }
      renameSyncWithWin32Retry(tmp, options.dataPath); // atomic replace
      if (walPath && existsSync(walPath)) {
        try {
          unlinkSync(walPath);
        } catch {
          /* ignore */
        }
      }
    } catch {
      // persistence is best-effort; never kill the relay on IO errors
    }
  };
  /** Stream-serialize stored events in 64-event chunks with setImmediate yields so
   * low-RAM / 1-vCPU relays never allocate a monolithic JSON string or stall WS/HTTP. */
  const persistAsync = async (): Promise<void> => {
    if (!options.dataPath || persistInFlight) return;
    persistInFlight = true;
    try {
      if (persistDirty) {
        persistDirty = false;
        const snapshot = Array.from(storedById.values());
        const walBeforeCompact = walAppendedEvents;
        const dataPath = options.dataPath;
        mkdirSync(path.dirname(dataPath), { recursive: true });
        const tmp = dataPath + ".tmp";
        await new Promise<void>((resolve, reject) => {
          const ws = createWriteStream(tmp, { encoding: "utf8" });
          ws.on("error", reject);
          ws.on("finish", () => resolve());
          let i = 0;
          const CHUNK = 64;
          const writeNext = () => {
            if (i === 0) ws.write("[");
            while (i < snapshot.length) {
              const end = Math.min(i + CHUNK, snapshot.length);
              let part = "";
              for (let j = i; j < end; j++) {
                part += (j === 0 ? "" : ",") + JSON.stringify(snapshot[j]);
              }
              i = end;
              const ok = ws.write(part);
              if (i < snapshot.length) {
                if (!ok) {
                  ws.once("drain", writeNext);
                  return;
                }
                setImmediate(writeNext);
                return;
              }
            }
            ws.end("]");
          };
          writeNext();
        });
        await renameAsyncWithWin32Retry(tmp, dataPath);
        // Only clear WAL if no newer events arrived during snapshot compaction
        if (walPath && walAppendedEvents === walBeforeCompact && walPendingLines.length === 0) {
          walAppendedEvents = 0;
          walAppendedBytes = 0;
          try {
            await unlinkAsync(walPath);
          } catch {
            /* ignore missing wal */
          }
        } else {
          persistDirty = true;
        }
      }
    } catch {
      // persistence is best-effort; never kill the relay on IO errors
    } finally {
      persistInFlight = false;
      if (persistDirty && (walAppendedEvents >= WAL_COMPACT_EVENTS || walAppendedBytes >= WAL_COMPACT_BYTES)) {
        scheduleCompaction();
      }
    }
  };
  const scheduleCompaction = (): void => {
    if (!options.dataPath) return;
    persistDirty = true;
    if (persistTimer || persistInFlight) return;
    const delayMs = storedById.size > 500 ? 15_000 : 500;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      if (persistDirty) void persistAsync();
    }, delayMs);
    persistTimer.unref();
  };
  const recordEventDurably = (ev: Event): void => {
    if (!options.dataPath) return;
    persistDirty = true;
    if (walPath) {
      walPendingLines.push(JSON.stringify(ev) + "\n");
      walAppendedEvents += 1;
      scheduleWalFlush();
      if (walAppendedEvents >= WAL_COMPACT_EVENTS || walAppendedBytes >= WAL_COMPACT_BYTES) {
        scheduleCompaction();
      }
    } else {
      scheduleCompaction();
    }
  };
  if (loadedCompacted || (options.dataPath && !existsSync(options.dataPath))) {
    persistNowSync(); // compact persisted file on startup only when changed
  }

  const trustedHealthPubkeys = new Set<string>();
  if (options.scrape?.secretKey) {
    trustedHealthPubkeys.add(getPublicKey(options.scrape.secretKey));
  }
  for (const rawPk of (process.env.NF_TRUSTED_SCRAPERS || "").split(",")) {
    const pk = rawPk.trim().toLowerCase();
    if (/^[0-9a-f]{64}$/.test(pk)) trustedHealthPubkeys.add(pk);
  }

  const resolvedHfMetricsPath =
    options.hfMetricsPath ??
    process.env.NF_HF_METRICS_PATH ??
    (options.dataPath
      ? path.join(path.dirname(options.dataPath), "hf-metrics.json")
      : undefined);
  const getHfMetrics = createHfMetricsReader(resolvedHfMetricsPath);

  let cachedViews: ReturnType<typeof buildHttpViews> | null = null;
  let cachedViewsHfMtime = -1;
  let cachedViewsBuiltAt = 0;
  let viewsDirty = false;
  let viewsRebuildTimer: NodeJS.Timeout | null = null;
  let cachedOrdered: Event[] | null = null;
  const getOrdered = (): Event[] => {
    if (!cachedOrdered) {
      cachedOrdered = Array.from(storedById.values()).sort((a, b) => {
        if (trustedHealthPubkeys.size > 0) {
          const aTrusted = a.kind === 2005 && trustedHealthPubkeys.has(a.pubkey) ? 1 : 0;
          const bTrusted = b.kind === 2005 && trustedHealthPubkeys.has(b.pubkey) ? 1 : 0;
          if (aTrusted !== bTrusted) return bTrusted - aTrusted;
        }
        return b.created_at - a.created_at;
      });
    }
    return cachedOrdered;
  };
  const rebuildViewsNow = () => {
    const hf = getHfMetrics();
    cachedViews = buildHttpViews(
      Array.from(storedById.values()),
      trustedHealthPubkeys.size > 0 ? trustedHealthPubkeys : undefined,
      hf.byModelId,
    );
    cachedViewsHfMtime = hf.mtimeMs;
    cachedViewsBuiltAt = Date.now();
    viewsDirty = false;
    return cachedViews;
  };
  const markViewsDirty = () => {
    viewsDirty = true;
    // Small stores (e.g. unit tests) stay synchronously fresh; large catalogs coalesce
    // rebuilds to at most once per VIEW_REBUILD_COALESCE_MS so burst EVENT ingest cannot
    // pin the Node event loop with back-to-back 1 MB JSON + gzipSync passes.
    if (storedById.size < 200) {
      cachedViews = null;
      return;
    }
    if (!viewsRebuildTimer) {
      const elapsed = Date.now() - cachedViewsBuiltAt;
      const delay = Math.max(50, VIEW_REBUILD_COALESCE_MS - elapsed);
      viewsRebuildTimer = setTimeout(() => {
        viewsRebuildTimer = null;
        if (viewsDirty) rebuildViewsNow();
      }, delay);
      viewsRebuildTimer.unref();
    }
  };
  const getViews = () => {
    const hf = getHfMetrics();
    if (!cachedViews || cachedViewsHfMtime !== hf.mtimeMs) {
      return rebuildViewsNow();
    }
    if (viewsDirty && Date.now() - cachedViewsBuiltAt >= VIEW_REBUILD_COALESCE_MS) {
      return rebuildViewsNow();
    }
    return cachedViews;
  };

  const resolvedLineagePath =
    options.lineagePath ??
    process.env.NF_OAP_LINEAGE_PATH ??
    (options.dataPath
      ? path.join(path.dirname(options.dataPath), "oap-bitcoin", "lineage-state.json")
      : undefined);
  const getLineageJson = createLineageReader(resolvedLineagePath);

  const server = http.createServer((req, res) => {
    const pathname = (req.url ?? "/").split("?")[0];
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Accept, Content-Type");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const sendJsonView = (
      getPlain: () => string,
      getGzip: () => Buffer,
      cacheControl = "public, max-age=120",
    ) => {
      const acceptEnc = String(req.headers["accept-encoding"] ?? "");
      if (/\bgzip\b/i.test(acceptEnc)) {
        const gz = getGzip();
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Encoding": "gzip",
          Vary: "Accept-Encoding",
          "Cache-Control": cacheControl,
        });
        res.end(gz);
        return;
      }
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        Vary: "Accept-Encoding",
        "Cache-Control": cacheControl,
      });
      res.end(getPlain());
    };

    if (req.method === "GET" && pathname === "/snapshot.json") {
      const views = getViews();
      sendJsonView(views.getSnapshotJson, views.getSnapshotGzip);
      return;
    }

    if (req.method === "GET" && pathname === "/stats.json") {
      const views = getViews();
      sendJsonView(views.getStatsJson, views.getStatsGzip);
      return;
    }

    if (req.method === "GET" && pathname === "/catalog-index.json") {
      const views = getViews();
      sendJsonView(views.getCatalogIndexJson, views.getCatalogIndexGzip);
      return;
    }

    if (req.method === "GET" && pathname === "/patches.json") {
      const views = getViews();
      sendJsonView(views.getPatchesJson, views.getPatchesGzip);
      return;
    }

    if (req.method === "GET" && pathname === "/oap-lineage.json") {
      const body = getLineageJson();
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=60",
      });
      res.end(body);
      return;
    }

    if (req.method === "GET" && pathname === "/hf-metrics.json") {
      const snap = getHfMetrics();
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=300",
      });
      res.end(snap.rawJson);
      return;
    }

    const modelRawMatch =
      req.method === "GET" && pathname.startsWith("/model/") && pathname.endsWith(".json")
        ? (() => {
            try {
              return decodeURIComponent(pathname.slice("/model/".length, -".json".length)).toLowerCase();
            } catch {
              return null;
            }
          })()
        : null;
    if (
      modelRawMatch &&
      (/^[0-9a-f]{40,64}$/.test(modelRawMatch) || isValidOapContentId(modelRawMatch))
    ) {
      const views = getViews();
      const hash = modelRawMatch;
      const modelEv = views.modelEventByHash.get(hash);
      if (!modelEv) {
        res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "not_found" }));
        return;
      }
      const xTag = modelEv.tags.find((t) => t[0] === "x")?.[1]?.toLowerCase() ?? hash;
      const dTag = modelEv.tags.find((t) => t[0] === "d")?.[1]?.toLowerCase() ?? "";
      const healthEv = views.healthEventByHash.get(xTag) ?? null;
      const likes = views.likesByHash.get(xTag) ?? 0;
      const hfLikes = views.hfLikesByHash.get(xTag) ?? 0;
      const trendingScore = views.trendingByHash.get(xTag) ?? 0;
      const seenPatchIds = new Set<string>();
      const patches: Event[] = [];
      for (const ev of [
        ...(views.patchesByHash.get(xTag) ?? []),
        ...(dTag ? views.patchesByBase.get(dTag) ?? [] : []),
      ]) {
        if (!seenPatchIds.has(ev.id)) {
          seenPatchIds.add(ev.id);
          patches.push(ev);
        }
      }
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=120",
      });
      res.end(JSON.stringify({ model: modelEv, health: healthEv, likes, hfLikes, trendingScore, patches }));
      return;
    }

    if (
      req.method === "GET" &&
      (req.headers.accept ?? "").includes("application/nostr+json")
    ) {
      res.writeHead(200, { "Content-Type": "application/nostr+json; charset=utf-8" });
      res.end(
        JSON.stringify({
          name: "NostrFace Relay",
          description:
            "Uncensorable open-weight AI model & dataset relay (NIP-35 kind 2003 + swarm telemetry)",
          supported_nips: [1, 9, 11, 25, 28, 35, 56],
          software: "https://github.com/nostrface/nostrface",
          version: "0.7.3",
        }),
      );
      return;
    }

    res.writeHead(426, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Upgrade Required");
  });

  const wss = new WebSocketServer({ server, maxPayload: MAX_PAYLOAD_BYTES });
  wss.on("error", () => {
    /* keep relay alive on transport-level socket errors */
  });
  // connection -> subId -> filters
  const subs = new Map<WebSocket, Map<string, Record<string, any>[]>>();
  // connection -> subId -> generation counter (cancels superseded/closed REQ streams)
  let streamGeneration = 0;
  const subGen = new Map<WebSocket, Map<string, number>>();
  const REQ_HIGH_WATER_BYTES = 1024 * 1024;

  const safeSend = (ws: WebSocket, payload: string): void => {
    if (ws.readyState !== 1) return;
    if (ws.bufferedAmount > MAX_WS_BUFFERED_BYTES) return;
    try {
      ws.send(payload);
    } catch {
      subs.delete(ws);
      subGen.delete(ws);
    }
  };

  const waitForSocketDrain = (
    ws: WebSocket,
    lowWaterBytes: number,
    timeoutMs = 15_000,
  ): Promise<boolean> =>
    new Promise((resolve) => {
      if (ws.readyState !== 1) return resolve(false);
      if (ws.bufferedAmount <= lowWaterBytes) return resolve(true);
      let settled = false;
      const rawSock = (ws as unknown as { _socket?: { once?: (ev: string, fn: () => void) => void; off?: (ev: string, fn: () => void) => void } })._socket;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearInterval(poll);
        clearTimeout(deadline);
        rawSock?.off?.("drain", check);
        ws.off("close", onClose);
        resolve(ok);
      };
      const check = () => {
        if (ws.readyState !== 1) finish(false);
        else if (ws.bufferedAmount <= lowWaterBytes) finish(true);
      };
      const onClose = () => finish(false);
      const poll = setInterval(check, 25);
      const deadline = setTimeout(() => finish(ws.readyState === 1 && ws.bufferedAmount < MAX_WS_BUFFERED_BYTES), timeoutMs);
      poll.unref?.();
      deadline.unref?.();
      rawSock?.once?.("drain", check);
      ws.once("close", onClose);
    });

  /**
   * Stream historical `REQ` matches + trailing `EOSE` with socket backpressure.
   * Small responses (<= 32 events with < 1 MiB buffered) flush synchronously in the
   * current tick; multi-megabyte catalog responses pause at 1 MiB high-water marks
   * instead of hitting `MAX_WS_BUFFERED_BYTES` and dropping `EVENT`s / `EOSE`.
   */
  const streamReqResults = async (
    ws: WebSocket,
    subId: string,
    gen: number,
    matched: Event[],
  ): Promise<void> => {
    const isActive = () => ws.readyState === 1 && subGen.get(ws)?.get(subId) === gen;
    const rawSend = (payload: string): boolean => {
      if (!isActive()) return false;
      try {
        ws.send(payload);
        return true;
      } catch {
        subs.delete(ws);
        subGen.delete(ws);
        return false;
      }
    };

    if (matched.length <= 32 && ws.bufferedAmount < REQ_HIGH_WATER_BYTES) {
      for (const ev of matched) {
        if (!rawSend(JSON.stringify(["EVENT", subId, ev]))) return;
      }
      rawSend(JSON.stringify(["EOSE", subId]));
      return;
    }

    for (let i = 0; i < matched.length; i++) {
      if (!isActive()) return;
      if (ws.bufferedAmount >= REQ_HIGH_WATER_BYTES) {
        const ok = await waitForSocketDrain(ws, REQ_HIGH_WATER_BYTES >> 1);
        if (!ok || !isActive()) return;
      }
      if (!rawSend(JSON.stringify(["EVENT", subId, matched[i]]))) return;
      if ((i + 1) % 64 === 0 && i + 1 < matched.length) {
        await new Promise<void>((r) => setImmediate(r));
      }
    }

    if (!isActive()) return;
    if (ws.bufferedAmount >= MAX_WS_BUFFERED_BYTES) {
      const ok = await waitForSocketDrain(ws, REQ_HIGH_WATER_BYTES);
      if (!ok || !isActive()) return;
    }
    rawSend(JSON.stringify(["EOSE", subId]));
  };

  const sendToSubscribers = (event: Event): void => {
    for (const [ws, connSubs] of subs) {
      for (const [subId, filters] of connSubs.entries()) {
        if (filters.some((f) => matchesFilter(event, f))) {
          safeSend(ws, JSON.stringify(["EVENT", subId, event]));
        }
      }
    }
  };

  /** Verify, store, persist and fan out one event. Returns `{ ok, reason }`. */
  const ingest = (event: Event): { ok: boolean; reason: string } => {
    if (!isPlainObject(event) || typeof event.id !== "string" || typeof event.created_at !== "number") {
      return { ok: false, reason: "invalid: malformed event" };
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(event.created_at) || event.created_at > nowSec + MAX_FUTURE_SKEW_SEC) {
      return { ok: false, reason: "invalid: created_at too far in the future" };
    }
    const eventBytes = Buffer.byteLength(JSON.stringify(event), "utf8");
    if (eventBytes > maxEventBytesForKind(event.kind)) {
      return { ok: false, reason: "invalid: event too large" };
    }
    if (!verifyEvent(event)) {
      return { ok: false, reason: "invalid: bad signature" };
    }
    // NIP-01 ephemeral events (20000-29999): fan out to live subscribers, never persist.
    if (isEphemeralKind(event.kind)) {
      sendToSubscribers(event);
      return { ok: true, reason: "" };
    }
    if (!ALLOWED_STORED_KINDS.has(event.kind)) {
      return { ok: false, reason: "restricted: kind not accepted by this relay" };
    }
    // Reject malformed kind-2003 model events (e.g. non-hex infohash traversal) at ingest.
    if (event.kind === 2003 && !parseModelEvent(event)) {
      return { ok: false, reason: "invalid: malformed kind-2003 model event" };
    }
    if (
      (event.kind === OAP_MANIFEST_EVENT_KIND ||
        event.kind === OAP_LEGACY_MANIFEST_EVENT_KIND ||
        event.kind === OAP_LOCATION_EVENT_KIND) &&
      !isValidOapRelayEvent(event)
    ) {
      return { ok: false, reason: "invalid: malformed OAP event" };
    }
    if (
      (event.kind === 40 || event.kind === 41 || event.kind === 42) &&
      !isValidNip28ChatEvent(event)
    ) {
      return { ok: false, reason: "invalid: malformed NIP-28 chat event" };
    }
    if (event.kind === REACTION_EVENT_KIND && !isValidReactionEvent(event)) {
      return { ok: false, reason: "invalid: malformed NIP-25 reaction event" };
    }
    if (event.kind === WEIGHT_PATCH_EVENT_KIND && !parseWeightPatchEvent(event)) {
      return { ok: false, reason: "invalid: malformed kind-2006 weight patch event" };
    }
    if (event.kind === 1059 && !isValidNip59GiftWrap(event, knownParticipantPubkeys)) {
      return {
        ok: false,
        reason: "restricted: kind-1059 gift-wrap must be <=8KB NIP-59 addressed to a NostrFace participant",
      };
    }
    // O(1) duplicate check so replaying the same event cannot evict stored models.
    if (storedById.has(event.id)) {
      return { ok: true, reason: "duplicate: already stored" };
    }
    // NIP-09 tombstone guard: never resurrect an event already deleted by its author
    // (e.g. during out-of-order newest-first relay synchronization).
    if (event.kind !== DELETION_KIND && deletedByAuthor.has(tombstoneKey(event.pubkey, event.id))) {
      return { ok: false, reason: "deleted: event was deleted by author (NIP-09)" };
    }
    if (event.kind === DELETION_KIND) {
      // In-place NIP-09 deletion: removes only the author's addressed events in O(addressed)
      // without rebuilding all indexes or wiping knownParticipantPubkeys.
      const eIds = event.tags
        .filter((t) => t[0] === "e" && typeof t[1] === "string")
        .map((t) => t[1]);
      for (const targetId of eIds) {
        const target = storedById.get(targetId);
        if (target && target.pubkey === event.pubkey) {
          removeStoredEvent(targetId);
        }
      }
      const dTags = new Set(
        event.tags
          .filter((t) => t[0] === "d" && typeof t[1] === "string")
          .map((t) => t[1]),
      );
      const aTags = event.tags
        .filter((t) => t[0] === "a" && typeof t[1] === "string")
        .map((t) => t[1]);
      if (dTags.size > 0 || aTags.length > 0) {
        for (const [id, ev] of storedById) {
          if (ev.pubkey !== event.pubkey) continue;
          if (dTags.size > 0 && ev.kind >= 30000 && ev.kind < 40000) {
            const d = ev.tags.find((t) => t[0] === "d")?.[1];
            if (d && dTags.has(d)) {
              removeStoredEvent(id);
              continue;
            }
          }
          for (const a of aTags) {
            const parts = a.split(":");
            if (parts.length === 3 && ev.kind === Number(parts[0]) && parts[1] === event.pubkey) {
              const d = ev.tags.find((t) => t[0] === "d")?.[1];
              if (d === parts[2]) {
                removeStoredEvent(id);
                break;
              }
            }
          }
        }
      }
    }
    // O(1) replacement for events sharing the same replacementKey (kind:2003 per pubkey+x,
    // tracker-scrape kind:2005 per pubkey+x, NIP-01 replaceable & addressable kinds).
    const repKey = replacementKey(event);
    if (repKey) {
      const prev = storedByRepKey.get(repKey);
      if (prev) {
        if (prev.created_at > event.created_at) return { ok: true, reason: "" };
        removeStoredEvent(prev.id);
      }
    }
    // deletion events are kept too so other relays can learn about them
    // (NIP-09), bounded like everything else
    addStoredEvent(event, eventBytes);
    const group = retentionGroup(event.kind);
    if (groupCounts[group] > limits[group]) {
      for (const [oldId, oldEv] of storedById) {
        if (retentionGroup(oldEv.kind) === group) {
          removeStoredEvent(oldId);
          break;
        }
      }
    }
    // Enforce total in-memory byte ceiling so large (~2 MiB) manifests cannot OOM small VPS heaps.
    while (totalStoredBytes > maxStoreBytes && storedById.size > 1) {
      const oldestId = storedById.keys().next().value;
      if (!oldestId || oldestId === event.id) break;
      removeStoredEvent(oldestId);
    }
    markViewsDirty();
    cachedOrdered = null;
    recordEventDurably(event);
    sendToSubscribers(event);
    return { ok: true, reason: "" };
  };

  // ---- in-process tracker scraper (--scrape-interval) ----
  let scrapeRunning: Promise<ScrapeCycleResult> | null = null;
  const runScrape = async (): Promise<ScrapeCycleResult> => {
    const sc = options.scrape;
    if (!sc) throw new Error("relay: scraping not configured");
    const models = latestPerModel(
      Array.from(storedById.values())
        .filter((e) => e.kind === 2003)
        .map((e) => parseModelEvent(e, { skipSignatureVerification: true }))
        .filter((p): p is ParsedModelEvent => p !== null),
    );
    try {
      const reports = await scrapeModels(models, {
        extraTrackers: sc.trackers,
        fallbackTrackers: sc.fallbackTrackers ?? DEFAULT_TRACKERS,
        timeoutMs: sc.timeoutMs,
        allowlistOnly: sc.allowlistOnly,
        allowLoopback: sc.allowLoopback ?? (host === "127.0.0.1" && port === 0),
      });
      let published = 0;
      for (const ev of healthEventsFromReports(reports, sc.secretKey)) {
        if (ingest(ev).ok) published++;
      }
      return { models: models.length, published, reports };
    } catch (err) {
      return {
        models: models.length,
        published: 0,
        reports: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  };
  const scrapeNow = (): Promise<ScrapeCycleResult> => {
    // never overlap cycles: callers share the in-flight one
    if (!scrapeRunning) {
      scrapeRunning = runScrape().finally(() => {
        scrapeRunning = null;
      });
    }
    return scrapeRunning;
  };
  const scrapeTimers: NodeJS.Timeout[] = [];
  if (options.scrape?.intervalMs && options.scrape.intervalMs > 0) {
    const sc = options.scrape;
    const cycle = (): void => {
      void scrapeNow().then((r) => sc.onCycle?.(r));
    };
    const first = setTimeout(cycle, sc.initialDelayMs ?? 5000);
    const every = setInterval(cycle, sc.intervalMs);
    first.unref();
    every.unref();
    scrapeTimers.push(first, every);
  }

  const connsByIp = new Map<string, number>();
  const MAX_CONNS_PER_REMOTE_IP = 64;
  const MAX_MSGS_PER_10S_WINDOW = 300;
  const isLoopbackPeer = (ip: string): boolean =>
    !ip || ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
  const resolveClientIp = (
    rawPeerIp: string,
    headers: Record<string, string | string[] | undefined> | undefined,
  ): { ip: string; enforce: boolean } => {
    if (!isLoopbackPeer(rawPeerIp)) {
      return { ip: rawPeerIp, enforce: true };
    }
    // Behind nginx/Cloudflare on 127.0.0.1, honor trusted loopback reverse-proxy headers
    // so per-IP connection caps and message rate limits remain active in production while
    // direct local test clients (no proxy headers) stay uncapped.
    const hdr = (name: string): string => {
      const v = headers?.[name];
      return (Array.isArray(v) ? v[0] : v ?? "").trim();
    };
    const cfIp = hdr("cf-connecting-ip");
    if (cfIp) return { ip: cfIp, enforce: true };
    const realIp = hdr("x-real-ip");
    if (realIp) return { ip: realIp, enforce: true };
    const xff = hdr("x-forwarded-for");
    if (xff) {
      const first = xff.split(",")[0]?.trim();
      if (first) return { ip: first, enforce: true };
    }
    return { ip: rawPeerIp, enforce: false };
  };

  wss.on("connection", (ws, req) => {
    const rawPeerIp = String(req?.socket?.remoteAddress || "").trim();
    const { ip: peerIp, enforce: enforceIpCap } = resolveClientIp(rawPeerIp, req?.headers);
    if (enforceIpCap) {
      const activeForIp = connsByIp.get(peerIp) ?? 0;
      if (activeForIp >= MAX_CONNS_PER_REMOTE_IP) {
        try {
          ws.close(1008, "rate-limited: too many concurrent connections");
        } catch {
          /* ignore */
        }
        return;
      }
      connsByIp.set(peerIp, activeForIp + 1);
    }
    let msgWindowStart = Date.now();
    let msgWindowCount = 0;
    let releasedIpSlot = false;
    const releaseIpSlot = () => {
      if (releasedIpSlot || !enforceIpCap) return;
      releasedIpSlot = true;
      const prev = connsByIp.get(peerIp) ?? 1;
      if (prev <= 1) connsByIp.delete(peerIp);
      else connsByIp.set(peerIp, prev - 1);
    };

    subs.set(ws, new Map());
    subGen.set(ws, new Map());
    ws.on("error", () => {
      // Never let a single bad/oversized client frame crash the relay process
      subs.delete(ws);
      subGen.delete(ws);
      releaseIpSlot();
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
    });
    ws.on("message", (data) => {
      if (enforceIpCap) {
        const now = Date.now();
        if (now - msgWindowStart >= 10_000) {
          msgWindowStart = now;
          msgWindowCount = 0;
        }
        msgWindowCount += 1;
        if (msgWindowCount > MAX_MSGS_PER_10S_WINDOW) {
          safeSend(ws, JSON.stringify(["NOTICE", "rate-limited: too many messages"]));
          return;
        }
      }
      try {
        let msg: unknown;
        try {
          msg = JSON.parse(data.toString());
        } catch {
          return;
        }
        if (!Array.isArray(msg)) return;
        const [type, ...rest] = msg as [string, ...unknown[]];

        if (type === "EVENT" && isPlainObject(rest[0])) {
          const event = rest[0] as Event;
          const res = ingest(event);
          safeSend(ws, JSON.stringify(["OK", typeof event.id === "string" ? event.id : "", res.ok, res.reason]));
        } else if (type === "REQ" && typeof rest[0] === "string" && rest[0].length <= 128 && rest.length >= 2) {
          const subId = rest[0];
          const rawFilters = rest.slice(1, 1 + MAX_FILTERS_PER_REQ);
          if (rawFilters.some((f) => !isPlainObject(f) || !isSafeFilter(f))) {
            safeSend(ws, JSON.stringify(["CLOSED", subId, "invalid: malformed or oversized filter"]));
            return;
          }
          const validFilters = rawFilters as Record<string, any>[];
          if (validFilters.length === 0) {
            safeSend(ws, JSON.stringify(["CLOSED", subId, "invalid: malformed filter"]));
            return;
          }
          const connSubs = subs.get(ws);
          if (connSubs) {
            if (!connSubs.has(subId) && connSubs.size >= MAX_SUBS_PER_CONN) {
              safeSend(ws, JSON.stringify(["CLOSED", subId, "error: too many subscriptions"]));
              return;
            }
            connSubs.set(subId, validFilters);
          }
          const genMap = subGen.get(ws);
          const nextGen = ++streamGeneration;
          genMap?.set(subId, nextGen);
          const ordered = getOrdered();
          const sentIds = new Set<string>();
          const matched: Event[] = [];
          for (const filter of validFilters) {
            const compiled = compileFilter(filter);
            const rawLimit = typeof filter.limit === "number" && filter.limit > 0 ? Math.floor(filter.limit) : MAX_REQ_LIMIT;
            const limit = Math.min(rawLimit, MAX_REQ_LIMIT);
            let sent = 0;
            for (const event of ordered) {
              if (sent >= limit) break;
              if (sentIds.has(event.id)) continue;
              if (matchesCompiledFilter(event, compiled)) {
                sentIds.add(event.id);
                matched.push(event);
                sent++;
              }
            }
          }
          void streamReqResults(ws, subId, nextGen, matched);
        } else if (type === "CLOSE" && typeof rest[0] === "string") {
          subs.get(ws)?.delete(rest[0]);
          subGen.get(ws)?.delete(rest[0]);
        }
      } catch {
        // Never allow any malformed client message to crash the relay process
      }
    });
    ws.on("close", () => {
      subs.delete(ws);
      subGen.delete(ws);
      releaseIpSlot();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
    server.listen(port, host);
  });

  const actualPort = (server.address() as any).port as number;
  return {
    port: actualPort,
    url: `ws://${host}:${actualPort}`,
    eventCount: () => storedById.size,
    scrapeNow,
    close: () =>
      new Promise<void>((resolve) => {
        for (const t of scrapeTimers) clearTimeout(t);
        if (viewsRebuildTimer) {
          clearTimeout(viewsRebuildTimer);
          viewsRebuildTimer = null;
        }
        if (persistDirty || walPendingLines.length > 0) {
          flushWalSync();
          persistNowSync();
        } else if (persistTimer) {
          clearTimeout(persistTimer);
          persistTimer = null;
        }
        for (const ws of subs.keys()) {
          try {
            ws.close();
          } catch {
            /* ignore */
          }
        }
        wss.close(() => {
          server.close(() => resolve());
        });
      }),
  };
}

const USAGE = [
  "NostrFace relay — minimal self-hostable Nostr relay (NIP-01 + NIP-09 deletion)",
  "",
  "usage: nf-relay [--port=N] [--host=ADDR] [--data=EVENTS.json]",
  "                [--scrape-interval=15m --scrape-nsec=nsec1... [--scrape-tracker=URL]...]",
  "",
  "  --port=N         TCP port to listen on (default 7284)",
  "  --host=ADDR       bind address (default 0.0.0.0)",
  "  --data=EVENTS.json  persist all accepted event kinds to this JSON file;",
  "                    the file is loaded at startup and rewritten atomically",
  "                    after each accepted event (survives restarts)",
  "  --lineage=FILE.json serve OAP Bitcoin lineage metadata at GET /oap-lineage.json",
  "                    (default: <dirname(--data)>/oap-bitcoin/lineage-state.json or NF_OAP_LINEAGE_PATH)",
  "  --scrape-interval=D  scrape the trackers of every stored kind-2003 model",
  "                    (newest per id) every D (e.g. 15m, 1h) and publish signed",
  "                    kind-2005 tracker-scrape health events to this relay",
  "  --scrape-nsec=KEY  signing key for health events (or NF_SCRAPE_NSEC env)",
  "  --scrape-tracker=URL  extra tracker scraped for every model (repeatable)",
  "  --scrape-timeout=D  per-tracker timeout (default 8s)",
  "",
  "Strict signature verification: events with invalid signatures are",
  "rejected with OK false. Filters support ids/kinds/#e/#x/#d/#p/author/",
  "since/until/limit with multiple filters per REQ.",
  "",
  "Self-hosting: run it next to any Node 20+ host, point ow/web at",
  "ws://your-host:PORT, and keep the --data file for durability.",
].join("\n");

// bin entrypoint (resolve symlinks & Windows drive-letter casing so direct execution always works)
if (isDirectRunEntrypoint(import.meta.url, process.argv[1])) {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    process.exit(0);
  }
  const get = (name: string): string | undefined => {
    const hit = argv.find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : undefined;
  };
  const getAll = (name: string): string[] =>
    argv.filter((a) => a.startsWith(`--${name}=`)).map((a) => a.slice(name.length + 3));
  const port = Number(get("port") ?? 7284);
  const host = get("host") ?? "0.0.0.0";
  const dataPath = get("data");
  const lineagePath = get("lineage");
  const hfMetricsPath = get("hf-metrics");
  let scrape: RelayScrapeOptions | undefined;
  try {
    const interval = get("scrape-interval");
    if (interval) {
      const intervalMs = parseDuration(interval);
      if (intervalMs < 60_000) throw new Error("--scrape-interval must be >= 1m (be polite to trackers)");
      const nsec = get("scrape-nsec") ?? process.env.NF_SCRAPE_NSEC ?? process.env.OW_SCRAPE_NSEC;
      if (!nsec) throw new Error("--scrape-interval requires --scrape-nsec=nsec1... or NF_SCRAPE_NSEC");
      const timeout = get("scrape-timeout");
      scrape = {
        intervalMs,
        secretKey: decodeKey(nsec),
        trackers: getAll("scrape-tracker"),
        timeoutMs: timeout ? parseDuration(timeout) : undefined,
        allowlistOnly: true,
        allowLoopback: false,
        onCycle: (r) =>
          console.log(
            `nf-relay scrape: ${r.models} models, ${r.published} health events published` +
              (r.error ? ` (error: ${r.error})` : ""),
          ),
      };
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
  startRelay(port, host, { dataPath, lineagePath, hfMetricsPath, scrape }).then((h) => {
    console.log(
      `nf-relay listening on ws://${host}:${h.port}` +
        (dataPath ? ` (persisting to ${dataPath})` : "") +
        (scrape ? ` (scraping every ${get("scrape-interval")})` : ""),
    );
    let shuttingDown = false;
    const shutdown = () => {
      if (shuttingDown) return;
      shuttingDown = true;
      void h.close().finally(() => process.exit(0));
    };
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
  });
}

function decodeKey(s: string): Uint8Array {
  const v = s.trim();
  if (v.startsWith("nsec1")) {
    const d = nip19.decode(v);
    if (d.type !== "nsec") throw new Error("--scrape-nsec: not an nsec");
    return d.data as Uint8Array;
  }
  if (/^[0-9a-f]{64}$/i.test(v)) return Uint8Array.from(Buffer.from(v, "hex"));
  throw new Error("--scrape-nsec: expected nsec1... or 64-hex");
}
