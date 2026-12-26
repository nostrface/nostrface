/**
 * Local Hugging Face Hub-compatible `HF_ENDPOINT` proxy (`nf serve` / `nf hf-proxy`).
 *
 *   nf serve [--port 8765] [--cache-dir ~/.cache/nostrface/hf-proxy]
 *            [--no-p2p] [--no-upstream] [--relay ws://...]
 *
 *   export HF_ENDPOINT=http://127.0.0.1:8765
 *   python -c 'from transformers import AutoModel; AutoModel.from_pretrained("...")'
 *
 * Resolves models AND datasets dynamically from Nostr kind-2003 relays:
 *   - GET  /health
 *   - GET  /api/{models|datasets}/{repo}[/revision/{rev}]
 *   - GET  /api/{models|datasets}/{repo}/tree/{rev}[/{subdir}]
 *   - HEAD /[datasets/|models/]{repo}/resolve/{rev}/{path}
 *   - GET  /[datasets/|models/]{repo}/resolve/{rev}/{path}  (200 + 206 Range)
 *
 * Indexed files are fetched via BitTorrent P2P (BEP-47/52 single-file selective
 * download) with automatic fallback to BEP-19 WebSeeds, flat HF mirrors, and
 * IPFS gateways — and ALWAYS SHA-256 verified against the signed kind-2003 event
 * before bytes are served. Unindexed repos transparently fall back to
 * https://huggingface.co unless `--no-upstream` is set.
 */

import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { CLI_USER_AGENT } from "./version.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import {
  RelayPool,
  ipfsGatewayUrls,
  parseModelEvent,
  sha256File,
  type ModelType,
  type ParsedModelEvent,
  type WebSeed,
} from "@nostrface/core/node";

import { OFFICIAL_NOSTRFACE_PUBKEY, downloadModelFiles, normalizePubkey, safeJoin } from "./download.js";
import { loadEngine, type EngineFactory, type EngineOptions, type TorrentEngine } from "./engine/index.js";
import { magnetForEvent } from "./magnet.js";

export interface HfProxyOptions {
  port: number;
  host?: string;
  relays: string[];
  cacheDir?: string;
  /** trusted publisher pubkeys (hex); empty = any */
  authors?: string[];
  /** attempt BitTorrent P2P single-file fetch before WebSeed/IPFS fallback (default true) */
  p2p?: boolean;
  /** peer/metadata timeout for P2P fetch in ms (default 10000) */
  peerTimeoutMs?: number;
  /** stall timeout for P2P fetch in ms (default 30000) */
  stallTimeoutMs?: number;
  /** forward unindexed repos to upstream Hugging Face (default true) */
  upstreamFallback?: boolean;
  /** upstream HF base URL (default https://huggingface.co) */
  upstreamBase?: string;
  /** relay catalog cache TTL in ms (default 30000) */
  cacheTtlMs?: number;
  engineOptions?: EngineOptions;
  engineFactory?: EngineFactory;
  /** test hook: override relay loader */
  loadEvents?: () => Promise<ParsedModelEvent[]>;
  /** test hook: override upstream fetch */
  fetchImpl?: typeof fetch;
  log?: (s: string) => void;
}

export interface HfProxyHandle {
  port: number;
  host: string;
  url: string;
  cacheDir: string;
  close: () => Promise<void>;
}

const DEFAULT_UPSTREAM = "https://huggingface.co";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function defaultHfProxyCacheDir(): string {
  const xdg = process.env.XDG_CACHE_HOME?.trim();
  const base = xdg && xdg.length > 0 ? xdg : path.join(os.homedir(), ".cache");
  return path.join(base, "nostrface", "hf-proxy");
}

function isLoopbackBind(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.toLowerCase());
}

function isAllowedHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith("[::1]")) return true;
  const bare = trimmed.split(":")[0];
  return LOOPBACK_HOSTS.has(bare);
}

function contentTypeForPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".json")) return "application/json; charset=utf-8";
  if (lower.endsWith(".md") || lower.endsWith(".txt") || lower.endsWith(".py")) {
    return "text/plain; charset=utf-8";
  }
  return "application/octet-stream";
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

/** Pick the best matching event for `(repoType, repoId, revision)`. */
export function selectProxyEvent(
  events: ParsedModelEvent[],
  repoType: ModelType,
  repoId: string,
  revision?: string,
  authors?: string[],
): ParsedModelEvent | null {
  const wantId = repoId.toLowerCase();
  const authorSet =
    authors && authors.length > 0 ? new Set(authors.map(normalizePubkey)) : null;

  let matches = events.filter(
    (e) =>
      e.type === repoType &&
      e.modelId.toLowerCase() === wantId &&
      (!authorSet || authorSet.has(e.event.pubkey.toLowerCase())),
  );
  if (matches.length === 0) return null;

  const rev = revision?.trim().toLowerCase();
  if (rev && rev !== "main" && rev !== "master") {
    const exact = matches.filter(
      (e) =>
        (e.revision && e.revision.toLowerCase().startsWith(rev)) ||
        e.infoHashHex.toLowerCase().startsWith(rev),
    );
    if (exact.length === 0) return null;
    matches = exact;
  }

  // Prefer official publisher (when no explicit --author allowlist), then SHA-256 file hashes, then newest created_at
  matches.sort((a, b) => {
    if (!authorSet) {
      const aOfficial = a.event.pubkey.toLowerCase() === OFFICIAL_NOSTRFACE_PUBKEY ? 1 : 0;
      const bOfficial = b.event.pubkey.toLowerCase() === OFFICIAL_NOSTRFACE_PUBKEY ? 1 : 0;
      if (aOfficial !== bOfficial) return bOfficial - aOfficial;
    }
    const aHasHash = a.files.some((f) => Boolean(f.sha256)) ? 1 : 0;
    const bHasHash = b.files.some((f) => Boolean(f.sha256)) ? 1 : 0;
    if (aHasHash !== bHasHash) return bHasHash - aHasHash;
    return b.event.created_at - a.event.created_at;
  });
  return matches[0];
}

/** Synthesize Hugging Face Hub `/api/{models|datasets}/{id}` JSON from a signed kind-2003 event. */
export function buildHfRepoInfoJson(ev: ParsedModelEvent): Record<string, unknown> {
  const sha = ev.revision || ev.infoHashHex;
  const tags = [
    ...ev.formats,
    ...ev.categories,
    ...(ev.license ? [`license:${ev.license}`] : []),
    ...(ev.architecture ? [ev.architecture] : []),
  ];
  return {
    id: ev.modelId,
    ...(ev.type === "model" ? { modelId: ev.modelId } : {}),
    sha,
    private: false,
    gated: false,
    disabled: false,
    tags: [...new Set(tags)],
    siblings: ev.files.map((f) => ({
      rfilename: f.name,
      size: f.size,
      ...(f.sha256
        ? {
            blobId: f.sha256,
            lfs: {
              sha256: f.sha256,
              size: f.size,
              pointerSize: 135,
            },
          }
        : {}),
    })),
    nostrface: {
      eventId: ev.event.id,
      pubkey: ev.event.pubkey,
      infoHash: ev.infoHashHex,
      ...(ev.infoHashV2 ? { infoHashV2: ev.infoHashV2 } : {}),
    },
  };
}

/** Synthesize Hugging Face Hub `/api/{models|datasets}/{id}/tree/{rev}[/{dir}]` JSON. */
export function buildHfTreeJson(
  ev: ParsedModelEvent,
  subdir: string,
  recursive: boolean,
): Record<string, unknown>[] {
  const prefix = subdir.replace(/^\/+|\/+$/g, "");
  const prefixSlash = prefix ? `${prefix}/` : "";
  const out: Record<string, unknown>[] = [];
  const seenDirs = new Set<string>();

  for (const f of ev.files) {
    const clean = f.name.replace(/^\/+/, "");
    if (prefixSlash && !clean.startsWith(prefixSlash)) continue;
    const rel = prefixSlash ? clean.slice(prefixSlash.length) : clean;
    if (!rel) continue;
    const slash = rel.indexOf("/");
    if (!recursive && slash !== -1) {
      const dirName = rel.slice(0, slash);
      const dirPath = prefix ? `${prefix}/${dirName}` : dirName;
      if (!seenDirs.has(dirPath)) {
        seenDirs.add(dirPath);
        out.push({ type: "directory", path: dirPath });
      }
      continue;
    }
    out.push({
      type: "file",
      path: clean,
      size: f.size,
      oid: f.sha256 ?? ev.infoHashHex,
      ...(f.sha256
        ? {
            lfs: {
              oid: f.sha256,
              size: f.size,
              pointerSize: 135,
            },
          }
        : {}),
    });
  }
  return out;
}

export interface ParsedByteRange {
  start: number;
  end: number;
}

/** Parse a single HTTP `Range: bytes=...` header (RFC 9110). Returns `"unsatisfiable"` on 416. */
export function parseByteRange(
  rangeHeader: string | undefined,
  totalSize: number,
): ParsedByteRange | "unsatisfiable" | null {
  if (!rangeHeader) return null;
  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith("bytes=")) return null;
  const spec = trimmed.slice(6).trim();
  if (spec.includes(",")) return "unsatisfiable";
  const dash = spec.indexOf("-");
  if (dash === -1) return "unsatisfiable";
  const a = spec.slice(0, dash).trim();
  const b = spec.slice(dash + 1).trim();
  if (totalSize <= 0) return "unsatisfiable";

  if (a === "" && b !== "") {
    const suffix = Number(b);
    if (!Number.isInteger(suffix) || suffix <= 0) return "unsatisfiable";
    const len = Math.min(suffix, totalSize);
    return { start: totalSize - len, end: totalSize - 1 };
  }
  const start = Number(a);
  const end = b === "" ? totalSize - 1 : Number(b);
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end < start ||
    start >= totalSize
  ) {
    return "unsatisfiable";
  }
  return { start, end: Math.min(end, totalSize - 1) };
}

type ParsedRoute =
  | { kind: "health" }
  | { kind: "repo-info"; repoType: ModelType; repoId: string; revision?: string }
  | { kind: "tree"; repoType: ModelType; repoId: string; revision: string; subdir: string }
  | { kind: "resolve"; repoType: ModelType; repoId: string; revision: string; filePath: string };

/** Parse incoming Hugging Face Hub URL paths into structured routes. */
export function parseHfProxyPath(pathname: string): ParsedRoute | null {
  if (pathname === "/health" || pathname === "/healthz") return { kind: "health" };

  // Decode segments safely
  const rawSegs = pathname.split("/").filter((s) => s.length > 0);
  const segs: string[] = [];
  for (const s of rawSegs) {
    try {
      const d = decodeURIComponent(s);
      if (d === "." || d === ".." || d.includes("/") || d.includes("\\") || d.includes("\0")) {
        return null;
      }
      segs.push(d);
    } catch {
      return null;
    }
  }
  if (segs.length === 0) return null;

  // /api/{models|datasets}/{org}/{repo}[/revision/{rev} | /tree/{rev}[/{subdir...}]]
  if (segs[0] === "api" && (segs[1] === "models" || segs[1] === "datasets")) {
    const repoType: ModelType = segs[1] === "datasets" ? "dataset" : "model";
    const rest = segs.slice(2);
    const revIdx = rest.indexOf("revision");
    const treeIdx = rest.indexOf("tree");

    if (treeIdx >= 1 && rest.length > treeIdx + 1) {
      const repoId = rest.slice(0, treeIdx).join("/");
      const revision = rest[treeIdx + 1];
      const subdir = rest.slice(treeIdx + 2).join("/");
      return { kind: "tree", repoType, repoId, revision, subdir };
    }
    if (revIdx >= 1 && rest.length === revIdx + 2) {
      const repoId = rest.slice(0, revIdx).join("/");
      return { kind: "repo-info", repoType, repoId, revision: rest[revIdx + 1] };
    }
    if (rest.length === 1 || rest.length === 2) {
      return { kind: "repo-info", repoType, repoId: rest.join("/") };
    }
    return null;
  }

  // /[datasets/|models/]{org}/{repo}/resolve/{rev}/{filePath...}
  let repoType: ModelType = "model";
  let offset = 0;
  if (segs[0] === "datasets") {
    repoType = "dataset";
    offset = 1;
  } else if (segs[0] === "models") {
    repoType = "model";
    offset = 1;
  }
  const rest = segs.slice(offset);
  const resolveIdx = rest.indexOf("resolve");
  if (resolveIdx >= 1 && rest.length >= resolveIdx + 3) {
    const repoId = rest.slice(0, resolveIdx).join("/");
    const revision = rest[resolveIdx + 1];
    const filePath = rest.slice(resolveIdx + 2).join("/");
    return { kind: "resolve", repoType, repoId, revision, filePath };
  }

  return null;
}

async function queryRelayEvents(relays: string[]): Promise<ParsedModelEvent[]> {
  if (relays.length === 0) return [];
  const pool = new RelayPool(relays, { timeoutMs: 8000 });
  await pool.connect();
  try {
    const raw = await pool.query({ kinds: [2003], limit: 3000 });
    const out: ParsedModelEvent[] = [];
    for (const ev of raw) {
      const parsed = parseModelEvent(ev);
      if (parsed) out.push(parsed);
    }
    return out;
  } finally {
    pool.close();
  }
}

export async function startHfProxyServer(opts: HfProxyOptions): Promise<HfProxyHandle> {
  const host = opts.host ?? "127.0.0.1";
  const cacheDir = path.resolve(opts.cacheDir ?? defaultHfProxyCacheDir());
  const upstreamFallback = opts.upstreamFallback ?? true;
  const upstreamBase = (opts.upstreamBase ?? DEFAULT_UPSTREAM).replace(/\/+$/, "");
  const cacheTtlMs = opts.cacheTtlMs ?? 30_000;
  const p2pEnabled = opts.p2p ?? true;
  const peerTimeoutMs = opts.peerTimeoutMs ?? 10_000;
  const stallTimeoutMs = opts.stallTimeoutMs ?? 30_000;
  const fetchFn = opts.fetchImpl ?? fetch;
  const log = opts.log ?? ((s: string) => process.stderr.write(s));

  await mkdir(cacheDir, { recursive: true });

  let cachedEvents: ParsedModelEvent[] = [];
  let cachedAt = 0;
  let refreshPromise: Promise<ParsedModelEvent[]> | null = null;

  async function getEvents(): Promise<ParsedModelEvent[]> {
    if (cachedEvents.length > 0 && Date.now() - cachedAt < cacheTtlMs) return cachedEvents;
    if (!refreshPromise) {
      refreshPromise = (opts.loadEvents ? opts.loadEvents() : queryRelayEvents(opts.relays))
        .then((evs) => {
          cachedEvents = evs;
          cachedAt = Date.now();
          return evs;
        })
        .finally(() => {
          refreshPromise = null;
        });
    }
    return refreshPromise;
  }

  // Lazy shared BitTorrent engine (only booted when a P2P fetch is actually attempted)
  let sharedEngine: TorrentEngine | null = null;
  let engineLoadAttempted = false;

  async function getEngine(): Promise<TorrentEngine | null> {
    if (!p2pEnabled) return null;
    if (sharedEngine) return sharedEngine;
    if (engineLoadAttempted) return null;
    engineLoadAttempted = true;
    const loaded = await loadEngine(opts.engineOptions, opts.engineFactory);
    if (loaded.engine) {
      sharedEngine = loaded.engine;
      return sharedEngine;
    }
    log(`hf-proxy: p2p engine unavailable (${loaded.error}); using WebSeeds/IPFS\n`);
    return null;
  }

  // Single-flight deduplication for concurrent file downloads
  const inFlight = new Map<string, Promise<{ localPath: string; source: "cache" | "p2p" | "http" }>>();

  async function ensureVerifiedFile(
    ev: ParsedModelEvent,
    fileName: string,
  ): Promise<{ localPath: string; source: "cache" | "p2p" | "http" }> {
    const fileEntry = ev.files.find((f) => f.name === fileName);
    if (!fileEntry) throw new Error(`file ${fileName} not listed in event`);
    if (!fileEntry.sha256) {
      throw new Error(`refusing to serve ${fileEntry.name}: event publishes no SHA-256 hash`);
    }
    const safeHash = ev.infoHashHex.toLowerCase();
    if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(safeHash)) {
      throw new Error(`unsafe infohash in event: ${ev.infoHashHex}`);
    }

    const modelDir = path.join(cacheDir, safeHash);
    const dest = safeJoin(modelDir, fileEntry.name);
    if (!dest) throw new Error(`unsafe file path: ${fileEntry.name}`);

    const flightKey = `${safeHash}:${fileEntry.name}`;
    const existing = inFlight.get(flightKey);
    if (existing) return existing;

    const job = (async (): Promise<{ localPath: string; source: "cache" | "p2p" | "http" }> => {
      // 1. Check local cache first (re-verify SHA-256 against signed event)
      try {
        const st = await stat(dest);
        if (st.isFile() && st.size === fileEntry.size) {
          const actual = await sha256File(dest);
          if (actual.toLowerCase() === fileEntry.sha256!.toLowerCase()) {
            return { localPath: dest, source: "cache" };
          }
        }
      } catch {
        /* cache miss */
      }

      await mkdir(modelDir, { recursive: true });

      // 2. Try BEP-47/52 single-file P2P fetch first
      const hasV1 = /^[0-9a-f]{40}$/i.test(safeHash);
      if (p2pEnabled && hasV1) {
        const engine = await getEngine();
        if (engine) {
          try {
            const fres = await engine.fetch({
              magnet: magnetForEvent(ev),
              dir: modelDir,
              selectFiles: [fileEntry.name],
              metadataTimeoutMs: peerTimeoutMs,
              stallTimeoutMs,
            });
            if (fres.complete) {
              const st = await stat(dest).catch(() => null);
              if (st?.isFile()) {
                const actual = await sha256File(dest);
                if (actual.toLowerCase() === fileEntry.sha256!.toLowerCase()) {
                  return { localPath: dest, source: "p2p" };
                }
              }
            }
          } catch (err) {
            log(`hf-proxy: p2p fetch error for ${ev.modelId}/${fileEntry.name}: ${err instanceof Error ? err.message : String(err)}\n`);
          }
        }
      }

      // 3. Fallback to BEP-19 WebSeeds + flat HF + IPFS gateways (SHA-256 verified)
      const ipfsSeeds: WebSeed[] = (ev.ipfsCids ?? []).flatMap((cid) =>
        ipfsGatewayUrls(cid).map((url) => ({ url, flat: true })),
      );
      const seeds: WebSeed[] = [...ev.webSeedEntries, ...ipfsSeeds];
      if (seeds.length === 0) {
        throw new Error(`no webseeds or reachable P2P peers for ${ev.modelId}/${fileEntry.name}`);
      }

      const [res] = await downloadModelFiles([fileEntry], seeds, modelDir);
      if (!res || (res.status !== "verified" && res.status !== "no-hash-published")) {
        const detail =
          res?.status === "tampered"
            ? `SHA-256 mismatch for ${fileEntry.name} (expected ${res.expected}, got ${res.actual})`
            : res?.error || `failed to fetch ${fileEntry.name} (${res?.status ?? "unknown"})`;
        throw new Error(detail);
      }
      return { localPath: dest, source: "http" };
    })().finally(() => {
      inFlight.delete(flightKey);
    });

    inFlight.set(flightKey, job);
    return job;
  }

  async function proxyUpstream(req: IncomingMessage, res: ServerResponse, rawUrl: string): Promise<void> {
    if (!upstreamFallback) {
      sendJson(res, 404, { error: "Repository not found on NostrFace relays (upstream fallback disabled)" });
      return;
    }
    const target = `${upstreamBase}${rawUrl}`;
    const method = req.method === "HEAD" ? "HEAD" : "GET";
    const headers: Record<string, string> = {
      "user-agent": CLI_USER_AGENT,
    };
    if (req.headers.range) headers.range = String(req.headers.range);
    if (req.headers.accept) headers.accept = String(req.headers.accept);

    try {
      const up = await fetchFn(target, {
        method,
        headers,
        redirect: "follow",
        signal: AbortSignal.timeout(60_000),
      });
      const outHeaders: Record<string, string> = {
        "x-nostrface-source": "upstream-hf",
      };
      for (const h of [
        "content-type",
        "content-length",
        "content-range",
        "accept-ranges",
        "etag",
        "x-repo-commit",
        "x-linked-size",
        "x-linked-etag",
      ]) {
        const v = up.headers.get(h);
        if (v) outHeaders[h] = v;
      }
      res.writeHead(up.status, outHeaders);
      if (method === "HEAD" || !up.body) {
        res.end();
        return;
      }
      const reader = up.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!res.write(value)) {
            await new Promise<void>((resolve) => res.once("drain", resolve));
          }
        }
      } finally {
        reader.releaseLock();
      }
      res.end();
    } catch (err) {
      sendJson(res, 504, {
        error: "UpstreamUnavailable",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const server: Server = createServer(async (req, res) => {
    try {
      if (isLoopbackBind(host) && !isAllowedHostHeader(req.headers.host)) {
        sendJson(res, 403, { error: "Forbidden host header" });
        return;
      }
      // Block cross-site browser requests (CSRF / drive-by downloads against loopback proxy)
      const secFetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
      if (secFetchSite === "cross-site") {
        sendJson(res, 403, { error: "Forbidden cross-site browser request" });
        return;
      }
      const originHeader = req.headers.origin;
      if (typeof originHeader === "string" && originHeader.trim()) {
        try {
          const oh = new URL(originHeader).hostname;
          if (!isAllowedHostHeader(oh)) {
            sendJson(res, 403, { error: "Forbidden browser origin" });
            return;
          }
        } catch {
          sendJson(res, 403, { error: "Forbidden browser origin" });
          return;
        }
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        sendJson(res, 405, { error: "Method not allowed (read-only HF_ENDPOINT proxy)" });
        return;
      }

      const rawUrl = req.url ?? "/";
      const parsedUrl = new URL(rawUrl, `http://${host}`);
      const route = parseHfProxyPath(parsedUrl.pathname);

      if (!route) {
        await proxyUpstream(req, res, rawUrl);
        return;
      }

      if (route.kind === "health") {
        const evs = await getEvents().catch(() => [] as ParsedModelEvent[]);
        sendJson(res, 200, {
          ok: true,
          service: "nostrface-hf-proxy",
          relays: opts.relays,
          cacheDir,
          p2p: p2pEnabled,
          upstreamFallback,
          indexedEvents: evs.length,
        });
        return;
      }

      const events = await getEvents();
      const ev = selectProxyEvent(events, route.repoType, route.repoId, route.revision, opts.authors);
      if (!ev) {
        await proxyUpstream(req, res, rawUrl);
        return;
      }

      if (route.kind === "repo-info") {
        sendJson(res, 200, buildHfRepoInfoJson(ev));
        return;
      }

      if (route.kind === "tree") {
        const rec = parsedUrl.searchParams.get("recursive");
        const recursive = rec === "true" || rec === "1";
        sendJson(res, 200, buildHfTreeJson(ev, route.subdir, recursive));
        return;
      }

      // route.kind === "resolve"
      const fileEntry = ev.files.find((f) => f.name === route.filePath);
      if (!fileEntry) {
        sendJson(res, 404, { error: `File ${route.filePath} not found in ${ev.modelId}` });
        return;
      }

      const commitSha = ev.revision || ev.infoHashHex;
      const etag = `"${fileEntry.sha256 ?? `${ev.infoHashHex}-${fileEntry.size}`}"`;
      const baseHeaders: Record<string, string | number> = {
        "content-type": contentTypeForPath(fileEntry.name),
        "accept-ranges": "bytes",
        etag,
        "x-repo-commit": commitSha,
        "x-linked-size": String(fileEntry.size),
        "x-linked-etag": etag,
        "x-nostrface-infohash": ev.infoHashHex,
      };

      if (req.method === "HEAD") {
        res.writeHead(200, { ...baseHeaders, "content-length": fileEntry.size });
        res.end();
        return;
      }

      let fetched: { localPath: string; source: "cache" | "p2p" | "http" };
      try {
        fetched = await ensureVerifiedFile(ev, fileEntry.name);
      } catch (err) {
        log(`hf-proxy: fetch/verify failed for ${ev.modelId}/${fileEntry.name}: ${err instanceof Error ? err.message : String(err)}\n`);
        sendJson(res, 502, {
          error: "DownloadVerificationError",
          message: err instanceof Error ? err.message : String(err),
        });
        return;
      }

      const st = await stat(fetched.localPath);
      const totalSize = st.size;
      const range = parseByteRange(req.headers.range, totalSize);
      if (range === "unsatisfiable") {
        res.writeHead(416, { "content-range": `bytes */${totalSize}` });
        res.end();
        return;
      }

      const verifyHeaders = {
        ...baseHeaders,
        "x-nostrface-source": fetched.source,
        "x-nostrface-verified": fileEntry.sha256 ? "sha256" : "size",
      };

      if (range) {
        res.writeHead(206, {
          ...verifyHeaders,
          "content-length": range.end - range.start + 1,
          "content-range": `bytes ${range.start}-${range.end}/${totalSize}`,
        });
        createReadStream(fetched.localPath, { start: range.start, end: range.end }).pipe(res);
      } else {
        res.writeHead(200, {
          ...verifyHeaders,
          "content-length": totalSize,
        });
        createReadStream(fetched.localPath).pipe(res);
      }
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, host, () => resolve());
  });
  const addr = server.address() as AddressInfo;
  const url = `http://${host}:${addr.port}`;

  return {
    port: addr.port,
    host,
    url,
    cacheDir,
    close: async () => {
      if (sharedEngine) {
        await sharedEngine.destroy().catch(() => {});
        sharedEngine = null;
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export function formatHfEndpointUsage(
  url: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === "win32" ? `$env:HF_ENDPOINT="${url}"` : `export HF_ENDPOINT=${url}`;
}

/** CLI entry: start the local HF_ENDPOINT proxy and serve until SIGINT/SIGTERM. */
export async function runHfProxyServer(
  opts: HfProxyOptions,
  write: (s: string) => void = (s) => process.stdout.write(s),
): Promise<number> {
  const handle = await startHfProxyServer(opts);
  write(
    JSON.stringify(
      {
        ok: true,
        service: "hf-proxy",
        endpoint: handle.url,
        cacheDir: handle.cacheDir,
        p2p: opts.p2p ?? true,
        upstreamFallback: opts.upstreamFallback ?? true,
        relays: opts.relays,
        usage: formatHfEndpointUsage(handle.url),
      },
      null,
      2,
    ) + "\n",
  );
  await new Promise<void>((resolve) => {
    const stop = () => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      resolve();
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  });
  await handle.close();
  return 0;
}
