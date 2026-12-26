/**
 * nf cross-seed [--auto] [--dir <path>]... [--staging-dir <path>] [--dry-run]
 *               [--watch <dur> | --daemon] [--filter substr] [--type model|dataset]
 *               [--limit N] [--author npub]... [--relay ws://...] [--tracker url]...
 *               [--no-dht] [--seed-ratio N | --seed-time 1h]
 *
 * Cross-seed local AI weights from ANY store by SHA-256 with ZERO extra disk:
 *   1. Auto-discovers Hugging Face (~/.cache/huggingface/hub), Ollama
 *      (~/.ollama/models/blobs), LM Studio (~/.lmstudio/models, ~/.cache/lm-studio/models),
 *      ModelScope (~/.cache/modelscope/hub), plus any custom --dir <nas> directories.
 *   2. Pre-filters local files by exact byte size against kind-2003 per-file
 *      (size, sha256) tags from relays — skipping unrelated files in O(1).
 *      Ollama `sha256-<hex>` blobs match by filename first, then are piece-verified
 *      by matchTorrent() before announcing.
 *   3. Stages matched swarms as 0-byte symlink trees under
 *      ~/.local/share/nostrface/cross-seed/<infohash>/ pointing straight at the
 *      original bytes on disk, verifies BEP-52 hybrid infohashes, and seeds all
 *      matched swarms concurrently on one shared BitTorrent engine.
 *   4. Optional --watch <dur> (or --daemon = 30m) periodically rescans for newly
 *      downloaded weights and hot-adds them without restarting existing seeders.
 */

import { link, lstat, mkdir, readdir, realpath, symlink, stat, unlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  RelayPool,
  parseModelEvent,
  sha256File,
  type ModelType,
  type ParsedModelEvent,
} from "@nostrface/core/node";

import { nip19 } from "nostr-tools";
import { type SeedPolicy } from "./download.js";
import {
  loadEngine,
  type EngineFactory,
  type EngineOptions,
  type SeedSession,
  type TorrentEngine,
} from "./engine/index.js";
import { safeJoin } from "./engine/store.js";
import { matchTorrent } from "./seed.js";
import {
  loadCliSocialGraph,
  type CliSocialGraph,
  type CliSocialGraphOptions,
  type LiveRootSubscriptionHandle,
} from "./social-graph.js";

export type StoreKind = "huggingface" | "ollama" | "lmstudio" | "modelscope" | "openagents" | "custom";

export interface ScanRoot {
  kind: StoreKind;
  dir: string;
}

export interface LocalMatchedFile {
  absPath: string;
  size: number;
  sha256: string;
  source: StoreKind;
  fastHash: boolean;
}

export interface CrossSeedInput {
  /** Auto-discover default HF / Ollama / LM Studio / ModelScope directories. */
  auto?: boolean;
  /** Extra directories to scan (e.g. NAS mounts, custom GGUF folders). */
  dirs?: string[];
  /** Where to create 0-byte symlink trees (default: ~/.local/share/nostrface/cross-seed). */
  stagingDir?: string;
  relays: string[];
  dryRun?: boolean;
  filter?: string;
  type?: ModelType;
  limit?: number;
  authors?: string[];
  wot?: CliSocialGraphOptions;
  socialGraph?: CliSocialGraph | null;
  trackers?: string[];
  /** Periodic rescan interval in ms (watch / daemon mode). */
  watchIntervalMs?: number;
  policy?: SeedPolicy;
  engineOptions?: EngineOptions;
  engineFactory?: EngineFactory;
  log?: (s: string) => void;
  /** test hook: override auto-discovered stores */
  defaultRoots?: ScanRoot[];
  /** optional callback invoked once the daemon is ready, returning an imperative rescan trigger */
  onRescanReady?: (rescan: () => Promise<void>) => void;
  /** test hook: resolves when seeding should stop */
  seedStop?: Promise<void>;
}

export interface CrossSeedMatchResult {
  modelId: string;
  type: ModelType;
  infoHash: string;
  infoHashV2?: string;
  eventId: string;
  totalSize: number;
  fileCount: number;
  sources: StoreKind[];
  stagingDir?: string;
  status: "seeding" | "would-seed" | "mismatch" | "error";
  reason?: string;
}

export interface ScanSummary {
  rootsScanned: ScanRoot[];
  filesVisited: number;
  filesSizeMatched: number;
  filesHashed: number;
  ollamaFastMatches: number;
  uniqueHashesFound: number;
}

/** Default staging root for 0-byte cross-seed symlink trees. */
export function defaultStagingRoot(): string {
  const xdgData = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return path.join(xdgData, "nostrface", "cross-seed");
}

/** Discover default local AI model stores that exist on disk. */
export function discoverDefaultModelDirs(): ScanRoot[] {
  const home = os.homedir();
  const xdgCache = process.env.XDG_CACHE_HOME || path.join(home, ".cache");

  const candidates: ScanRoot[] = [];

  // Hugging Face Hub
  const hfDir = process.env.HF_HUB_CACHE
    ? path.resolve(process.env.HF_HUB_CACHE)
    : process.env.HF_HOME
      ? path.join(path.resolve(process.env.HF_HOME), "hub")
      : path.join(xdgCache, "huggingface", "hub");
  candidates.push({ kind: "huggingface", dir: hfDir });

  // Ollama blobs
  if (process.env.OLLAMA_MODELS) {
    candidates.push({ kind: "ollama", dir: path.join(path.resolve(process.env.OLLAMA_MODELS), "blobs") });
  }
  candidates.push({ kind: "ollama", dir: path.join(home, ".ollama", "models", "blobs") });
  candidates.push({ kind: "ollama", dir: "/usr/share/ollama/.ollama/models/blobs" });

  // LM Studio
  candidates.push({ kind: "lmstudio", dir: path.join(home, ".lmstudio", "models") });
  candidates.push({ kind: "lmstudio", dir: path.join(xdgCache, "lm-studio", "models") });

  // ModelScope
  const msBase = process.env.MODELSCOPE_CACHE
    ? path.resolve(process.env.MODELSCOPE_CACHE)
    : path.join(xdgCache, "modelscope");
  candidates.push({ kind: "modelscope", dir: path.join(msBase, "hub") });

  // OpenAgents
  candidates.push({ kind: "openagents", dir: path.join(home, ".openagents", "models") });

  const seen = new Set<string>();
  const existing: ScanRoot[] = [];
  for (const c of candidates) {
    const resolved = path.resolve(c.dir);
    if (seen.has(resolved)) continue;
    if (!existsSync(resolved)) continue;
    seen.add(resolved);
    existing.push({ kind: c.kind, dir: resolved });
  }
  return existing;
}

const SKIP_DIRS = new Set([".git", ".locks", "node_modules", "__pycache__", ".Trash"]);
const SKIP_SUFFIXES = [".incomplete", ".part", ".lock", ".tmp", ".downloading"];
const OLLAMA_BLOB_RE = /^sha256[-:]([0-9a-f]{64})$/i;

function normalizeAuthorKey(a: string): string {
  const s = a.trim();
  if (/^npub1[0-9a-z]+$/i.test(s)) {
    const dec = nip19.decode(s);
    if (dec.type === "npub" && typeof dec.data === "string") return dec.data.toLowerCase();
  }
  return s.toLowerCase();
}

/** Deduplicate parsed kind-2003 events by infoHashHex, filtered by user criteria & WoT. */
export function filterEligibleEvents(
  events: ParsedModelEvent[],
  opts: {
    type?: ModelType;
    filter?: string;
    authors?: string[];
    socialGraph?: CliSocialGraph | null;
  } = {},
): ParsedModelEvent[] {
  const authorSet = new Set((opts.authors ?? []).map(normalizeAuthorKey));
  const sg = authorSet.size > 0 ? null : (opts.socialGraph ?? null);
  const filterLower = opts.filter?.trim().toLowerCase();

  const byHash = new Map<string, ParsedModelEvent>();
  for (const ev of events) {
    if (authorSet.size > 0 && !authorSet.has(ev.event.pubkey.toLowerCase())) continue;
    if (sg && sg.shouldHideAuthor(ev.event.pubkey)) continue;
    if (opts.type && ev.type !== opts.type) continue;
    if (
      filterLower &&
      !ev.modelId.toLowerCase().includes(filterLower) &&
      !ev.title.toLowerCase().includes(filterLower) &&
      !ev.infoHashHex.toLowerCase().includes(filterLower) &&
      !(ev.oapContentId && ev.oapContentId.toLowerCase().includes(filterLower))
    ) {
      continue;
    }
    // Must have at least one file and every file must carry a valid size + 64-hex sha256
    if (ev.files.length === 0) continue;
    if (
      !ev.files.every(
        (f) =>
          Number.isFinite(f.size) &&
          f.size > 0 &&
          typeof f.sha256 === "string" &&
          /^[0-9a-f]{64}$/i.test(f.sha256),
      )
    ) {
      continue;
    }
    // Skip compacted >440 KiB archiver events whose inline file list was truncated
    // (matchTorrent cannot rebuild a full multi-thousand-file .torrent from partial tags).
    const inlineFilesTotal = ev.files.reduce((s, f) => s + f.size, 0);
    if (ev.totalSize > 0 && inlineFilesTotal < ev.totalSize) {
      continue;
    }

    const key = ev.infoHashHex.toLowerCase();
    const prev = byHash.get(key);
    const preferred =
      !prev ||
      (sg
        ? sg.compareAuthors(ev.event.pubkey, ev.event.created_at, prev.event.pubkey, prev.event.created_at) < 0
        : ev.event.created_at > prev.event.created_at);
    if (preferred) {
      byHash.set(key, ev);
    }
  }
  return [...byHash.values()].sort((a, b) => a.modelId.localeCompare(b.modelId));
}

export interface ScanStatLike {
  isDirectory(): boolean;
  isFile(): boolean;
  size: bigint;
  dev: bigint;
  ino: bigint;
  mtimeMs: bigint;
}

/**
 * Walk local model directories and hash ONLY files whose exact byte size appears
 * in the relay catalog's needed file sizes. Deduplicates physical blobs by (dev, ino)
 * (falling back to normalized canonical path when ino === 0n on Windows ReFS/exFAT/SMB)
 * and uses instant filename matching for Ollama `sha256-<hex>` blobs.
 */
export async function scanLocalStoresForHashes(
  roots: ScanRoot[],
  events: ParsedModelEvent[],
  log?: (s: string) => void,
  hashCache?: Map<string, string>,
  statFn: (p: string) => Promise<ScanStatLike> = (p) => stat(p, { bigint: true }),
): Promise<{ byHash: Map<string, LocalMatchedFile>; summary: ScanSummary }> {
  const neededHashesBySize = new Map<number, Set<string>>();
  for (const ev of events) {
    for (const f of ev.files) {
      let set = neededHashesBySize.get(f.size);
      if (!set) {
        set = new Set();
        neededHashesBySize.set(f.size, set);
      }
      set.add(f.sha256!.toLowerCase());
    }
  }

  const byHash = new Map<string, LocalMatchedFile>();
  const summary: ScanSummary = {
    rootsScanned: roots,
    filesVisited: 0,
    filesSizeMatched: 0,
    filesHashed: 0,
    ollamaFastMatches: 0,
    uniqueHashesFound: 0,
  };

  if (neededHashesBySize.size === 0 || roots.length === 0) {
    return { byHash, summary };
  }

  const visitedDirs = new Set<string>();
  const visitedInodes = new Set<string>();

  async function walk(dir: string, kind: StoreKind): Promise<void> {
    let realDir: string;
    try {
      realDir = await realpath(dir);
    } catch {
      return;
    }
    const dirKey = process.platform === "win32" ? realDir.toLowerCase() : realDir;
    if (visitedDirs.has(dirKey)) return;
    visitedDirs.add(dirKey);

    let ents;
    try {
      ents = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const ent of ents) {
      if (SKIP_DIRS.has(ent.name)) continue;
      const abs = path.join(dir, ent.name);

      if (ent.isDirectory()) {
        await walk(abs, kind);
        continue;
      }

      if (SKIP_SUFFIXES.some((suf) => ent.name.endsWith(suf))) continue;

      let st: ScanStatLike;
      try {
        st = await statFn(abs);
      } catch {
        continue; // broken symlink or permission error
      }

      if (st.isDirectory()) {
        await walk(abs, kind);
        continue;
      }
      if (!st.isFile()) continue;

      summary.filesVisited++;
      const fileSize = Number(st.size);
      const wantSet = neededHashesBySize.get(fileSize);
      if (!wantSet) continue;

      // Resolve canonical target path so staged symlinks don't chain through ephemeral links
      // and so ino === 0n filesystems (ReFS/exFAT/SMB on Windows) deduplicate by path, never "${dev}:0".
      let targetPath = abs;
      try {
        targetPath = await realpath(abs);
      } catch {
        /* keep abs */
      }

      const normTarget = process.platform === "win32" ? targetPath.toLowerCase() : targetPath;
      const inodeKey = st.ino !== 0n ? `ino:${st.dev}:${st.ino}` : `path:${normTarget}`;
      if (visitedInodes.has(inodeKey)) continue;
      visitedInodes.add(inodeKey);

      summary.filesSizeMatched++;

      // Fast path for Ollama content-addressed blobs: sha256-<64hex>
      const ollamaMatch = ent.name.match(OLLAMA_BLOB_RE);
      if (ollamaMatch) {
        const candidateHash = ollamaMatch[1].toLowerCase();
        if (wantSet.has(candidateHash) && !byHash.has(candidateHash)) {
          byHash.set(candidateHash, {
            absPath: targetPath,
            size: fileSize,
            sha256: candidateHash,
            source: kind === "custom" ? "ollama" : kind,
            fastHash: true,
          });
          summary.ollamaFastMatches++;
        }
        continue;
      }

      // Skip hashing if every needed hash for this file size is already satisfied
      let allSatisfied = true;
      for (const h of wantSet) {
        if (!byHash.has(h)) {
          allSatisfied = false;
          break;
        }
      }
      if (allSatisfied) continue;

      try {
        const cacheKey = `${inodeKey}:${fileSize}:${st.mtimeMs}`;
        let digest = hashCache?.get(cacheKey);
        if (!digest) {
          log?.(`cross-seed: hashing ${path.basename(abs)} (${fileSize} B)…\n`);
          digest = (await sha256File(targetPath)).toLowerCase();
          hashCache?.set(cacheKey, digest);
          summary.filesHashed++;
        }
        if (wantSet.has(digest) && !byHash.has(digest)) {
          byHash.set(digest, {
            absPath: targetPath,
            size: fileSize,
            sha256: digest,
            source: kind,
            fastHash: false,
          });
        }
      } catch {
        /* unreadable file */
      }
    }
  }

  for (const root of roots) {
    await walk(root.dir, root.kind);
  }

  summary.uniqueHashesFound = byHash.size;
  return { byHash, summary };
}

/**
 * Materialize a 0-byte symlink (or NTFS hardlink fallback on unprivileged Windows)
 * staging tree for a matched kind-2003 event so BitTorrent can seed the exact
 * torrent layout without copying any model bytes.
 */
export async function stageCrossSeedSymlinks(
  stagingRoot: string,
  event: ParsedModelEvent,
  byHash: Map<string, LocalMatchedFile>,
  fsOps: {
    symlink?: (target: string, path: string) => Promise<void>;
    link?: (existingPath: string, newPath: string) => Promise<void>;
  } = {},
): Promise<string> {
  const doSymlink = fsOps.symlink ?? ((target: string, dst: string) => symlink(target, dst));
  const doLink = fsOps.link ?? ((src: string, dst: string) => link(src, dst));
  const swarmDir = path.join(path.resolve(stagingRoot), event.infoHashHex.toLowerCase());
  await mkdir(swarmDir, { recursive: true });

  for (const f of event.files) {
    const local = byHash.get(f.sha256!.toLowerCase());
    if (!local) throw new Error(`cross-seed: missing matched file for ${f.name}`);
    const linkPath = safeJoin(swarmDir, f.name);
    if (!linkPath) throw new Error(`cross-seed: unsafe file path in event: ${f.name}`);
    await mkdir(path.dirname(linkPath), { recursive: true });
    // Replace existing symlink or previously staged hardlink; refuse arbitrary unrelated files
    let alreadyLinked = false;
    try {
      const lst = await lstat(linkPath, { bigint: true });
      if (lst.isSymbolicLink()) {
        await unlink(linkPath);
      } else if (lst.isFile()) {
        const localSt = await stat(local.absPath, { bigint: true }).catch(() => null);
        const samePhysicalFile =
          localSt !== null &&
          lst.ino !== 0n &&
          lst.dev === localSt.dev &&
          lst.ino === localSt.ino &&
          Number(lst.size) === local.size;
        if (samePhysicalFile) {
          alreadyLinked = true;
        } else if (
          lst.nlink > 1n ||
          (localSt !== null && lst.dev === localSt.dev && Number(lst.size) === local.size)
        ) {
          await unlink(linkPath);
        } else {
          throw new Error(`cross-seed: refusing to overwrite non-symlink at ${linkPath}`);
        }
      } else {
        throw new Error(`cross-seed: refusing to overwrite non-symlink at ${linkPath}`);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    if (alreadyLinked) continue;

    try {
      await doSymlink(local.absPath, linkPath);
    } catch (err) {
      const symCode = (err as NodeJS.ErrnoException).code;
      if (symCode === "EPERM" || symCode === "EACCES" || symCode === "ENOSYS") {
        try {
          await doLink(local.absPath, linkPath);
        } catch (linkErr) {
          if ((linkErr as NodeJS.ErrnoException).code === "EXDEV") {
            throw new Error(
              `cross-seed: cannot stage ${local.absPath} -> ${linkPath} across drives without symlink privileges (EXDEV after ${symCode}); pass --staging-dir on the same drive as your model store or enable Windows Developer Mode`,
            );
          }
          throw linkErr;
        }
      } else {
        throw err;
      }
    }
  }

  return swarmDir;
}

/** Find all events whose full file list is present in `byHash`. */
export function matchCompleteSwarms(
  events: ParsedModelEvent[],
  byHash: Map<string, LocalMatchedFile>,
  limit?: number,
): { event: ParsedModelEvent; sources: StoreKind[] }[] {
  const matched: { event: ParsedModelEvent; sources: StoreKind[] }[] = [];
  for (const ev of events) {
    const sources = new Set<StoreKind>();
    let complete = true;
    for (const f of ev.files) {
      const m = byHash.get(f.sha256!.toLowerCase());
      if (!m || m.size !== f.size) {
        complete = false;
        break;
      }
      sources.add(m.source);
    }
    if (complete) {
      matched.push({ event: ev, sources: [...sources] });
      if (limit && matched.length >= limit) break;
    }
  }
  return matched;
}

async function fetchRelayEvents(relays: string[]): Promise<{ events: ParsedModelEvent[]; connected: number }> {
  if (relays.length === 0) return { events: [], connected: 0 };
  const pool = new RelayPool(relays, { timeoutMs: 30_000 });
  try {
    try {
      await pool.connect();
    } catch {
      /* partial */
    }
    const connected = pool.connectedRelays.length;
    if (connected === 0) return { events: [], connected: 0 };
    const raw = await pool.query({ kinds: [2003], limit: 5000 });
    const parsed = raw
      .map((e) => parseModelEvent(e))
      .filter((p): p is ParsedModelEvent => p !== null);
    return { events: parsed, connected };
  } finally {
    pool.close();
  }
}

function buildScanRoots(input: CrossSeedInput): ScanRoot[] {
  const roots: ScanRoot[] = [];
  const seen = new Set<string>();
  const add = (r: ScanRoot) => {
    const resolved = path.resolve(r.dir);
    if (seen.has(resolved)) return;
    if (!existsSync(resolved)) return;
    seen.add(resolved);
    roots.push({ kind: r.kind, dir: resolved });
  };

  const wantAuto = input.auto || !input.dirs || input.dirs.length === 0;
  if (wantAuto) {
    const defaults = input.defaultRoots ?? discoverDefaultModelDirs();
    for (const r of defaults) add(r);
  }
  for (const d of input.dirs ?? []) {
    add({ kind: "custom", dir: d });
  }
  return roots;
}

export async function runCrossSeed(
  input: CrossSeedInput,
  write: (s: string) => void = (s) => process.stdout.write(s),
): Promise<number> {
  const stagingRoot = path.resolve(input.stagingDir ?? defaultStagingRoot());
  const roots = buildScanRoots(input);

  if (roots.length === 0) {
    write(
      JSON.stringify(
        {
          ok: true,
          rootsScanned: [],
          matchedCount: 0,
          seedingCount: 0,
          results: [],
          message: "no local model stores found; pass --dir <path> to scan custom folders",
        },
        null,
        2,
      ) + "\n",
    );
    return 0;
  }

  input.log?.(
    `cross-seed: scanning ${roots.length} store(s): ${roots.map((r) => `${r.kind}:${r.dir}`).join(", ")}\n`,
  );

  // Load Nostr Social Graph for WoT filtering (skipped when explicit --author list is given)
  const hasExplicitAuthors = Boolean(input.authors && input.authors.length > 0);
  const socialGraph =
    input.socialGraph !== undefined
      ? input.socialGraph
      : hasExplicitAuthors
        ? null
        : await loadCliSocialGraph({ relays: input.relays, log: input.log, ...input.wot });

  // Persistent in-process caches across watch/daemon rescans so unchanged files are
  // never re-hashed and unchanged mismatched swarms never re-enter a multi-GB verify loop.
  const fileHashCache = new Map<string, string>();
  const failedSwarmFingerprints = new Map<string, string>();

  const fingerprintFor = (event: ParsedModelEvent, byHash: Map<string, LocalMatchedFile>): string =>
    event.files
      .map((f) => {
        const local = f.sha256 ? byHash.get(f.sha256.toLowerCase()) : undefined;
        return `${f.name}:${local?.absPath ?? ""}:${local?.size ?? 0}`;
      })
      .join("|");

  const scanOnce = async (
    alreadyActive: Set<string>,
  ): Promise<{
    summary: ScanSummary;
    results: CrossSeedMatchResult[];
    readyToSeed: {
      event: ParsedModelEvent;
      stagingDir: string;
      torrent: Buffer;
      trackers: string[];
      sources: StoreKind[];
      fingerprint: string;
    }[];
  }> => {
    const { events: relayEvents } = await fetchRelayEvents(input.relays);
    const eligible = filterEligibleEvents(relayEvents, {
      type: input.type,
      filter: input.filter,
      authors: input.authors,
      socialGraph,
    }).filter((e) => !alreadyActive.has(e.infoHashHex.toLowerCase()));

    const { byHash, summary } = await scanLocalStoresForHashes(
      roots,
      eligible,
      input.log,
      fileHashCache,
    );
    const matched = matchCompleteSwarms(eligible, byHash, input.limit);

    const results: CrossSeedMatchResult[] = [];
    const readyToSeed: {
      event: ParsedModelEvent;
      stagingDir: string;
      torrent: Buffer;
      trackers: string[];
      sources: StoreKind[];
      fingerprint: string;
    }[] = [];

    for (const { event, sources } of matched) {
      const hashKey = event.infoHashHex.toLowerCase();
      const fp = fingerprintFor(event, byHash);
      if (failedSwarmFingerprints.get(hashKey) === fp) {
        continue;
      }

      if (input.dryRun) {
        results.push({
          modelId: event.modelId,
          type: event.type,
          infoHash: event.infoHashHex,
          infoHashV2: event.infoHashV2,
          eventId: event.event.id,
          totalSize: event.totalSize,
          fileCount: event.files.length,
          sources,
          status: "would-seed",
        });
        continue;
      }

      try {
        const swarmDir = await stageCrossSeedSymlinks(stagingRoot, event, byHash);
        input.log?.(`cross-seed: verifying BEP-52 hybrid torrent for ${event.modelId}…\n`);
        const { match } = await matchTorrent(swarmDir, event);
        if (!match) {
          failedSwarmFingerprints.set(hashKey, fp);
          results.push({
            modelId: event.modelId,
            type: event.type,
            infoHash: event.infoHashHex,
            infoHashV2: event.infoHashV2,
            eventId: event.event.id,
            totalSize: event.totalSize,
            fileCount: event.files.length,
            sources,
            stagingDir: swarmDir,
            status: "mismatch",
            reason: "rebuilt torrent infohash did not match event (non-default piece length or torrent name)",
          });
          continue;
        }
        if (match.matchedBy === "rebuild") {
          try {
            await writeFile(path.join(swarmDir, `${event.infoHashHex.toLowerCase()}.torrent`), match.torrent);
          } catch {
            /* cache write is best-effort */
          }
        }
        const trackers = [...new Set([...(event.trackers ?? []), ...(input.trackers ?? [])])];
        readyToSeed.push({
          event,
          stagingDir: swarmDir,
          torrent: match.torrent,
          trackers,
          sources,
          fingerprint: fp,
        });
        results.push({
          modelId: event.modelId,
          type: event.type,
          infoHash: event.infoHashHex,
          infoHashV2: event.infoHashV2,
          eventId: event.event.id,
          totalSize: event.totalSize,
          fileCount: event.files.length,
          sources,
          stagingDir: swarmDir,
          status: "seeding",
        });
      } catch (err) {
        failedSwarmFingerprints.set(hashKey, fp);
        results.push({
          modelId: event.modelId,
          type: event.type,
          infoHash: event.infoHashHex,
          infoHashV2: event.infoHashV2,
          eventId: event.event.id,
          totalSize: event.totalSize,
          fileCount: event.files.length,
          sources,
          status: "error",
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return { summary, results, readyToSeed };
  };

  const activeHashes = new Set<string>();
  const initial = await scanOnce(activeHashes);

  if (input.dryRun || (initial.readyToSeed.length === 0 && !input.watchIntervalMs)) {
    write(
      JSON.stringify(
        {
          ok: true,
          dryRun: Boolean(input.dryRun),
          stagingRoot,
          scan: initial.summary,
          matchedCount: initial.results.length,
          seedingCount: 0,
          results: initial.results,
        },
        null,
        2,
      ) + "\n",
    );
    return 0;
  }

  const loaded = await loadEngine(input.engineOptions, input.engineFactory);
  if (!loaded.engine) {
    write(
      JSON.stringify({
        ok: false,
        error: `torrent engine unavailable: ${loaded.error}`,
        scan: initial.summary,
        results: initial.results,
      }) + "\n",
    );
    return 1;
  }

  const engine: TorrentEngine = loaded.engine;
  const sessions: { session: SeedSession; infoHash: string; totalSize: number }[] = [];

  const startBatch = async (
    batch: typeof initial.readyToSeed,
    results: CrossSeedMatchResult[],
  ): Promise<number> => {
    let added = 0;
    for (const item of batch) {
      const key = item.event.infoHashHex.toLowerCase();
      if (activeHashes.has(key)) continue;
      const session = await engine.seed({
        torrent: item.torrent,
        dir: item.stagingDir,
        announce: item.trackers,
      });
      if (!session.complete) {
        await session.stop();
        failedSwarmFingerprints.set(key, item.fingerprint);
        const r = results.find((x) => x.infoHash.toLowerCase() === key);
        if (r) {
          r.status = "error";
          r.reason = `${session.missingPieces} missing/corrupt piece(s) in ${item.stagingDir}`;
        }
        continue;
      }
      activeHashes.add(key);
      sessions.push({ session, infoHash: key, totalSize: item.event.totalSize });
      added++;
    }
    return added;
  };

  try {
    await startBatch(initial.readyToSeed, initial.results);

    write(
      JSON.stringify(
        {
          ok: true,
          stagingRoot,
          watchIntervalMs: input.watchIntervalMs ?? null,
          scan: initial.summary,
          matchedCount: initial.results.length,
          seedingCount: sessions.length,
          engine: engine.name,
          transports: engine.transports,
          results: initial.results,
        },
        null,
        2,
      ) + "\n",
    );

    if (sessions.length === 0 && !input.watchIntervalMs) return 0;

    const policy = input.policy ?? {};
    const started = Date.now();
    await new Promise<void>((resolve) => {
      let done = false;
      let timer: NodeJS.Timeout | undefined;
      let poll: NodeJS.Timeout | undefined;
      let watchTimer: NodeJS.Timeout | undefined;
      let liveSub: LiveRootSubscriptionHandle | null = null;
      let scanning = false;
      let rescanQueued = false;

      const finish = () => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        if (poll) clearInterval(poll);
        if (watchTimer) clearInterval(watchTimer);
        liveSub?.stop();
        liveSub = null;
        process.off("SIGINT", finish);
        process.off("SIGTERM", finish);
        resolve();
      };

      const runRescan = async (): Promise<void> => {
        if (done) return;
        if (scanning) {
          rescanQueued = true;
          return;
        }
        scanning = true;
        try {
          do {
            rescanQueued = false;
            if (done) break;
            const next = await scanOnce(activeHashes);
            if (!done && next.readyToSeed.length > 0) {
              const added = await startBatch(next.readyToSeed, next.results);
              if (added > 0) {
                write(
                  JSON.stringify({
                    ok: true,
                    event: "watch-adopted",
                    added,
                    seedingCount: sessions.length,
                    results: next.results,
                  }) + "\n",
                );
              }
            }
          } while (rescanQueued && !done);
        } catch (err) {
          input.log?.(`cross-seed: watch rescan error: ${err instanceof Error ? err.message : String(err)}\n`);
        } finally {
          scanning = false;
        }
      };

      process.on("SIGINT", finish);
      process.on("SIGTERM", finish);
      input.seedStop?.then(finish, finish);

      if (policy.timeMs !== undefined) {
        timer = setTimeout(finish, policy.timeMs);
      }
      if (policy.ratio !== undefined) {
        poll = setInterval(() => {
          if (sessions.length === 0) return;
          const totalAll = Math.max(
            1,
            sessions.reduce((s, x) => s + x.totalSize, 0),
          );
          const uploaded = sessions.reduce((s, x) => s + x.session.stats().uploaded, 0);
          if (uploaded / totalAll >= policy.ratio!) finish();
        }, 500);
      }
      if (
        input.watchIntervalMs !== undefined &&
        input.watchIntervalMs > 0 &&
        socialGraph &&
        socialGraph.source !== "injected" &&
        input.relays.length > 0
      ) {
        liveSub = socialGraph.startLiveRootSubscription(input.relays, {
          noPublicRelays: input.wot?.noPublicRelays,
          persist: true,
          log: input.log,
        });
      }
      if (input.watchIntervalMs !== undefined && input.watchIntervalMs > 0) {
        watchTimer = setInterval(() => {
          void runRescan();
        }, input.watchIntervalMs);
      }
      input.onRescanReady?.(runRescan);
    });

    let totalUploaded = 0;
    for (const s of sessions) {
      totalUploaded += s.session.stats().uploaded;
      await s.session.stop();
    }
    write(
      JSON.stringify({
        ok: true,
        seeded: true,
        swarms: sessions.length,
        uploaded: totalUploaded,
        ms: Date.now() - started,
      }) + "\n",
    );
    return 0;
  } finally {
    await engine.destroy();
  }
}
