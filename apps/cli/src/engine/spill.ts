/**
 * Spill daemon implementation of TorrentEngine.
 *
 * Talks to a running `spill` daemon (https://spill.rs) over its newline-delimited
 * JSON Unix domain socket API using only Node's built-in `net` module (zero extra
 * dependencies). Unlike webtorrent@3, spill natively supports BEP-52 v2 and hybrid
 * v1+v2 torrents (dual-swarm trackers/DHT/PEX + Merkle hash proofs), virtual
 * BEP-47 padding, uTP/TCP/MSE, and read-only leaf-symlink seed adoption.
 *
 * Enabled via `NF_ENGINE=spill` or `--engine spill` (optional `SPILL_SOCKET` or
 * `--spill-socket <path>` to override the default socket location).
 */

import { randomBytes } from "node:crypto";
import {
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  unlink,
} from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { scrapeSwarms } from "@nostrface/relay/scrape";

import { isPadPath, safeJoin } from "./store.js";
import { dictRanges, infoBytesOf, infoHashesOf, skipValue } from "./torrent-file.js";
import type {
  EngineFile,
  EngineOptions,
  FetchOptions,
  FetchResult,
  Progress,
  ScrapeCountsResult,
  SeedOptions,
  SeedSession,
  TorrentEngine,
} from "./types.js";

export const MIN_SPILL_VERSION = "0.8.4";

const POLL_INTERVAL_MS = 250;
const SEED_STATS_POLL_MS = 500;
const RPC_TIMEOUT_MS = 15_000;
const SEED_VERIFY_TIMEOUT_MS = 300_000;

export class SpillRpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = "SpillRpcError";
    this.code = code;
  }
}

interface SpillEnvelope<T = unknown> {
  code: number;
  data: T;
  error: string | null;
}

export interface SpillHealth {
  version: string;
  pid: number;
  running: number;
  download_dir?: string;
  state_dir?: string;
  admission_closed?: boolean;
  network?: {
    utp_enabled?: boolean;
    dht_enabled?: boolean;
    lsd?: { enabled?: boolean; active?: boolean };
  };
}

interface SpillTransfer {
  active_peers?: number;
  downloaded_bytes?: number;
  uploaded_bytes?: number;
  download_bytes_per_second?: number;
  upload_bytes_per_second?: number;
}

interface SpillTorrentView {
  id: string;
  name?: string | null;
  state: string;
  completed?: boolean;
  metadata_ready?: boolean;
  verified_bytes?: number;
  total_bytes?: number | null;
  wanted_bytes?: number | null;
  wanted_verified_bytes?: number | null;
  uploaded_bytes?: number;
  v1?: string | null;
  v2?: string | null;
  last_error?: string | null;
  transfer?: SpillTransfer | null;
}

interface SpillFileEntry {
  index: number;
  path: string;
  final_path?: string | null;
  padding?: boolean;
  length: number;
  verified_bytes?: number;
  priority?: string;
}

interface SpillFilesResponse {
  id: string;
  files: SpillFileEntry[];
}

interface SpillExportResponse {
  id: string;
  name: string;
  metainfo: string;
}

function normalizeSpillSocketArg(raw: string, platform: NodeJS.Platform): string {
  if (/^(?:\\\\\.\\pipe\\|\/\/\.\/pipe\/)/i.test(raw)) {
    return raw.replace(/\//g, "\\");
  }
  return (platform === "win32" ? path.win32 : path).resolve(raw);
}

/** Resolve the spill daemon Unix control socket or Windows named pipe path. */
export function resolveSpillSocket(
  explicit?: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const fromArg = explicit?.trim();
  if (fromArg) return normalizeSpillSocketArg(fromArg, platform);
  const fromEnv = process.env.SPILL_SOCKET?.trim();
  if (fromEnv) return normalizeSpillSocketArg(fromEnv, platform);
  if (platform === "win32") {
    return "\\\\.\\pipe\\nostrface-spill";
  }
  if (platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "spill", "spill.sock");
  }
  const xdgRuntime = process.env.XDG_RUNTIME_DIR?.trim();
  if (xdgRuntime) {
    return path.join(xdgRuntime, "spill.sock");
  }
  return path.join(os.homedir(), ".local", "state", "spill", "spill.sock");
}

/** Parse a semantic version string into [major, minor, patch] for comparison. */
export function parseSemver(version: string): [number, number, number] | null {
  const core = version.trim().replace(/^v/i, "").split(/[-+]/, 1)[0];
  const parts = core.split(".");
  if (parts.length < 2) return null;
  const nums = [Number(parts[0]), Number(parts[1]), Number(parts[2] ?? "0")];
  if (nums.some((n) => !Number.isInteger(n) || n < 0)) return null;
  return [nums[0], nums[1], nums[2]];
}

export function isVersionAtLeast(actual: string, minimum: string): boolean {
  const a = parseSemver(actual);
  const b = parseSemver(minimum);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

/** Send one newline-delimited JSON RPC request over spill's Unix socket. */
export function spillRpc<T = Record<string, unknown>>(
  socketPath: string,
  request: Record<string, unknown>,
  timeoutMs = RPC_TIMEOUT_MS,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const socket = net.createConnection({ path: socketPath });
    let settled = false;
    let buf = "";

    const finish = (err: Error | null, value?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(value as T);
    };

    const timer = setTimeout(() => {
      finish(new Error(`spill RPC timed out after ${timeoutMs}ms (${String(request.op)})`));
    }, timeoutMs);

    socket.on("error", (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ECONNREFUSED") {
        finish(
          new Error(
            `cannot reach spill daemon at ${socketPath} (${code}); start it with \`spill serve\` or \`spill service install\``,
          ),
        );
      } else {
        finish(err);
      }
    });

    socket.on("connect", () => {
      socket.write(JSON.stringify(request) + "\n", "utf8");
    });

    socket.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const line = buf.slice(0, nl).trim();
      let env: SpillEnvelope<T>;
      try {
        env = JSON.parse(line) as SpillEnvelope<T>;
      } catch (err) {
        finish(new Error(`invalid JSON from spill daemon: ${err instanceof Error ? err.message : String(err)}`));
        return;
      }
      if (env.code !== 0) {
        finish(new SpillRpcError(env.code, env.error ?? `spill RPC failed with code ${env.code}`));
        return;
      }
      finish(null, env.data);
    });

    socket.on("end", () => {
      if (!settled) {
        const line = buf.trim();
        if (line) {
          try {
            const env = JSON.parse(line) as SpillEnvelope<T>;
            if (env.code !== 0) {
              finish(new SpillRpcError(env.code, env.error ?? `spill RPC failed with code ${env.code}`));
            } else {
              finish(null, env.data);
            }
            return;
          } catch {
            /* fall through */
          }
        }
        finish(new Error(`spill daemon closed connection before responding (${String(request.op)})`));
      }
    });
  });
}

// ---- Lightweight bencode inspection helpers (for metainfo layout & trackers) ----

function decodeBstrAt(buf: Buffer, i: number): { value: string; end: number } | null {
  const colon = buf.indexOf(0x3a, i);
  if (colon < 0) return null;
  const len = Number(buf.subarray(i, colon).toString("ascii"));
  if (!Number.isInteger(len) || len < 0) return null;
  const start = colon + 1;
  const end = start + len;
  if (end > buf.length) return null;
  return { value: buf.subarray(start, end).toString("utf8"), end };
}

function decodeBintAt(buf: Buffer, i: number): { value: number; end: number } | null {
  if (buf[i] !== 0x69 /* i */) return null;
  const end = buf.indexOf(0x65 /* e */, i + 1);
  if (end < 0) return null;
  const value = Number(buf.subarray(i + 1, end).toString("ascii"));
  if (!Number.isFinite(value)) return null;
  return { value, end: end + 1 };
}

function decodeStringList(buf: Buffer, start: number, end: number): string[] {
  if (buf[start] !== 0x6c /* l */) return [];
  const out: string[] = [];
  let i = start + 1;
  while (i < end - 1 && buf[i] !== 0x65 /* e */) {
    const s = decodeBstrAt(buf, i);
    if (!s) {
      i = skipValue(buf, i);
      continue;
    }
    out.push(s.value);
    i = s.end;
  }
  return out;
}

interface ParsedTorrentMeta {
  name: string;
  isMultiFile: boolean;
  isV2Only: boolean;
  v1: string;
  v2: string;
  pieceLength: number;
  files: EngineFile[];
  trackerTiers: string[][];
}

function extractV2FileTree(
  buf: Buffer,
  start: number,
  end: number,
  prefix: string[],
  out: EngineFile[],
): void {
  const ranges = dictRanges(buf, start);
  for (const [key, [vs, ve]] of ranges) {
    if (key === "") {
      // Leaf file metadata dict: { length: <int>, ... }
      const leaf = dictRanges(buf, vs);
      const lenR = leaf.get("length");
      const length = lenR ? (decodeBintAt(buf, lenR[0])?.value ?? 0) : 0;
      if (prefix.length > 0) {
        out.push({ path: prefix.join("/"), length });
      }
    } else if (buf[vs] === 0x64 /* d */ && ve <= end) {
      extractV2FileTree(buf, vs, ve, [...prefix, key], out);
    }
  }
}

export function parseTorrentMeta(torrent: Buffer): ParsedTorrentMeta {
  const root = dictRanges(torrent);
  const info = infoBytesOf(torrent);
  const infoMap = dictRanges(info);
  const hashes = infoHashesOf(torrent);

  const nameR = infoMap.get("name");
  const name = nameR ? (decodeBstrAt(info, nameR[0])?.value ?? "torrent") : "torrent";
  const plR = infoMap.get("piece length");
  const pieceLength = plR ? (decodeBintAt(info, plR[0])?.value ?? 16384) : 16384;

  const files: EngineFile[] = [];
  let isMultiFile = false;

  const filesR = infoMap.get("files");
  const fileTreeR = infoMap.get("file tree");
  const lengthR = infoMap.get("length");

  if (filesR && info[filesR[0]] === 0x6c /* l */) {
    isMultiFile = true;
    let i = filesR[0] + 1;
    while (i < filesR[1] - 1 && info[i] !== 0x65 /* e */) {
      const itemEnd = skipValue(info, i);
      if (info[i] === 0x64 /* d */) {
        const entry = dictRanges(info, i);
        const attrR = entry.get("attr");
        const attr = attrR ? (decodeBstrAt(info, attrR[0])?.value ?? "") : "";
        const pathR = entry.get("path");
        const lenR = entry.get("length");
        const parts = pathR ? decodeStringList(info, pathR[0], pathR[1]) : [];
        const rel = parts.join("/");
        const length = lenR ? (decodeBintAt(info, lenR[0])?.value ?? 0) : 0;
        if (rel && !attr.includes("p") && !isPadPath(rel)) {
          files.push({ path: rel, length });
        }
      }
      i = itemEnd;
    }
  } else if (lengthR) {
    const length = decodeBintAt(info, lengthR[0])?.value ?? 0;
    files.push({ path: name, length });
  } else if (fileTreeR && info[fileTreeR[0]] === 0x64 /* d */) {
    extractV2FileTree(info, fileTreeR[0], fileTreeR[1], [], files);
    isMultiFile = files.length > 1 || (files.length === 1 && files[0].path !== name);
  }

  const trackerTiers: string[][] = [];
  const announceListR = root.get("announce-list");
  if (announceListR && torrent[announceListR[0]] === 0x6c /* l */) {
    let i = announceListR[0] + 1;
    while (i < announceListR[1] - 1 && torrent[i] !== 0x65 /* e */) {
      const itemEnd = skipValue(torrent, i);
      const tier = decodeStringList(torrent, i, itemEnd);
      if (tier.length > 0) trackerTiers.push(tier);
      i = itemEnd;
    }
  }
  if (trackerTiers.length === 0) {
    const announceR = root.get("announce");
    const url = announceR ? decodeBstrAt(torrent, announceR[0])?.value : undefined;
    if (url) trackerTiers.push([url]);
  }

  const isV2Only = !infoMap.has("pieces") && infoMap.has("file tree");
  return { name, isMultiFile, isV2Only, v1: hashes.v1, v2: hashes.v2, pieceLength, files, trackerTiers };
}

function mergeTrackerTiers(existing: string[][], extra?: string[]): string[][] | undefined {
  if (!extra || extra.length === 0) return undefined;
  const seen = new Set<string>();
  const out: string[][] = [];
  for (const tier of existing) {
    const filtered = tier.filter((u) => {
      const t = u.trim();
      if (!t || seen.has(t)) return false;
      seen.add(t);
      return true;
    });
    if (filtered.length > 0) out.push(filtered);
  }
  for (const u of extra) {
    const t = u.trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push([t]);
  }
  return out;
}

function appendMagnetTrackers(magnet: string, extra?: string[]): string {
  if (!extra || extra.length === 0) return magnet;
  const existing = new Set<string>();
  const qIdx = magnet.indexOf("?");
  if (qIdx >= 0) {
    const params = new URLSearchParams(magnet.slice(qIdx + 1));
    for (const tr of params.getAll("tr")) existing.add(tr);
  }
  let out = magnet;
  for (const u of extra) {
    const t = u.trim();
    if (!t || existing.has(t)) continue;
    existing.add(t);
    out += (out.includes("?") ? "&" : "?") + "tr=" + encodeURIComponent(t);
  }
  return out;
}

function progressOf(view: SpillTorrentView): Progress {
  const total = Number(view.wanted_bytes ?? view.total_bytes ?? 0);
  const downloaded = Number(view.wanted_verified_bytes ?? view.verified_bytes ?? 0);
  const progress =
    total > 0 ? Math.min(1, Math.max(0, downloaded / total)) : view.completed ? 1 : 0;
  return {
    downloaded,
    total,
    progress,
    uploaded: Number(view.transfer?.uploaded_bytes ?? view.uploaded_bytes ?? 0),
    peers: Number(view.transfer?.active_peers ?? 0),
    downloadSpeed: Number(view.transfer?.download_bytes_per_second ?? 0),
    uploadSpeed: Number(view.transfer?.upload_bytes_per_second ?? 0),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Verify all expected manifest files exist on disk with matching byte sizes. */
async function checkManifestSizes(
  dir: string,
  meta: ParsedTorrentMeta,
): Promise<{ ok: boolean; missingPieces: number }> {
  let missingBytes = 0;
  for (const f of meta.files) {
    const abs = safeJoin(dir, f.path);
    if (!abs) return { ok: false, missingPieces: Math.max(1, Math.ceil(f.length / meta.pieceLength)) };
    try {
      const st = await stat(abs);
      if (!st.isFile() || st.size !== f.length) {
        missingBytes += Math.max(1, f.length);
      }
    } catch {
      missingBytes += Math.max(1, f.length);
    }
  }
  if (missingBytes === 0) return { ok: true, missingPieces: 0 };
  return { ok: false, missingPieces: Math.max(1, Math.ceil(missingBytes / meta.pieceLength)) };
}

/**
 * Prepare an `output_dir` for read-only seed adoption by spill.
 *
 * spill expects `<output_dir>/<info.name>/<rel>` for multi-file torrents and
 * `<output_dir>/<info.name>` for single-file torrents. When `dir` already matches
 * that layout, we pass it (or its parent) directly with zero staging. Otherwise we
 * create a tiny temporary directory containing `<info.name>/` and 0-byte leaf file
 * symlinks pointing at the resolved regular files (spill follows leaf symlinks
 * read-only for complete seed adoption without copying any bytes).
 */
async function stageSeedOutputDir(
  dir: string,
  meta: ParsedTorrentMeta,
): Promise<{ outputDir: string; cleanupDir: string | null }> {
  const absDir = path.resolve(dir);
  if (!meta.isMultiFile) {
    return { outputDir: absDir, cleanupDir: null };
  }
  if (path.basename(absDir) === meta.name) {
    return { outputDir: path.dirname(absDir), cleanupDir: null };
  }
  const sameDriveAsTmp =
    path.parse(absDir).root.toLowerCase() === path.parse(os.tmpdir()).root.toLowerCase();
  const tmpRoot = sameDriveAsTmp
    ? await mkdtemp(path.join(os.tmpdir(), "nf-spill-seed-"))
    : await createStageDir(absDir);
  const torrentRoot = path.join(tmpRoot, meta.name);
  await mkdir(torrentRoot, { recursive: true });
  try {
    for (const f of meta.files) {
      const src = safeJoin(absDir, f.path);
      const dst = safeJoin(torrentRoot, f.path);
      if (!src || !dst) throw new Error(`unsafe file path in torrent: ${f.path}`);
      await mkdir(path.dirname(dst), { recursive: true });
      const resolvedSrc = await realpath(src);
      try {
        await symlink(resolvedSrc, dst);
      } catch (err) {
        const symCode = (err as NodeJS.ErrnoException).code;
        if (symCode === "EPERM" || symCode === "EACCES" || symCode === "ENOSYS") {
          try {
            await link(resolvedSrc, dst);
          } catch (linkErr) {
            if ((linkErr as NodeJS.ErrnoException).code === "EXDEV") {
              throw new Error(
                `spill seed: cannot link ${resolvedSrc} -> ${dst} across drives without symlink privileges (EXDEV after ${symCode}); enable Windows Developer Mode or place staging on the same drive`,
              );
            }
            throw linkErr;
          }
        } else {
          throw err;
        }
      }
    }
  } catch (err) {
    await rm(tmpRoot, { recursive: true, force: true });
    throw err;
  }
  return { outputDir: tmpRoot, cleanupDir: tmpRoot };
}

/**
 * Move or hardlink downloaded payload files from spill's staging dir into `targetDir`
 * so files land directly at `<targetDir>/<rel>` (matching OwChunkStore's flat layout).
 */
async function materializeFiles(
  files: SpillFileEntry[],
  targetDir: string,
  mode: "move" | "hardlink",
  selectSet: Set<string> | null,
): Promise<void> {
  for (const f of files) {
    if (f.padding || !f.final_path) continue;
    if (selectSet && !selectSet.has(f.path)) continue;
    const dest = safeJoin(targetDir, f.path);
    if (!dest) throw new Error(`unsafe path from spill: ${f.path}`);
    if (path.resolve(f.final_path) === path.resolve(dest)) continue;
    await mkdir(path.dirname(dest), { recursive: true });
    if (mode === "move") {
      try {
        await rename(f.final_path, dest);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EXDEV") {
          await copyFile(f.final_path, dest);
          await unlink(f.final_path);
        } else {
          throw err;
        }
      }
    } else {
      try {
        const lst = await lstat(dest);
        if (lst.isFile() || lst.isSymbolicLink()) await unlink(dest);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
      try {
        await link(f.final_path, dest);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EXDEV" || (err as NodeJS.ErrnoException).code === "EPERM") {
          await copyFile(f.final_path, dest);
        } else {
          throw err;
        }
      }
    }
  }
}

async function createStageDir(absDir: string): Promise<string> {
  const parent = path.dirname(absDir);
  if (parent && parent !== absDir) {
    try {
      const candidate = path.join(parent, ".nf-spill-" + randomBytes(6).toString("hex"));
      await mkdir(candidate, { recursive: true });
      return candidate;
    } catch {
      /* fall back to os.tmpdir() when parent directory is not writable */
    }
  }
  return mkdtemp(path.join(os.tmpdir(), "nf-spill-"));
}

async function listEmptyDirCleanup(dir: string): Promise<void> {
  try {
    const entries = await readdir(dir);
    if (entries.length === 0) await rm(dir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

interface ManagedSession {
  stop(): Promise<void>;
}

export class SpillEngine implements TorrentEngine {
  readonly name = "spill";
  readonly supportsV2 = true;
  readonly transports: string[];
  readonly socketPath: string;
  readonly version: string;
  private readonly opts: EngineOptions;
  private readonly sessions = new Set<ManagedSession>();

  constructor(socketPath: string, health: SpillHealth, opts: EngineOptions = {}) {
    this.socketPath = socketPath;
    this.version = health.version;
    this.opts = opts;
    const t = ["tcp"];
    if (health.network?.utp_enabled !== false) t.push("utp");
    if (opts.dht !== false && health.network?.dht_enabled !== false) t.push("dht");
    if (opts.trackers !== false) t.push("trackers");
    t.push("v2");
    if (opts.lsd && health.network?.lsd?.enabled) t.push("lsd");
    if (opts.webSeeds) t.push("webseeds");
    this.transports = t;
  }

  private buildSettings(extra?: {
    webSeeds?: boolean;
    trackerTiers?: string[][];
  }): Record<string, unknown> {
    const settings: Record<string, unknown> = {
      dht: this.opts.dht ?? true,
      trackers: this.opts.trackers !== false,
      announce_all_tiers: true,
      web_seeds: Boolean(extra?.webSeeds ?? this.opts.webSeeds ?? false),
    };
    if (this.opts.uploadLimit !== undefined && this.opts.uploadLimit > 0) {
      settings.upload_limit = Math.floor(this.opts.uploadLimit);
    }
    if (this.opts.downloadLimit !== undefined && this.opts.downloadLimit > 0) {
      settings.download_limit = Math.floor(this.opts.downloadLimit);
    }
    if (extra?.trackerTiers && extra.trackerTiers.length > 0) {
      settings.tracker_tiers = extra.trackerTiers;
    }
    return settings;
  }

  private createLiveSession(
    id: string,
    infoHash: string,
    initial: Progress,
    owned: boolean,
    cleanupDir: string | null,
    onProgress?: (p: Progress) => void,
  ): SeedSession {
    let latest = initial;
    let stopped = false;

    const timer = setInterval(() => {
      if (stopped) return;
      void spillRpc<SpillTorrentView>(this.socketPath, { op: "get", id })
        .then((view) => {
          if (stopped) return;
          latest = progressOf(view);
          onProgress?.(latest);
        })
        .catch(() => {
          /* ignore transient poll error */
        });
    }, SEED_STATS_POLL_MS);
    timer.unref?.();

    const session: SeedSession = {
      infoHash,
      stats: () => latest,
      stop: async () => {
        if (stopped) return;
        stopped = true;
        clearInterval(timer);
        this.sessions.delete(session);
        if (owned) {
          try {
            await spillRpc(this.socketPath, { op: "remove", id, delete_payload: false });
          } catch {
            /* ignore if already removed */
          }
        }
        if (cleanupDir) {
          await rm(cleanupDir, { recursive: true, force: true }).catch(() => {});
        }
      },
    };
    this.sessions.add(session);
    return session;
  }

  private async applyFileSelection(id: string, selectSet: Set<string>): Promise<SpillFileEntry[]> {
    const res = await spillRpc<SpillFilesResponse>(this.socketPath, { op: "files", id });
    const priorities = res.files.map((f) =>
      f.padding ? "skip" : selectSet.has(f.path) ? "normal" : "skip",
    );
    await spillRpc(this.socketPath, {
      op: "set",
      id,
      values: { file_priorities: priorities },
    });
    return res.files;
  }

  async fetch(opts: FetchOptions): Promise<FetchResult> {
    const metadataTimeoutMs = opts.metadataTimeoutMs ?? 30_000;
    const stallTimeoutMs = opts.stallTimeoutMs ?? 60_000;
    const selectSet =
      opts.selectFiles && opts.selectFiles.length > 0 ? new Set(opts.selectFiles) : null;
    const absDir = path.resolve(opts.dir);
    await mkdir(absDir, { recursive: true });
    const stageDir = await createStageDir(absDir);

    let id: string | null = null;
    let owned = false;
    let selectionApplied = !selectSet;
    let lastProgress: Progress = {
      downloaded: 0,
      total: 0,
      progress: 0,
      uploaded: 0,
      peers: 0,
      downloadSpeed: 0,
      uploadSpeed: 0,
    };

    const cleanupOnAbort = async () => {
      if (id && owned) {
        try {
          await spillRpc(this.socketPath, { op: "remove", id, delete_payload: false });
        } catch {
          /* ignore */
        }
      }
      await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    };

    try {
      const meta = opts.torrent ? parseTorrentMeta(opts.torrent) : null;
      const trackerTiers = meta ? mergeTrackerTiers(meta.trackerTiers, opts.announce) : undefined;
      const addReq: Record<string, unknown> = {
        op: "add",
        output_dir: stageDir,
        paused: Boolean(opts.torrent && selectSet),
        settings: this.buildSettings({
          webSeeds: Boolean(this.opts.webSeeds && opts.webSeeds && opts.webSeeds.length > 0),
          trackerTiers,
        }),
      };
      if (opts.torrent) {
        addReq.metainfo = opts.torrent.toString("base64");
      } else {
        addReq.magnet = appendMagnetTrackers(opts.magnet, opts.announce);
      }

      const added = await spillRpc<{ id: string }>(this.socketPath, addReq);
      id = added.id;
      owned = true;

      if (opts.torrent && selectSet) {
        await this.applyFileSelection(id, selectSet);
        selectionApplied = true;
        await spillRpc(this.socketPath, { op: "resume", id });
      }

      const startedAt = Date.now();
      let lastBytes = -1;
      let lastChange = startedAt;
      let metadataSeen = Boolean(opts.torrent);
      let view: SpillTorrentView;

      while (true) {
        view = await spillRpc<SpillTorrentView>(this.socketPath, { op: "get", id });
        lastProgress = progressOf(view);
        opts.onProgress?.(lastProgress);

        if (view.last_error) {
          await cleanupOnAbort();
          return {
            infoHash: view.v1 ?? view.v2 ?? id,
            name: view.name ?? undefined,
            complete: false,
            reason: "error",
            error: view.last_error,
            files: [],
            stats: lastProgress,
          };
        }

        if (!view.metadata_ready) {
          if (Date.now() - startedAt > metadataTimeoutMs) {
            await cleanupOnAbort();
            return {
              infoHash: view.v1 ?? view.v2 ?? id,
              name: view.name ?? undefined,
              complete: false,
              reason: "metadata-timeout",
              files: [],
              stats: lastProgress,
            };
          }
          await sleep(POLL_INTERVAL_MS);
          continue;
        }

        if (!metadataSeen) {
          metadataSeen = true;
          lastChange = Date.now();
        }

        if (!selectionApplied && selectSet) {
          await this.applyFileSelection(id, selectSet);
          selectionApplied = true;
          lastChange = Date.now();
          await sleep(POLL_INTERVAL_MS);
          continue;
        }

        if (view.completed) {
          break;
        }

        if (lastProgress.downloaded !== lastBytes) {
          lastBytes = lastProgress.downloaded;
          lastChange = Date.now();
        } else if (Date.now() - lastChange > stallTimeoutMs) {
          await cleanupOnAbort();
          return {
            infoHash: view.v1 ?? view.v2 ?? id,
            name: view.name ?? undefined,
            complete: false,
            reason: "stalled",
            files: [],
            stats: lastProgress,
          };
        }

        await sleep(POLL_INTERVAL_MS);
      }

      const filesRes = await spillRpc<SpillFilesResponse>(this.socketPath, { op: "files", id });
      const payloadFiles: EngineFile[] = filesRes.files
        .filter((f) => !f.padding)
        .map((f) => ({ path: f.path, length: f.length }));

      let torrentBuf = opts.torrent;
      if (!torrentBuf) {
        try {
          const exported = await spillRpc<SpillExportResponse>(this.socketPath, { op: "export", id });
          torrentBuf = Buffer.from(exported.metainfo, "base64");
        } catch {
          /* export is best-effort */
        }
      }

      const infoHash = view.v1 ?? view.v2 ?? id;

      if (opts.seed) {
        // Hardlink verified files into targetDir so spill keeps seeding stageDir
        // with zero extra disk bytes and zero re-hashing.
        await materializeFiles(filesRes.files, absDir, "hardlink", selectSet);
        const session = this.createLiveSession(
          id,
          infoHash,
          lastProgress,
          owned,
          stageDir,
          opts.onProgress,
        );
        return {
          infoHash,
          name: view.name ?? undefined,
          complete: true,
          files: payloadFiles,
          torrent: torrentBuf,
          stats: lastProgress,
          session,
        };
      }

      // Remove from spill first so FDs are released before atomic rename into targetDir.
      await spillRpc(this.socketPath, { op: "remove", id, delete_payload: false });
      owned = false;
      await materializeFiles(filesRes.files, absDir, "move", selectSet);
      await rm(stageDir, { recursive: true, force: true }).catch(() => {});
      await listEmptyDirCleanup(stageDir);

      return {
        infoHash,
        name: view.name ?? undefined,
        complete: true,
        files: payloadFiles,
        torrent: torrentBuf,
        stats: lastProgress,
      };
    } catch (err) {
      await cleanupOnAbort();
      return {
        infoHash: opts.torrent ? infoHashesOf(opts.torrent).v1 : "",
        complete: false,
        reason: "error",
        error: err instanceof Error ? err.message : String(err),
        files: [],
        stats: lastProgress,
      };
    }
  }

  async seed(
    opts: SeedOptions,
  ): Promise<SeedSession & { complete: boolean; missingPieces: number }> {
    const meta = parseTorrentMeta(opts.torrent);
    const infoHash = meta.isV2Only ? meta.v2 : meta.v1;
    const emptySession = (missingPieces: number) => ({
      infoHash,
      stats: (): Progress => ({
        downloaded: 0,
        total: meta.files.reduce((s, f) => s + f.length, 0),
        progress: 0,
        uploaded: 0,
        peers: 0,
        downloadSpeed: 0,
        uploadSpeed: 0,
      }),
      stop: async () => {},
      complete: false,
      missingPieces,
    });

    // Pre-check file sizes so spill's Destination::Open always takes the read-only
    // seed-adoption path and never creates .part files in an incomplete directory.
    const precheck = await checkManifestSizes(opts.dir, meta);
    if (!precheck.ok) {
      return emptySession(precheck.missingPieces);
    }

    const { outputDir, cleanupDir } = await stageSeedOutputDir(opts.dir, meta);
    const trackerTiers = mergeTrackerTiers(meta.trackerTiers, opts.announce);
    let id: string | null = null;
    let owned = false;

    const cleanup = async () => {
      if (id && owned) {
        try {
          await spillRpc(this.socketPath, { op: "remove", id, delete_payload: false });
        } catch {
          /* ignore */
        }
      }
      if (cleanupDir) {
        await rm(cleanupDir, { recursive: true, force: true }).catch(() => {});
      }
    };

    try {
      try {
        const added = await spillRpc<{ id: string }>(this.socketPath, {
          op: "add",
          metainfo: opts.torrent.toString("base64"),
          output_dir: outputDir,
          settings: this.buildSettings({ trackerTiers }),
        });
        id = added.id;
        owned = true;
      } catch (err) {
        if (err instanceof SpillRpcError && err.code === 2 && /already exists/i.test(err.message)) {
          id = infoHash;
          owned = false;
          // Pre-existing torrent in spill; drop our unused staging dir immediately.
          if (cleanupDir) {
            await rm(cleanupDir, { recursive: true, force: true }).catch(() => {});
          }
        } else {
          throw err;
        }
      }

      const deadline = Date.now() + SEED_VERIFY_TIMEOUT_MS;
      while (Date.now() < deadline) {
        const view = await spillRpc<SpillTorrentView>(this.socketPath, { op: "get", id });
        if (view.state === "seeding" || view.completed) {
          const progress = progressOf(view);
          const session = this.createLiveSession(
            view.id,
            view.v1 ?? view.v2 ?? infoHash,
            progress,
            owned,
            owned ? cleanupDir : null,
            opts.onProgress,
          );
          return { ...session, complete: true, missingPieces: 0 };
        }
        if (view.last_error || view.state === "paused" || view.state === "downloading") {
          const totalBytes = Number(view.total_bytes ?? 0);
          const verifiedBytes = Number(view.verified_bytes ?? 0);
          const missingBytes = Math.max(1, totalBytes - verifiedBytes);
          const missingPieces = Math.max(1, Math.ceil(missingBytes / meta.pieceLength));
          await cleanup();
          return emptySession(missingPieces);
        }
        await sleep(POLL_INTERVAL_MS);
      }

      await cleanup();
      throw new Error(`spill seed verification timed out after ${SEED_VERIFY_TIMEOUT_MS / 1000}s`);
    } catch (err) {
      await cleanup();
      throw err;
    }
  }

  async scrape(infoHash: string, trackers: string[]): Promise<ScrapeCountsResult> {
    const [r] = await scrapeSwarms([{ infoHash, trackers }]);
    return { seeders: r.seeders, leechers: r.leechers, completed: r.completed };
  }

  async destroy(): Promise<void> {
    const active = [...this.sessions];
    for (const s of active) {
      await s.stop();
    }
  }
}

export async function createSpillEngine(opts: EngineOptions = {}): Promise<SpillEngine> {
  const socketPath = resolveSpillSocket(opts.spillSocket);
  const health = await spillRpc<SpillHealth>(socketPath, { op: "health" });
  if (!health?.version) {
    throw new Error(`spill daemon at ${socketPath} returned no version in health response`);
  }
  if (!isVersionAtLeast(health.version, MIN_SPILL_VERSION)) {
    throw new Error(
      `spill ${health.version} at ${socketPath} is too old; require spill >= ${MIN_SPILL_VERSION}`,
    );
  }
  return new SpillEngine(socketPath, health, opts);
}
