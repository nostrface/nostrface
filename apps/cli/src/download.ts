/**
 * ow download <org/name> --dir ./models --relay ws://... [--revision <sha>]
 *        [--author <npub|hex>]... [--no-p2p] [--peer-timeout 15s]
 *        [--seed [--seed-ratio N | --seed-time 1h]]
 *
 * Resolves the kind-2003 event (newest matching; `--revision` pins an
 * upstream commit, `--author` restricts to trusted publishers), then:
 *
 *   1. BitTorrent engine (webtorrent; peers via trackers/DHT, magnet-only):
 *      fetches the hybrid torrent through its v1 view straight into --dir
 *      (BEP-47 pad files are virtual, never written).
 *   2. HTTP(S) web seeds for anything the engine didn't deliver (no peers →
 *      metadata timeout, stall, engine unavailable): resume via Range against
 *      a .part file. Flat HF seeds and legacy/BEP-19 seeds are served here,
 *      not by the engine (webtorrent's BEP-19 client would request pad files).
 *   3. Trust boundary (unchanged): every file is re-hashed and compared with
 *      the event's `sha256` tags; tampered/missing files fail the download.
 *
 * If the engine can't load (native addon failure) the download falls back to
 * web seeds with a warning. `--seed` keeps seeding the verified files.
 *
 * Web seed URL semantics:
 *   ["webseed", base, "flat"]  → base + path   (HF resolve layout)
 *   ["webseed", base]          → base + path   (legacy OpenWeights layout),
 *                                then BEP-19 base + <torrent name>/path when
 *                                the torrent name is known
 * If no web seeds are published, emits the magnet plus a machine-readable
 * needs_torrent_client result.
 */

import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, stat, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";

import { nip19 } from "nostr-tools";
import {
  RelayPool,
  createMagnet,
  findSlice,
  ipfsGatewayUrls,
  isValidOapContentId,
  parseModelEvent,
  partitionModelSlices,
  sha256File,
  type ModelSlice,
  type ParsedModelEvent,
  type WebSeed,
} from "@nostrface/core/node";

import { hfToken } from "./hf.js";
import { magnetForEvent } from "./magnet.js";
import {
  loadEngine,
  type EngineFactory,
  type EngineOptions,
  type FetchResult,
  type Progress,
  type SeedSession,
  type TorrentEngine,
} from "./engine/index.js";
import { safeJoin } from "./engine/store.js";
export { safeJoin };
import {
  loadCliSocialGraph,
  type CliSocialGraph,
  type CliSocialGraphOptions,
} from "./social-graph.js";

export interface DownloadFileResult {
  name: string;
  status: "verified" | "tampered" | "missing" | "no-hash-published";
  expected?: string;
  actual?: string;
  size?: number;
  error?: string;
  url?: string;
  /** where the verified bytes came from */
  source?: "p2p" | "http";
}

export interface SeedPolicy {
  /** stop once uploaded >= ratio * payload size */
  ratio?: number;
  /** stop after this long */
  timeMs?: number;
}

export interface DownloadInput {
  modelId: string;
  dir: string;
  relays: string[];
  /** upstream commit to pin (exact, or unique prefix >= 7 chars) */
  revision?: string;
  /** optional BEP-47/52 piece-aligned slice ID (e.g. "s00", "s03") to fetch & seed only that slice */
  slice?: string;
  /** override target slice byte size (default 8 GiB, used by tests) */
  sliceTargetBytes?: number;
  /** trusted publisher pubkeys (hex or npub); empty = any */
  authors?: string[];
  /** optional Nostr social graph WoT options (root, maxDistance, disabled, ...) */
  wot?: CliSocialGraphOptions;
  /** preloaded social graph instance (overrides `wot` when provided) */
  socialGraph?: CliSocialGraph | null;
  /** use the BitTorrent engine (default true; `--no-p2p` disables) */
  p2p?: boolean;
  /** metadata/peer timeout (default 15 s with web seeds, 120 s without) */
  peerTimeoutMs?: number;
  /** abort the engine after this long without progress (default 60 s) */
  stallTimeoutMs?: number;
  /** extra trackers announced besides the event's `tracker` tags */
  trackers?: string[];
  /** keep seeding after verification (undefined = don't seed) */
  seed?: SeedPolicy;
  engineOptions?: EngineOptions;
  /** test hook: alternate engine factory */
  engineFactory?: EngineFactory;
  /** human progress/warnings (stderr in the CLI) */
  log?: (s: string) => void;
  /** test hook: resolves when seeding should stop (in addition to the policy) */
  seedStop?: Promise<void>;
}

/** Official verified `_@nostrface.co` indexer pubkey (takes precedence over unknown pubkeys when `--author` is unset). */
export const OFFICIAL_NOSTRFACE_PUBKEY =
  "abab7fb1838a7aa61cedb1398107651aba219b79c5835eb0c70b58a676d46742";

/** Hosts that receive `Authorization: Bearer $HF_TOKEN` (gated repos). */
const HF_HOSTS = new Set(["huggingface.co", "hf.co"]);

export function authHeadersFor(url: string): Record<string, string> {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      return {};
    }
    const host = parsed.hostname.toLowerCase();
    const token = hfToken();
    if (token && HF_HOSTS.has(host)) return { authorization: `Bearer ${token}` };
  } catch {
    /* invalid URL: let fetch report it */
  }
  return {};
}

function joinUrl(base: string, encodedPath: string): string {
  return base.endsWith("/") ? base + encodedPath : base + "/" + encodedPath;
}

/** Candidate URLs for one file on one web seed (see header). */
export function webSeedFileUrls(
  seed: WebSeed | string,
  filePath: string,
  torrentName?: string,
): string[] {
  const s: WebSeed = typeof seed === "string" ? { url: seed, flat: false } : seed;
  const enc = filePath.split("/").map(encodeURIComponent).join("/");
  const out = [joinUrl(s.url, enc)];
  if (!s.flat && torrentName && s.url.endsWith("/")) {
    out.push(s.url + encodeURIComponent(torrentName) + "/" + enc); // BEP-19 multi-file
  }
  return out;
}

function isPrivateOrBlockedHost(rawHost: string, allowLoopback: boolean): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return !allowLoopback;
  if (host.endsWith(".local") || host.endsWith(".internal") || host === "metadata.google.internal") {
    return true;
  }
  // IPv4 dotted quad check (including shorthand numeric / IPv4-mapped IPv6)
  const v4Mapped = host.startsWith("::ffff:") ? host.slice(7) : host;
  const v4 = v4Mapped.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 127) return !allowLoopback;
    if (a === 0 || a === 10) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
  }
  // Single-integer IPv4 bypass (e.g. http://2130706433 or hex 0x7f000001)
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) return true;
  // IPv6 literals
  if (host.includes(":")) {
    if (host === "::1" || host === "0:0:0:0:0:0:0:1") return !allowLoopback;
    if (host === "::" || host === "0:0:0:0:0:0:0:0") return true;
    if (/^(?:fc|fd|fe[89ab])[0-9a-f]{2}:/i.test(host)) return true; // ULA / link-local
    if (host.startsWith("::ffff:")) return true; // hex-encoded IPv4-mapped IPv6
  }
  return false;
}

export function isSafeWebSeedUrl(rawUrl: string, allowLoopback = false): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    if (u.username || u.password) return false;
    return !isPrivateOrBlockedHost(u.hostname, allowLoopback);
  } catch {
    return false;
  }
}

function isLoopbackRelayUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return h === "127.0.0.1" || h === "localhost" || h === "::1";
  } catch {
    return false;
  }
}

async function fetchWithSafeRedirects(
  initialUrl: string,
  baseHeaders: Record<string, string>,
  timeoutMs = 120_000,
  allowLoopback = false,
): Promise<Response> {
  let curUrl = initialUrl;
  const initialOrigin = new URL(initialUrl).origin;
  for (let hop = 0; hop <= 5; hop++) {
    if (!isSafeWebSeedUrl(curUrl, allowLoopback)) {
      throw new Error(`Blocked unsafe webseed URL: ${curUrl}`);
    }
    const hopHeaders = { ...baseHeaders };
    if (new URL(curUrl).origin !== initialOrigin) {
      delete hopHeaders.authorization;
      delete hopHeaders.Authorization;
    }
    const res = await fetch(curUrl, {
      headers: hopHeaders,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc || hop === 5) {
        throw new Error(`Too many redirects for ${initialUrl}`);
      }
      curUrl = new URL(loc, curUrl).toString();
      continue;
    }
    return res;
  }
  throw new Error(`Redirect loop for ${initialUrl}`);
}

/** Streaming download of one file with resume support. Throws on HTTP failure. */
export async function downloadFile(
  url: string,
  destPath: string,
  expectedSha256: string,
  expectedSize?: number,
  allowLoopback = process.env.NF_ALLOW_LOOPBACK_WEBSEEDS === "1",
): Promise<{ status: "verified" | "tampered"; size: number }> {
  const wantHash = expectedSha256.toLowerCase();
  const partPath = destPath + ".part";
  // Ensure parent directories exist for nested files (e.g. sub/notes.txt).
  await mkdir(path.dirname(partPath), { recursive: true });
  let existing = 0;
  try {
    existing = (await stat(partPath)).size;
  } catch {
    existing = 0;
  }

  // If an interrupted run already left a full-sized (or oversized) .part file, verify or discard it before sending Range (avoids HTTP 416)
  if (existing > 0 && expectedSize !== undefined && existing >= expectedSize) {
    if (existing === expectedSize) {
      const existingSha = await sha256File(partPath);
      if (existingSha === wantHash) {
        await rename(partPath, destPath);
        return { status: "verified", size: existing };
      }
    }
    await unlink(partPath).catch(() => {});
    existing = 0;
  }

  let res = await fetchWithSafeRedirects(
    url,
    {
      ...authHeadersFor(url),
      ...(existing > 0 ? { Range: "bytes=" + existing + "-" } : {}),
    },
    120_000,
    allowLoopback,
  );
  if (existing > 0 && res.status === 416) {
    // Check if the existing .part already matches expectedSha256; otherwise restart from byte 0
    const existingSha = await sha256File(partPath).catch(() => "");
    if (existingSha === wantHash && (expectedSize === undefined || existing === expectedSize)) {
      await rename(partPath, destPath);
      return { status: "verified", size: existing };
    }
    await unlink(partPath).catch(() => {});
    existing = 0;
    res = await fetchWithSafeRedirects(url, authHeadersFor(url), 120_000, allowLoopback);
  }
  if (!res.ok && res.status !== 206) {
    throw new Error("HTTP " + res.status + " for " + url);
  }
  const resume = existing > 0 && res.status === 206;

  const hash = createHash("sha256");
  if (resume) {
    for await (const chunk of createReadStream(partPath)) {
      hash.update(chunk);
    }
  }

  const out = createWriteStream(partPath, { flags: resume ? "a" : "w" });
  let written = resume ? existing : 0;
  if (res.body) {
    for await (const chunk of Readable.fromWeb(res.body as never)) {
      hash.update(chunk);
      written += chunk.length;
      if (!out.write(chunk)) {
        await new Promise<void>((resolve) => out.once("drain", () => resolve()));
      }
    }
  }
  await new Promise<void>((resolve, reject) => {
    out.end((err?: Error | null) => (err ? reject(err) : resolve()));
  });

  const actual = hash.digest("hex");
  if (actual !== wantHash) {
    await unlink(partPath).catch(() => {});
    return { status: "tampered", size: written };
  }
  await rename(partPath, destPath);
  return {
    status: "verified",
    size: written,
  };
}

/** Try each web seed for each file; verify streamed SHA-256. */
export async function downloadModelFiles(
  files: { name: string; size: number; sha256?: string }[],
  webSeeds: (string | WebSeed)[],
  dir: string,
  options: { torrentName?: string; allowLoopback?: boolean } = {},
): Promise<DownloadFileResult[]> {
  const allowLoopback =
    options.allowLoopback ?? process.env.NF_ALLOW_LOOPBACK_WEBSEEDS === "1";
  const results: DownloadFileResult[] = [];
  for (const f of files) {
    if (!f.sha256) {
      results.push({ name: f.name, status: "no-hash-published" });
      continue;
    }
    const dest = safeJoin(dir, f.name);
    if (!dest) {
      results.push({ name: f.name, status: "missing", expected: f.sha256, error: "unsafe path in event" });
      continue;
    }
    const candidates = webSeeds.flatMap((w) => webSeedFileUrls(w, f.name, options.torrentName));
    let lastError: string | undefined;
    let lastTampered: { size: number; url: string } | undefined;
    let done = false;
    for (const url of candidates) {
      try {
        const r = await downloadFile(url, dest, f.sha256, f.size, allowLoopback);
        if (r.status === "verified" && r.size === f.size) {
          results.push({ name: f.name, status: "verified", size: r.size, expected: f.sha256, url });
          done = true;
          break;
        }
        // Mirror returned HTTP 200 with wrong bytes — discard and fail over to next WebSeed
        lastTampered = { size: r.size, url };
        await unlink(dest).catch(() => {});
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
    if (!done) {
      if (lastTampered) {
        results.push({
          name: f.name,
          status: "tampered",
          size: lastTampered.size,
          expected: f.sha256,
          url: lastTampered.url,
          error: "all webseed mirrors failed SHA-256 verification",
        });
      } else {
        results.push({ name: f.name, status: "missing", expected: f.sha256, error: lastError });
      }
    }
  }
  return results;
}

/** npub or hex → lowercase hex pubkey. */
export function normalizePubkey(p: string): string {
  const s = p.trim();
  if (/^[0-9a-f]{64}$/i.test(s)) return s.toLowerCase();
  if (s.startsWith("npub1")) {
    const d = nip19.decode(s);
    if (d.type === "npub") return (d.data as string).toLowerCase();
  }
  throw new Error(`invalid author pubkey "${p}" (expected npub1... or 64-hex)`);
}

export interface SelectEventOptions {
  modelId: string;
  revision?: string;
  authors?: string[];
  socialGraph?: CliSocialGraph | null;
}

function revisionMatches(eventRev: string | undefined, wanted: string): boolean {
  if (!eventRev) return false;
  const a = eventRev.toLowerCase();
  const b = wanted.toLowerCase();
  return a === b || (b.length >= 7 && a.startsWith(b));
}

/**
 * Pick the best parsed event for modelId, honouring revision, explicit authors,
 * and (when no explicit `--author` allowlist is given) Nostr Social Graph WoT:
 * hides muted/overmuted/out-of-range authors and prefers lower follow distance
 * before falling back to newest `created_at`.
 */
export function selectModelEvent(
  parsed: ParsedModelEvent[],
  opts: SelectEventOptions,
): { selected: ParsedModelEvent | null; revisions: string[]; filteredOut?: number } {
  const authors = opts.authors && opts.authors.length > 0
    ? new Set(opts.authors.map(normalizePubkey))
    : null;
  const sg = !authors ? (opts.socialGraph ?? null) : null;
  const wantedOap = opts.modelId.trim().toLowerCase();
  const byOapId = isValidOapContentId(wantedOap);
  let filteredOut = 0;
  const candidates = parsed.filter((p) => {
    if (byOapId ? p.oapContentId?.toLowerCase() !== wantedOap : p.modelId !== opts.modelId) {
      return false;
    }
    if (authors) return authors.has(p.event.pubkey.toLowerCase());
    if (sg && sg.shouldHideAuthor(p.event.pubkey)) {
      filteredOut += 1;
      return false;
    }
    return true;
  });
  const revisions = [...new Set(candidates.map((p) => p.revision).filter((r): r is string => !!r))];
  let selected: ParsedModelEvent | null = null;
  for (const p of candidates) {
    if (opts.revision && !revisionMatches(p.revision, opts.revision)) continue;
    if (!selected) {
      selected = p;
      continue;
    }
    if (sg) {
      if (sg.compareAuthors(p.event.pubkey, p.event.created_at, selected.event.pubkey, selected.event.created_at) < 0) {
        selected = p;
      }
    } else if (!authors) {
      const pOff = p.event.pubkey.toLowerCase() === OFFICIAL_NOSTRFACE_PUBKEY ? 1 : 0;
      const sOff = selected.event.pubkey.toLowerCase() === OFFICIAL_NOSTRFACE_PUBKEY ? 1 : 0;
      if (pOff > sOff || (pOff === sOff && p.event.created_at > selected.event.created_at)) {
        selected = p;
      }
    } else if (p.event.created_at > selected.event.created_at) {
      selected = p;
    }
  }
  return { selected, revisions, ...(filteredOut > 0 ? { filteredOut } : {}) };
}

export interface ResolveEventInput {
  modelId: string;
  relays: string[];
  revision?: string;
  authors?: string[];
  wot?: CliSocialGraphOptions;
  socialGraph?: CliSocialGraph | null;
  log?: (s: string) => void;
}

/** Query relays for kind-2003 events of modelId and pick one (see selectModelEvent). */
export async function resolveModelEvent(
  input: ResolveEventInput,
): Promise<{
  selected: ParsedModelEvent | null;
  revisions: string[];
  filteredOut?: number;
  socialGraph: CliSocialGraph | null;
}> {
  if (input.relays.length === 0) {
    throw new Error("no relays configured (use --relay or --relays)");
  }
  const hasExplicitAuthors = Boolean(input.authors && input.authors.length > 0);
  const socialGraph =
    input.socialGraph !== undefined
      ? input.socialGraph
      : hasExplicitAuthors
        ? null
        : await loadCliSocialGraph({
            relays: input.relays,
            log: input.log,
            ...input.wot,
          });
  const targetLower = input.modelId.trim().toLowerCase();
  const byOapId = isValidOapContentId(targetLower);
  const pool = new RelayPool(input.relays, { timeoutMs: 8000 });
  await pool.connect();
  let events;
  try {
    if (byOapId) {
      events = await pool.query({ kinds: [2003], "#i": [targetLower] });
      if (!events.some((ev) => parseModelEvent(ev)?.oapContentId === targetLower)) {
        events = await pool.query({ kinds: [2003], limit: 1000 });
      }
    } else {
      events = await pool.query({ kinds: [2003], "#d": [input.modelId] });
    }
  } finally {
    pool.close();
  }
  const parsedAll = events
    .map((ev) => parseModelEvent(ev))
    .filter((p): p is ParsedModelEvent => p !== null);
  const res = selectModelEvent(parsedAll, {
    modelId: input.modelId,
    revision: input.revision,
    authors: input.authors,
    socialGraph,
  });
  return { ...res, socialGraph };
}

/** Re-hash every event file under dir against its `sha256` tag. */
export async function verifyAgainstEvent(
  files: { name: string; size: number; sha256?: string }[],
  dir: string,
): Promise<DownloadFileResult[]> {
  const out: DownloadFileResult[] = [];
  for (const f of files) {
    if (!f.sha256) {
      out.push({ name: f.name, status: "no-hash-published" });
      continue;
    }
    const dest = safeJoin(dir, f.name);
    if (!dest) {
      out.push({ name: f.name, status: "missing", expected: f.sha256, error: "unsafe path in event" });
      continue;
    }
    let size: number;
    try {
      const st = await stat(dest);
      if (!st.isFile()) throw new Error("not a file");
      size = st.size;
    } catch {
      out.push({ name: f.name, status: "missing", expected: f.sha256 });
      continue;
    }
    const actual = await sha256File(dest);
    out.push({
      name: f.name,
      status: size === f.size && actual === f.sha256.toLowerCase() ? "verified" : "tampered",
      expected: f.sha256,
      actual,
      size,
    });
  }
  return out;
}

const v1Of = (p: ParsedModelEvent): string | undefined => {
  const x = p.infoHashHex.toLowerCase();
  return /^[0-9a-f]{40}$/.test(x) ? x : undefined;
};

function fmtBytes(n: number): string {
  if (n < 1024) return Math.round(n) + " B";
  const u = ["KiB", "MiB", "GiB", "TiB"];
  let v = n;
  let i = -1;
  do {
    v /= 1024;
    i++;
  } while (v >= 1024 && i < u.length - 1);
  return v.toFixed(1) + " " + u[i];
}

function progressLogger(log: ((s: string) => void) | undefined, label: string): (p: Progress) => void {
  let last = 0;
  return (p) => {
    if (!log) return;
    const now = Date.now();
    if (now - last < 1000 && p.progress < 1) return;
    last = now;
    log(
      `[${label}] ${(p.progress * 100).toFixed(1)}% ${fmtBytes(p.downloaded)}/${fmtBytes(p.total)} ` +
        `peers=${p.peers} down=${fmtBytes(p.downloadSpeed)}/s up=${fmtBytes(p.uploaded)}\n`,
    );
  };
}

/** Seed until the policy (ratio/time) or `stop` fires; `{}` = until stop/SIGINT. */
export async function seedUntil(
  session: SeedSession,
  totalBytes: number,
  policy: SeedPolicy,
  stop?: Promise<void>,
  log?: (s: string) => void,
): Promise<{ reason: "ratio" | "time" | "stopped" | "signal"; uploaded: number; ratio: number; seededMs: number }> {
  const started = Date.now();
  const reason = await new Promise<"ratio" | "time" | "stopped" | "signal">((resolve) => {
    const timers: NodeJS.Timeout[] = [];
    const onSig = (): void => done("signal");
    const done = (r: "ratio" | "time" | "stopped" | "signal"): void => {
      timers.forEach((t) => clearTimeout(t));
      process.off("SIGINT", onSig);
      process.off("SIGTERM", onSig);
      resolve(r);
    };
    process.once("SIGINT", onSig);
    process.once("SIGTERM", onSig);
    if (policy.timeMs !== undefined) timers.push(setTimeout(() => done("time"), policy.timeMs));
    const logp = progressLogger(log, "seed");
    timers.push(
      setInterval(() => {
        const s = session.stats();
        logp(s);
        if (policy.ratio !== undefined && totalBytes > 0 && s.uploaded / totalBytes >= policy.ratio) {
          done("ratio");
        }
      }, 500),
    );
    stop?.then(() => done("stopped"));
  });
  const s = session.stats();
  await session.stop();
  return {
    reason,
    uploaded: s.uploaded,
    ratio: totalBytes > 0 ? s.uploaded / totalBytes : 0,
    seededMs: Date.now() - started,
  };
}

export async function runDownload(
  input: DownloadInput,
  write: (s: string) => void = (s) => process.stdout.write(s),
): Promise<number> {
  if (input.relays.length === 0) {
    throw new Error("download: no relays configured (use --relay or --relays)");
  }
  const { selected: parsed, revisions, filteredOut, socialGraph } = await resolveModelEvent(input);
  if (!parsed) {
    const why = input.revision
      ? `no kind-2003 event for ${input.modelId} at revision ${input.revision}`
      : filteredOut && filteredOut > 0
        ? `no trusted kind-2003 event for ${input.modelId} (${filteredOut} hidden by social graph WoT; pass --no-wot to include)`
        : "no kind-2003 event found for " + input.modelId;
    write(JSON.stringify({ ok: false, error: why, availableRevisions: revisions, ...(filteredOut ? { filteredOut } : {}) }) + "\n");
    return 1;
  }

  const allSlices = partitionModelSlices(parsed.files, input.sliceTargetBytes);
  let chosenSlice: ModelSlice | null = null;
  if (input.slice) {
    chosenSlice = findSlice(allSlices, input.slice);
    if (!chosenSlice) {
      write(
        JSON.stringify({
          ok: false,
          error: `unknown slice "${input.slice}" for ${input.modelId} (${allSlices.length} slice(s) available)`,
          availableSlices: allSlices.map((s) => ({ id: s.id, files: s.files.length, size: s.totalSize })),
        }) + "\n",
      );
      return 1;
    }
  }
  const targetFiles = chosenSlice ? chosenSlice.files : parsed.files;

  const magnet = magnetForEvent(parsed);
  const social = socialGraph ? socialGraph.getRelation(parsed.event.pubkey) : undefined;
  const common = {
    modelId: isValidOapContentId(input.modelId.trim().toLowerCase()) ? parsed.modelId : input.modelId,
    type: parsed.type,
    revision: parsed.revision,
    infoHash: parsed.infoHashHex,
    infoHashV2: parsed.infoHashV2,
    ...(parsed.oapContentId ? { oapContentId: parsed.oapContentId } : {}),
    magnet,
    ...(social
      ? {
          social: {
            distance: social.distance,
            followedByFriends: social.followedByFriends,
            isFollowed: social.isFollowed,
            isMuted: social.isMuted,
            isOvermuted: social.isOvermuted,
          },
        }
      : {}),
    ...(chosenSlice
      ? {
          slice: chosenSlice.id,
          totalSlices: allSlices.length,
          sliceFiles: chosenSlice.files.length,
          sliceSize: chosenSlice.totalSize,
        }
      : {}),
  };
  const warnings: string[] = [];
  const log = input.log;
  const ipfsFallbackSeeds: WebSeed[] = (parsed.ipfsCids ?? []).flatMap((cid) =>
    ipfsGatewayUrls(cid).map((url) => ({ url, flat: true })),
  );
  const allowLoopbackWebSeeds =
    process.env.NF_ALLOW_LOOPBACK_WEBSEEDS === "1" ||
    (input.relays.length > 0 && input.relays.every(isLoopbackRelayUrl));
  const rawHttpSeeds: WebSeed[] = [...parsed.webSeedEntries, ...ipfsFallbackSeeds];
  const httpSeeds: WebSeed[] = rawHttpSeeds.filter((s) =>
    isSafeWebSeedUrl(s.url, allowLoopbackWebSeeds),
  );
  if (httpSeeds.length < rawHttpSeeds.length) {
    warnings.push(
      `dropped ${rawHttpSeeds.length - httpSeeds.length} unsafe/private webseed URL(s) from event`,
    );
  }
  const v1 = v1Of(parsed);
  const v2 = parsed.infoHashV2 && /^[0-9a-f]{64}$/i.test(parsed.infoHashV2) ? parsed.infoHashV2.toLowerCase() : undefined;
  const trackers = [...new Set([...(parsed.trackers ?? []), ...(input.trackers ?? [])])];

  // ---- 1. BitTorrent engine ----
  let engine: TorrentEngine | null = null;
  let fetchRes: FetchResult | null = null;
  let engineReport: Record<string, unknown> = { used: false };
  if (input.p2p !== false && (v1 || v2)) {
    const loaded = await loadEngine(input.engineOptions, input.engineFactory);
    if (!loaded.engine) {
      const msg = `torrent engine unavailable (${loaded.error}); falling back to web seeds`;
      warnings.push(msg);
      log?.("warning: " + msg + "\n");
      engineReport = { used: false, error: loaded.error };
    } else if (!v1 && !loaded.engine.supportsV2) {
      warnings.push("event has no v1 infohash; BitTorrent engine skipped");
      await loaded.engine.destroy();
    } else {
      engine = loaded.engine;
    }
  } else if (input.p2p !== false && !v1 && !v2) {
    warnings.push("event has no v1 infohash; BitTorrent engine skipped");
  }

  if (!engine && httpSeeds.length === 0) {
    write(
      JSON.stringify({
        ok: true,
        needs_torrent_client: true,
        ...common,
        files: targetFiles,
        warnings,
        reason: "no web seeds published and no BitTorrent engine; use a torrent client with the magnet",
      }) + "\n",
    );
    return 0;
  }

  const dir = path.resolve(input.dir);
  await mkdir(dir, { recursive: true });

  try {
    if (engine && (v1 || (v2 && engine.supportsV2))) {
      // peers only: HTTP seeds are served by step 2 (see header)
      const engineMagnet = createMagnet({
        infoHashHex: v1,
        infoHashV2Hex: engine.supportsV2 ? v2 : undefined,
        name: input.modelId,
        trackers,
      });
      const metadataTimeoutMs = input.peerTimeoutMs ?? (httpSeeds.length > 0 ? 15_000 : 120_000);
      log?.(
        `p2p: ${engine.name} [${engine.transports.join(",")}] looking for peers` +
          (chosenSlice ? ` (slice ${chosenSlice.id}: ${chosenSlice.files.length} file(s))` : "") +
          ` (${metadataTimeoutMs / 1000}s)\n`,
      );
      fetchRes = await engine.fetch({
        magnet: engineMagnet,
        dir,
        seed: input.seed !== undefined,
        selectFiles: chosenSlice ? chosenSlice.files.map((f) => f.name) : undefined,
        announce: input.trackers,
        metadataTimeoutMs,
        stallTimeoutMs: input.stallTimeoutMs,
        onProgress: progressLogger(log, "p2p"),
      });
      engineReport = {
        used: true,
        engine: engine.name,
        transports: engine.transports,
        complete: fetchRes.complete,
        ...(fetchRes.reason ? { reason: fetchRes.reason } : {}),
        ...(fetchRes.error ? { error: fetchRes.error } : {}),
        downloaded: fetchRes.stats.downloaded,
        peers: fetchRes.stats.peers,
      };
      if (!fetchRes.complete) {
        const msg = `p2p incomplete (${fetchRes.reason ?? "unknown"}${fetchRes.error ? ": " + fetchRes.error : ""})`;
        warnings.push(msg + (httpSeeds.length > 0 ? "; using web seeds" : ""));
        log?.(msg + "\n");
      }
      if (fetchRes.files.length > 0) {
        const known = new Set(parsed.files.map((f) => f.name));
        const extra = fetchRes.files.filter((f) => !known.has(f.path)).map((f) => f.path);
        if (extra.length > 0) {
          warnings.push(`torrent contains files not listed in the event: ${extra.join(", ")}`);
        }
      }
    }

    // ---- 3a. verify what is already on disk (from P2P or prior partial run) ----
    let results: DownloadFileResult[] = (await verifyAgainstEvent(targetFiles, dir)).map((r) =>
      r.status === "verified" && fetchRes ? { ...r, source: "p2p" as const } : r,
    );

    // ---- 2. web seeds for everything still unverified ----
    const pending = results.filter((r) => r.status === "missing" || r.status === "tampered");
    if (pending.length > 0 && fetchRes?.session) {
      await fetchRes.session.stop();
      fetchRes.session = undefined;
    }
    if (pending.length > 0 && httpSeeds.length > 0) {
      if (fetchRes) log?.(`http: fetching ${pending.length} file(s) from web seeds\n`);
      const names = new Set(pending.map((r) => r.name));
      const httpResults = await downloadModelFiles(
        targetFiles.filter((f) => names.has(f.name)),
        httpSeeds,
        dir,
        { allowLoopback: allowLoopbackWebSeeds },
      );
      const byName = new Map(
        httpResults.map((r) => [r.name, r.status === "verified" ? { ...r, source: "http" as const } : r]),
      );
      results = results.map((r) => byName.get(r.name) ?? r);
    }

    const allVerified = results.every((r) => r.status === "verified");
    const total = targetFiles.reduce((s, f) => s + f.size, 0);

    // ---- seeding ----
    let session: SeedSession | null = null;
    if (fetchRes?.session) {
      if (allVerified) session = fetchRes.session;
      else await fetchRes.session.stop(); // never seed unverified bytes
    }
    if (!session && allVerified && input.seed !== undefined) {
      if (engine) {
        let torrentBuf = fetchRes?.torrent;
        if (!torrentBuf && !chosenSlice) {
          log?.(`seed: rebuilding BEP-52 metainfo for ${input.modelId}…\n`);
          const { matchTorrent } = await import("./seed.js");
          const { match } = await matchTorrent(dir, parsed);
          if (match) torrentBuf = match.torrent;
        }
        if (torrentBuf) {
          const s = await engine.seed({
            torrent: torrentBuf,
            dir,
            announce: input.trackers,
            allowPartial: Boolean(chosenSlice),
          });
          if (s.complete) session = s;
          else {
            await s.stop();
            warnings.push(`cannot seed: ${s.missingPieces} piece(s) failed verification`);
          }
        } else {
          warnings.push(
            chosenSlice
              ? `slice ${chosenSlice.id} verified on disk; connect to peers with full torrent metadata to seed partial pieces`
              : "cannot seed: torrent metadata unavailable; run `nf seed <dir> --id " +
                input.modelId + "` with --torrent or --piece-length",
          );
        }
      } else {
        warnings.push("cannot seed: BitTorrent engine unavailable");
      }
    }

    write(
      JSON.stringify(
        {
          ok: allVerified,
          ...common,
          p2p: engineReport,
          ...(session ? { seeding: true } : {}),
          ...(warnings.length > 0 ? { warnings } : {}),
          results,
        },
        null,
        2,
      ) + "\n",
    );

    if (session) {
      log?.(
        `seeding ${input.modelId}` +
          (input.seed?.ratio !== undefined ? ` until ratio ${input.seed.ratio}` : "") +
          (input.seed?.timeMs !== undefined ? ` for ${Math.round(input.seed.timeMs / 1000)}s` : "") +
          (input.seed?.ratio === undefined && input.seed?.timeMs === undefined ? " (Ctrl-C to stop)" : "") +
          "\n",
      );
      const r = await seedUntil(session, total, input.seed ?? {}, input.seedStop, log);
      write(JSON.stringify({ ok: true, seeded: true, infoHash: v1, ...r }) + "\n");
    }
    return allVerified ? 0 : 1;
  } finally {
    await engine?.destroy();
  }
}
