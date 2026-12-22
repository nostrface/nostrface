/**
 * Tracker scrape client: dependency-free BEP-15 (UDP) + BEP-48 (HTTP)
 * scrape, max-aggregated across trackers, plus helpers that turn a set of
 * kind-2003 model events into signed kind-2005 swarm-health events.
 *
 * Shared by `ow scrape` (apps/cli) and the relay's `--scrape-interval`
 * loop. Deliberately does NOT use the `bittorrent-tracker` client: that
 * package hard-imports the native `node-datachannel` WebRTC addon, which a
 * self-hosted relay should not need just to send a few UDP/HTTP requests.
 * Interop is tested against the real `bittorrent-tracker` server.
 */

import dgram from "node:dgram";
import { lookup } from "node:dns/promises";
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";

import {
  classifyHealth,
  createSwarmHealthEvent,
  type HealthClass,
  type ParsedModelEvent,
} from "@nostrface/core/node";
import type { Event } from "nostr-tools";

export interface ScrapeCounts {
  seeders: number;
  leechers: number;
  completed: number;
}

export interface TrackerScrape {
  tracker: string;
  ok: boolean;
  error?: string;
  /** v1 infohash hex → counts (only hashes the tracker reported) */
  counts: Map<string, ScrapeCounts>;
}

export interface ScrapeOptions {
  /** per-tracker timeout (default 8000 ms) */
  timeoutMs?: number;
  /** override fetch (tests) */
  fetchImpl?: typeof fetch;
  /** allow scraping loopback trackers (127.0.0.1 / ::1); default false in production relay */
  allowLoopback?: boolean;
  /** allow scraping private RFC1918/ULA IPs (default false — blocks SSRF) */
  allowPrivateIps?: boolean;
}

const HEX40 = /^[0-9a-f]{40}$/;
/** BEP-15 caps a scrape at ~74 hashes per packet. */
const UDP_SCRAPE_BATCH = 70;
const HTTP_SCRAPE_BATCH = 50;
const MAX_HTTP_SCRAPE_BYTES = 512 * 1024;
const MAX_TRACKERS_PER_TARGET = 8;
const MAX_UNIQUE_TRACKERS = 32;
const SCRAPE_CONCURRENCY = 6;

/** Check if an IPv4 or IPv6 address is loopback, private (RFC1918/ULA), link-local (169.254/16), or reserved. */
export function classifyIpScope(ip: string): "public" | "loopback" | "private" {
  const clean = ip.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (clean.startsWith("::ffff:")) {
    return classifyIpScope(clean.slice("::ffff:".length));
  }
  const v = isIP(clean);
  if (v === 4) {
    const parts = clean.split(".").map(Number);
    const [a, b] = parts;
    if (a === 127) return "loopback";
    if (
      a === 0 ||
      a === 10 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    ) {
      return "private";
    }
    return "public";
  }
  if (v === 6) {
    if (clean === "::1") return "loopback";
    if (
      clean === "::" ||
      clean.startsWith("fc") ||
      clean.startsWith("fd") ||
      clean.startsWith("fe8") ||
      clean.startsWith("fe9") ||
      clean.startsWith("fea") ||
      clean.startsWith("feb") ||
      clean.startsWith("ff")
    ) {
      return "private";
    }
    return "public";
  }
  return "private";
}

async function resolveSafeHost(hostname: string, opts: ScrapeOptions): Promise<string> {
  const clean = hostname.replace(/^\[|\]$/g, "");
  if (clean.toLowerCase() === "localhost") {
    if (opts.allowLoopback) return "127.0.0.1";
    throw new Error("tracker host blocked (loopback)");
  }
  const address = isIP(clean) ? clean : (await lookup(clean)).address;
  const scope = classifyIpScope(address);
  if (scope === "private" && !opts.allowPrivateIps) {
    throw new Error(`tracker IP blocked (${scope})`);
  }
  if (scope === "loopback" && !opts.allowLoopback) {
    throw new Error("tracker IP blocked (loopback)");
  }
  return address;
}

function normHashes(infoHashes: string[]): string[] {
  const out = [...new Set(infoHashes.map((h) => h.toLowerCase()))];
  for (const h of out) {
    if (!HEX40.test(h)) throw new Error(`scrape: invalid v1 infohash "${h}"`);
  }
  return out;
}

function chunk<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

/* ------------------------------------------------------------------ */
/* HTTP (BEP-48)                                                       */
/* ------------------------------------------------------------------ */

/** announce URL → scrape URL (BEP-48 convention), or null if unsupported. */
export function httpScrapeUrl(announce: string): string | null {
  let u: URL;
  try {
    u = new URL(announce);
  } catch {
    return null;
  }
  const i = u.pathname.lastIndexOf("/");
  const last = u.pathname.slice(i + 1);
  if (!last.startsWith("announce")) return null;
  u.pathname = u.pathname.slice(0, i + 1) + "scrape" + last.slice("announce".length);
  return u.toString();
}

/** Percent-encode raw bytes for a query string (info_hash=…). */
function encodeBinary(buf: Buffer): string {
  let s = "";
  for (const b of buf) {
    const c = String.fromCharCode(b);
    s += /[A-Za-z0-9.\-_~]/.test(c) ? c : "%" + b.toString(16).padStart(2, "0").toUpperCase();
  }
  return s;
}

type BValue = Buffer | number | BValue[] | Map<string, BValue>;

/** Minimal bencode decoder; dict keys are latin1 strings (binary-safe). */
export function bdecodeBinary(buf: Buffer): BValue {
  let i = 0;
  const next = (): BValue => {
    const c = buf[i];
    if (c === 0x64 /* d */) {
      i++;
      const m = new Map<string, BValue>();
      while (buf[i] !== 0x65) {
        if (i >= buf.length) throw new Error("bdecode: unterminated dict");
        const k = next();
        if (!Buffer.isBuffer(k)) throw new Error("bdecode: non-string dict key");
        m.set(k.toString("latin1"), next());
      }
      i++;
      return m;
    }
    if (c === 0x6c /* l */) {
      i++;
      const a: BValue[] = [];
      while (buf[i] !== 0x65) {
        if (i >= buf.length) throw new Error("bdecode: unterminated list");
        a.push(next());
      }
      i++;
      return a;
    }
    if (c === 0x69 /* i */) {
      const end = buf.indexOf(0x65, i);
      if (end < 0) throw new Error("bdecode: unterminated int");
      const n = Number(buf.subarray(i + 1, end).toString("ascii"));
      if (!Number.isFinite(n)) throw new Error("bdecode: bad int");
      i = end + 1;
      return n;
    }
    const colon = buf.indexOf(0x3a, i);
    if (colon < 0) throw new Error("bdecode: bad string");
    const len = Number(buf.subarray(i, colon).toString("ascii"));
    if (!Number.isInteger(len) || len < 0) throw new Error("bdecode: bad string length");
    const s = buf.subarray(colon + 1, colon + 1 + len);
    if (s.length !== len) throw new Error("bdecode: truncated string");
    i = colon + 1 + len;
    return s;
  };
  return next();
}

const num = (v: BValue | undefined): number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;

async function scrapeHttp(
  announce: string,
  hashes: string[],
  opts: ScrapeOptions,
): Promise<Map<string, ScrapeCounts>> {
  const base = httpScrapeUrl(announce);
  if (!base) throw new Error("tracker does not support scrape (announce path)");
  const parsed = new URL(base);
  if (!opts.fetchImpl) {
    await resolveSafeHost(parsed.hostname, opts);
  }
  const f = opts.fetchImpl ?? fetch;
  const out = new Map<string, ScrapeCounts>();
  for (const batch of chunk(hashes, HTTP_SCRAPE_BATCH)) {
    const q = batch.map((h) => "info_hash=" + encodeBinary(Buffer.from(h, "hex"))).join("&");
    const url = base + (base.includes("?") ? "&" : "?") + q;
    const res = await f(url, {
      redirect: "error",
      signal: AbortSignal.timeout(opts.timeoutMs ?? 8000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const contentLen = Number(res.headers?.get?.("content-length") ?? 0);
    if (contentLen > MAX_HTTP_SCRAPE_BYTES) {
      throw new Error(`scrape response too large (${contentLen} bytes)`);
    }
    const rawBuf = Buffer.from(await res.arrayBuffer());
    if (rawBuf.byteLength > MAX_HTTP_SCRAPE_BYTES) {
      throw new Error(`scrape response too large (${rawBuf.byteLength} bytes)`);
    }
    const body = bdecodeBinary(rawBuf);
    if (!(body instanceof Map)) throw new Error("scrape: response is not a dict");
    const failure = body.get("failure reason");
    if (Buffer.isBuffer(failure)) throw new Error("tracker: " + failure.toString("utf8"));
    const files = body.get("files");
    if (!(files instanceof Map)) throw new Error("scrape: missing files dict");
    const wanted = new Set(batch);
    const entries = [...files].filter(([, v]) => v instanceof Map) as [string, Map<string, BValue>][];
    for (const [k, v] of entries) {
      let hex = Buffer.from(k, "latin1").toString("hex");
      if (!wanted.has(hex)) {
        // some trackers (incl. the bittorrent-tracker server) UTF-8-encode
        // the binary 20-byte keys; undo that
        const undone = Buffer.from(Buffer.from(k, "latin1").toString("utf8"), "latin1").toString("hex");
        if (wanted.has(undone)) hex = undone;
        else if (batch.length === 1 && entries.length === 1) hex = batch[0];
        else continue;
      }
      out.set(hex, {
        seeders: num(v.get("complete")),
        leechers: num(v.get("incomplete")),
        completed: num(v.get("downloaded")),
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* UDP (BEP-15)                                                        */
/* ------------------------------------------------------------------ */

const UDP_PROTOCOL_ID = 0x41727101980n;
const ACTION_CONNECT = 0;
const ACTION_SCRAPE = 2;
const ACTION_ERROR = 3;

async function scrapeUdp(
  announce: string,
  hashes: string[],
  opts: ScrapeOptions,
): Promise<Map<string, ScrapeCounts>> {
  const u = new URL(announce);
  const port = Number(u.port);
  if (!port) throw new Error("udp tracker URL has no port");
  const address = await resolveSafeHost(u.hostname, opts);
  const family = isIP(address) === 6 ? "udp6" : "udp4";
  const sock = dgram.createSocket(family);
  const perReqTimeoutMs = opts.timeoutMs ?? 8000;
  const batches = chunk(hashes, UDP_SCRAPE_BATCH);
  // Generous overall cap so a single tracker cannot hang forever while allowing
  // large multi-thousand-hash catalogs (50+ batches of 70) to finish cleanly.
  const overallDeadline = Date.now() + Math.max(perReqTimeoutMs * 4, batches.length * 2000, 60_000);

  const request = (packet: Buffer, tid: Buffer, action: number): Promise<Buffer> =>
    new Promise<Buffer>((resolve, reject) => {
      let resend: NodeJS.Timeout | undefined;
      const remaining = Math.min(perReqTimeoutMs, overallDeadline - Date.now());
      if (remaining <= 0) return reject(new Error("timeout"));
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("timeout"));
      }, remaining);
      const onMsg = (msg: Buffer): void => {
        if (msg.length < 8 || !msg.subarray(4, 8).equals(tid)) return;
        const act = msg.readUInt32BE(0);
        cleanup();
        if (act === ACTION_ERROR) {
          reject(new Error("tracker: " + msg.subarray(8).toString("utf8")));
        } else if (act !== action) {
          reject(new Error(`unexpected udp action ${act}`));
        } else {
          resolve(msg);
        }
      };
      const onErr = (err: Error): void => {
        cleanup();
        reject(err);
      };
      const cleanup = (): void => {
        clearTimeout(timer);
        if (resend) clearInterval(resend);
        sock.off("message", onMsg);
        sock.off("error", onErr);
      };
      sock.on("message", onMsg);
      sock.on("error", onErr);
      const send = (): void => sock.send(packet, port, address);
      send();
      resend = setInterval(send, 1500); // UDP is lossy: retransmit
    });

  try {
    const connectUdp = async (): Promise<Buffer> => {
      const tid = randomBytes(4);
      const connect = Buffer.alloc(16);
      connect.writeBigUInt64BE(UDP_PROTOCOL_ID, 0);
      connect.writeUInt32BE(ACTION_CONNECT, 8);
      tid.copy(connect, 12);
      const cres = await request(connect, tid, ACTION_CONNECT);
      if (cres.length < 16) throw new Error("short udp connect response");
      return cres.subarray(8, 16);
    };

    let connectionId = await connectUdp();
    let connectedAt = Date.now();

    const out = new Map<string, ScrapeCounts>();
    let lastBatchErr: unknown = null;
    let consecutiveFailures = 0;

    for (let bi = 0; bi < batches.length; bi++) {
      if (Date.now() >= overallDeadline) break;
      const batch = batches[bi];
      // BEP-15 connection IDs expire after ~60s; refresh proactively at 45s.
      if (Date.now() - connectedAt > 45_000) {
        try {
          connectionId = await connectUdp();
          connectedAt = Date.now();
        } catch (err) {
          lastBatchErr = err;
          break;
        }
      }
      const stid = randomBytes(4);
      const pkt = Buffer.alloc(16 + 20 * batch.length);
      connectionId.copy(pkt, 0);
      pkt.writeUInt32BE(ACTION_SCRAPE, 8);
      stid.copy(pkt, 12);
      batch.forEach((h, j) => Buffer.from(h, "hex").copy(pkt, 16 + 20 * j));
      try {
        const sres = await request(pkt, stid, ACTION_SCRAPE);
        consecutiveFailures = 0;
        batch.forEach((h, j) => {
          const o = 8 + 12 * j;
          if (sres.length < o + 12) return;
          out.set(h, {
            seeders: sres.readUInt32BE(o),
            completed: sres.readUInt32BE(o + 4),
            leechers: sres.readUInt32BE(o + 8),
          });
        });
      } catch (err) {
        lastBatchErr = err;
        consecutiveFailures++;
        // Abort early if tracker stops responding completely across 3 consecutive batches
        if (consecutiveFailures >= 3) break;
      }
      // Gentle 25ms pacing between batches to avoid tripping tracker UDP rate limits
      if (bi + 1 < batches.length) {
        await new Promise((r) => setTimeout(r, 25));
      }
    }
    if (out.size === 0 && lastBatchErr) throw lastBatchErr;
    return out;
  } finally {
    sock.close();
  }
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

/** Scrape one tracker for many v1 infohashes. Never throws. */
export async function scrapeTracker(
  tracker: string,
  infoHashes: string[],
  opts: ScrapeOptions = {},
): Promise<TrackerScrape> {
  try {
    const hashes = normHashes(infoHashes);
    if (hashes.length === 0) return { tracker, ok: true, counts: new Map() };
    const proto = new URL(tracker).protocol;
    let counts: Map<string, ScrapeCounts>;
    if (proto === "udp:") counts = await scrapeUdp(tracker, hashes, opts);
    else if (proto === "http:" || proto === "https:") counts = await scrapeHttp(tracker, hashes, opts);
    else throw new Error(`unsupported tracker protocol ${proto} (only udp/http scrape)`);
    return { tracker, ok: true, counts };
  } catch (err) {
    return {
      tracker,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      counts: new Map(),
    };
  }
}

export interface SwarmScrapeTarget {
  infoHash: string;
  trackers: string[];
}

export interface SwarmScrapeResult extends ScrapeCounts {
  infoHash: string;
  health: HealthClass;
  /** trackers that answered for this infohash */
  respondedTrackers: string[];
  perTracker: { tracker: string; ok: boolean; error?: string; counts?: ScrapeCounts }[];
}

/**
 * Scrape every target against its trackers (each tracker contacted once
 * with all of its hashes, trackers in parallel) and aggregate per infohash
 * as the MAX across trackers (swarms overlap, so summing double-counts).
 */
export async function scrapeSwarms(
  targets: SwarmScrapeTarget[],
  opts: ScrapeOptions = {},
): Promise<SwarmScrapeResult[]> {
  const byTracker = new Map<string, Set<string>>();
  for (const t of targets) {
    const limited = [...new Set(t.trackers)].slice(0, MAX_TRACKERS_PER_TARGET);
    for (const tr of limited) {
      if (!byTracker.has(tr) && byTracker.size >= MAX_UNIQUE_TRACKERS) continue;
      const set = byTracker.get(tr) ?? new Set<string>();
      set.add(t.infoHash.toLowerCase());
      byTracker.set(tr, set);
    }
  }
  const entries = [...byTracker];
  const scrapes: TrackerScrape[] = new Array(entries.length);
  let nextIdx = 0;
  const worker = async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= entries.length) return;
      const [tr, hashes] = entries[idx];
      scrapes[idx] = await scrapeTracker(tr, [...hashes], opts);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(SCRAPE_CONCURRENCY, Math.max(1, entries.length)) }, () => worker()),
  );
  const byUrl = new Map(scrapes.map((s) => [s.tracker, s]));
  return targets.map((t) => {
    const h = t.infoHash.toLowerCase();
    const agg: ScrapeCounts = { seeders: 0, leechers: 0, completed: 0 };
    const perTracker: SwarmScrapeResult["perTracker"] = [];
    const responded: string[] = [];
    for (const tr of [...new Set(t.trackers)]) {
      const s = byUrl.get(tr);
      if (!s) continue;
      const c = s.counts.get(h);
      if (s.ok && c) {
        responded.push(tr);
        agg.seeders = Math.max(agg.seeders, c.seeders);
        agg.leechers = Math.max(agg.leechers, c.leechers);
        agg.completed = Math.max(agg.completed, c.completed);
        perTracker.push({ tracker: tr, ok: true, counts: c });
      } else {
        perTracker.push({
          tracker: tr,
          ok: false,
          error: s.ok ? "infohash not reported by tracker" : s.error,
        });
      }
    }
    return {
      infoHash: h,
      ...agg,
      health: classifyHealth(agg.seeders),
      respondedTrackers: responded,
      perTracker,
    };
  });
}

/** Newest event per modelId (what clients display), v1-hash events only. */
export function latestPerModel(models: ParsedModelEvent[]): ParsedModelEvent[] {
  const best = new Map<string, ParsedModelEvent>();
  for (const m of models) {
    if (!HEX40.test(m.infoHashHex.toLowerCase())) continue;
    const cur = best.get(m.modelId);
    if (!cur || m.event.created_at > cur.event.created_at) best.set(m.modelId, m);
  }
  return [...best.values()];
}

export interface ModelScrapeReport extends SwarmScrapeResult {
  modelId: string;
  infoHashV2?: string;
  trackers: string[];
}

export interface ScrapeModelsOptions extends ScrapeOptions {
  /** trackers added to every model's own `tracker` tags */
  extraTrackers?: string[];
  /** used when a model publishes no trackers and no extras are given */
  fallbackTrackers?: readonly string[];
  /** when true, ignore untrusted tracker tags from events and only scrape extraTrackers + fallbackTrackers */
  allowlistOnly?: boolean;
}

/** Scrape the swarms of a set of model events. */
export async function scrapeModels(
  models: ParsedModelEvent[],
  opts: ScrapeModelsOptions = {},
): Promise<ModelScrapeReport[]> {
  const targets = models.map((m) => {
    let trackers = opts.allowlistOnly
      ? [...new Set([...(opts.extraTrackers ?? []), ...(opts.fallbackTrackers ?? [])])]
      : [...new Set([...(m.trackers ?? []), ...(opts.extraTrackers ?? [])])];
    if (trackers.length === 0) trackers = [...(opts.fallbackTrackers ?? [])];
    return { model: m, infoHash: m.infoHashHex.toLowerCase(), trackers };
  });
  const results = await scrapeSwarms(targets, opts);
  return results.map((r, i) => {
    const t = targets[i];
    const rep: ModelScrapeReport = { ...r, modelId: t.model.modelId, trackers: t.trackers };
    if (t.model.infoHashV2) rep.infoHashV2 = t.model.infoHashV2;
    return rep;
  });
}

/**
 * Signed kind-2005 `tracker-scrape` events for reports where at least one
 * tracker answered (an all-trackers-down result is "unknown", not "0
 * seeders", so it is not published).
 */
export function healthEventsFromReports(
  reports: ModelScrapeReport[],
  secretKey: Uint8Array,
  createdAt?: number,
): Event[] {
  return reports
    .filter((r) => r.respondedTrackers.length > 0)
    .map((r) =>
      createSwarmHealthEvent(
        {
          infoHashHex: r.infoHash,
          infoHashV2Hex: r.infoHashV2,
          modelId: r.modelId,
          seeders: r.seeders,
          leechers: r.leechers,
          completed: r.completed,
          trackers: r.respondedTrackers,
          createdAt,
        },
        secretKey,
      ),
    );
}

/** "90s" | "15m" | "1h30m" | "2d" | "5000ms" | plain seconds → milliseconds. */
export function parseDuration(s: string): number {
  const str = s.trim().toLowerCase();
  if (/^\d+(\.\d+)?$/.test(str)) return Math.round(Number(str) * 1000);
  const re = /(\d+(?:\.\d+)?)(ms|s|m|h|d)/g;
  const unit: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
  let total = 0;
  let consumed = 0;
  for (const m of str.matchAll(re)) {
    total += Number(m[1]) * unit[m[2]];
    consumed += m[0].length;
  }
  if (consumed !== str.length || consumed === 0) {
    throw new Error(`invalid duration "${s}" (examples: 90s, 15m, 1h30m)`);
  }
  return Math.round(total);
}
