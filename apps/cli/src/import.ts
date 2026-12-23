/**
 * `ow import <openface|pirateface>` — import verified torrent manifests from
 * OpenFace (MIT-licensed bulk JSONL snapshot) and PirateFace (public torrent API)
 * as signed Nostr NIP-35 kind-2003 events.
 *
 * Because BitTorrent swarms are content-addressed by infohash, importing these
 * manifests lets OpenWeights clients join live swarms immediately while keeping
 * OpenWeights' local SHA-256 verification and Web-of-Trust boundaries intact.
 */
import { readFile } from "node:fs/promises";
import { finalizeEvent, getPublicKey } from "nostr-tools";
import {
  RelayPool,
  createModelEvent,
  createSwarmHealthEvent,
  detectFormats,
  isValidIpfsCid,
  parseMagnet,
  parseModelEvent,
  type ModelFile,
  type ModelPublishInput,
  type ModelType,
  type ParsedModelEvent,
} from "@nostrface/core/node";
import { scrapeSwarms } from "@nostrface/relay/scrape";
import { decodeSecretKey } from "./nsec.js";
import { formatParams } from "./hf.js";
import { CLI_USER_AGENT } from "./version.js";

export const OPENFACE_CATALOG_URL = "https://openface.co/api/v1/snapshot/catalog.jsonl";
export const PIRATEFACE_BASE_URL = "https://pirateface.co";
export const SIXTYFIVE29_REGISTRY_BASE =
  "https://raw.githubusercontent.com/6529-Collections/6529-ai/main/pins/registry";
export const IMPORT_TIMEOUT_MS = 20_000;

export type ImportSource = "openface" | "pirateface" | "6529";

export interface ImportedRecord {
  source: ImportSource;
  input: ModelPublishInput;
  /** Upstream-reported seeder/leecher counts (for filtering & optional claimed tags). */
  upstreamSeeders?: number;
  upstreamLeechers?: number;
}

export interface RunImportOptions {
  source: ImportSource;
  /** Explicit repo IDs (used for pirateface, or to filter openface). */
  repos?: string[];
  limit?: number;
  type?: ModelType;
  minSeeders?: number;
  /** Attach upstream seeders/leechers tags to kind-2003 (displayed as "claimed" in web UI). */
  withHealth?: boolean;
  /** Actively scrape trackers and publish signed kind-2005 source=tracker-scrape events. */
  scrape?: boolean;
  scrapeTimeoutMs?: number;
  dryRun?: boolean;
  force?: boolean;
  /** Local JSONL/JSON fixture path (skips network fetch). */
  file?: string;
  /** Override catalog URL (openface) or base URL (pirateface). */
  url?: string;
  relays: string[];
  nsec?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

// ---------------------------------------------------------------------------
// Metadata inference helpers (so imported items populate Search facets cleanly)
// ---------------------------------------------------------------------------

const ARCH_PATTERNS: [RegExp, string][] = [
  [/\bdeepseek/i, "deepseek"],
  [/\bqwen/i, "qwen"],
  [/\bllama/i, "llama"],
  [/\bmistral|mixtral|ministral/i, "mistral"],
  [/\bgemma/i, "gemma"],
  [/\bphi[-_ ]?[1-4]/i, "phi"],
  [/\bflux/i, "flux"],
  [/\bwhisper/i, "whisper"],
  [/\bstarcoder/i, "starcoder"],
  [/\byi[-_ ]/i, "yi"],
  [/\bglm/i, "glm"],
  [/\blfm/i, "lfm"],
];

const QUANT_RE = /\b(Q[2-8]_[0-9A-Z_]+|IQ[1-4]_[A-Z]+|FP16|BF16|FP8|FP4|NVFP4|INT8|INT4|AWQ|GPTQ|EXL2)\b/i;
const PARAMS_RE = /(?:^|[-_/ ])(\d+(?:\.\d+)?[BM])(?:[-_/ ]|$)/i;
const MULTIMODAL_RE = /multimodal|vision|image-to-text|text-to-image|image-generation|audio|video|speech|vlm/i;

function inferArch(repoId: string, tags: string[] = []): string | undefined {
  const hay = `${repoId} ${tags.join(" ")}`;
  for (const [re, name] of ARCH_PATTERNS) {
    if (re.test(hay)) return name;
  }
  return undefined;
}

function inferQuant(repoId: string, fileNames: string[], tags: string[] = []): string | undefined {
  for (const s of [repoId, ...fileNames.slice(0, 8), ...tags]) {
    const m = QUANT_RE.exec(s);
    if (m) return m[1].toUpperCase();
  }
  return undefined;
}

function inferParams(repoId: string, paramCount?: number | null, paramLabel?: string | null): string | undefined {
  if (paramLabel && paramLabel.trim()) return paramLabel.trim().toUpperCase();
  const formatted = formatParams(paramCount);
  if (formatted) return formatted;
  const m = PARAMS_RE.exec(repoId);
  return m ? m[1].toUpperCase() : undefined;
}

function isFlatHfWebSeed(url: string): boolean {
  return /^https?:\/\/huggingface\.co\/.+\/resolve\//i.test(url);
}

function isHex40(s: unknown): s is string {
  return typeof s === "string" && /^[0-9a-f]{40}$/i.test(s);
}

function isHex64(s: unknown): s is string {
  return typeof s === "string" && /^[0-9a-f]{64}$/i.test(s);
}

function titleFromRepoId(repoId: string): string {
  const parts = repoId.split("/");
  return parts.length >= 2 ? parts.slice(1).join("/") : repoId;
}

async function fetchTextWithTimeout(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<string> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: ac.signal,
      headers: { accept: "application/json, text/plain, */*" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return await res.text();
  } catch (err) {
    if ((err as { name?: string })?.name === "AbortError") {
      throw new Error(`timeout after ${timeoutMs}ms fetching ${url}`);
    }
    throw err;
  } finally {
    clearTimeout(t);
  }
}

// ---------------------------------------------------------------------------
// OpenFace parser (`GET /api/v1/snapshot/catalog.jsonl`)
// ---------------------------------------------------------------------------

/** Parse one OpenFace JSONL catalog line into a normalized ImportedRecord (or null if incomplete). */
export function parseOpenFaceEntry(raw: unknown): ImportedRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;
  const m = (entry.manifest && typeof entry.manifest === "object"
    ? entry.manifest
    : entry) as Record<string, unknown>;

  const repoId = typeof m.repo_id === "string" ? m.repo_id.trim() : "";
  if (!repoId || !isHex40(m.infohash_v1)) return null;

  const type: ModelType = m.repo_type === "dataset" ? "dataset" : "model";
  const rawFiles = Array.isArray(m.files) ? m.files : [];
  const files: ModelFile[] = [];
  for (const f of rawFiles) {
    if (!f || typeof f !== "object") continue;
    const fo = f as Record<string, unknown>;
    const name = typeof fo.path === "string" ? fo.path : "";
    const size = typeof fo.size_bytes === "number" && Number.isFinite(fo.size_bytes) ? fo.size_bytes : 0;
    if (!name) continue;
    files.push({
      name,
      size,
      sha256: isHex64(fo.sha256) ? fo.sha256.toLowerCase() : undefined,
      piecesRoot: isHex64(fo.pieces_root) ? fo.pieces_root.toLowerCase() : undefined,
    });
  }

  const rawWebSeeds = Array.isArray(m.webseeds)
    ? m.webseeds.filter((u): u is string => typeof u === "string" && /^https?:\/\//i.test(u))
    : [];
  const webSeeds: string[] = [];
  const flatWebSeeds: string[] = [];
  for (const u of rawWebSeeds) {
    if (isFlatHfWebSeed(u)) flatWebSeeds.push(u);
    else webSeeds.push(u);
  }

  const trackers = Array.isArray(m.trackers)
    ? m.trackers.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
    : [];

  const rawTags = Array.isArray(m.tags)
    ? m.tags.filter((t): t is string => typeof t === "string")
    : [];

  const categories = new Set<string>(["openface"]);
  if (rawTags.some((t) => MULTIMODAL_RE.test(t))) categories.add("multimodal");
  for (const t of rawTags) {
    if (categories.size >= 8) break;
    if (/^(license|region|base_model|size_categories|arxiv|endpoints|autotrain):/i.test(t)) continue;
    const cleaned = t.replace(/^(task_categories|modality|library):/i, "").trim();
    if (cleaned && cleaned.length <= 32) categories.add(cleaned);
  }

  const fileNames = files.map((f) => f.name);
  const formats = detectFormats(fileNames, type);
  const totalSize =
    typeof m.total_size_bytes === "number" && m.total_size_bytes > 0
      ? m.total_size_bytes
      : files.reduce((n, f) => n + f.size, 0);

  const seeders =
    typeof entry.seeder_count === "number" && Number.isInteger(entry.seeder_count) && entry.seeder_count >= 0
      ? entry.seeder_count
      : undefined;
  const leechers =
    typeof entry.tracker_leechers === "number" &&
    Number.isInteger(entry.tracker_leechers) &&
    entry.tracker_leechers >= 0
      ? entry.tracker_leechers
      : undefined;

  const tier = typeof m.tier === "number" ? `tier ${m.tier}` : null;
  const witnesses =
    typeof entry.verified_witnesses === "number" ? `${entry.verified_witnesses} witness(es)` : null;
  const rev = typeof m.revision === "string" && m.revision.trim() ? m.revision.trim() : undefined;
  const upstream =
    typeof m.upstream_url === "string" && /^https?:\/\//i.test(m.upstream_url)
      ? m.upstream_url
      : undefined;
  const license = typeof m.license === "string" && m.license.trim() ? m.license.trim() : undefined;

  const input: ModelPublishInput = {
    title: titleFromRepoId(repoId),
    modelId: repoId,
    infoHashHex: m.infohash_v1.toLowerCase(),
    infoHashV2Hex: isHex64(m.infohash_v2) ? m.infohash_v2.toLowerCase() : undefined,
    type,
    revision: rev,
    upstream,
    license,
    architecture: type === "model" ? inferArch(repoId, rawTags) : undefined,
    quantization: type === "model" ? inferQuant(repoId, fileNames, rawTags) : undefined,
    params: type === "model" ? inferParams(repoId) : undefined,
    formats: formats.length > 0 ? formats : undefined,
    totalSize: totalSize > 0 ? totalSize : undefined,
    files,
    trackers: trackers.length > 0 ? trackers : undefined,
    webSeeds: webSeeds.length > 0 ? webSeeds : undefined,
    flatWebSeeds: flatWebSeeds.length > 0 ? flatWebSeeds : undefined,
    categories: [...categories],
    description: [
      `Imported from OpenFace permanent archive (${[tier, witnesses].filter(Boolean).join(", ") || "catalog"}).`,
      rev ? `Upstream revision: ${rev}.` : "",
    ]
      .filter(Boolean)
      .join(" "),
  };

  return {
    source: "openface",
    input,
    upstreamSeeders: seeders,
    upstreamLeechers: leechers,
  };
}

export async function fetchOpenFaceRecords(opts: {
  file?: string;
  url?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<ImportedRecord[]> {
  const text = opts.file
    ? await readFile(opts.file, "utf8")
    : await fetchTextWithTimeout(
        opts.url ?? OPENFACE_CATALOG_URL,
        opts.fetchImpl ?? fetch,
        opts.timeoutMs ?? IMPORT_TIMEOUT_MS,
      );
  const out: ImportedRecord[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const rec = parseOpenFaceEntry(JSON.parse(trimmed));
      if (rec) out.push(rec);
    } catch {
      /* skip malformed JSONL line */
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// PirateFace parser (`/api/home`, `/api/torrents?repos=`, `/api/models/<id>/detail`)
// ---------------------------------------------------------------------------

/** Extract unique repo IDs from a PirateFace `/api/home` payload. */
export function extractPirateFaceHomeRepos(homeBody: unknown): string[] {
  if (!homeBody || typeof homeBody !== "object") return [];
  const d = homeBody as Record<string, unknown>;
  const ids = new Set<string>();
  const addList = (arr: unknown, key: string) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (item && typeof item === "object") {
        const v = (item as Record<string, unknown>)[key];
        if (typeof v === "string" && v.includes("/")) ids.add(v.trim());
      }
    }
  };
  addList(d.spotlights, "repoId");
  addList(d.makers, "id");
  if (d.creator && typeof d.creator === "object") {
    addList((d.creator as Record<string, unknown>).models, "id");
  }
  addList(d.needsSeeders, "repoId");
  return [...ids];
}

/** Extract unique repo IDs from a PirateFace `/api/models/lineage/browse` payload. */
export function extractPirateFaceLineageRepos(browseBody: unknown): string[] {
  const ids = new Set<string>();
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    for (const key of ["repoId", "id"]) {
      const v = obj[key];
      if (typeof v === "string" && v.includes("/") && !v.includes(" ")) {
        ids.add(v.trim());
      }
    }
    if (Array.isArray(obj.roots)) {
      for (const r of obj.roots) {
        if (typeof r === "string" && r.includes("/") && !r.includes(" ")) ids.add(r.trim());
      }
    }
    for (const v of Object.values(obj)) {
      if (v && typeof v === "object") walk(v);
    }
  };
  walk(browseBody);
  return [...ids];
}

/** Combine a PirateFace `/api/torrents` entry + optional `/api/models/<id>/detail` response. */
export function parsePirateFaceEntry(
  repoId: string,
  torrentBody: unknown,
  detailBody?: unknown,
): ImportedRecord | null {
  if (!torrentBody || typeof torrentBody !== "object") return null;
  const t = torrentBody as Record<string, unknown>;
  const detail =
    detailBody && typeof detailBody === "object"
      ? (((detailBody as Record<string, unknown>).model as Record<string, unknown> | undefined) ??
          (detailBody as Record<string, unknown>))
      : undefined;

  let infoHashV1 = isHex40(t.infohash) ? t.infohash.toLowerCase() : undefined;
  let infoHashV2: string | undefined;
  let trackers: string[] = [];
  let magnetWebSeeds: string[] = [];

  if (typeof t.magnet === "string" && t.magnet.startsWith("magnet:?")) {
    try {
      const parsed = parseMagnet(t.magnet);
      if (!infoHashV1 && parsed.infoHashHex) infoHashV1 = parsed.infoHashHex;
      if (parsed.infoHashV2Hex) infoHashV2 = parsed.infoHashV2Hex;
      trackers = parsed.trackers;
      magnetWebSeeds = parsed.webSeeds;
    } catch {
      /* keep raw infohash if magnet is malformed */
    }
  }
  if (!infoHashV1) return null;

  const revision =
    typeof t.revision === "string" && t.revision.trim()
      ? t.revision.trim()
      : typeof detail?.revision === "string" && detail.revision.trim()
        ? detail.revision.trim()
        : undefined;

  // Build file list: when torrent.files is present, treat it as authoritative for this
  // torrent's infohash (multi-quant GGUF repos only pack the selected quant in the torrent)
  // and enrich each entry with exact byte sizes from detail.files.
  const detailByPath = new Map<string, { size: number; sha256?: string }>();
  const detailFiles = Array.isArray(detail?.files) ? detail.files : [];
  for (const f of detailFiles) {
    if (!f || typeof f !== "object") continue;
    const fo = f as Record<string, unknown>;
    const name = typeof fo.path === "string" ? fo.path : "";
    if (!name) continue;
    detailByPath.set(name, {
      size: typeof fo.size === "number" && Number.isFinite(fo.size) ? fo.size : 0,
      sha256: isHex64(fo.sha256) ? fo.sha256.toLowerCase() : undefined,
    });
  }

  const fileMap = new Map<string, ModelFile>();
  const torrentFiles = Array.isArray(t.files) ? t.files : [];
  if (torrentFiles.length > 0) {
    for (const f of torrentFiles) {
      if (!f || typeof f !== "object") continue;
      const fo = f as Record<string, unknown>;
      const name = typeof fo.path === "string" ? fo.path : "";
      if (!name) continue;
      const det = detailByPath.get(name);
      const sha = isHex64(fo.sha256) ? fo.sha256.toLowerCase() : det?.sha256;
      const size =
        typeof fo.size === "number" && Number.isFinite(fo.size)
          ? fo.size
          : det?.size ?? 0;
      fileMap.set(name, { name, size, sha256: sha });
    }
  } else {
    for (const [name, det] of detailByPath.entries()) {
      fileMap.set(name, { name, size: det.size, sha256: det.sha256 });
    }
  }
  const files = [...fileMap.values()];
  const fileNames = files.map((f) => f.name);
  const totalSize =
    files.reduce((n, f) => n + f.size, 0) ||
    (typeof detail?.sizeBytes === "number" ? detail.sizeBytes : 0);

  const hfBacked = t.hf === true || detail?.hfBacked === true;
  const upstream = hfBacked ? `https://huggingface.co/${repoId}` : undefined;
  const webSeedSet = new Set<string>();
  const flatWebSeedSet = new Set<string>();
  for (const u of magnetWebSeeds) {
    if (!/^https?:\/\//i.test(u)) continue;
    if (isFlatHfWebSeed(u)) flatWebSeedSet.add(u);
    else webSeedSet.add(u);
  }
  if (hfBacked && revision) {
    flatWebSeedSet.add(`https://huggingface.co/${repoId}/resolve/${revision}/`);
  }
  const webSeeds = [...webSeedSet];
  const flatWebSeeds = [...flatWebSeedSet];

  const license =
    typeof detail?.license === "string" && detail.license.trim()
      ? detail.license.trim()
      : undefined;
  const task = typeof detail?.task === "string" ? detail.task : "";
  const formatHint = typeof detail?.format === "string" ? [detail.format.toLowerCase()] : [];
  const formats = [...new Set([...detectFormats(fileNames, "model"), ...formatHint])].filter(Boolean);

  const categories = new Set<string>(["pirateface"]);
  if (task) categories.add(task);
  if (MULTIMODAL_RE.test(`${task} ${repoId}`)) categories.add("multimodal");

  const seeders =
    typeof t.seeders === "number" && Number.isInteger(t.seeders) && t.seeders >= 0
      ? t.seeders
      : undefined;
  const leechers =
    typeof t.leechers === "number" && Number.isInteger(t.leechers) && t.leechers >= 0
      ? t.leechers
      : undefined;

  const input: ModelPublishInput = {
    title:
      typeof detail?.name === "string" && detail.name.trim()
        ? detail.name.trim()
        : titleFromRepoId(repoId),
    modelId: repoId,
    infoHashHex: infoHashV1,
    infoHashV2Hex: infoHashV2,
    type: "model",
    revision,
    upstream,
    license,
    architecture: inferArch(repoId, [...categories]),
    quantization: inferQuant(repoId, fileNames),
    params: inferParams(
      repoId,
      typeof detail?.params === "number" ? detail.params : null,
      typeof detail?.paramLabel === "string" ? detail.paramLabel : null,
    ),
    formats: formats.length > 0 ? formats : undefined,
    totalSize: totalSize > 0 ? totalSize : undefined,
    files,
    trackers: trackers.length > 0 ? trackers : undefined,
    webSeeds: webSeeds.length > 0 ? webSeeds : undefined,
    flatWebSeeds: flatWebSeeds.length > 0 ? flatWebSeeds : undefined,
    categories: [...categories],
    description: [
      `Imported from PirateFace torrent index.`,
      revision ? `Upstream revision: ${revision}.` : "",
    ]
      .filter(Boolean)
      .join(" "),
  };

  return {
    source: "pirateface",
    input,
    upstreamSeeders: seeders,
    upstreamLeechers: leechers,
  };
}

async function fetchJsonOptional(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<unknown | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const text = await fetchTextWithTimeout(url, fetchImpl, timeoutMs);
      return JSON.parse(text);
    } catch {
      if (attempt === 0) await new Promise((r) => setTimeout(r, 250));
    }
  }
  return null;
}

/**
 * Discover PirateFace candidate repo IDs from:
 * 1. `/api/home` (spotlights, makers, needsSeeders)
 * 2. `/api/torrents/author-uploads` (direct author uploads)
 * 3. `/api/models/lineage/browse` (top flagship families)
 * 4. `/api/activity?kind=torrent,community,firstSeeded&limit=100` (cursor-paginated torrent drops)
 */
export async function discoverPirateFaceRepos(opts: {
  baseUrl?: string;
  targetCount: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<string[]> {
  const base = (opts.baseUrl ?? PIRATEFACE_BASE_URL).replace(/\/+$/, "");
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? IMPORT_TIMEOUT_MS;
  const seen = new Set<string>();
  const add = (id: unknown) => {
    if (typeof id === "string") {
      const trimmed = id.trim();
      if (trimmed.includes("/") && !trimmed.includes(" ")) seen.add(trimmed);
    }
  };

  // 1. Always fetch /api/home, /api/torrents/author-uploads, /api/models/lineage/browse in parallel
  const [homeJson, authorUploadsJson, browseJson] = await Promise.all([
    fetchJsonOptional(`${base}/api/home`, fetchImpl, timeoutMs),
    fetchJsonOptional(`${base}/api/torrents/author-uploads`, fetchImpl, timeoutMs),
    fetchJsonOptional(`${base}/api/models/lineage/browse`, fetchImpl, timeoutMs),
  ]);

  if (homeJson) {
    for (const id of extractPirateFaceHomeRepos(homeJson)) add(id);
  }
  if (authorUploadsJson && typeof authorUploadsJson === "object") {
    const ids = (authorUploadsJson as { repoIds?: unknown }).repoIds;
    if (Array.isArray(ids)) for (const id of ids) add(id);
  }
  if (browseJson) {
    for (const id of extractPirateFaceLineageRepos(browseJson)) add(id);
  }

  // 2. Paginate /api/activity for recent community + torrent + firstSeeded drops
  const maxPages = Math.min(30, Math.max(2, Math.ceil(opts.targetCount / 75)));
  let beforeAt: string | undefined;
  let beforeId: string | undefined;
  for (let page = 0; page < maxPages && seen.size < opts.targetCount; page++) {
    const params = new URLSearchParams({
      kind: "torrent,community,firstSeeded",
      limit: "100",
    });
    if (beforeAt && beforeId) {
      params.set("before", beforeAt);
      params.set("beforeId", beforeId);
    }
    const items = await fetchJsonOptional(
      `${base}/api/activity?${params.toString()}`,
      fetchImpl,
      timeoutMs,
    );
    if (!Array.isArray(items) || items.length === 0) break;
    for (const item of items) {
      if (item && typeof item === "object") {
        add((item as Record<string, unknown>).repo);
      }
    }
    const last = items[items.length - 1] as Record<string, unknown> | undefined;
    const nextAt = typeof last?.at === "string" ? last.at : undefined;
    const nextId = typeof last?.id === "string" ? last.id : undefined;
    if (!nextAt || !nextId || items.length < 100) break;
    beforeAt = nextAt;
    beforeId = nextId;
  }

  return [...seen];
}

export async function fetchPirateFaceRecords(opts: {
  repos?: string[];
  limit?: number;
  minSeeders?: number;
  existingHashes?: Set<string>;
  file?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<ImportedRecord[]> {
  if (opts.file) {
    const raw = JSON.parse(await readFile(opts.file, "utf8")) as {
      torrents?: Record<string, unknown>;
      details?: Record<string, unknown>;
    };
    const out: ImportedRecord[] = [];
    for (const [id, t] of Object.entries(raw.torrents ?? {})) {
      const rec = parsePirateFaceEntry(id, t, raw.details?.[id]);
      if (rec) out.push(rec);
    }
    return out;
  }

  const base = (opts.baseUrl ?? PIRATEFACE_BASE_URL).replace(/\/+$/, "");
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? IMPORT_TIMEOUT_MS;
  const cap = opts.limit ?? 25;

  let repoIds = (opts.repos ?? []).map((r) => r.trim()).filter(Boolean);
  if (repoIds.length === 0) {
    // Oversample discovery so minSeeders & existingHashes filtering still fills `cap`
    const targetCount = Math.max(cap * 3, cap + 200);
    repoIds = await discoverPirateFaceRepos({
      baseUrl: base,
      targetCount,
      fetchImpl,
      timeoutMs,
    });
  }
  if (repoIds.length === 0) return [];

  // Fetch torrents in batches of 100 (matching PirateFace's client API limit)
  const torrentsByRepo: Record<string, unknown> = {};
  for (let i = 0; i < repoIds.length; i += 100) {
    const batch = repoIds.slice(i, i + 100);
    const url = `${base}/api/torrents?repos=${batch.map(encodeURIComponent).join(",")}`;
    const body = (await fetchJsonOptional(url, fetchImpl, timeoutMs)) as {
      torrents?: Record<string, unknown>;
    } | null;
    if (body?.torrents) Object.assign(torrentsByRepo, body.torrents);
  }

  // Filter & rank by upstream seeders BEFORE issuing per-repo /detail requests
  const candidates: { id: string; torrent: Record<string, unknown>; seeders: number }[] = [];
  for (const id of repoIds) {
    const raw = torrentsByRepo[id];
    if (!raw || typeof raw !== "object") continue;
    const t = raw as Record<string, unknown>;
    const hash = isHex40(t.infohash) ? t.infohash.toLowerCase() : undefined;
    if (hash && opts.existingHashes?.has(hash)) continue;
    const seeders =
      typeof t.seeders === "number" && Number.isInteger(t.seeders) && t.seeders >= 0
        ? t.seeders
        : 0;
    if (opts.minSeeders !== undefined && opts.minSeeders > 0 && seeders < opts.minSeeders) {
      continue;
    }
    candidates.push({ id, torrent: t, seeders });
  }
  candidates.sort((a, b) => b.seeders - a.seeders);
  const chosen = candidates.slice(0, cap);

  // Fetch /detail concurrently in small batches so bulk imports finish in seconds
  const records: ImportedRecord[] = [];
  const DETAIL_CONCURRENCY = 8;
  for (let i = 0; i < chosen.length; i += DETAIL_CONCURRENCY) {
    const slice = chosen.slice(i, i + DETAIL_CONCURRENCY);
    const batch = await Promise.all(
      slice.map(async ({ id, torrent }) => {
        const encoded = id.split("/").map(encodeURIComponent).join("/");
        const detail = await fetchJsonOptional(
          `${base}/api/models/${encoded}/detail`,
          fetchImpl,
          timeoutMs,
        );
        return parsePirateFaceEntry(id, torrent, detail ?? undefined);
      }),
    );
    for (const rec of batch) {
      if (rec) records.push(rec);
    }
  }
  return records;
}

// ---------------------------------------------------------------------------
// 6529-Collections/6529-ai IPFS pin enrichment
// ---------------------------------------------------------------------------

export interface Pin6529Record {
  name: string;
  filesCid: string;
  hfRepo?: string;
  hfRevision?: string;
  fileSha256s: string[];
  totalBytes: number;
}

const WEIGHT_FILE_RE = /\.(safetensors|gguf|bin|pt|pth|onnx|msgpack|h5|parquet)$/i;

export function parse6529Manifest(
  name: string,
  filesCid: string,
  raw: Record<string, unknown>,
  totalBytes = 0,
): Pin6529Record | null {
  if (!isValidIpfsCid(filesCid)) return null;
  const files = Array.isArray(raw.files) ? (raw.files as Record<string, unknown>[]) : [];
  let hfRepo: string | undefined;
  let hfRevision: string | undefined;
  const shaSet = new Set<string>();
  let bytesSum = 0;

  for (const f of files) {
    if (typeof f.bytes === "number" && Number.isFinite(f.bytes)) bytesSum += f.bytes;
    const fpath = typeof f.path === "string" ? f.path : "";
    const isWeight = f.role === "weights" || WEIGHT_FILE_RE.test(fpath);
    if (isWeight && typeof f.sha256 === "string" && /^[0-9a-f]{64}$/i.test(f.sha256)) {
      shaSet.add(f.sha256.toLowerCase());
    }
    const src = f.source as Record<string, unknown> | undefined;
    if (isWeight && src && typeof src.repo === "string" && src.repo.includes("/")) {
      // Only trust weights files for source repo+revision — locally-quantized pins
      // frequently borrow tokenizer/mmproj files from a different base model repo.
      if (!hfRepo || f.role === "weights") {
        hfRepo = src.repo;
        if (typeof src.revision === "string" && src.revision.trim()) {
          hfRevision = src.revision.trim();
        }
      }
    }
  }

  return {
    name,
    filesCid: filesCid.trim(),
    hfRepo,
    hfRevision,
    fileSha256s: [...shaSet],
    totalBytes: totalBytes || bytesSum,
  };
}

export async function fetch6529Pins(opts: {
  baseUrl?: string;
  limit?: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<Pin6529Record[]> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const base = (opts.baseUrl ?? SIXTYFIVE29_REGISTRY_BASE).replace(/\/+$/, "");
  const timeout = opts.timeoutMs ?? IMPORT_TIMEOUT_MS;
  const idxRes = await fetchFn(`${base}/index.json`, {
    headers: { accept: "application/json", "user-agent": CLI_USER_AGENT },
    signal: AbortSignal.timeout(timeout),
  });
  if (!idxRes.ok) throw new Error(`6529 index HTTP ${idxRes.status}`);
  const idx = (await idxRes.json()) as {
    models?: { name?: string; filesCid?: string; totalBytes?: number }[];
  };
  const entries = (idx.models ?? [])
    .filter((m): m is { name: string; filesCid: string; totalBytes?: number } =>
      Boolean(m.name && m.filesCid && isValidIpfsCid(m.filesCid)),
    )
    .slice(0, opts.limit ?? 300);

  const out: Pin6529Record[] = [];
  const CONCURRENCY = 8;
  for (let i = 0; i < entries.length; i += CONCURRENCY) {
    const batch = entries.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (e) => {
        try {
          const mRes = await fetchFn(`${base}/manifests/${encodeURIComponent(e.name)}.json`, {
            headers: { accept: "application/json", "user-agent": CLI_USER_AGENT },
            signal: AbortSignal.timeout(timeout),
          });
          if (!mRes.ok) return null;
          const raw = (await mRes.json()) as Record<string, unknown>;
          return parse6529Manifest(e.name, e.filesCid, raw, e.totalBytes ?? 0);
        } catch {
          return null;
        }
      }),
    );
    for (const r of results) if (r) out.push(r);
  }
  return out;
}

function relayHttpOrigin(wsUrl: string): string | null {
  try {
    const u = new URL(wsUrl);
    if (u.protocol === "ws:") u.protocol = "http:";
    else if (u.protocol === "wss:") u.protocol = "https:";
    else return null;
    return u.origin;
  } catch {
    return null;
  }
}

async function fetchExistingHashesHttpOnly(
  relays: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<{ hashes: Set<string>; gotHttpStats: boolean }> {
  const existingHashes = new Set<string>();
  let gotHttpStats = false;
  for (const r of relays) {
    const origin = relayHttpOrigin(r);
    if (!origin) continue;
    for (const pathname of ["/catalog-index.json", "/stats.json"]) {
      try {
        const res = await fetchImpl(`${origin}${pathname}`, {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) continue;
        const data = (await res.json()) as {
          v?: unknown;
          rows?: unknown[];
          archives?: { infoHash?: string; infoHashHex?: string; infoHashV2?: string }[];
        };
        if (data.v === 2 && Array.isArray(data.rows)) {
          gotHttpStats = true;
          for (const row of data.rows) {
            if (!Array.isArray(row)) continue;
            if (typeof row[3] === "string" && row[3]) existingHashes.add(row[3].toLowerCase());
            if (typeof row[4] === "string" && row[4]) existingHashes.add(row[4].toLowerCase());
          }
          break;
        }
        if (Array.isArray(data.archives)) {
          gotHttpStats = true;
          for (const a of data.archives) {
            const h = (a.infoHash ?? a.infoHashHex ?? "").toLowerCase();
            if (h) existingHashes.add(h);
            if (a.infoHashV2) existingHashes.add(a.infoHashV2.toLowerCase());
          }
          break;
        }
      } catch {
        /* relay may not expose this endpoint; try fallback */
      }
    }
  }
  return { hashes: existingHashes, gotHttpStats };
}

/**
 * Fetch all existing kind-2003 infohashes from NostrFace relays via HTTP
 * `/catalog-index.json` (compact v2, ~460 KB gzipped) with automatic fallback
 * to `/stats.json`, avoiding the 4 MiB WebSocket backpressure cap, plus WS fallback.
 */
async function fetchExistingHashes(
  relays: string[],
  pool: RelayPool,
  fetchImpl: typeof fetch = fetch,
): Promise<Set<string>> {
  const { hashes: existingHashes, gotHttpStats } = await fetchExistingHashesHttpOnly(relays, fetchImpl);
  if (!gotHttpStats) {
    const existing = await pool.query({ kinds: [2003], limit: 5000 });
    for (const ev of existing) {
      const parsed = parseModelEvent(ev);
      if (parsed) existingHashes.add(parsed.infoHashHex.toLowerCase());
    }
  }
  return existingHashes;
}

/**
 * Fetch all full kind-2003 events from NostrFace relays via HTTP `/snapshot.json`
 * (avoiding WebSocket 4 MiB frame drops on large catalogs), falling back to WS REQ.
 */
async function fetchAllModelEvents(
  relays: string[],
  pool: RelayPool,
  operatorPubkey: string | null,
  fetchImpl: typeof fetch = fetch,
) {
  for (const r of relays) {
    const origin = relayHttpOrigin(r);
    if (!origin) continue;
    try {
      const res = await fetchImpl(`${origin}/snapshot.json`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(25_000),
      });
      if (!res.ok) continue;
      const snap = (await res.json()) as { models?: unknown[] };
      if (Array.isArray(snap.models) && snap.models.length > 0) {
        return snap.models as Awaited<ReturnType<RelayPool["query"]>>;
      }
    } catch {
      /* fall through to WS */
    }
  }
  return await pool.query({
    kinds: [2003],
    ...(operatorPubkey ? { authors: [operatorPubkey] } : {}),
    limit: 5000,
  });
}

async function runImport6529(
  opts: RunImportOptions,
  write: (s: string) => void,
): Promise<number> {
  if (opts.relays.length === 0) {
    throw new Error("import 6529: --relays ws://... or NF_RELAYS env is required");
  }
  if (!opts.dryRun && !opts.nsec) {
    throw new Error("import 6529: --nsec nsec1... or NF_NSEC env is required (or pass --dry-run)");
  }

  const pins = await fetch6529Pins({
    baseUrl: opts.url,
    limit: opts.limit ?? 300,
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
  });

  const pool = new RelayPool(opts.relays, { timeoutMs: 25_000 });
  await pool.connect();
  try {
    const secretKey = opts.nsec ? decodeSecretKey(opts.nsec) : null;
    const operatorPubkey = secretKey ? getPublicKey(secretKey) : null;
    const rawEvents = await fetchAllModelEvents(opts.relays, pool, operatorPubkey, opts.fetchImpl);
    const latestByHash = new Map<string, ParsedModelEvent>();
    for (const raw of rawEvents) {
      const p = parseModelEvent(raw);
      if (!p) continue;
      if (operatorPubkey && p.event.pubkey !== operatorPubkey) continue;
      const k = p.infoHashHex.toLowerCase();
      const prev = latestByHash.get(k);
      if (!prev || p.event.created_at > prev.event.created_at) latestByHash.set(k, p);
    }

    const byRepoRev = new Map<string, ParsedModelEvent[]>();
    const weightShasByEvent = new Map<string, string[]>();
    const byFirstWeightSha = new Map<string, ParsedModelEvent[]>();
    for (const ev of latestByHash.values()) {
      if (ev.revision) {
        const key = `${ev.modelId.toLowerCase()}@${ev.revision.toLowerCase()}`;
        const list = byRepoRev.get(key) ?? [];
        list.push(ev);
        byRepoRev.set(key, list);
      }
      const wShas = ev.files
        .filter((f) => Boolean(f.sha256) && f.size >= 1024 * 1024 && WEIGHT_FILE_RE.test(f.name))
        .map((f) => f.sha256!.toLowerCase());
      if (wShas.length > 0) {
        weightShasByEvent.set(ev.infoHashHex, wShas);
        const list = byFirstWeightSha.get(wShas[0]) ?? [];
        list.push(ev);
        byFirstWeightSha.set(wShas[0], list);
      }
    }

    const matches: { event: ParsedModelEvent; pin: Pin6529Record; matchedBy: "repo+revision" | "sha256" }[] = [];
    const seenPair = new Set<string>();
    for (const pin of pins) {
      const repoRevHits =
        pin.hfRepo && pin.hfRevision
          ? byRepoRev.get(`${pin.hfRepo.toLowerCase()}@${pin.hfRevision.toLowerCase()}`) ?? []
          : [];
      for (const ev of repoRevHits) {
        const pk = `${ev.infoHashHex}:${pin.filesCid}`;
        if (!seenPair.has(pk)) {
          seenPair.add(pk);
          matches.push({ event: ev, pin, matchedBy: "repo+revision" });
        }
      }
      const pinShaSet = new Set(pin.fileSha256s);
      for (const sha of pin.fileSha256s) {
        for (const ev of byFirstWeightSha.get(sha) ?? []) {
          const wShas = weightShasByEvent.get(ev.infoHashHex) ?? [];
          // Require EVERY weight shard of the event to exist in the 6529 pin AND
          // matching hfRepo (when declared) so bundled sub-models in other repos never cross-tag.
          if (wShas.length === 0 || !wShas.every((s) => pinShaSet.has(s))) continue;
          if (pin.hfRepo && pin.hfRepo.toLowerCase() !== ev.modelId.toLowerCase()) continue;
          const pk = `${ev.infoHashHex}:${pin.filesCid}`;
          if (!seenPair.has(pk)) {
            seenPair.add(pk);
            matches.push({ event: ev, pin, matchedBy: "sha256" });
          }
        }
      }
    }

    if (opts.dryRun) {
      write(
        JSON.stringify(
          {
            ok: true,
            dryRun: true,
            source: "6529",
            pinsScanned: pins.length,
            matched: matches.length,
            items: matches.map((m) => ({
              modelId: m.event.modelId,
              infoHashV1: m.event.infoHashHex,
              ipfsCid: m.pin.filesCid,
              pinName: m.pin.name,
              matchedBy: m.matchedBy,
              alreadyTagged: m.event.ipfsCids.includes(m.pin.filesCid),
            })),
          },
          null,
          2,
        ) + "\n",
      );
      return 0;
    }

    if (!secretKey) throw new Error("--nsec is required unless --dry-run");
    let published = 0;
    let skippedExisting = 0;
    const errors: { modelId: string; error: string }[] = [];
    const items: Record<string, unknown>[] = [];

    // Group all matched CIDs per infohash so multi-CID archives publish once cleanly
    const groupedMatches = new Map<
      string,
      { event: ParsedModelEvent; cids: string[]; matchedBy: "repo+revision" | "sha256" }
    >();
    for (const m of matches) {
      const k = m.event.infoHashHex.toLowerCase();
      const prev = groupedMatches.get(k);
      if (!prev) {
        groupedMatches.set(k, { event: m.event, cids: [m.pin.filesCid], matchedBy: m.matchedBy });
      } else if (!prev.cids.includes(m.pin.filesCid)) {
        prev.cids.push(m.pin.filesCid);
      }
    }

    for (const { event: ev, cids, matchedBy } of groupedMatches.values()) {
      const missingCids = cids.filter((cid) => !ev.ipfsCids.includes(cid));
      if (!opts.force && missingCids.length === 0) {
        skippedExisting += 1;
        items.push({ modelId: ev.modelId, infoHashV1: ev.infoHashHex, ipfsCid: cids[0], status: "skipped-existing" });
        continue;
      }
      try {
        const nextTags = ev.event.tags.map((t) => [...t]);
        for (const cid of opts.force ? cids : missingCids) {
          if (!nextTags.some((t) => t[0] === "ipfs" && t[1] === cid)) {
            nextTags.push(["ipfs", cid]);
          }
        }
        if (!nextTags.some((t) => t[0] === "t" && t[1] === "ipfs-6529")) {
          nextTags.push(["t", "ipfs-6529"]);
        }
        const now = Math.floor(Date.now() / 1000);
        const created_at = ev.event.created_at >= now ? Math.min(now + 5, ev.event.created_at + 1) : now;
        const updated = finalizeEvent(
          {
            kind: 2003,
            created_at,
            tags: nextTags,
            content: ev.event.content,
          },
          secretKey,
        );
        const res = await pool.publish(updated);
        if (res.accepted) {
          published += 1;
          items.push({ modelId: ev.modelId, infoHashV1: ev.infoHashHex, ipfsCid: cids[0], ipfsCids: cids, matchedBy, eventId: updated.id, status: "enriched" });
        } else {
          items.push({ modelId: ev.modelId, infoHashV1: ev.infoHashHex, ipfsCid: cids[0], status: "rejected" });
        }
      } catch (err) {
        errors.push({ modelId: ev.modelId, error: err instanceof Error ? err.message : String(err) });
      }
    }

    write(
      JSON.stringify(
        {
          ok: errors.length === 0,
          source: "6529",
          pinsScanned: pins.length,
          matched: matches.length,
          published,
          skippedExisting,
          errors,
          items,
        },
        null,
        2,
      ) + "\n",
    );
    return errors.length === 0 ? 0 : 1;
  } finally {
    pool.close();
  }
}

// ---------------------------------------------------------------------------
// Runner (`nf import <openface|pirateface|6529>`)
// ---------------------------------------------------------------------------

export async function runImport(
  opts: RunImportOptions,
  write: (s: string) => void = (s) => process.stdout.write(s),
): Promise<number> {
  if (opts.source === "6529") {
    return await runImport6529(opts, write);
  }
  const limit = opts.limit ?? (opts.source === "openface" ? 50 : 25);

  // For PirateFace live imports, pre-fetch existing hashes via relay HTTP /catalog-index.json
  // so we skip already-archived infohashes BEFORE fetching per-repo /detail metadata.
  let preFetchedExistingHashes: Set<string> | undefined;
  if (opts.source === "pirateface" && !opts.force && !opts.file && opts.relays.length > 0) {
    const pre = await fetchExistingHashesHttpOnly(opts.relays, opts.fetchImpl);
    if (pre.gotHttpStats) preFetchedExistingHashes = pre.hashes;
  }

  let records =
    opts.source === "openface"
      ? await fetchOpenFaceRecords({
          file: opts.file,
          url: opts.url,
          fetchImpl: opts.fetchImpl,
          timeoutMs: opts.timeoutMs,
        })
      : await fetchPirateFaceRecords({
          repos: opts.repos,
          limit,
          minSeeders: opts.minSeeders,
          existingHashes: preFetchedExistingHashes,
          file: opts.file,
          baseUrl: opts.url,
          fetchImpl: opts.fetchImpl,
          timeoutMs: opts.timeoutMs,
        });

  // Optional filters
  if (opts.source === "openface" && opts.repos && opts.repos.length > 0) {
    const want = new Set(opts.repos.map((r) => r.toLowerCase()));
    records = records.filter((r) => want.has(r.input.modelId.toLowerCase()));
  }
  if (opts.type) {
    records = records.filter((r) => (r.input.type ?? "model") === opts.type);
  }
  if (opts.minSeeders !== undefined && opts.minSeeders > 0) {
    records = records.filter((r) => (r.upstreamSeeders ?? 0) >= opts.minSeeders!);
  }

  // Sort by upstream seeders desc so --limit picks the healthiest live swarms first
  records.sort((a, b) => (b.upstreamSeeders ?? -1) - (a.upstreamSeeders ?? -1));
  const selected = records.slice(0, limit);

  if (opts.dryRun) {
    write(
      JSON.stringify(
        {
          ok: true,
          dryRun: true,
          source: opts.source,
          matched: records.length,
          selected: selected.length,
          items: selected.map((r) => ({
            modelId: r.input.modelId,
            type: r.input.type ?? "model",
            infoHashV1: r.input.infoHashHex,
            infoHashV2: r.input.infoHashV2Hex ?? null,
            totalSize: r.input.totalSize ?? 0,
            formats: r.input.formats ?? [],
            trackers: r.input.trackers?.length ?? 0,
            webSeeds: r.input.webSeeds?.length ?? 0,
            flatWebSeeds: r.input.flatWebSeeds?.length ?? 0,
            upstreamSeeders: r.upstreamSeeders ?? null,
          })),
        },
        null,
        2,
      ) + "\n",
    );
    return 0;
  }

  if (!opts.nsec) {
    throw new Error("import: --nsec nsec1... or OW_NSEC env is required (or pass --dry-run)");
  }
  if (opts.relays.length === 0) {
    throw new Error("import: --relays ws://... or OW_RELAYS env is required (or pass --dry-run)");
  }

  const secretKey = decodeSecretKey(opts.nsec);
  const pool = new RelayPool(opts.relays);
  await pool.connect();

  try {
    // Deduplicate against infohashes already stored on the relay (HTTP /stats.json + WS fallback)
    const existingHashes = opts.force
      ? new Set<string>()
      : await fetchExistingHashes(opts.relays, pool, opts.fetchImpl);

    let published = 0;
    let skippedExisting = 0;
    let scrapedPublished = 0;
    const errors: { modelId: string; error: string }[] = [];
    const items: {
      modelId: string;
      type: ModelType;
      infoHashV1: string;
      eventId?: string;
      status: "published" | "skipped-existing" | "rejected";
      scrapedSeeders?: number;
    }[] = [];

    const publishedRecords: {
      hash: string;
      input: ModelPublishInput;
      itemIndex: number;
    }[] = [];

    for (const rec of selected) {
      const hash = rec.input.infoHashHex.toLowerCase();
      if (!opts.force && existingHashes.has(hash)) {
        skippedExisting += 1;
        items.push({
          modelId: rec.input.modelId,
          type: rec.input.type ?? "model",
          infoHashV1: hash,
          status: "skipped-existing",
        });
        continue;
      }

      const publishInput: ModelPublishInput = {
        ...rec.input,
        ...(opts.withHealth && rec.upstreamSeeders !== undefined
          ? { seeders: rec.upstreamSeeders, leechers: rec.upstreamLeechers ?? 0 }
          : {}),
      };

      try {
        let event = createModelEvent(publishInput, secretKey);
        const MAX_SAFE_EVENT_BYTES = 440 * 1024;
        const files = publishInput.files ?? [];
        if (Buffer.byteLength(JSON.stringify(event), "utf8") > MAX_SAFE_EVENT_BYTES && files.length > 0) {
          const isMetaFile = (p: string) =>
            /(^|\/)(readme\.md|config\.json|tokenizer.*\.json|generation_config\.json|dataset_infos\.json)$/i.test(p) ||
            /\.(json|py|yaml|yml|toml|md)$/i.test(p);
          const metaFiles = files.filter((f) => isMetaFile(f.name));
          const dataFiles = files.filter((f) => !isMetaFile(f.name)).sort((a, b) => b.size - a.size);
          const prioritized = [...metaFiles, ...dataFiles];
          const targetBytes = 420 * 1024;
          const totalSize = publishInput.totalSize ?? files.reduce((s, f) => s + f.size, 0);
          let lo = 0;
          let hi = prioritized.length;
          let best = event;
          while (lo <= hi) {
            const mid = Math.floor((lo + hi) / 2);
            const baseDesc = (publishInput.description ?? publishInput.modelId).trim();
            const compactDesc = `${baseDesc} (${files.length} total files; ${mid} inline entries — full file tree verified by BEP-52 btmh.)`;
            const cand = createModelEvent(
              {
                ...publishInput,
                totalSize,
                description: compactDesc,
                files: prioritized.slice(0, mid),
              },
              secretKey,
            );
            if (Buffer.byteLength(JSON.stringify(cand), "utf8") <= targetBytes) {
              best = cand;
              lo = mid + 1;
            } else {
              hi = mid - 1;
            }
          }
          event = best;
        }
        const res = await pool.publish(event);
        if (res.accepted) {
          published += 1;
          existingHashes.add(hash);
          const itemIndex = items.length;
          items.push({
            modelId: rec.input.modelId,
            type: rec.input.type ?? "model",
            infoHashV1: hash,
            eventId: event.id,
            status: "published",
          });
          if (opts.scrape && publishInput.trackers && publishInput.trackers.length > 0) {
            publishedRecords.push({ hash, input: publishInput, itemIndex });
          }
        } else {
          items.push({
            modelId: rec.input.modelId,
            type: rec.input.type ?? "model",
            infoHashV1: hash,
            status: "rejected",
          });
        }
      } catch (err) {
        errors.push({
          modelId: rec.input.modelId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (opts.scrape && publishedRecords.length > 0) {
      try {
        const results = await scrapeSwarms(
          publishedRecords.map((r) => ({
            infoHash: r.hash,
            trackers: r.input.trackers ?? [],
          })),
          { timeoutMs: opts.scrapeTimeoutMs ?? 6000 },
        );
        for (let i = 0; i < publishedRecords.length; i++) {
          const rec = publishedRecords[i];
          const s = results[i];
          if (!s || s.respondedTrackers.length === 0) continue;
          const hev = createSwarmHealthEvent(
            {
              infoHashHex: rec.hash,
              infoHashV2Hex: rec.input.infoHashV2Hex,
              modelId: rec.input.modelId,
              seeders: s.seeders,
              leechers: s.leechers,
              completed: s.completed,
              trackers: s.respondedTrackers,
            },
            secretKey,
          );
          const hres = await pool.publish(hev);
          if (hres.accepted) {
            scrapedPublished += 1;
            items[rec.itemIndex].scrapedSeeders = s.seeders;
          }
        }
      } catch {
        /* scrape is best-effort */
      }
    }

    write(
      JSON.stringify(
        {
          ok: errors.length === 0,
          source: opts.source,
          matched: records.length,
          selected: selected.length,
          published,
          skippedExisting,
          scrapedPublished,
          errors,
          items,
        },
        null,
        2,
      ) + "\n",
    );
    return errors.length === 0 ? 0 : 1;
  } finally {
    pool.close();
  }
}
