#!/usr/bin/env node
/**
 * NostrFace Zero-Disk Hugging Face Archiver + Trending Auto-Archiver Daemon.
 *
 * Streams public Hugging Face models & datasets straight through RAM (O(1) memory,
 * zero disk writes for weights), computes exact BEP-52 hybrid v1+v2 infohashes,
 * BEP-47 piece-aligned padding, per-file SHA-256 + Merkle pieces roots, verifies
 * upstream LFS SHA-256 digests, signs NIP-35 kind:2003 events, and publishes to
 * NostrFace relays.
 *
 * HTTP API (binds 127.0.0.1:7778 by default, proxied via nginx + Cloudflare Worker):
 *   GET  /health            -> { ok, running, queued, completed, trending }
 *   GET  /queue             -> { ok, active, queued, history, stats, trending }
 *   POST /enqueue           -> { url | repo, type?, revision? }
 *
 * Modes:
 *   node scripts/hf-archiver.mjs --self-test
 *   node scripts/hf-archiver.mjs [--host=127.0.0.1] [--port=7778] [--state=/var/lib/nostrface/archiver-queue.json]
 */

import http from "node:http";
import { spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const CORE_DIR = process.env.CORE_DIR || path.join(REPO_ROOT, "packages/core/dist");

const { MerkleFileHasher } = await import(pathToFileURL(path.join(CORE_DIR, "merkle.js")).href);
const { BencodeDict, bencode, bencodeRawString } = await import(
  pathToFileURL(path.join(CORE_DIR, "bencode.js")).href
);
const { compareTorrentPaths, padLength, suggestPieceLength, createHybridTorrent } = await import(
  pathToFileURL(path.join(CORE_DIR, "hybrid.js")).href
);
const { DEFAULT_TRACKERS } = await import(pathToFileURL(path.join(CORE_DIR, "trackers.js")).href);
const {
  createModelEvent,
  detectFormats,
  parseModelEvent,
} = await import(pathToFileURL(path.join(CORE_DIR, "nip35.js")).href);
const { createSwarmHealthEvent } = await import(
  pathToFileURL(path.join(CORE_DIR, "health.js")).href
);
const {
  OAP_LOCATION_EVENT_KIND,
  OAP_MANIFEST_EVENT_KIND,
  computeOapTreeSha256,
} = await import(pathToFileURL(path.join(CORE_DIR, "oap.js")).href);
const { createOapArchiveEvents } = await import(
  pathToFileURL(path.join(CORE_DIR, "oap-records.js")).href
);
const { RelayPool } = await import(pathToFileURL(path.join(CORE_DIR, "relay.js")).href);
const { parseMagnet } = await import(pathToFileURL(path.join(CORE_DIR, "magnet-uri.js")).href);
const {
  isMagnetInput,
  magnetArchiveModelId,
  resolveMagnetMetadata,
  runInMemoryMetadataSelfTest,
  scrapeSwarmCounts,
  validateAiTorrentFiles,
} = await import(pathToFileURL(path.join(__dirname, "magnet-metadata.mjs")).href);
const {
  PUBLIC_SPACE_MAX_BYTES,
  PUBLIC_SPACE_MAX_FILES,
  assertAllowedHfRepo,
  assertPublicUrl,
  fetchHfSpaceMeta,
  findSpaceRecipe,
  isValidNsiteDTag,
  probeDockerStaticSpace,
  safeFetchManualRedirects,
  suggestSpaceDTag,
  syncOneSpace,
} = await import(pathToFileURL(path.join(__dirname, "sync-hf-spaces.mjs")).href);

// Resolve nostr-tools from packages/core (works cleanly under pnpm strict node_modules)
const coreRequire = createRequire(path.join(REPO_ROOT, "packages/core/package.json"));
const { generateSecretKey, nip19, verifyEvent } = coreRequire("nostr-tools");

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
function argVal(prefix, fallback = "") {
  const hit = process.argv.find((a) => a.startsWith(prefix + "="));
  return hit ? hit.slice(prefix.length + 1) : fallback;
}

const DEFAULT_DATA_DIR =
  process.platform === "win32"
    ? path.join(
        process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
        "nostrface",
      )
    : "/var/lib/nostrface";

const WIN32_RENAME_RETRY_DELAYS_MS = [25, 75, 150];
const WIN32_SLEEP_SAB = new Int32Array(new SharedArrayBuffer(4));

export function renameSyncWithWin32Retry(
  src,
  dest,
  platform = process.platform,
  renameFn = renameSync,
) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      renameFn(src, dest);
      return;
    } catch (err) {
      const code = err && err.code;
      const retryable = code === "EPERM" || code === "EACCES" || code === "EBUSY";
      if (platform !== "win32" || !retryable || attempt === 3) {
        throw err;
      }
      try {
        Atomics.wait(WIN32_SLEEP_SAB, 0, 0, WIN32_RENAME_RETRY_DELAYS_MS[attempt]);
      } catch {
        const end = Date.now() + WIN32_RENAME_RETRY_DELAYS_MS[attempt];
        while (Date.now() < end) {
          /* fallback spin */
        }
      }
    }
  }
}

export function isDirectRunEntrypoint(metaUrl, argv1, platform = process.platform) {
  if (!argv1) return false;
  const isWin = platform === "win32";
  const pathImpl = isWin ? path.win32 : path;
  let selfPath;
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
  let entryPath;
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

const HOST = argVal("--host", process.env.ARCHIVER_HOST || "127.0.0.1");
const PORT = Number(argVal("--port", process.env.ARCHIVER_PORT || "7778"));
const STATE_PATH = argVal(
  "--state",
  process.env.ARCHIVER_STATE || path.join(DEFAULT_DATA_DIR, "archiver-queue.json"),
);
const SPACES_STATE_PATH = argVal(
  "--spaces-state",
  process.env.SPACES_STATE || path.join(DEFAULT_DATA_DIR, "hf-spaces-state.json"),
);
const HASH_CACHE_DIR = argVal(
  "--hash-cache",
  process.env.ARCHIVER_HASH_CACHE || path.join(DEFAULT_DATA_DIR, "hash-cache"),
);
const TORRENTS_DIR = argVal(
  "--torrents-dir",
  process.env.ARCHIVER_TORRENTS_DIR || path.join(DEFAULT_DATA_DIR, "torrents"),
);
const SNAPSHOT_URL =
  process.env.ARCHIVER_SNAPSHOT_URL || "http://127.0.0.1:7777/snapshot.json";
const PUBLISH_RELAYS = (
  process.env.ARCHIVER_RELAYS ||
    "ws://127.0.0.1:7777,wss://relay2.nostrface.co,wss://relay3.nostrface.co"
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const FILE_CONCURRENCY = Math.max(1, Math.min(16, Number(process.env.ARCHIVER_CONCURRENCY || "4")));
const RANGE_PREFETCH = Math.max(1, Math.min(16, Number(process.env.ARCHIVER_PREFETCH || "6")));
const RANGE_CHUNK_BYTES = Math.max(1, Number(process.env.ARCHIVER_CHUNK_MB || "16")) * 1024 * 1024;
const HASH_WORKER_COUNT = Math.max(
  0,
  Math.min(8, Number(process.env.ARCHIVER_WORKERS || String(Math.min(4, os.cpus().length)))),
);
const FAST_LANE_MAX_BYTES = Number(
  process.env.ARCHIVER_FAST_MAX_BYTES || String(200 * 1024 ** 3),
); // 200 GiB (lets 130–200 GB quant repos run in parallel alongside 400–750 GB heavy jobs)
const ARCHIVER_SECRET = (process.env.ARCHIVER_SECRET || "").trim();

const MAX_USER_REPO_BYTES = Number(process.env.ARCHIVER_MAX_BYTES || String(8 * 1024 ** 4)); // 8 TiB
const MAX_TRENDING_REPO_BYTES = Number(
  process.env.ARCHIVER_TRENDING_MAX_BYTES || String(200 * 1024 ** 3),
); // 200 GiB
const MAX_FILES_PER_REPO = Number(process.env.ARCHIVER_MAX_FILES || "30000");
const MAX_TRENDING_FILES_PER_REPO = Number(process.env.ARCHIVER_TRENDING_MAX_FILES || "1000");
const MAX_QUEUED_JOBS = Number(process.env.ARCHIVER_MAX_QUEUE || "60");
const MAX_HISTORY_JOBS = 100;

const OAP_DUAL_EMIT = process.env.ARCHIVER_OAP_DUAL_EMIT === "1";
const XRAY_ENABLED = process.env.ARCHIVER_XRAY_ENABLED === "1";
const XRAY_BIN = (process.env.ARCHIVER_XRAY_BIN || "weight-xray").trim();
const XRAY_DIR = argVal(
  "--xray-dir",
  process.env.ARCHIVER_XRAY_DIR || path.join(DEFAULT_DATA_DIR, "weight-xray"),
);
const XRAY_MAX_GB = String(process.env.ARCHIVER_XRAY_MAX_GB || "0.35").trim();
const XRAY_TIMEOUT_MS = Math.max(15_000, Number(process.env.ARCHIVER_XRAY_TIMEOUT_MS || String(180_000)));
const TRENDING_ENABLED = (process.env.ARCHIVER_TRENDING ?? "1") !== "0";
const TRENDING_INTERVAL_MS = Number(process.env.ARCHIVER_TRENDING_INTERVAL_MS || String(15 * 60_000));
const TRENDING_BATCH_LIMIT = Number(process.env.ARCHIVER_TRENDING_BATCH || "8");
const REFRESH_BATCH_CHECKS = Math.max(0, Number(process.env.ARCHIVER_REFRESH_CHECKS || "12"));
const REFRESH_COOLDOWN_MS = Number(
  process.env.ARCHIVER_REFRESH_COOLDOWN_MS || String(12 * 3600_000),
);
const WATCHLIST_ORGS = (
  process.env.ARCHIVER_WATCHLIST_ORGS ||
  "unsloth,ggml-org,bartowski,Qwen,deepseek-ai,mistralai,google,nvidia,microsoft,TensorFold,HuggingFaceFW,allenai,BAAI,HauhauCS,zai-org,moonshotai,MiniMaxAI,stepfun-ai"
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const RATE_WINDOW_MS = 10 * 60_000;
const RATE_MAX_PER_IP = 8;

const USER_AGENT = "nostrface-archiver/1.0 (+https://nostrface.co/archive)";

// ---------------------------------------------------------------------------
// Key loading (never log secrets)
// ---------------------------------------------------------------------------
function loadSecretKey() {
  const raw = (
    process.env.ARCHIVER_NSEC ||
    process.env.NF_NSEC ||
    process.env.OW_SCRAPE_NSEC ||
    process.env.OW_NSEC ||
    ""
  ).trim();
  if (!raw) return null;
  if (raw.startsWith("nsec1")) {
    const decoded = nip19.decode(raw);
    if (decoded.type === "nsec") return decoded.data;
  }
  if (/^[0-9a-f]{64}$/i.test(raw)) {
    return Buffer.from(raw, "hex");
  }
  return null;
}

// ---------------------------------------------------------------------------
// Packing Standard v1.1 helpers (converged PirateFace + OpenFace + NostrFace
// BEP-52 hybrid bit-identical spec: pirateface_cli/docs/PACKING_SPEC.md v1.1)
// ---------------------------------------------------------------------------
export function canonicalPieceLength(totalBytes) {
  const MIN_EXP = 18; // 256 KiB
  const MAX_EXP = 26; // 64 MiB
  const TARGET_PIECES = 2000;
  const MAX_PIECES = 57_000;
  let exp = MIN_EXP;
  while (exp < MAX_EXP && totalBytes > TARGET_PIECES * 2 ** exp) {
    exp += 1;
  }
  while (exp < MAX_EXP + 2 && totalBytes > MAX_PIECES * 2 ** exp) {
    exp += 1;
  }
  return 2 ** exp;
}

export function buildArchiverOapEvents(input, pieceLength, sk) {
  if (!input.oapContentId) return null;
  const isDataset = input.type === "dataset";
  const repoId = input.hfRepoId || input.modelId;
  const [owner, repo] = repoId.split("/");
  const root = input.rootName || canonicalRepoName(repoId, input.revision);
  const magnetParts = [`xt=urn:btih:${input.infoHashHex}`];
  if (input.infoHashV2Hex) {
    magnetParts.push(`xt=urn:btmh:1220${input.infoHashV2Hex}`);
  }
  magnetParts.push(`dn=${encodeURIComponent(input.modelId)}`);
  if (input.totalSize > 0) magnetParts.push(`xl=${input.totalSize}`);
  for (const tr of input.trackers || []) {
    magnetParts.push(`tr=${encodeURIComponent(tr)}`);
  }
  return createOapArchiveEvents({
    contentId: input.oapContentId,
    logicalItemId: (isDataset ? "oap-item:ai:dataset/" : "oap-item:ai:") + input.modelId,
    domainTag: isDataset ? "ai-datasets" : "ai-models",
    title: input.title,
    files: input.files,
    license: input.license,
    treeBaseUrl: process.env.ARCHIVER_OAP_TREE_URL,
    provenance: {
      upstream_source: "huggingface", upstream_owner: owner, upstream_repo: repo,
      upstream_revision: input.revision, canonical_root_name: root,
      ...(input.upstream ? { upstream_url: input.upstream } : {}),
    },
    endpoints: [{
      transport: "bittorrent", packing_profile: "canonical-v1.1",
      btih: input.infoHashHex,
      ...(input.infoHashV2Hex ? { btmh: "1220" + input.infoHashV2Hex } : {}),
      piece_length: pieceLength, root_name: root,
      magnet: "magnet:?" + magnetParts.join("&"),
      webseeds: input.webSeeds || [],
    }, ...(input.flatWebSeeds || []).map(uri => ({ transport: "https", uri }))],
  }, sk);
}

// A separate static directory keeps the private archiver API authenticated.
// Never announce detached metadata before an independent public read succeeds.
async function hostOapTree(tree) {
  const dir = process.env.ARCHIVER_OAP_TREE_DIR;
  if (!dir) throw new Error("Set ARCHIVER_OAP_TREE_DIR for detached OAP trees");
  mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, tree.id + ".json");
  const tmp = dest + "." + randomBytes(8).toString("hex") + ".tmp";
  try {
    writeFileSync(tmp, tree.json, { flag: "wx" });
    renameSyncWithWin32Retry(tmp, dest);
  } finally {
    rmSync(tmp, { force: true });
  }
  const res = await fetch(tree.url, { redirect: "error", signal: AbortSignal.timeout(15000) });
  if (!res.ok || (await res.text()) !== tree.json) throw new Error("Detached OAP tree readback failed");
}

export function sanitizeSubsetLabel(subset) {
  const s = String(subset || "").trim().replace(/^\/+|\/+$/g, "");
  if (!s) return "";
  return s
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function canonicalSubsetName(repoId, subpath, revision) {
  let safeRepo = String(repoId || "").replace(/^\/+|\/+$/g, "").replace(/\//g, "--");
  const cleanSub = sanitizeSubsetLabel(subpath);
  if (cleanSub) safeRepo = `${safeRepo}--${cleanSub}`;
  const rev = String(revision || "").trim().slice(0, 12);
  return rev ? `${safeRepo}@${rev}` : safeRepo;
}

export function canonicalRepoName(repoId, revision) {
  return canonicalSubsetName(repoId, "", revision);
}

export function archiveModelId(repoId, subpath) {
  const cleanSub = sanitizeSubsetLabel(subpath);
  return cleanSub ? `${repoId}--${cleanSub}` : repoId;
}

// Packing Standard v1.1 unified file exclusion rule (drops all dotfiles/dotdirs
// including .gitattributes & .git/, __pycache__/, id_rsa, private keys, temp files).
const V11_EXCLUDE_RE = /(^|\/)(\.|__pycache__\/|id_rsa)|\.(pem|key|incomplete|lock|part)$/;
const PICKLE_FILE_RE =
  /\.(?:pkl|pickle|pt|pth|ckpt|joblib|dill|bin)(?:\.(?:gz|bz2|xz|zst|lz4))?$/i;

export function isPickleFilePath(filePath) {
  return PICKLE_FILE_RE.test(String(filePath || "").trim());
}

export function shouldExcludePath(normPath) {
  const clean = String(normPath || "").replace(/^\/+/, "");
  if (!clean) return true;
  if (V11_EXCLUDE_RE.test(clean)) return true;
  const idx = clean.lastIndexOf("/");
  const base = idx >= 0 ? clean.slice(idx + 1) : clean;
  if (base === "Thumbs.db" || base === "openface.manifest.v1.json") {
    return true;
  }
  return (
    base.endsWith(".tmp") ||
    base.endsWith(".metadata") ||
    base.endsWith(".openface.torrent")
  );
}

// ---------------------------------------------------------------------------
// Content-addressed LFS shard hash cache (zero weights on disk — hashes only!)
// Keyed by `<sha256>_<pieceLength>.json`; stores BOTH padded and unpadded v1
// piece lists + BEP-52 Merkle piecesRoot so identical shards across variants,
// commit bumps, or restarts resolve in 0 network bytes.
// ---------------------------------------------------------------------------
const HEX64_RE = /^[0-9a-f]{64}$/;

function hashCachePath(sha256, pieceLength, cacheDir = HASH_CACHE_DIR) {
  return path.join(cacheDir, sha256.slice(0, 2), `${sha256}_${pieceLength}.json`);
}

function readHashCache(expectedSha256, totalSize, pieceLength, padToBoundary, cacheDir = HASH_CACHE_DIR) {
  if (!cacheDir || !expectedSha256 || !HEX64_RE.test(expectedSha256) || totalSize <= 0) return null;
  try {
    const p = hashCachePath(expectedSha256, pieceLength, cacheDir);
    if (!existsSync(p)) return null;
    const entry = JSON.parse(readFileSync(p, "utf8"));
    const expectedPieces = Math.ceil(totalSize / pieceLength);
    if (
      entry?.version !== 1 ||
      entry.sha256 !== expectedSha256 ||
      entry.length !== totalSize ||
      entry.pieceLength !== pieceLength ||
      typeof entry.v1PiecesPaddedHex !== "string" ||
      typeof entry.v1PiecesUnpaddedHex !== "string" ||
      entry.v1PiecesPaddedHex.length !== expectedPieces * 40 ||
      entry.v1PiecesUnpaddedHex.length !== expectedPieces * 40 ||
      (entry.piecesRoot !== null && !HEX64_RE.test(String(entry.piecesRoot)))
    ) {
      return null;
    }
    return reusedHash(entry, pieceLength, padToBoundary);
  } catch {
    return null;
  }
}

function reusedHash(entry, pieceLength, padded) {
  return {
    length: entry.length,
    sha256: entry.sha256,
    piecesRoot: entry.piecesRoot,
    v1PiecesHex: padded ? entry.v1PiecesPaddedHex : entry.v1PiecesUnpaddedHex,
    v1PiecesPaddedHex: entry.v1PiecesPaddedHex,
    v1PiecesUnpaddedHex: entry.v1PiecesUnpaddedHex,
    pad: padded ? padLength(entry.length, pieceLength) : 0,
    cached: true,
  };
}

export function estimateUncachedBytes(files, totalBytes, cacheDir = HASH_CACHE_DIR) {
  const pieceLength = canonicalPieceLength(totalBytes);
  const padAllFiles = files.length > 1;
  let cachedFiles = 0;
  let cachedBytes = 0;
  let uncachedFiles = 0;
  let uncachedBytes = 0;
  for (const file of files) {
    const size = Number(file?.size || 0);
    const hit = readHashCache(file?.lfsSha256, size, pieceLength, padAllFiles, cacheDir);
    if (hit) {
      cachedFiles += 1;
      cachedBytes += size;
    } else {
      uncachedFiles += 1;
      uncachedBytes += size;
    }
  }
  return { pieceLength, cachedFiles, cachedBytes, uncachedFiles, uncachedBytes };
}

// Share only verified results. Each caller keeps its own path and padding policy.
const pendingHashes = new Map();
async function hashShard(file, pieceLength, padded, download, cacheDir = HASH_CACHE_DIR) {
  const { lfsSha256, size } = file;
  if (!HEX64_RE.test(lfsSha256) || size <= 0) return download();
  const key = `${lfsSha256}:${size}:${pieceLength}`;
  while (pendingHashes.has(key)) {
    try {
      return reusedHash(await pendingHashes.get(key), pieceLength, padded);
    } catch {
      // A different repo's URL may have failed. Retry with our own source.
    }
  }
  // Another lane may have completed this shard since the initial cache scan.
  const hit = readHashCache(lfsSha256, size, pieceLength, padded, cacheDir);
  if (hit) return hit;
  const task = download().then((result) => {
    if (result.sha256 !== lfsSha256 || result.length !== size) {
      throw new Error("Shard verification failed");
    }
    writeHashCache(result, pieceLength, cacheDir);
    return result;
  });
  pendingHashes.set(key, task);
  try {
    return await task;
  } finally {
    pendingHashes.delete(key);
  }
}

function writeHashCache(result, pieceLength, cacheDir = HASH_CACHE_DIR) {
  if (
    !cacheDir ||
    !result ||
    result.length <= 0 ||
    !HEX64_RE.test(String(result.sha256 || "")) ||
    typeof result.v1PiecesPaddedHex !== "string" ||
    typeof result.v1PiecesUnpaddedHex !== "string"
  ) {
    return;
  }
  try {
    const p = hashCachePath(result.sha256, pieceLength, cacheDir);
    mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
    writeFileSync(
      tmp,
      JSON.stringify({
        version: 1,
        length: result.length,
        sha256: result.sha256,
        pieceLength,
        piecesRoot: result.piecesRoot,
        v1PiecesPaddedHex: result.v1PiecesPaddedHex,
        v1PiecesUnpaddedHex: result.v1PiecesUnpaddedHex,
      }),
    );
    renameSyncWithWin32Retry(tmp, p);
  } catch (err) {
    console.error(`[archiver] hash cache write warn: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Zero-disk BEP-52 hybrid + BEP-47 streaming hasher
// ---------------------------------------------------------------------------
async function hashSingleFileStream(iterable, pieceLength, padLast, onBytes) {
  const merkle = new MerkleFileHasher(pieceLength);
  const sha = createHash("sha256");
  const v1Pieces = [];
  let v1 = createHash("sha1");
  let v1Fill = 0;

  const feedV1 = (chunk) => {
    let off = 0;
    while (off < chunk.byteLength) {
      const n = Math.min(pieceLength - v1Fill, chunk.byteLength - off);
      v1.update(chunk.subarray(off, off + n));
      v1Fill += n;
      off += n;
      if (v1Fill === pieceLength) {
        v1Pieces.push(v1.digest());
        v1 = createHash("sha1");
        v1Fill = 0;
      }
    }
  };

  for await (const raw of iterable) {
    const chunk = raw instanceof Uint8Array ? raw : Buffer.from(raw);
    if (chunk.byteLength === 0) continue;
    merkle.update(chunk);
    sha.update(chunk);
    feedV1(chunk);
    if (onBytes) onBytes(chunk.byteLength);
  }

  const d = merkle.digest();
  const padIfBounded = padLength(d.length, pieceLength);

  // Snapshot unpadded final piece hash before feeding BEP-47 zero padding so a single
  // streaming pass produces BOTH padded and unpadded v1 piece hashes for the hash cache.
  const v1PiecesUnpadded = [...v1Pieces];
  if (v1Fill > 0) {
    v1PiecesUnpadded.push(v1.copy().digest());
  }

  const v1PiecesPadded = [...v1Pieces];
  if (padIfBounded > 0) {
    const zeroChunk = Buffer.alloc(Math.min(pieceLength, 1 << 20));
    let left = padIfBounded;
    while (left > 0) {
      const slice = left >= zeroChunk.length ? zeroChunk : zeroChunk.subarray(0, left);
      v1.update(slice);
      left -= slice.length;
    }
    v1PiecesPadded.push(v1.digest());
  } else if (v1Fill > 0) {
    v1PiecesPadded.push(v1.digest());
  }

  const v1PiecesPaddedHex = Buffer.concat(v1PiecesPadded).toString("hex");
  const v1PiecesUnpaddedHex = Buffer.concat(v1PiecesUnpadded).toString("hex");
  const pad = padLast ? padIfBounded : 0;

  return {
    length: d.length,
    sha256: sha.digest("hex"),
    piecesRoot: d.piecesRoot ? d.piecesRoot.toString("hex") : null,
    v1PiecesHex: padLast ? v1PiecesPaddedHex : v1PiecesUnpaddedHex,
    v1PiecesPaddedHex,
    v1PiecesUnpaddedHex,
    pad,
  };
}

function assembleInfoHashes({
  name,
  pieceLength,
  fileResults,
  forceMultiFile = true,
  indexedPad = true,
}) {
  const fileTree = new BencodeDict();
  const v1PiecesList = [];
  const isSingleFile = !forceMultiFile && fileResults.length === 1;
  const v1Files = [];
  let padIndex = 0;

  for (let i = 0; i < fileResults.length; i++) {
    const r = fileResults[i];
    v1PiecesList.push(Buffer.from(r.v1PiecesHex, "hex"));

    const leaf = new BencodeDict();
    leaf.set("length", r.length);
    if (r.piecesRoot) {
      leaf.set("pieces root", bencodeRawString(Buffer.from(r.piecesRoot, "hex")));
    }
    let node = fileTree;
    for (const part of r.path.split("/")) {
      let child = node.get(part);
      if (!(child instanceof BencodeDict)) {
        child = new BencodeDict();
        node.set(part, child);
      }
      node = child;
    }
    node.set("", leaf);

    if (!isSingleFile) {
      const vf = new BencodeDict();
      vf.set("length", r.length);
      vf.set("path", r.path.split("/"));
      v1Files.push(vf);
      if (r.pad > 0) {
        padIndex += 1;
        const pf = new BencodeDict();
        pf.set("attr", "p");
        pf.set("length", r.pad);
        pf.set("path", indexedPad ? [".pad", `${padIndex}-${r.pad}`] : [".pad", String(r.pad)]);
        v1Files.push(pf);
      }
    }
  }

  const info = new BencodeDict();
  info.set("file tree", fileTree);
  if (isSingleFile) {
    info.set("length", fileResults[0].length);
  } else {
    info.set("files", v1Files);
  }
  info.set("meta version", 2);
  info.set("name", name);
  info.set("piece length", pieceLength);
  info.set("pieces", bencodeRawString(Buffer.concat(v1PiecesList)));

  const infoBytes = bencode(info);
  const infoHashV1 = createHash("sha1").update(infoBytes).digest("hex");
  const infoHashV2 = createHash("sha256").update(infoBytes).digest("hex");
  return { infoHashV1, infoHashV2, infoBytes };
}

// ---------------------------------------------------------------------------
// Canonical .torrent file builder, bencode info-slice verifier & 3-tier resolver
// ---------------------------------------------------------------------------
function skipBencodeVal(buf, i, depth = 0) {
  if (depth > 32 || i >= buf.length) throw new Error("bencode: bounds/depth");
  const c = buf[i];
  if (c === 0x64 || c === 0x6c) {
    let cur = i + 1;
    while (buf[cur] !== 0x65) {
      if (cur >= buf.length) throw new Error("bencode: unterminated container");
      cur = skipBencodeVal(buf, cur, depth + 1);
    }
    return cur + 1;
  }
  if (c === 0x69) {
    const end = buf.indexOf(0x65, i);
    if (end < 0) throw new Error("bencode: unterminated int");
    return end + 1;
  }
  const colon = buf.indexOf(0x3a, i);
  if (colon < 0) throw new Error("bencode: bad string");
  const len = Number(buf.subarray(i, colon).toString("ascii"));
  if (!Number.isInteger(len) || len < 0) throw new Error("bencode: bad string length");
  const end = colon + 1 + len;
  if (end > buf.length) throw new Error("bencode: truncated string");
  return end;
}

export function extractRawInfoBytes(torrentBuf) {
  const buf = Buffer.isBuffer(torrentBuf) ? torrentBuf : Buffer.from(torrentBuf);
  if (buf.length < 12 || buf[0] !== 0x64) throw new Error("metainfo: not a bencoded dict");
  let i = 1;
  while (i < buf.length && buf[i] !== 0x65) {
    const kEnd = skipBencodeVal(buf, i, 1);
    const key = buf.subarray(i, kEnd).toString("ascii");
    const vStart = kEnd;
    const vEnd = skipBencodeVal(buf, vStart, 1);
    if (key === "4:info") {
      if (buf[vStart] !== 0x64) throw new Error("metainfo: info is not a dict");
      return buf.subarray(vStart, vEnd);
    }
    i = vEnd;
  }
  throw new Error("metainfo: missing info dict");
}

export function buildTorrentBuffer(
  infoBytes,
  { trackers = DEFAULT_TRACKERS, webSeeds = [] } = {},
) {
  const outer = new BencodeDict();
  const cleanTrackers = [...new Set((Array.isArray(trackers) ? trackers : []).map((t) => String(t || "").trim()).filter(Boolean))];
  if (cleanTrackers.length > 0) {
    outer.set("announce", cleanTrackers[0]);
    outer.set("announce-list", cleanTrackers.map((t) => [t]));
  }
  outer.set("created by", "NostrFace/1.0");
  outer.set("info", infoBytes instanceof Uint8Array ? infoBytes : Buffer.from(infoBytes));
  // Only include root-aware BEP-19 WebSeeds (/ws/) in multi-file .torrent url-list
  // so clients like Transmission 4 can request <info.name>/<path> and .pad/* cleanly.
  const bep19Seeds = [...new Set(
    (Array.isArray(webSeeds) ? webSeeds : [])
      .map((u) => String(u || "").trim())
      .filter((u) => /^https:\/\//i.test(u) && u.includes("/ws/")),
  )];
  if (bep19Seeds.length > 0) {
    outer.set("url-list", bep19Seeds);
  }
  return bencode(outer);
}

function torrentCachePath(btih, dir = TORRENTS_DIR) {
  const h = String(btih || "").trim().toLowerCase();
  return path.join(dir, h.slice(0, 2), `${h}.torrent`);
}

function saveVerifiedTorrentFile(expectedBtih, torrentBuf, dir = TORRENTS_DIR) {
  if (!dir || !/^[0-9a-f]{40}$/i.test(String(expectedBtih || ""))) return false;
  const btih = expectedBtih.toLowerCase();
  const info = extractRawInfoBytes(torrentBuf);
  const gotV1 = createHash("sha1").update(info).digest("hex");
  if (gotV1 !== btih) {
    throw new Error(`Refusing to cache .torrent with mismatched btih (${gotV1} != ${btih})`);
  }
  const dest = torrentCachePath(btih, dir);
  mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    writeFileSync(tmp, torrentBuf);
    renameSyncWithWin32Retry(tmp, dest);
    return true;
  } finally {
    rmSync(tmp, { force: true });
  }
}

function readCachedTorrentFile(btih, dir = TORRENTS_DIR) {
  if (!dir || !/^[0-9a-f]{40}$/i.test(String(btih || ""))) return null;
  const p = torrentCachePath(btih, dir);
  if (!existsSync(p)) return null;
  try {
    const buf = readFileSync(p);
    const info = extractRawInfoBytes(buf);
    if (createHash("sha1").update(info).digest("hex") !== btih.toLowerCase()) return null;
    return buf;
  } catch {
    return null;
  }
}

function openFaceLegacyPieceLength(totalBytes) {
  const MiB = 1024 * 1024;
  const GiB = 1024 * MiB;
  if (totalBytes <= 64 * MiB) return 256 * 1024;
  if (totalBytes <= 512 * MiB) return 1 * MiB;
  if (totalBytes <= 4 * GiB) return 4 * MiB;
  if (totalBytes <= 32 * GiB) return 8 * MiB;
  return 16 * MiB;
}

async function runSelfTest() {
  // 1. Official Canonical Packing Spec v1 normative test vectors
  //    (bit-for-bit parity with openface-ai/openface spec/test_vectors.json)
  const patternBuf = (length, seed) => {
    const b = Buffer.alloc(length);
    for (let i = 0; i < length; i++) b[i] = (i * 31 + seed) & 0xff;
    return b;
  };
  const canonicalVectors = [
    {
      id: "prefix-collision-directories",
      name: "wikimedia--wikipedia@deadbeef1234",
      files: [
        { path: "20231101.be-x-old/train-00000.parquet", bytes: Buffer.from("belarusian-taraskievica-shard\n") },
        { path: "20231101.be/train-00000.parquet", bytes: Buffer.from("belarusian-standard-shard\n") },
        { path: "README.md", bytes: Buffer.from("# Wikipedia Snapshot\n") },
      ],
      expectedPieceLength: 262144,
      expectedV1: "4c503926912c07f85a763847dc7eb6b2ad8433eb",
      expectedV2: "8eae61c5aa5cc027acef54a31b4ad882aa6b8ff794603b244361f4e435fe6f36",
    },
    {
      id: "sibling-dir-vs-file-and-padding",
      name: "openface--vector-sibling@0123456789ab",
      files: [
        { path: "a.txt", bytes: Buffer.from("sibling file after directory a/\n") },
        { path: "a/z.bin", bytes: Buffer.from("nested file inside directory a/\n") },
        { path: "sub-old/weight.bin", bytes: Buffer.from("hyphenated dir after sub/\n") },
        { path: "sub/weight.bin", bytes: Buffer.from("prefix dir before sub-old/\n") },
      ],
      expectedPieceLength: 262144,
      expectedV1: "1490d9d07e3628f970f435d5d042b9a700ffebd4",
      expectedV2: "970d452cbd09e54fc0978408f807628b16251d5813f173b9b081a5460e365545",
    },
    {
      id: "trailing-zero-byte-files",
      name: "openface--vector-empty@abcdef012345",
      files: [
        { path: "00-empty-leading.txt", bytes: Buffer.alloc(0) },
        { path: "01-weights.safetensors", bytes: Buffer.from("openface-non-empty-payload") },
        { path: "99-empty-trailing.txt", bytes: Buffer.alloc(0) },
      ],
      expectedPieceLength: 262144,
      expectedV1: "2a33962afd64f239fe7b60d6af5cbe5f283ae2da",
      expectedV2: "8de742ada4fabbbca38b7725d6ccb48a92f52135da82b204c74d036c387c38fc",
    },
    {
      id: "multi-piece-bep52-merkle",
      name: "openface--vector-multipiece@fedcba987654",
      files: [
        { path: "config.json", bytes: Buffer.from('{"arch":"openface-test"}\n') },
        { path: "model.safetensors", bytes: patternBuf(600000, 7) },
      ],
      expectedPieceLength: 262144,
      expectedV1: "f1c949023379dd7a3836c6ce4f7936fd6b5e7fa5",
      expectedV2: "9a585724b2a26af6a1a31697a37e993f73f785c32c34f9ccd7f4d19d620c2715",
    },
  ];

  const vectorSummary = {};
  let lastStreamed = null;
  let lastActual = null;
  for (const vec of canonicalVectors) {
    const sorted = [...vec.files].sort((a, b) => compareTorrentPaths(a.path, b.path));
    const total = sorted.reduce((s, f) => s + f.bytes.length, 0);
    const pl = canonicalPieceLength(total);
    if (pl !== vec.expectedPieceLength) {
      throw new Error(`SELF-TEST FAIL (${vec.id}: pieceLength ${pl} != ${vec.expectedPieceLength})`);
    }
    let lastNonEmpty = -1;
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i].bytes.length > 0) lastNonEmpty = i;
    }
    const streamed = [];
    for (let i = 0; i < sorted.length; i++) {
      const f = sorted[i];
      async function* chunks() {
        for (let off = 0; off < f.bytes.length; off += 4096) {
          yield f.bytes.subarray(off, off + 4096);
        }
      }
      const padToBoundary = i < lastNonEmpty;
      streamed.push({ path: f.path, ...(await hashSingleFileStream(chunks(), pl, padToBoundary)) });
    }
    const actual = assembleInfoHashes({
      name: vec.name,
      pieceLength: pl,
      fileResults: streamed,
      forceMultiFile: true,
      indexedPad: false,
    });
    if (actual.infoHashV1 !== vec.expectedV1 || actual.infoHashV2 !== vec.expectedV2) {
      throw new Error(
        `SELF-TEST FAIL (${vec.id}: got v1=${actual.infoHashV1} v2=${actual.infoHashV2}, want v1=${vec.expectedV1} v2=${vec.expectedV2})`,
      );
    }
    vectorSummary[vec.id] = { v1: actual.infoHashV1, v2: actual.infoHashV2 };
    lastStreamed = streamed;
    lastActual = actual;
  }

  // 1b. Official Packing Standard v1.1 conformance test vector
  //     (pirateface/pirateface_cli#417 + openface-ai/openface#12)
  const v11Files = [
    { path: "a.txt", bytes: Buffer.from("hello") },
    { path: "a/b", bytes: Buffer.alloc(16385, 0x78) }, // "x" * 16385
  ].sort((a, b) => compareTorrentPaths(a.path, b.path));
  const v11Total = v11Files.reduce((s, f) => s + f.bytes.length, 0);
  const v11Pl = canonicalPieceLength(v11Total);
  if (v11Pl !== 262144) throw new Error(`SELF-TEST FAIL (v1.1 pieceLength ${v11Pl} != 262144)`);
  const v11Streamed = [];
  for (const f of v11Files) {
    async function* chunks() {
      yield f.bytes;
    }
    v11Streamed.push({
      path: f.path,
      ...(await hashSingleFileStream(chunks(), v11Pl, v11Files.length > 1)),
    });
  }
  const v11Actual = assembleInfoHashes({
    name: canonicalRepoName("unsloth/Qwen4-35B-A3B-GGUF", "3ef64303abd0e81681d257437fc35d1ab0d49519"),
    pieceLength: v11Pl,
    fileResults: v11Streamed,
    forceMultiFile: true,
    indexedPad: true,
  });
  if (
    v11Actual.infoBytes.length !== 477 ||
    v11Actual.infoHashV1 !== "74315edc8eadb7c1473b4d10134190175f932a36" ||
    v11Actual.infoHashV2 !== "d0ec013e7d72f63c5e181f81e1d0defffdb2a0343fb1d72621c678af412d0815"
  ) {
    throw new Error(
      `SELF-TEST FAIL (v1.1 vector: len=${v11Actual.infoBytes.length} v1=${v11Actual.infoHashV1} v2=${v11Actual.infoHashV2})`,
    );
  }

  // 1c. Frozen Packing Standard v1.1 pad-numbering erratum vectors (pirateface/pirateface_cli#606 / #11):
  //     pad numbers count emitted pads (1, 2, ... with no gaps when a file is 0 B or an exact piece multiple).
  const pfDigestBytes = (filePath, size) => {
    if (size === 0) return Buffer.alloc(0);
    const chunks = [];
    let len = 0;
    let n = 0;
    while (len < size) {
      const d = createHash("sha256").update(`${filePath}\n${n}`).digest();
      chunks.push(d);
      len += d.length;
      n += 1;
    }
    return Buffer.concat(chunks, len).subarray(0, size);
  };
  const v11PadCases = [
    {
      id: "empty-files",
      name: "acme--model@0123456789ab",
      pieceLength: 262144,
      files: [
        ["a-empty.txt", 0],
        ["b.bin", 5000],
        ["c-empty.txt", 0],
        ["sub/__init__.py", 0],
        ["z.bin", 262144],
        ["zz-empty", 0],
      ],
      v1: "98f4cde1325b59a51818c03c6aecbebd159b9414",
      v2: "ae8df2975c4737d6ab8d467fb75f489fac8a696107d0131ae89f1381b149715f",
    },
    {
      id: "sizes-and-padding",
      name: "acme--model@0123456789ab",
      pieceLength: 262144,
      files: [
        ["01.bin", 16383],
        ["02.bin", 16384],
        ["03.bin", 16385],
        ["04.bin", 32768],
        ["05.bin", 49153],
        ["06.bin", 262143],
        ["07.bin", 262144],
        ["08.bin", 262145],
        ["09.bin", 524288],
        ["10.bin", 540672],
        ["11.bin", 16384],
        ["12.bin", 1],
      ],
      v1: "eb923a4dca86eb9619de1595dcc9cbb39bd6da33",
      v2: "19f9f961c061f007be8c913dc64ca3fec30e3cd334b42344b6e411cab104e662",
    },
  ];
  for (const tc of v11PadCases) {
    const sortedTc = tc.files
      .map(([p, sz]) => ({ path: p, bytes: pfDigestBytes(p, sz) }))
      .sort((a, b) => compareTorrentPaths(a.path, b.path));
    const tcStreamed = [];
    for (const f of sortedTc) {
      async function* chunks() {
        if (f.bytes.length > 0) yield f.bytes;
      }
      tcStreamed.push({
        path: f.path,
        ...(await hashSingleFileStream(chunks(), tc.pieceLength, sortedTc.length > 1)),
      });
    }
    const tcActual = assembleInfoHashes({
      name: tc.name,
      pieceLength: tc.pieceLength,
      fileResults: tcStreamed,
      forceMultiFile: true,
      indexedPad: true,
    });
    if (tcActual.infoHashV1 !== tc.v1 || tcActual.infoHashV2 !== tc.v2) {
      throw new Error(
        `SELF-TEST FAIL (v1.1 ${tc.id}: got v1=${tcActual.infoHashV1} v2=${tcActual.infoHashV2}, want v1=${tc.v1} v2=${tc.v2})`,
      );
    }
  }
  // Verify v1.1 piece length curve boundaries and dotfile/secret exclusions
  const pieceChecks = [
    [524_288_000, 262_144],
    [524_288_001, 524_288],
    [67_108_864_000, 33_554_432],
    [510 * 1024 ** 3, 67_108_864],
    [4000 * 1024 ** 3, 134_217_728],
    [8000 * 1024 ** 3, 268_435_456],
  ];
  for (const [bytes, want] of pieceChecks) {
    if (canonicalPieceLength(bytes) !== want) {
      throw new Error(`SELF-TEST FAIL (v1.1 pieceLength(${bytes})=${canonicalPieceLength(bytes)} != ${want})`);
    }
  }
  if (
    !shouldExcludePath(".gitattributes") ||
    !shouldExcludePath("sub/.env") ||
    !shouldExcludePath("a/__pycache__/x.pyc") ||
    !shouldExcludePath("keys/id_rsa") ||
    !shouldExcludePath("tls/server.pem") ||
    shouldExcludePath("config.json") ||
    shouldExcludePath("model-00001-of-00048.safetensors")
  ) {
    throw new Error("SELF-TEST FAIL (v1.1 shouldExcludePath mismatch)");
  }

  // 2. Single-file canonical multi-file parity with createHybridTorrent({ forceMultiFile: true, padLastFile: false })
  const singleBytes = patternBuf(80000, 11);
  const singlePl = canonicalPieceLength(singleBytes.length);
  const expectedSingle = await createHybridTorrent({
    name: "org--single@123456789abc",
    pieceLength: singlePl,
    files: [{ path: "weights.gguf", source: singleBytes, length: singleBytes.length }],
    sha256: true,
    padLastFile: false,
    forceMultiFile: true,
  });
  async function* singleChunks() {
    for (let off = 0; off < singleBytes.length; off += 8192) {
      yield singleBytes.subarray(off, off + 8192);
    }
  }
  const streamedSingle = [
    { path: "weights.gguf", ...(await hashSingleFileStream(singleChunks(), singlePl, false)) },
  ];
  const actualSingle = assembleInfoHashes({
    name: "org--single@123456789abc",
    pieceLength: singlePl,
    fileResults: streamedSingle,
    forceMultiFile: true,
  });
  if (
    actualSingle.infoHashV1 !== expectedSingle.infoHashV1 ||
    actualSingle.infoHashV2 !== expectedSingle.infoHashV2 ||
    !actualSingle.infoBytes.equals(expectedSingle.infoBytes)
  ) {
    throw new Error("SELF-TEST FAIL (single-file canonical infoBytes mismatch)");
  }

  // 3. NIP-35 createModelEvent -> parseModelEvent round-trip parity
  const testSk = generateSecretKey();
  const sampleBep19 = "https://nostrface.co/ws/model/test-org/Test-Multi/0123456789abcdef0123456789abcdef01234567/";
  const sampleFlat = "https://huggingface.co/test-org/Test-Multi/resolve/0123456789abcdef0123456789abcdef01234567/";
  const signed = createModelEvent(
    {
      type: "model",
      modelId: "test-org/Test-Multi",
      title: "test-org/Test-Multi",
      infoHashHex: lastActual.infoHashV1,
      infoHashV2Hex: lastActual.infoHashV2,
      totalSize: lastStreamed.reduce((s, f) => s + f.length, 0),
      revision: "0123456789abcdef0123456789abcdef01234567",
      upstream: "https://huggingface.co/test-org/Test-Multi",
      formats: detectFormats(lastStreamed.map((f) => f.path)),
      description: "self-test model",
      trackers: DEFAULT_TRACKERS,
      webSeeds: [sampleBep19],
      flatWebSeeds: [sampleFlat],
      files: lastStreamed.map((r) => ({
        name: r.path,
        size: r.length,
        sha256: r.sha256,
        ...(r.piecesRoot ? { piecesRoot: r.piecesRoot } : {}),
      })),
    },
    testSk,
  );
  const parsed = parseModelEvent(signed);
  if (!parsed) throw new Error("SELF-TEST FAIL (parseModelEvent returned null)");
  if (parsed.infoHashHex !== lastActual.infoHashV1 || parsed.infoHashV2 !== lastActual.infoHashV2) {
    throw new Error("SELF-TEST FAIL (NIP-35 infoHash v1/v2 round-trip mismatch)");
  }
  if (
    parsed.webSeedEntries.length !== 2 ||
    parsed.webSeedEntries[0].url !== sampleBep19 ||
    parsed.webSeedEntries[0].flat !== false ||
    parsed.webSeedEntries[1].url !== sampleFlat ||
    parsed.webSeedEntries[1].flat !== true
  ) {
    throw new Error("SELF-TEST FAIL (NIP-35 webSeedEntries round-trip mismatch)");
  }
  if (
    parsed.files.length !== lastStreamed.length ||
    parsed.files.some((f, i) => f.sha256 !== lastStreamed[i].sha256 || f.piecesRoot !== lastStreamed[i].piecesRoot)
  ) {
    throw new Error("SELF-TEST FAIL (NIP-35 files sha256/piecesRoot round-trip mismatch)");
  }
  const expectedOapId = computeOapTreeSha256(parsed.files);
  if (!expectedOapId || parsed.oapContentId !== expectedOapId) {
    throw new Error("SELF-TEST FAIL (NIP-35 oapContentId round-trip mismatch)");
  }
  const compactedSigned = createModelEvent(
    {
      type: "dataset",
      modelId: "test-org/Test-Compacted",
      title: "test-org/Test-Compacted",
      infoHashHex: lastActual.infoHashV1,
      infoHashV2Hex: lastActual.infoHashV2,
      totalSize: lastStreamed.reduce((s, f) => s + f.length, 0),
      oapContentId: expectedOapId,
      files: [
        {
          name: lastStreamed[0].path,
          size: lastStreamed[0].length,
          sha256: lastStreamed[0].sha256,
        },
      ],
    },
    testSk,
  );
  const compactedParsed = parseModelEvent(compactedSigned);
  if (!compactedParsed || compactedParsed.oapContentId || compactedParsed.claimedOapContentId !== expectedOapId) {
    throw new Error("SELF-TEST FAIL (compacted NIP-35 oapContentId preservation mismatch)");
  }
  const oapDual = buildArchiverOapEvents(
    {
      type: "model",
      modelId: "test-org/Test-Multi",
      title: "test-org/Test-Multi",
      infoHashHex: lastActual.infoHashV1,
      infoHashV2Hex: lastActual.infoHashV2,
      totalSize: lastStreamed.reduce((s, f) => s + f.length, 0),
      revision: "0123456789abcdef0123456789abcdef01234567",
      upstream: "https://huggingface.co/test-org/Test-Multi",
      formats: detectFormats(lastStreamed.map((f) => f.path)),
      trackers: DEFAULT_TRACKERS,
      webSeeds: [sampleBep19],
      flatWebSeeds: [sampleFlat],
      oapContentId: expectedOapId,
      files: parsed.files,
    },
    262144,
    testSk,
  );
  if (
    !oapDual || !verifyEvent(oapDual.keysetEvent) ||
    oapDual.manifestEvent.kind !== OAP_MANIFEST_EVENT_KIND ||
    oapDual.locationEvent.kind !== OAP_LOCATION_EVENT_KIND ||
    !verifyEvent(oapDual.manifestEvent) ||
    !verifyEvent(oapDual.locationEvent)
  ) {
    throw new Error("SELF-TEST FAIL (OAP Kind 3420 + Kind 33420 dual-emission builder mismatch)");
  }

  // 4. Content-addressed hash cache round-trip (single pass serves BOTH padded & unpadded!)
  const tmpCache = path.join(os.tmpdir(), `nf-archiver-selftest-${process.pid}-${randomBytes(4).toString("hex")}`);
  try {
    const sampleBuf = patternBuf(600000, 19);
    const samplePl = 262144;
    async function* sampleIter() {
      yield sampleBuf;
    }
    const freshUnpadded = await hashSingleFileStream(sampleIter(), samplePl, false);
    const freshPadded = await hashSingleFileStream(sampleIter(), samplePl, true);
    writeHashCache(freshUnpadded, samplePl, tmpCache);
    const hitUnpadded = readHashCache(freshUnpadded.sha256, sampleBuf.length, samplePl, false, tmpCache);
    const hitPadded = readHashCache(freshUnpadded.sha256, sampleBuf.length, samplePl, true, tmpCache);
    if (
      !hitUnpadded ||
      !hitPadded ||
      hitUnpadded.v1PiecesHex !== freshUnpadded.v1PiecesHex ||
      hitUnpadded.pad !== 0 ||
      hitPadded.v1PiecesHex !== freshPadded.v1PiecesHex ||
      hitPadded.pad !== freshPadded.pad ||
      hitPadded.piecesRoot !== freshPadded.piecesRoot ||
      hitPadded.v1PiecesHex === hitUnpadded.v1PiecesHex
    ) {
      throw new Error("SELF-TEST FAIL (content-addressed hash cache padded/unpadded mismatch)");
    }

    const shard = { lfsSha256: freshUnpadded.sha256, size: sampleBuf.length };
    let downloads = 0;
    const download = async () => {
      downloads++;
      return freshUnpadded;
    };
    const cold = path.join(tmpCache, "cold");
    const [first, shared] = await Promise.all([
      hashShard(shard, samplePl, false, download, cold),
      hashShard(shard, samplePl, true, download, cold),
    ]);
    const warm = await hashShard(shard, samplePl, false, download, cold);
    if (downloads !== 1 || first.cached || !shared.cached || !warm.cached ||
        shared.v1PiecesHex !== freshPadded.v1PiecesHex || shared.pad !== freshPadded.pad ||
        warm.v1PiecesHex !== freshUnpadded.v1PiecesHex) {
      throw new Error("SELF-TEST FAIL (concurrent shard reuse)");
    }
    const [failed, retry] = await Promise.allSettled([
      hashShard(shard, samplePl, false, async () => ({ ...freshUnpadded, sha256: "0".repeat(64) }), ""),
      hashShard(shard, samplePl, false, download, ""),
    ]);
    if (failed.status !== "rejected" || retry.status !== "fulfilled" || downloads !== 2 || pendingHashes.size) {
      throw new Error("SELF-TEST FAIL (failed shard fallback)");
    }
  } finally {
    rmSync(tmpCache, { recursive: true, force: true });
  }

  // 5. Subfolder / subset URL parsing & CanonicalSubsetName check
  const subParsed = parseHfInput(
    "https://huggingface.co/huihui-ai/Huihui-Qwen4-35B-A3B-abliterated-GGUF/tree/main/unsloth/UD-Q8_K_XL",
  );
  if (
    subParsed.repoId !== "huihui-ai/Huihui-Qwen4-35B-A3B-abliterated-GGUF" ||
    subParsed.revision !== "main" ||
    subParsed.subpath !== "unsloth/UD-Q8_K_XL" ||
    canonicalSubsetName(subParsed.repoId, subParsed.subpath, "abcdef1234567890") !==
      "huihui-ai--Huihui-Qwen4-35B-A3B-abliterated-GGUF--unsloth-UD-Q8_K_XL@abcdef123456" ||
    archiveModelId(subParsed.repoId, subParsed.subpath) !==
      "huihui-ai/Huihui-Qwen4-35B-A3B-abliterated-GGUF--unsloth-UD-Q8_K_XL"
  ) {
    throw new Error("SELF-TEST FAIL (subfolder parsing / CanonicalSubsetName mismatch)");
  }

  // 6. Magnet URI parsing, anti-squatting modelId, AI-payload filter, and loopback BEP-9 ut_metadata
  const wrappedTweetMagnet =
    "magnet:?\nxt=urn:btih:66f8046518b7b7963b242c99211962727538ffaf&dn=Atomic\nChat.NemoChonk-Nano-95B-A7B-Preview.Uncensored-IQ2_S.GGUF&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce";
  const parsedTweetMagnet = parseMagnet(wrappedTweetMagnet);
  if (
    !isMagnetInput(wrappedTweetMagnet) ||
    parsedTweetMagnet.infoHashHex !== "66f8046518b7b7963b242c99211962727538ffaf" ||
    parsedTweetMagnet.trackers[0] !== "udp://tracker.opentrackr.org:1337/announce"
  ) {
    throw new Error("SELF-TEST FAIL (magnet URI parse mismatch)");
  }
  const b32Magnet = parseMagnet("magnet:?xt=urn:btih:M34AIZIYW63ZMOZEFSMSCGLCOJ2TR75P");
  if (b32Magnet.infoHashHex !== "66f8046518b7b7963b242c99211962727538ffaf") {
    throw new Error(`SELF-TEST FAIL (base32 magnet decode: ${b32Magnet.infoHashHex})`);
  }
  const squatProofId = magnetArchiveModelId(
    "AtomicChat.NemoChonk-Nano-95B-A7B-Preview.Uncensored-IQ2_S.GGUF",
    parsedTweetMagnet.infoHashHex,
  );
  if (squatProofId !== "magnet/atomicchat-nemochonk-nano-95b-a7b-preview-uncensored-iq2-s-66f80465") {
    throw new Error(`SELF-TEST FAIL (magnetArchiveModelId mismatch: ${squatProofId})`);
  }
  if (
    !validateAiTorrentFiles([{ name: "model-IQ2_S.gguf", size: 1024 }]).ok ||
    !validateAiTorrentFiles([
      { name: "config.json", size: 128 },
      { name: "pytorch_model.bin", size: 4096 },
    ]).ok ||
    validateAiTorrentFiles([{ name: "movie.mkv", size: 1024 }, { name: "model.gguf", size: 1024 }]).ok ||
    validateAiTorrentFiles([{ name: "setup.exe", size: 1024 }]).ok ||
    validateAiTorrentFiles([{ name: "archive.zip", size: 1024 }]).ok
  ) {
    throw new Error("SELF-TEST FAIL (validateAiTorrentFiles guard mismatch)");
  }
  const mockInfoDict = new BencodeDict();
  mockInfoDict.set("length", 42_000_000_000);
  mockInfoDict.set("name", "NemoChonk-Nano-95B-IQ2_S.gguf");
  mockInfoDict.set("piece length", 4194304);
  mockInfoDict.set("pieces", bencodeRawString(Buffer.alloc(20, 0xaa)));
  const mockInfoBytes = bencode(mockInfoDict);
  const resolved = await runInMemoryMetadataSelfTest(mockInfoBytes);
  if (
    resolved.info.files.length !== 1 ||
    resolved.info.files[0].name !== "NemoChonk-Nano-95B-IQ2_S.gguf" ||
    resolved.info.totalSize !== 42_000_000_000 ||
    !resolved.infoBytes.equals(mockInfoBytes)
  ) {
    throw new Error("SELF-TEST FAIL (in-memory BEP-9 ut_metadata resolution mismatch)");
  }

  // 7. Space URL parsing & oversized-repo subfolder picker summary
  const spaceParsed = parseHfInput("https://huggingface.co/spaces/harness-hub/harness-leaderboard");
  const spaceShort = parseHfInput("spaces/OpenEvals/local-llm-leaderboard");
  if (
    spaceParsed.type !== "space" ||
    spaceParsed.repoId !== "harness-hub/harness-leaderboard" ||
    spaceShort.type !== "space" ||
    spaceShort.repoId !== "OpenEvals/local-llm-leaderboard"
  ) {
    throw new Error("SELF-TEST FAIL (Space URL parsing mismatch)");
  }
  const sfSummary = summarizeLeafSubfolders(
    [
      { path: "README.md", size: 4096 },
      { path: "unsloth/UD-IQ1_M/part-00001.gguf", size: 150 * 1024 ** 3 },
      { path: "unsloth/UD-IQ1_M/part-00002.gguf", size: 100 * 1024 ** 3 },
      { path: "unsloth/UD-IQ1_S/part-00001.gguf", size: 233 * 1024 ** 3 },
      { path: "unsloth/BF16/huge.gguf", size: 1400 * 1024 ** 3 },
    ],
    1024 * 1024 ** 3,
    "huihui-ai/Huihui-DeepSeek-V4.1-Flash-1214-GGUF",
    "model",
    "main",
  );
  if (
    sfSummary.length !== 3 ||
    sfSummary[0].subpath !== "unsloth/UD-IQ1_S" ||
    !sfSummary[0].fits ||
    sfSummary[1].subpath !== "unsloth/UD-IQ1_M" ||
    sfSummary[1].files !== 2 ||
    sfSummary[2].subpath !== "unsloth/BF16" ||
    sfSummary[2].fits
  ) {
    throw new Error("SELF-TEST FAIL (summarizeLeafSubfolders mismatch)");
  }

  // 8. Incremental revision-refresh hash-cache delta & fast-lane routing
  const incDir = path.join(os.tmpdir(), `nf-inc-test-${process.pid}-${Date.now()}`);
  try {
    const bigTotal = 308 * 1024 ** 3;
    const bigPl = canonicalPieceLength(bigTotal);
    const fakeShaA = "a".repeat(64);
    const fakeShaB = "b".repeat(64);
    const shardSize = 64 * 1024 ** 2; // 1 piece at 64 MiB
    writeHashCache(
      {
        length: shardSize,
        sha256: fakeShaA,
        piecesRoot: "1".repeat(64),
        v1PiecesPaddedHex: "2".repeat(40),
        v1PiecesUnpaddedHex: "2".repeat(40),
      },
      bigPl,
      incDir,
    );
    const delta = estimateUncachedBytes(
      [
        { path: "data/part-0.parquet", size: shardSize, lfsSha256: fakeShaA },
        { path: "README.md", size: 4096, lfsSha256: "" },
        { path: "data/part-new.parquet", size: shardSize, lfsSha256: fakeShaB },
      ],
      bigTotal,
      incDir,
    );
    if (
      delta.pieceLength !== bigPl ||
      delta.cachedFiles !== 1 ||
      delta.cachedBytes !== shardSize ||
      delta.uncachedFiles !== 2 ||
      delta.uncachedBytes !== shardSize + 4096
    ) {
      throw new Error(`SELF-TEST FAIL (estimateUncachedBytes mismatch: ${JSON.stringify(delta)})`);
    }
    if (effectiveJobBytes({ bytesTotal: bigTotal, uncachedBytes: 4096 }) !== 4096) {
      throw new Error("SELF-TEST FAIL (effectiveJobBytes should prefer uncachedBytes)");
    }
  } finally {
    rmSync(incDir, { recursive: true, force: true });
  }

  // 9. Fair per-lane hash worker scheduler (fast-lane burst + anti-starvation round-robin)
  {
    let spawned = 0;
    let terminated = 0;
    const sched = createHashWorkerScheduler(2, () => ({
      id: ++spawned,
      terminate() {
        terminated += 1;
      },
    }));
    // Heavy lane occupies both regular workers + queues 2 more heavy shards
    const h1 = await sched.acquire("heavy");
    const h2 = await sched.acquire("heavy");
    let order = [];
    const h3p = sched.acquire("heavy").then((w) => {
      order.push("h3");
      return w;
    });
    const h4p = sched.acquire("heavy").then((w) => {
      order.push("h4");
      return w;
    });
    // Fast lane arrives while heavy holds 2/2 workers: gets immediate dedicated burst worker (#3),
    // and its next queued file alternates ahead of h4 instead of starving behind h3+h4.
    const f1 = await sched.acquire("fast");
    if (spawned !== 3 || sched.inUseByLane.fast !== 1 || sched.inUseByLane.heavy !== 2) {
      throw new Error("SELF-TEST FAIL (fast-lane burst worker did not bypass heavy saturation)");
    }
    const f2p = sched.acquire("fast").then((w) => {
      order.push("f2");
      return w;
    });
    sched.release(h1); // lastDispatched was "fast" (f1) -> dispatches h3
    const h3 = await h3p;
    sched.release(h2); // lastDispatched was "heavy" (h3) -> dispatches f2 ahead of h4!
    const f2 = await f2p;
    if (order[0] !== "h3" || order[1] !== "f2") {
      throw new Error(`SELF-TEST FAIL (lane alternation mismatch: ${order.join(",")})`);
    }
    sched.release(f1); // dispatches h4
    const h4 = await h4p;
    // Drain all remaining active workers -> surplus burst worker (#3) auto-retires
    sched.release(h3);
    sched.release(f2);
    sched.release(h4);
    if (terminated !== 1 || sched.workerCount() !== 2) {
      throw new Error(
        `SELF-TEST FAIL (surplus burst worker not retired: terminated=${terminated}, count=${sched.workerCount()})`,
      );
    }
  }

  console.log(
    JSON.stringify({
      selfTest: "PASS",
      packingStandard: "v1.1",
      v11Vector: {
        bytes: v11Actual.infoBytes.length,
        v1: v11Actual.infoHashV1,
        v2: v11Actual.infoHashV2,
      },
      canonicalVectorsV10: vectorSummary,
      single: { v1: actualSingle.infoHashV1, v2: actualSingle.infoHashV2 },
      hashCache: "PASS",
      incrementalRefresh: "PASS",
      subset: "PASS",
      magnetBep9: "PASS",
      spaceParse: "PASS",
      subfolders: "PASS",
      laneScheduler: "PASS",
      torrentBuilder: (() => {
        const tb = buildTorrentBuffer(v11Actual.infoBytes, {
          trackers: DEFAULT_TRACKERS,
          webSeeds: [
            "https://nostrface.co/ws/model/unsloth/Qwen4-35B-A3B-GGUF/3ef64303abd0e81681d257437fc35d1ab0d49519/",
            "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/3ef64303abd0e81681d257437fc35d1ab0d49519/",
          ],
        });
        const sliced = extractRawInfoBytes(tb);
        if (
          !sliced.equals(v11Actual.infoBytes) ||
          createHash("sha1").update(sliced).digest("hex") !== v11Actual.infoHashV1 ||
          tb.toString("latin1").includes("huggingface.co") ||
          !tb.toString("latin1").includes("nostrface.co/ws/") ||
          !isPickleFilePath("bios_dev.pkl") ||
          !isPickleFilePath("frontend/assets/en_pos.bin.gz") ||
          isPickleFilePath("edit/directions.npz")
        ) {
          throw new Error("SELF-TEST FAIL (buildTorrentBuffer / extractRawInfoBytes / isPickleFilePath)");
        }
        return "PASS";
      })(),
      eventId: signed.id,
    }),
  );
}

// ---------------------------------------------------------------------------
// Hugging Face URL parsing & metadata inspection
// ---------------------------------------------------------------------------
const SAFE_SEG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SAFE_REV = /^[A-Za-z0-9._/-]+$/;
const SAFE_SUBPATH_SEG = /^[A-Za-z0-9._@+ -]+$/;
function isSafeRepoSeg(seg) {
  return (
    typeof seg === "string" &&
    seg.length > 0 &&
    seg !== "." &&
    seg !== ".." &&
    !seg.startsWith("-") &&
    SAFE_SEG.test(seg)
  );
}

function normalizeSubpath(raw) {
  const clean = String(raw || "").trim().replace(/^\/+|\/+$/g, "");
  if (!clean) return "";
  const segs = clean.split("/").filter(Boolean);
  for (const seg of segs) {
    if (seg === "." || seg === ".." || !SAFE_SUBPATH_SEG.test(seg)) {
      throw new Error(`Invalid subfolder path: ${raw}`);
    }
  }
  return segs.join("/");
}

export function parseHfInput(rawInput, explicitType, explicitRevision, explicitSubpath) {
  const s = String(rawInput || "").trim();
  if (!s) throw new Error("Repository URL or org/repo is required");

  let type = explicitType === "dataset" ? "dataset" : explicitType === "space" ? "space" : "model";
  let repoId = "";
  let revision = String(explicitRevision || "").trim() || "main";
  let subpath = normalizeSubpath(explicitSubpath);

  if (/^https?:\/\//i.test(s)) {
    let u;
    try {
      u = new URL(s);
    } catch {
      throw new Error("Invalid URL");
    }
    const host = u.hostname.toLowerCase();
    if (host !== "huggingface.co" && host !== "www.huggingface.co" && host !== "hf.co") {
      throw new Error("Only huggingface.co / hf.co URLs are supported");
    }
    const segs = u.pathname
      .split("/")
      .filter(Boolean)
      .map((seg) => decodeURIComponent(seg));
    let idx = 0;
    if (segs[0] === "datasets") {
      type = "dataset";
      idx = 1;
    } else if (segs[0] === "models") {
      type = "model";
      idx = 1;
    } else if (segs[0] === "spaces") {
      type = "space";
      idx = 1;
    }
    if (segs.length < idx + 2) {
      throw new Error("Expected https://huggingface.co/<org>/<repo>");
    }
    repoId = `${segs[idx]}/${segs[idx + 1]}`;
    if (segs[idx + 2] === "tree" && segs[idx + 3]) {
      if (!explicitRevision) revision = segs[idx + 3];
      if (!subpath && segs.length > idx + 4) {
        subpath = normalizeSubpath(segs.slice(idx + 4).join("/"));
      }
    }
  } else {
    let clean = s.replace(/^\/+|\/+$/g, "");
    if (clean.startsWith("datasets/")) {
      type = "dataset";
      clean = clean.slice("datasets/".length);
    } else if (clean.startsWith("models/")) {
      type = "model";
      clean = clean.slice("models/".length);
    } else if (clean.startsWith("spaces/")) {
      type = "space";
      clean = clean.slice("spaces/".length);
    }
    const parts = clean.split("/").filter(Boolean);
    if (parts.length < 2) {
      throw new Error("Expected <org>/<repo> or a huggingface.co URL");
    }
    repoId = `${parts[0]}/${parts[1]}`;
    if (!subpath && parts.length > 2) {
      if (parts[2] === "tree" && parts[3]) {
        if (!explicitRevision) revision = parts[3];
        if (parts.length > 4) subpath = normalizeSubpath(parts.slice(4).join("/"));
      } else {
        subpath = normalizeSubpath(parts.slice(2).join("/"));
      }
    }
  }

  const [org, repo] = repoId.split("/");
  if (!isSafeRepoSeg(org) || !isSafeRepoSeg(repo)) {
    throw new Error(`Invalid repository name: ${repoId}`);
  }
  if (!SAFE_REV.test(revision) || revision.includes("..")) {
    throw new Error(`Invalid revision: ${revision}`);
  }
  return { repoId, type, revision, subpath };
}

function hfHeaders() {
  const h = { "User-Agent": USER_AGENT };
  const tok = process.env.HF_TOKEN || process.env.HUGGING_FACE_HUB_TOKEN || "";
  if (tok) h.Authorization = `Bearer ${tok}`;
  return h;
}

async function fetchHfRepoMeta(repoId, type, revision) {
  const kindPath = type === "dataset" ? "datasets" : "models";
  const revQuery = revision && revision !== "main" ? `/revision/${encodeURIComponent(revision)}` : "";
  const url = `https://huggingface.co/api/${kindPath}/${repoId}${revQuery}`;
  const res = await fetch(url, { headers: hfHeaders(), signal: AbortSignal.timeout(20_000) });
  if (res.status === 404) throw new Error(`Repository not found on Hugging Face: ${repoId}`);
  if (res.status === 401 || res.status === 403) {
    throw new Error(`Repository is private or gated on Hugging Face: ${repoId}`);
  }
  if (!res.ok) throw new Error(`Hugging Face API HTTP ${res.status} for ${repoId}`);
  const meta = await res.json();
  if (meta.private || meta.gated) {
    throw new Error(`Repository ${repoId} is gated/private; only public weights can be archived`);
  }
  if (!meta.sha || !/^[0-9a-f]{40}$/i.test(meta.sha)) {
    throw new Error(`Could not resolve commit SHA for ${repoId}@${revision}`);
  }
  return meta;
}

async function fetchHfTreeFiles(repoId, type, commitSha, subpath = "") {
  const kindPath = type === "dataset" ? "datasets" : "models";
  const all = [];
  const subPart = subpath
    ? "/" + subpath.split("/").map(encodeURIComponent).join("/")
    : "";
  let url = `https://huggingface.co/api/${kindPath}/${repoId}/tree/${commitSha}${subPart}?recursive=true&limit=1000`;
  while (url) {
    const res = await fetch(url, { headers: hfHeaders(), signal: AbortSignal.timeout(25_000) });
    if (res.status === 404 && subpath) {
      throw new Error(`Subfolder "${subpath}" not found in ${repoId}@${commitSha.slice(0, 12)}`);
    }
    if (!res.ok) throw new Error(`Hugging Face tree API HTTP ${res.status}`);
    const page = await res.json();
    for (const item of page) {
      if (item.type === "file") {
        if (shouldExcludePath(item.path)) continue;
        all.push({
          path: item.path,
          size: Number(item.size || 0),
          lfsSha256: item.lfs?.oid ? String(item.lfs.oid).toLowerCase() : null,
        });
      }
    }
    if (all.length > MAX_FILES_PER_REPO) {
      throw new Error(`Repository exceeds max file limit (${MAX_FILES_PER_REPO} files)`);
    }
    const link = res.headers.get("link") || "";
    const m = link.match(/<([^>]+)>;\s*rel="next"/);
    url = m ? m[1] : null;
  }
  if (all.length === 0) {
    throw new Error(subpath ? `Subfolder "${subpath}" has no files to archive` : "Repository has no files to archive");
  }
  all.sort((a, b) => compareTorrentPaths(a.path, b.path));
  return all;
}

function detectQuantization(repoId, files) {
  const hay = `${repoId} ${files.map((f) => f.path).join(" ")}`;
  const patterns = [
    /\b(NVFP4|MXFP4|FP4|FP8|BF16|FP16|INT4|INT8|W4A16|W8A8|AWQ|GPTQ|EXL2)\b/i,
    /\b(Q[2-8]_[0-9A-Z_]+)\b/i,
  ];
  for (const re of patterns) {
    const m = hay.match(re);
    if (m) return m[1].toUpperCase();
  }
  return undefined;
}

function detectParams(repoId, meta) {
  const total = meta?.safetensors?.total;
  if (typeof total === "number" && total > 0) {
    if (total >= 1e9) {
      const b = total / 1e9;
      return b >= 10 ? `${Math.round(b)}B` : `${b.toFixed(1).replace(/\.0$/, "")}B`;
    }
    if (total >= 1e6) return `${Math.round(total / 1e6)}M`;
  }
  const m = repoId.match(/(?:^|[-_/])(\d+(?:\.\d+)?[BM])(?=$|[-_/])/i);
  return m ? m[1].toUpperCase() : undefined;
}

function detectLicense(meta) {
  const cardLic = meta?.cardData?.license;
  if (typeof cardLic === "string" && cardLic.trim() && cardLic !== "other") {
    return cardLic.trim();
  }
  const tags = Array.isArray(meta?.tags) ? meta.tags : [];
  for (const t of tags) {
    if (typeof t === "string" && t.startsWith("license:")) {
      const val = t.slice("license:".length).trim();
      if (val && val !== "other") return val;
    }
  }
  return undefined;
}

function detectArchitecture(meta) {
  const mt = meta?.config?.model_type;
  if (typeof mt === "string" && mt.trim()) return mt.trim();
  const arch = Array.isArray(meta?.config?.architectures) ? meta.config.architectures[0] : "";
  if (typeof arch === "string" && arch.trim()) return arch.trim();
  return undefined;
}

function detectBaseModel(meta, selfRepoId) {
  const cleanSelf = String(selfRepoId || "").trim().toLowerCase();
  const normalize = (raw) => {
    const s = String(raw || "")
      .trim()
      .replace(/^https?:\/\/huggingface\.co\//i, "")
      .replace(/^(?:base_model:)?(?:quantized:|finetune:|adapter:|merge:)?/i, "")
      .replace(/\/+$/, "");
    if (!s || !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(s)) return null;
    if (s.toLowerCase() === cleanSelf) return null;
    return s;
  };
  const bm = meta?.cardData?.base_model;
  if (typeof bm === "string") {
    const hit = normalize(bm);
    if (hit) return hit;
  } else if (Array.isArray(bm)) {
    for (const item of bm) {
      const hit = normalize(item);
      if (hit) return hit;
    }
  }
  const tags = Array.isArray(meta?.tags) ? meta.tags : [];
  for (const t of tags) {
    if (typeof t === "string" && t.toLowerCase().startsWith("base_model:")) {
      const hit = normalize(t);
      if (hit) return hit;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Relay catalog lookup (in-memory 60s cached index -> O(1) instant dedup!)
// ---------------------------------------------------------------------------
const catalogCache = {
  fetchedAt: 0,
  byKey: new Map(), // `${type}:${repoId.toLowerCase()}:${sha}` & `${type}:${repoId.toLowerCase()}`
  archivedRepos: [], // deduplicated HF-backed archived repos for periodic revision-refresh checks
  pickleBtihs: new Set(), // btihs whose kind:2003 files or formats contain Python pickle payloads
  torrentMetaByHash: new Map(), // btih or btmh -> { btih, btmh, modelId, type, revision, upstream, totalSize, files, trackers, webSeeds }
  inflight: null,
};

function recordArchivedInCache(repoId, type, commitSha, info) {
  const base = `${type}:${repoId.toLowerCase()}`;
  catalogCache.byKey.set(base, info);
  if (commitSha) {
    catalogCache.byKey.set(`${base}:${commitSha.toLowerCase()}`, info);
  }
  if (info?.infoHash) {
    catalogCache.byKey.set(`btih:${String(info.infoHash).toLowerCase()}`, info);
  }
}

async function refreshCatalogCache(force = false) {
  const now = Date.now();
  if (!force && catalogCache.fetchedAt > 0 && now - catalogCache.fetchedAt < 300_000) {
    return;
  }
  if (catalogCache.inflight) return catalogCache.inflight;
  catalogCache.inflight = (async () => {
    try {
      const res = await fetch(SNAPSHOT_URL, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) return;
      const snap = await res.json();
      const events = Array.isArray(snap?.models) ? snap.models : [];
      const nextMap = new Map();
      const archivedRepoSeen = new Map();
      const nextPickleBtihs = new Set();
      const nextTorrentMeta = new Map();
      for (const raw of events) {
        const parsed = parseModelEvent(raw, { skipSignatureVerification: true });
        if (!parsed) continue;
        const btihLower = String(parsed.infoHashHex || "").toLowerCase();
        const btmhLower = parsed.infoHashV2 ? String(parsed.infoHashV2).toLowerCase() : null;
        if (btihLower) {
          const hasPkl =
            parsed.files.some((f) => isPickleFilePath(f.name)) ||
            parsed.formats.some((fmt) => /^(?:pickle|pytorch|ckpt|bin)$/i.test(fmt));
          if (hasPkl) nextPickleBtihs.add(btihLower);
          const prevMeta = nextTorrentMeta.get(btihLower);
          if (!prevMeta || parsed.files.length > prevMeta.files.length) {
            const metaEntry = {
              btih: btihLower,
              btmh: btmhLower,
              modelId: parsed.modelId,
              type: parsed.type,
              revision: parsed.revision || null,
              upstream: parsed.upstream || null,
              totalSize: parsed.totalSize || 0,
              files: parsed.files || [],
              trackers: parsed.trackers?.length ? parsed.trackers : DEFAULT_TRACKERS,
              webSeeds: (parsed.webSeedEntries || [])
                .filter((w) => !w.flat && w.url.includes("/ws/"))
                .map((w) => w.url),
            };
            nextTorrentMeta.set(btihLower, metaEntry);
            if (btmhLower) nextTorrentMeta.set(btmhLower, metaEntry);
          }
        }
        const info = {
          infoHash: parsed.infoHashHex,
          infoHashV2: parsed.infoHashV2 || null,
          oapContentId: parsed.oapContentId || null,
          revision: parsed.revision || null,
          eventId: parsed.eventId,
          url: parsed.type === "dataset" ? `/datasets/${parsed.modelId}` : `/${parsed.modelId}`,
        };
        const base = `${parsed.type}:${parsed.modelId.toLowerCase()}`;
        if (!nextMap.has(base)) nextMap.set(base, info);
        if (parsed.revision) {
          nextMap.set(`${base}:${parsed.revision.toLowerCase()}`, info);
        }
        if (parsed.infoHashHex) {
          const btihKey = `btih:${parsed.infoHashHex.toLowerCase()}`;
          if (!nextMap.has(btihKey)) nextMap.set(btihKey, info);
        }
        const revClean = String(parsed.revision || "").trim().toLowerCase();
        if (
          (parsed.type === "model" || parsed.type === "dataset") &&
          parsed.modelId.includes("/") &&
          !parsed.modelId.includes("--") &&
          revClean &&
          revClean !== "main" &&
          revClean !== "master" &&
          String(parsed.upstream || "").includes("huggingface.co/")
        ) {
          const prevEntry = archivedRepoSeen.get(base);
          if (!prevEntry || parsed.totalSize > prevEntry.totalSize) {
            archivedRepoSeen.set(base, {
              repoId: parsed.modelId,
              type: parsed.type,
              totalSize: parsed.totalSize || 0,
              createdAt: raw.created_at || 0,
            });
          }
        }
      }
      catalogCache.byKey = nextMap;
      catalogCache.pickleBtihs = nextPickleBtihs;
      catalogCache.torrentMetaByHash = nextTorrentMeta;
      // Prioritize datasets & recently archived repos first during rotation
      catalogCache.archivedRepos = [...archivedRepoSeen.values()].sort(
        (a, b) =>
          Number(b.type === "dataset") - Number(a.type === "dataset") ||
          b.createdAt - a.createdAt,
      );
      catalogCache.fetchedAt = Date.now();
    } catch {
      // keep previous cache if snapshot temporarily unreachable
    } finally {
      catalogCache.inflight = null;
    }
  })();
  return catalogCache.inflight;
}

async function findExistingArchive(repoId, type, commitSha) {
  await refreshCatalogCache();
  const base = `${type}:${repoId.toLowerCase()}`;
  if (commitSha) {
    const exact = catalogCache.byKey.get(`${base}:${commitSha.toLowerCase()}`);
    if (exact) return exact;
    return null;
  }
  return catalogCache.byKey.get(base) || null;
}

async function findExistingByBtih(infoHashHex) {
  if (!infoHashHex) return null;
  await refreshCatalogCache();
  return catalogCache.byKey.get(`btih:${String(infoHashHex).toLowerCase()}`) || null;
}

// ---------------------------------------------------------------------------
// Streaming HTTP fetchers (zero disk, bounded RAM)
// ---------------------------------------------------------------------------
// Shared rate-limit gate when HF returns HTTP 429
let hfRateLimitUntil = 0;
function parseRetryAfterMs(res, fallbackMs = 65_000) {
  const ra = res.headers?.get?.("retry-after");
  if (!ra) return fallbackMs;
  const secs = Number(ra);
  if (Number.isFinite(secs) && secs > 0) return Math.min(310_000, Math.max(5_000, secs * 1000 + 2000));
  const dateMs = Date.parse(ra);
  if (Number.isFinite(dateMs) && dateMs > Date.now()) {
    return Math.min(310_000, Math.max(5_000, dateMs - Date.now() + 2000));
  }
  return fallbackMs;
}
async function waitForHfRateGate() {
  const wait = hfRateLimitUntil - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}
function noteHf429(res) {
  const waitMs = parseRetryAfterMs(res, 65_000) + Math.floor(Math.random() * 4000);
  hfRateLimitUntil = Math.max(hfRateLimitUntil, Date.now() + waitMs);
  return waitMs;
}

async function fetchRangeChunkWithRetries(url, start, end, maxRetries = 8) {
  const wantLen = end - start + 1;
  let lastErr;
  let rateWaits = 0;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await waitForHfRateGate();
      const res = await safeFetchManualRedirects(
        url,
        {
          headers: { ...hfHeaders(), Range: `bytes=${start}-${end}` },
          signal: AbortSignal.timeout(90_000),
        },
        { maxRedirects: 5, checkDns: true },
      );
      if (res.status === 429 && rateWaits < 5) {
        rateWaits++;
        noteHf429(res);
        attempt--;
        continue;
      }
      if (res.status !== 206 && !(res.status === 200 && start === 0)) {
        throw new Error(`HTTP ${res.status}`);
      }
      const cl = Number(res.headers?.get?.("content-length") || "0");
      const maxAcceptBytes = Math.max(wantLen * 2, 64 * 1024 * 1024);
      if (cl > maxAcceptBytes) {
        try {
          await res.body?.cancel?.();
        } catch {
          /* ignore */
        }
        throw new Error(`upstream ignored Range header (Content-Length ${cl} > ${wantLen})`);
      }
      const parts = [];
      let gotBytes = 0;
      if (res.body) {
        for await (const chunk of res.body) {
          const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          gotBytes += b.byteLength;
          if (gotBytes > maxAcceptBytes) {
            throw new Error(`upstream ignored Range header (streamed > ${maxAcceptBytes} bytes)`);
          }
          parts.push(b);
        }
      }
      const rawBuf = Buffer.concat(parts, gotBytes);
      const buf = res.status === 200 && rawBuf.byteLength >= end + 1 ? rawBuf.subarray(start, end + 1) : rawBuf;
      if (buf.byteLength !== wantLen) {
        throw new Error(`short range: got ${buf.byteLength}, want ${wantLen}`);
      }
      return buf;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, Math.min(15_000, 1200 * attempt)));
    }
  }
  throw lastErr;
}

// Multi-core worker_threads pool for >32 MiB files with fair per-lane scheduling
// so multi-TB heavy-lane jobs can never starve fast-lane models behind queued 20 GB shards.
const WORKER_SCRIPT = path.join(__dirname, "hf-hash-worker.mjs");

export function createHashWorkerScheduler(maxWorkers, spawnWorker) {
  let workers = [];
  const idle = [];
  const waiters = { fast: [], heavy: [] };
  const inUseByLane = { fast: 0, heavy: 0 };
  const workerLane = new Map();
  let lastDispatchedLane = "heavy";
  let nextTaskId = 1;

  function normLane(lane) {
    return lane === "fast" ? "fast" : "heavy";
  }

  function pickWaitingLane() {
    const hasFast = waiters.fast.length > 0;
    const hasHeavy = waiters.heavy.length > 0;
    if (!hasFast && !hasHeavy) return null;
    if (hasFast && !hasHeavy) return "fast";
    if (hasHeavy && !hasFast) return "heavy";
    if (inUseByLane.fast === 0) return "fast";
    if (inUseByLane.heavy === 0) return "heavy";
    return lastDispatchedLane === "fast" ? "heavy" : "fast";
  }

  function assignWorker(w, lane) {
    workerLane.set(w, lane);
    inUseByLane[lane] += 1;
    lastDispatchedLane = lane;
    return w;
  }

  function acquire(lane = "heavy") {
    const l = normLane(lane);
    if (idle.length > 0) {
      return Promise.resolve(assignWorker(idle.pop(), l));
    }
    const allowFastBurst =
      maxWorkers > 0 &&
      l === "fast" &&
      inUseByLane.fast === 0 &&
      workers.length === maxWorkers;
    if (workers.length < maxWorkers || allowFastBurst) {
      const w = spawnWorker();
      if (w) {
        workers.push(w);
        return Promise.resolve(assignWorker(w, l));
      }
    }
    return new Promise((resolve) => waiters[l].push(resolve));
  }

  function release(w, failed = false) {
    const prevLane = workerLane.get(w);
    if (prevLane) {
      workerLane.delete(w);
      inUseByLane[prevLane] = Math.max(0, inUseByLane[prevLane] - 1);
    }
    if (failed) {
      workers = workers.filter((x) => x !== w);
      try {
        void w.terminate?.();
      } catch {
        /* ignore */
      }
      const nextLane = pickWaitingLane();
      if (nextLane && workers.length < maxWorkers) {
        const replacement = spawnWorker();
        if (replacement) {
          workers.push(replacement);
          const resolve = waiters[nextLane].shift();
          resolve(assignWorker(replacement, nextLane));
        }
      }
      return;
    }
    const nextLane = pickWaitingLane();
    if (nextLane) {
      const resolve = waiters[nextLane].shift();
      resolve(assignWorker(w, nextLane));
      return;
    }
    // Retire any temporary fast-lane burst worker once queues drain back to steady state.
    if (workers.length > maxWorkers) {
      workers = workers.filter((x) => x !== w);
      try {
        void w.terminate?.();
      } catch {
        /* ignore */
      }
      return;
    }
    idle.push(w);
  }

  return {
    acquire,
    release,
    inUseByLane,
    waiters,
    workerCount: () => workers.length,
    nextId: () => nextTaskId++,
  };
}

const hashWorkerPool = createHashWorkerScheduler(HASH_WORKER_COUNT, () => {
  if (!existsSync(WORKER_SCRIPT)) return null;
  const w = new Worker(WORKER_SCRIPT, { execArgv: [] });
  w.unref();
  return w;
});

async function streamFileViaWorker(
  url,
  totalSize,
  expectedSha256,
  pieceLength,
  padLast,
  onBytes,
  lane = "heavy",
) {
  const w = await hashWorkerPool.acquire(lane);
  const id = hashWorkerPool.nextId();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      w.off("message", onMsg);
      w.off("error", onErr);
      w.off("exit", onExit);
    };
    const onMsg = (msg) => {
      if (!msg || msg.id !== id) return;
      if (msg.type === "progress") {
        if (onBytes && msg.bytes > 0) onBytes(msg.bytes);
      } else if (msg.type === "done") {
        cleanup();
        hashWorkerPool.release(w, false);
        resolve(msg.result);
      } else if (msg.type === "error") {
        cleanup();
        hashWorkerPool.release(w, false);
        reject(new Error(msg.error || "worker hash error"));
      }
    };
    const onErr = (err) => {
      cleanup();
      hashWorkerPool.release(w, true);
      reject(err);
    };
    const onExit = (code) => {
      cleanup();
      hashWorkerPool.release(w, true);
      reject(new Error(`hash worker exited unexpectedly (${code})`));
    };
    w.on("message", onMsg);
    w.on("error", onErr);
    w.on("exit", onExit);
    w.postMessage({
      id,
      url,
      totalSize,
      expectedSha256,
      pieceLength,
      padLast,
      chunkBytes: RANGE_CHUNK_BYTES,
      prefetch: RANGE_PREFETCH,
      headers: hfHeaders(),
    });
  });
}

async function streamFileZeroDisk(
  url,
  totalSize,
  expectedSha256,
  pieceLength,
  padLast,
  onBytes,
  lane = "heavy",
) {
  if (totalSize > 32 * 1024 * 1024) {
    if (HASH_WORKER_COUNT > 0 && existsSync(WORKER_SCRIPT)) {
      return streamFileViaWorker(url, totalSize, expectedSha256, pieceLength, padLast, onBytes, lane);
    }
    const totalChunks = Math.ceil(totalSize / RANGE_CHUNK_BYTES);
    async function* orderedChunks() {
      const inflight = new Map();
      let launchIdx = 0;
      const launch = () => {
        while (launchIdx < totalChunks && inflight.size < RANGE_PREFETCH) {
          const ci = launchIdx++;
          const start = ci * RANGE_CHUNK_BYTES;
          const end = Math.min(totalSize - 1, start + RANGE_CHUNK_BYTES - 1);
          const p = fetchRangeChunkWithRetries(url, start, end);
          p.catch(() => {});
          inflight.set(ci, p);
        }
      };
      launch();
      for (let ci = 0; ci < totalChunks; ci++) {
        const buf = await inflight.get(ci);
        inflight.delete(ci);
        launch();
        yield buf;
      }
    }
    const r = await hashSingleFileStream(orderedChunks(), pieceLength, padLast, onBytes);
    if (r.length !== totalSize) throw new Error(`length mismatch: ${r.length} != ${totalSize}`);
    if (expectedSha256 && r.sha256 !== expectedSha256) {
      throw new Error(`upstream SHA-256 mismatch: ${r.sha256} != ${expectedSha256}`);
    }
    return r;
  }

  // Small file (<= 32 MiB): single streamed GET with 429-aware retries
  let lastErr;
  let rateWaits = 0;
  for (let attempt = 1; attempt <= 6; attempt++) {
    let streamedThisAttempt = 0;
    try {
      await waitForHfRateGate();
      const res = await safeFetchManualRedirects(
        url,
        {
          headers: hfHeaders(),
          signal: AbortSignal.timeout(90_000),
        },
        { maxRedirects: 5, checkDns: true },
      );
      if (res.status === 429 && rateWaits < 5) {
        rateWaits++;
        noteHf429(res);
        attempt--;
        continue;
      }
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const r = await hashSingleFileStream(res.body, pieceLength, padLast, (n) => {
        streamedThisAttempt += n;
        if (onBytes) onBytes(n);
      });
      if (r.length !== totalSize) throw new Error(`length mismatch: ${r.length} != ${totalSize}`);
      if (expectedSha256 && r.sha256 !== expectedSha256) {
        throw new Error(`upstream SHA-256 mismatch: ${r.sha256} != ${expectedSha256}`);
      }
      return r;
    } catch (err) {
      if (streamedThisAttempt > 0 && onBytes) onBytes(-streamedThisAttempt);
      lastErr = err;
      await new Promise((r) => setTimeout(r, Math.min(15_000, 1500 * attempt)));
    }
  }
  throw lastErr;
}

// ---------------------------------------------------------------------------
// Queue state & persistence
// ---------------------------------------------------------------------------
const state = {
  jobs: [], // queued + running + recent completed/failed
  trending: {
    enabled: TRENDING_ENABLED,
    lastRunAt: null,
    lastEnqueued: 0,
    lastError: null,
    intervalMs: TRENDING_INTERVAL_MS,
  },
};

function loadState() {
  try {
    if (!existsSync(STATE_PATH)) return;
    const raw = JSON.parse(readFileSync(STATE_PATH, "utf8"));
    if (Array.isArray(raw?.jobs)) {
      // Any job that was mid-flight before a restart moves back to queued.
      state.jobs = raw.jobs.map((j) =>
        j.status === "running"
          ? { ...j, status: "queued", bytesDone: 0, filesDone: 0, currentFile: null, mbPerSec: 0 }
          : j,
      );
    }
    if (raw?.trending) {
      state.trending = {
        ...state.trending,
        ...raw.trending,
        enabled: TRENDING_ENABLED,
        intervalMs: TRENDING_INTERVAL_MS,
      };
    }
  } catch (err) {
    console.error(`[archiver] failed to load state: ${err.message}`);
  }
}

function saveState() {
  try {
    mkdirSync(path.dirname(STATE_PATH), { recursive: true });
    // Trim old terminal jobs while preserving all queued/running jobs
    const active = state.jobs.filter((j) => j.status === "queued" || j.status === "running");
    const done = state.jobs
      .filter((j) => j.status !== "queued" && j.status !== "running")
      .slice(0, MAX_HISTORY_JOBS);
    state.jobs = [...active, ...done];
    const tmp = `${STATE_PATH}.tmp.${process.pid}`;
    writeFileSync(tmp, JSON.stringify(state, null, 2));
    renameSyncWithWin32Retry(tmp, STATE_PATH);
  } catch (err) {
    console.error(`[archiver] failed to save state: ${err.message}`);
  }
}

// Per-IP rate limiter & per-infohash swarm-scrape cooldown
const ipBuckets = new Map();
const MAX_IP_BUCKETS = 4096;
const SCRAPE_COOLDOWN_MS = 5 * 60_000;
const scrapeCache = new Map();
const MAX_SCRAPE_CACHE = 4096;
function isLoopbackAddr(addr) {
  const s = String(addr || "").trim().toLowerCase();
  return s === "127.0.0.1" || s === "::1" || s === "::ffff:127.0.0.1";
}
function checkRateLimit(ip, { directLoopbackNoForward = false } = {}) {
  if (directLoopbackNoForward) return true;
  const key = ip || "unknown";
  const now = Date.now();
  if (ipBuckets.size >= MAX_IP_BUCKETS && !ipBuckets.has(key)) {
    for (const [k, tsList] of ipBuckets) {
      if (!tsList.some((ts) => now - ts < RATE_WINDOW_MS)) ipBuckets.delete(k);
    }
    if (ipBuckets.size >= MAX_IP_BUCKETS) {
      const oldest = ipBuckets.keys().next().value;
      if (oldest !== undefined) ipBuckets.delete(oldest);
    }
  }
  const prev = (ipBuckets.get(key) || []).filter((ts) => now - ts < RATE_WINDOW_MS);
  if (prev.length >= RATE_MAX_PER_IP) return false;
  prev.push(now);
  ipBuckets.set(key, prev);
  return true;
}

// ---------------------------------------------------------------------------
// Enqueue & 2-Lane Worker Loop (fast lane <= 20 GiB + heavy lane > 20 GiB)
// ---------------------------------------------------------------------------
const activeLanes = { fast: false, heavy: false, magnet: false, space: false };

export function summarizeLeafSubfolders(files, maxBytes, repoId, type = "model", revision = "main", limit = 24) {
  const byDir = new Map();
  for (const f of files || []) {
    const p = String(f?.path || "").replace(/^\/+/, "");
    const idx = p.lastIndexOf("/");
    if (idx <= 0) continue;
    const dir = p.slice(0, idx);
    const cur = byDir.get(dir) || { subpath: dir, bytes: 0, files: 0 };
    cur.bytes += Number(f?.size || 0);
    cur.files += 1;
    byDir.set(dir, cur);
  }
  const prefix = type === "dataset" ? `datasets/${repoId}` : repoId;
  const revEnc = encodeURIComponent(revision || "main");
  return Array.from(byDir.values())
    .map((entry) => ({
      ...entry,
      fits: entry.bytes <= maxBytes,
      url: `https://huggingface.co/${prefix}/tree/${revEnc}/${entry.subpath.split("/").map(encodeURIComponent).join("/")}`,
    }))
    .sort((a, b) => Number(b.fits) - Number(a.fits) || a.bytes - b.bytes || a.subpath.localeCompare(b.subpath))
    .slice(0, limit);
}

async function enqueueRepo({
  repoId,
  type,
  revision,
  subpath = "",
  source = "user",
  priority: priorityOverride,
  maxBytes = MAX_USER_REPO_BYTES,
  maxFiles = MAX_FILES_PER_REPO,
  allowIncrementalOverCap = false,
}) {
  assertAllowedHfRepo(repoId);
  const cleanSubpath = normalizeSubpath(subpath);
  const modelId = archiveModelId(repoId, cleanSubpath);
  const meta = await fetchHfRepoMeta(repoId, type, revision);
  const commitSha = meta.sha;
  // User jobs (10+) > new trending releases (2) > background revision refreshes (1)
  const defaultPriority = source === "user" ? 10 : source === "trending" ? 2 : 1;
  const requestedPriority =
    Number.isFinite(Number(priorityOverride)) && Number(priorityOverride) > 0
      ? Math.max(1, Math.min(100, Math.floor(Number(priorityOverride))))
      : defaultPriority;

  // Check if already archived at this exact commit SHA
  const existingArchive = await findExistingArchive(modelId, type, commitSha);
  if (existingArchive) {
    return { status: "already_archived", existing: existingArchive };
  }

  // Check if already in active queue (allow live priority boost on queued jobs)
  const dup = state.jobs.find(
    (j) =>
      (j.status === "queued" || j.status === "running") &&
      j.repoId.toLowerCase() === modelId.toLowerCase() &&
      j.type === type &&
      j.commitSha === commitSha,
  );
  if (dup) {
    if (requestedPriority !== dup.priority && Number.isFinite(Number(priorityOverride))) {
      dup.priority = requestedPriority;
      saveState();
    }
    return { status: dup.status, job: dup };
  }

  const queuedCount = state.jobs.filter((j) => j.status === "queued").length;
  if (queuedCount >= MAX_QUEUED_JOBS) {
    throw new Error(`Archiver queue is full (${MAX_QUEUED_JOBS} pending jobs); try again shortly`);
  }

  const files = await fetchHfTreeFiles(repoId, type, commitSha, cleanSubpath);
  const totalBytes = files.reduce((s, f) => s + f.size, 0);
  const delta = estimateUncachedBytes(files, totalBytes);
  const isKnownIncremental =
    allowIncrementalOverCap && catalogCache.byKey.has(`${type}:${modelId.toLowerCase()}`);
  if (isKnownIncremental) {
    if (files.length > MAX_FILES_PER_REPO) {
      throw new Error(`Repository has ${files.length} files (exceeds ${MAX_FILES_PER_REPO} file limit)`);
    }
    if (delta.uncachedFiles > maxFiles) {
      throw new Error(
        `Repository update has ${delta.uncachedFiles} uncached files (exceeds ${maxFiles} auto-archiver uncached file limit)`,
      );
    }
  } else if (files.length > maxFiles) {
    throw new Error(`Repository has ${files.length} files (exceeds ${maxFiles} auto-archiver file limit)`);
  }
  const incrementalAllowed =
    isKnownIncremental &&
    totalBytes <= MAX_USER_REPO_BYTES &&
    delta.uncachedBytes <= maxBytes;

  if (totalBytes > maxBytes && !incrementalAllowed) {
    const gib = (totalBytes / 1024 ** 3).toFixed(1);
    const capGib = (maxBytes / 1024 ** 3).toFixed(0);
    const hint = !cleanSubpath
      ? " — pick a specific subfolder below (or paste /tree/main/<folder>) to archive just one quant"
      : "";
    const err = new Error(`Repository is ${gib} GiB (exceeds ${capGib} GiB limit${hint})`);
    if (!cleanSubpath) {
      const subfolders = summarizeLeafSubfolders(files, maxBytes, repoId, type, revision || "main");
      if (subfolders.length > 0) {
        err.subfolders = subfolders;
        err.repoId = repoId;
        err.revision = revision || "main";
        err.type = type;
      }
    }
    throw err;
  }
  if (incrementalAllowed && totalBytes > maxBytes) {
    console.error(
      `[archiver:incremental] ${type}:${modelId}@${commitSha.slice(0, 12)} (${(totalBytes / 1024 ** 3).toFixed(1)} GiB total, ${(delta.uncachedBytes / 1024 ** 2).toFixed(1)} MiB uncached, ${delta.cachedFiles}/${files.length} shards cached)`,
    );
  }

  const job = {
    id: randomBytes(6).toString("hex"),
    repoId: modelId,
    hfRepoId: repoId,
    subpath: cleanSubpath || null,
    type,
    revision: revision || "main",
    commitSha,
    source, // "user" | "trending" | "refresh"
    priority: requestedPriority,
    status: "queued",
    filesTotal: files.length,
    filesDone: 0,
    bytesTotal: totalBytes,
    uncachedBytes: delta.uncachedBytes,
    bytesDone: 0,
    currentFile: null,
    mbPerSec: 0,
    createdAt: Math.floor(Date.now() / 1000),
    startedAt: null,
    completedAt: null,
    infoHash: null,
    infoHashV2: null,
    oapContentId: null,
    eventId: null,
    url: type === "dataset" ? `/datasets/${modelId}` : `/${modelId}`,
    error: null,
  };

  // Prune any prior failed records for this same (repoId, type) so a retry
  // doesn't leave a stale red FAILED card behind in history.
  state.jobs = state.jobs.filter(
    (j) =>
      !(
        j.status === "failed" &&
        j.repoId.toLowerCase() === modelId.toLowerCase() &&
        j.type === type
      ),
  );
  state.jobs.unshift(job);
  saveState();
  void kickWorker();
  return { status: "queued", job };
}

async function enqueueMagnet({ magnetUri, type = "model", source = "user" }) {
  const cleanUri = String(magnetUri || "").replace(/[\r\n]+/g, "").trim();
  const parsed = parseMagnet(cleanUri);
  if (!parsed.infoHashHex) {
    throw new Error("Magnet URI must include a BitTorrent v1 infohash (urn:btih)");
  }
  const btih = parsed.infoHashHex.toLowerCase();
  const existingArchive = await findExistingByBtih(btih);
  if (existingArchive) {
    return { status: "already_archived", existing: existingArchive };
  }

  const dup = state.jobs.find(
    (j) =>
      (j.status === "queued" || j.status === "running") &&
      j.kind === "magnet" &&
      String(j.infoHash || "").toLowerCase() === btih,
  );
  if (dup) {
    return { status: dup.status, job: dup };
  }

  const queuedCount = state.jobs.filter((j) => j.status === "queued").length;
  if (queuedCount >= MAX_QUEUED_JOBS) {
    throw new Error(`Archiver queue is full (${MAX_QUEUED_JOBS} pending jobs); try again shortly`);
  }

  const modelId = magnetArchiveModelId(parsed.name, btih);
  const job = {
    id: randomBytes(6).toString("hex"),
    kind: "magnet",
    magnetUri: cleanUri,
    displayName: parsed.name || btih.slice(0, 16),
    repoId: modelId,
    hfRepoId: null,
    subpath: null,
    type: type === "dataset" ? "dataset" : "model",
    revision: btih.slice(0, 12),
    commitSha: btih.slice(0, 12),
    source,
    priority: 10,
    status: "queued",
    filesTotal: 0,
    filesDone: 0,
    bytesTotal: parsed.length || 0,
    bytesDone: 0,
    currentFile: "Resolving BEP-9 swarm metadata…",
    mbPerSec: 0,
    createdAt: Math.floor(Date.now() / 1000),
    startedAt: null,
    completedAt: null,
    infoHash: btih,
    infoHashV2: parsed.infoHashV2Hex || null,
    oapContentId: null,
    eventId: null,
    url: type === "dataset" ? `/datasets/${modelId}` : `/${modelId}`,
    error: null,
  };

  state.jobs = state.jobs.filter(
    (j) => !(j.status === "failed" && j.kind === "magnet" && String(j.infoHash || "").toLowerCase() === btih),
  );
  state.jobs.unshift(job);
  saveState();
  void kickWorker();
  return { status: "queued", job };
}

async function enqueueSpace({ spaceId, dTag = "", revision = "main", source = "user" }) {
  assertAllowedHfRepo(spaceId);
  const recipe = findSpaceRecipe(spaceId);
  const resolvedDTag = String(dTag || "").trim().toLowerCase() || recipe?.dTag || suggestSpaceDTag(spaceId);
  if (!isValidNsiteDTag(resolvedDTag)) {
    throw new Error(
      `Invalid NIP-5A d-tag "${resolvedDTag}" (must be 1–13 lowercase alphanumeric/hyphen chars, no trailing hyphen)`,
    );
  }
  const mode = recipe?.mode || "auto";
  // Pre-validate public visibility & SDK (accepts sdk="static" and static-built sdk="docker" Spaces; rejects Gradio/Streamlit/GPU upfront)
  const meta = await fetchHfSpaceMeta(spaceId, fetch, undefined, mode);
  if (!recipe && meta.resolvedMode === "docker-static-crawl") {
    await probeDockerStaticSpace(spaceId, fetch);
  }

  const dup = state.jobs.find(
    (j) =>
      (j.status === "queued" || j.status === "running") &&
      j.kind === "space" &&
      j.repoId.toLowerCase() === spaceId.toLowerCase(),
  );
  if (dup) {
    return { status: dup.status, job: dup };
  }

  const queuedCount = state.jobs.filter((j) => j.status === "queued").length;
  if (queuedCount >= MAX_QUEUED_JOBS) {
    throw new Error(`Archiver queue is full (${MAX_QUEUED_JOBS} pending jobs); try again shortly`);
  }

  const job = {
    id: randomBytes(6).toString("hex"),
    kind: "space",
    repoId: spaceId,
    hfRepoId: spaceId,
    subpath: null,
    type: "space",
    dTag: resolvedDTag,
    spaceMode: recipe?.mode || meta.resolvedMode || "static",
    revision: revision || "main",
    commitSha: (meta.sha || revision || "main").slice(0, 12),
    source,
    priority: 10,
    status: "queued",
    filesTotal: 0,
    filesDone: 0,
    bytesTotal: 0,
    bytesDone: 0,
    currentFile: "Inspecting Hugging Face Space…",
    mbPerSec: 0,
    createdAt: Math.floor(Date.now() / 1000),
    startedAt: null,
    completedAt: null,
    infoHash: null,
    infoHashV2: null,
    oapContentId: null,
    eventId: null,
    url: "/spaces",
    error: null,
  };

  state.jobs = state.jobs.filter(
    (j) => !(j.status === "failed" && j.kind === "space" && j.repoId.toLowerCase() === spaceId.toLowerCase()),
  );
  state.jobs.unshift(job);
  saveState();
  void kickWorker();
  return { status: "queued", job };
}

export function effectiveJobBytes(job) {
  return typeof job?.uncachedBytes === "number" && Number.isFinite(job.uncachedBytes)
    ? job.uncachedBytes
    : Number(job?.bytesTotal || 0);
}

function pickNextQueuedJob(lane) {
  const queued = state.jobs.filter((j) => j.status === "queued");
  if (queued.length === 0) return null;
  const sortFn = (a, b) => b.priority - a.priority || a.createdAt - b.createdAt;
  if (lane === "space") {
    return queued.filter((j) => j.kind === "space").sort(sortFn)[0] || null;
  }
  if (lane === "magnet") {
    return queued.filter((j) => j.kind === "magnet").sort(sortFn)[0] || null;
  }
  const hfQueued = queued.filter((j) => j.kind !== "magnet" && j.kind !== "space");
  if (hfQueued.length === 0) return null;
  if (lane === "fast") {
    const small = hfQueued.filter((j) => effectiveJobBytes(j) <= FAST_LANE_MAX_BYTES).sort(sortFn);
    return small[0] || null;
  }
  // Heavy lane prefers > FAST_LANE_MAX_BYTES, falling back to any queued HF job if no heavy job is waiting.
  const heavy = hfQueued.filter((j) => effectiveJobBytes(j) > FAST_LANE_MAX_BYTES).sort(sortFn);
  if (heavy.length > 0) return heavy[0];
  return [...hfQueued].sort(sortFn)[0] || null;
}

async function processJob(job, sk, lane) {
  job.status = "running";
  job.lane = lane;
  job.startedAt = Math.floor(Date.now() / 1000);
  job.bytesDone = 0;
  job.filesDone = 0;
  job.error = null;
  saveState();

  const t0 = Date.now();
  const modelId = job.repoId;
  const hfRepoId = job.hfRepoId || job.repoId;
  const subpath = job.subpath || "";
  const { type, commitSha } = job;
  console.error(
    `[archiver] START ${job.id} ${type}:${modelId}@${commitSha.slice(0, 12)}${subpath ? ` [${subpath}]` : ""} (${job.source})`,
  );

  // Re-check catalog in case it arrived while waiting in queue (unless job.force is set)
  if (!job.force) {
    const existing = await findExistingArchive(modelId, type, commitSha);
    if (existing) {
      job.status = "completed";
      job.completedAt = Math.floor(Date.now() / 1000);
      job.filesDone = job.filesTotal;
      job.bytesDone = job.bytesTotal;
      job.infoHash = existing.infoHash;
      job.infoHashV2 = existing.infoHashV2;
      job.oapContentId = existing.oapContentId || null;
      job.eventId = existing.eventId;
      job.currentFile = null;
      saveState();
      return;
    }
  }

  const meta = await fetchHfRepoMeta(hfRepoId, type, commitSha);
  const files = await fetchHfTreeFiles(hfRepoId, type, commitSha, subpath);
  const totalBytes = files.reduce((s, f) => s + f.size, 0);
  job.filesTotal = files.length;
  job.bytesTotal = totalBytes;

  // Packing Standard v1.1 (bit-identical btih + btmh across PirateFace + OpenFace + NostrFace):
  //   - name: <org>--<repo>[--<subset>]@<commit_12>
  //   - piece length: target-2000 power-of-2 curve (256 KiB .. 256 MiB, max 57k pieces)
  //   - BEP-47 indexed `.pad/<n>-<pad>` on every real file (including last) when files.length > 1
  //   - unified dotfile/secret excludes (drops .gitattributes, dotfiles, __pycache__, keys)
  //   - always multi-file layout (`info.files` + `file tree`)
  const pieceLength = canonicalPieceLength(totalBytes);
  const name = canonicalSubsetName(hfRepoId, subpath, commitSha);
  const hfPathPrefix = type === "dataset" ? `datasets/${hfRepoId}` : hfRepoId;
  const padAllFiles = files.length > 1;

  const results = new Array(files.length);
  let nextIdx = 0;
  let lastProgressSave = Date.now();
  let streamedBytes = 0;
  const rateSamples = [{ ts: t0, bytes: 0 }];
  const RATE_WINDOW_MS_ROLLING = 15_000;
  job.cachedFiles = 0;
  job.cachedBytes = 0;

  const onBytes = (n) => {
    const now = Date.now();
    streamedBytes = Math.max(0, streamedBytes + n);
    job.bytesDone = Math.max(0, job.bytesDone + n);
    const lastSample = rateSamples[rateSamples.length - 1];
    if (now - lastSample.ts >= 250) {
      rateSamples.push({ ts: now, bytes: streamedBytes });
    } else {
      lastSample.bytes = streamedBytes;
    }
    const cutoff = now - RATE_WINDOW_MS_ROLLING;
    while (rateSamples.length > 2 && rateSamples[1].ts <= cutoff) {
      rateSamples.shift();
    }
    const anchor = rateSamples[0];
    const dt = Math.max(0.25, (now - anchor.ts) / 1000);
    const dBytes = Math.max(0, streamedBytes - anchor.bytes);
    job.mbPerSec = Number((dBytes / (1024 * 1024) / dt).toFixed(2));
    if (now - lastProgressSave > 5000) {
      lastProgressSave = now;
      saveState();
    }
  };

  function recordResult(idx, result) {
    const file = files[idx];
    results[idx] = { path: file.path, ...result };
    job.filesDone += 1;
    if (result.cached) {
      job.cachedFiles += 1;
      job.cachedBytes += file.size;
      job.bytesDone += file.size;
    }
  }

  // Credit all known shards immediately, preserving canonical file order.
  const missing = [];
  for (const [idx, file] of files.entries()) {
    const hit = readHashCache(file.lfsSha256, file.size, pieceLength, padAllFiles);
    if (hit) recordResult(idx, hit);
    else missing.push(idx);
  }
  if (job.cachedFiles) saveState();

  const worker = async () => {
    while (nextIdx < missing.length) {
      const idx = missing[nextIdx++];
      const f = files[idx];
      job.currentFile = f.path;
      const encPath = f.path.split("/").map(encodeURIComponent).join("/");
      const url = `https://huggingface.co/${hfPathPrefix}/resolve/${commitSha}/${encPath}`;
      const result = await hashShard(f, pieceLength, padAllFiles, () =>
        streamFileZeroDisk(url, f.size, f.lfsSha256, pieceLength, padAllFiles, onBytes, lane),
      );
      recordResult(idx, result);
    }
  };

  await Promise.all(Array.from({ length: FILE_CONCURRENCY }, () => worker()));

  const { infoHashV1, infoHashV2, infoBytes } = assembleInfoHashes({
    name,
    pieceLength,
    fileResults: results,
    forceMultiFile: true,
    indexedPad: true,
  });

  const bep19WebSeed = `https://nostrface.co/ws/${type}/${hfRepoId}/${commitSha}/`;
  const flatHfWebSeed = `https://huggingface.co/${hfPathPrefix}/resolve/${commitSha}/`;
  try {
    saveVerifiedTorrentFile(
      infoHashV1,
      buildTorrentBuffer(infoBytes, { trackers: DEFAULT_TRACKERS, webSeeds: [bep19WebSeed] }),
    );
  } catch (err) {
    console.error(`[archiver] warn caching .torrent for ${infoHashV1}: ${err?.message || err}`);
  }
  const upstreamUrl = subpath
    ? `https://huggingface.co/${hfPathPrefix}/tree/${commitSha}/${subpath.split("/").map(encodeURIComponent).join("/")}`
    : `https://huggingface.co/${hfPathPrefix}`;

  const input = {
    type,
    modelId,
    title: modelId,
    infoHashHex: infoHashV1,
    infoHashV2Hex: infoHashV2,
    totalSize: totalBytes,
    revision: commitSha,
    upstream: upstreamUrl,
    license: detectLicense(meta),
    architecture: detectArchitecture(meta),
    quantization: detectQuantization(modelId, files),
    params: detectParams(hfRepoId, meta),
    baseModel: detectBaseModel(meta, modelId),
    formats: detectFormats(files.map((f) => f.path)),
    description:
      typeof meta?.cardData?.summary === "string" && meta.cardData.summary.trim()
        ? meta.cardData.summary.trim().slice(0, 500)
        : `Archived from Hugging Face (${hfRepoId}${subpath ? `/${subpath}` : ""} @ ${commitSha.slice(0, 12)}) via NostrFace zero-disk RAM stream-archiver.`,
    trackers: DEFAULT_TRACKERS,
    webSeeds: [bep19WebSeed],
    flatWebSeeds: [flatHfWebSeed],
    files: results.map((r) => ({
      name: r.path,
      size: r.length,
      sha256: r.sha256,
      ...(r.piecesRoot ? { piecesRoot: r.piecesRoot } : {}),
    })),
  };
  input.oapContentId = computeOapTreeSha256(input.files);

  let signed = createModelEvent(input, sk);

  // Stay safely under relay MAX_EVENT_BYTES (512 KiB) for multi-thousand-file audio/image datasets.
  // Full per-file Merkle integrity remains anchored in the BEP-52 v2 infohash (btmh).
  const MAX_SAFE_EVENT_BYTES = 440 * 1024;
  let signedBytes = Buffer.byteLength(JSON.stringify(signed), "utf8");
  if (signedBytes > MAX_SAFE_EVENT_BYTES && input.files.length > 0) {
    const isMetaFile = (p) =>
      /(^|\/)(readme\.md|config\.json|tokenizer.*\.json|generation_config\.json|dataset_infos\.json)$/i.test(p) ||
      /\.(json|py|yaml|yml|toml|md)$/i.test(p);
    const metaFiles = input.files.filter((f) => isMetaFile(f.name));
    const dataFiles = input.files
      .filter((f) => !isMetaFile(f.name))
      .sort((a, b) => b.size - a.size);
    const prioritized = [...metaFiles, ...dataFiles];

    // Binary-search largest prefix of prioritized files whose signed event fits <= 420 KiB
    const targetBytes = 420 * 1024;
    let lo = 0;
    let hi = prioritized.length;
    let bestSigned = null;
    let bestCount = 0;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const compactDesc = `${input.description} (${input.files.length} total files; ${mid} inline entries — full file tree verified by BEP-52 btmh.)`;
      const candidate = createModelEvent(
        {
          ...input,
          description: compactDesc,
          files: prioritized.slice(0, mid),
        },
        sk,
      );
      const sz = Buffer.byteLength(JSON.stringify(candidate), "utf8");
      if (sz <= targetBytes) {
        bestSigned = candidate;
        bestCount = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (bestSigned) {
      console.log(
        `[archiver] compacted oversized event for ${modelId}: ${signedBytes} B (${input.files.length} files) -> ${Buffer.byteLength(JSON.stringify(bestSigned), "utf8")} B (${bestCount} inline files; full tree verified by btmh)`,
      );
      signed = bestSigned;
      signedBytes = Buffer.byteLength(JSON.stringify(signed), "utf8");
    }
  }

  // Publish to all configured relays in parallel with retries (require >= 1 OK)
  const acceptedBy = [];
  const rejectReasons = [];
  await Promise.all(
    PUBLISH_RELAYS.map(async (relayUrl) => {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const pool = new RelayPool([relayUrl], { timeoutMs: 15_000 });
        try {
          await pool.connect();
          const pub = await pool.publish(signed);
          if (pub.accepted) {
            acceptedBy.push(relayUrl);
            return;
          }
          const reason =
            pub.results?.map((r) => `${r.relay}:${r.message || "rejected"}`).join("; ") ||
            "rejected";
          rejectReasons.push(`${relayUrl}: ${reason}`);
          console.error(
            `[archiver] relay publish rejected (${relayUrl}, attempt ${attempt}/3, ${signedBytes} B): ${reason}`,
          );
        } catch (err) {
          rejectReasons.push(`${relayUrl}: ${err.message}`);
          console.error(
            `[archiver] relay publish warn (${relayUrl}, attempt ${attempt}/3): ${err.message}`,
          );
        } finally {
          pool.close();
        }
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, attempt * 2500));
        }
      }
    }),
  );
  if (acceptedBy.length === 0) {
    const detail = rejectReasons[0] ? ` (${rejectReasons[0]})` : "";
    throw new Error(`Signed event was not accepted by any relay${detail}`);
  }

  let oapManifestEventId = null;
  let oapLocationEventId = null;
  if (OAP_DUAL_EMIT && input.oapContentId) {
    try {
      const records = buildArchiverOapEvents({ ...input, hfRepoId, rootName: name }, pieceLength, sk);
      if (records.detachedTree) await hostOapTree(records.detachedTree);
      await Promise.all(acceptedBy.map(async (relayUrl) => {
        const pool = new RelayPool([relayUrl], { timeoutMs: 12_000 });
        try {
          await pool.connect();
          for (const event of [records.keysetEvent, records.manifestEvent, records.locationEvent]) {
            const result = await pool.publish(event);
            if (!result.accepted) throw new Error("OAP record rejected or timed out: " + event.id);
            if (event === records.manifestEvent) oapManifestEventId = event.id;
            if (event === records.locationEvent) oapLocationEventId = event.id;
          }
        } catch (err) {
          console.error(`[archiver] OAP dual-emit warn (${relayUrl}): ${err.message}`);
        } finally {
          pool.close();
        }
      }));
    } catch (err) {
      // The kind-2003 publish already succeeded. Keep that job successful.
      console.error(`[archiver] OAP dual-emit skipped: ${err.message}`);
    }
  }

  job.status = "completed";
  job.completedAt = Math.floor(Date.now() / 1000);
  job.currentFile = null;
  job.infoHash = infoHashV1;
  job.infoHashV2 = infoHashV2;
  job.oapContentId = input.oapContentId || null;
  job.eventId = signed.id;
  if (oapManifestEventId) job.oapManifestEventId = oapManifestEventId;
  if (oapLocationEventId) job.oapLocationEventId = oapLocationEventId;
  job.acceptedBy = acceptedBy;
  recordArchivedInCache(modelId, type, commitSha, {
    infoHash: infoHashV1,
    infoHashV2,
    oapContentId: input.oapContentId || null,
    revision: commitSha,
    eventId: signed.id,
    url: job.url,
  });
  saveState();

  if (XRAY_ENABLED && type === "model") {
    enqueueXrayCheck({
      repoId: modelId,
      hfRepoId,
      commitSha,
      infoHash: infoHashV1,
      formats: Array.isArray(input.formats) ? input.formats : [],
    });
  }

  const dt = Math.max(0.1, (Date.now() - t0) / 1000);
  const cacheNote =
    job.cachedBytes > 0
      ? `, ${(job.cachedBytes / 1024 ** 3).toFixed(2)} GiB cached (${job.cachedFiles} files)`
      : "";
  console.error(
    `[archiver] DONE ${job.id} ${modelId} (${(totalBytes / 1024 ** 3).toFixed(2)} GiB${cacheNote} in ${dt.toFixed(1)}s) -> ${infoHashV1}`,
  );
}

async function publishSignedEventToRelays(signed, signedBytes) {
  const acceptedBy = [];
  const rejectReasons = [];
  await Promise.all(
    PUBLISH_RELAYS.map(async (relayUrl) => {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const pool = new RelayPool([relayUrl], { timeoutMs: 15_000 });
        try {
          await pool.connect();
          const pub = await pool.publish(signed);
          if (pub.accepted) {
            acceptedBy.push(relayUrl);
            return;
          }
          const reason =
            pub.results?.map((r) => `${r.relay}:${r.message || "rejected"}`).join("; ") ||
            "rejected";
          rejectReasons.push(`${relayUrl}: ${reason}`);
          console.error(
            `[archiver] relay publish rejected (${relayUrl}, attempt ${attempt}/3, ${signedBytes} B): ${reason}`,
          );
        } catch (err) {
          rejectReasons.push(`${relayUrl}: ${err.message}`);
          console.error(
            `[archiver] relay publish warn (${relayUrl}, attempt ${attempt}/3): ${err.message}`,
          );
        } finally {
          pool.close();
        }
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, attempt * 2500));
        }
      }
    }),
  );
  if (acceptedBy.length === 0) {
    const detail = rejectReasons[0] ? ` (${rejectReasons[0]})` : "";
    throw new Error(`Signed event was not accepted by any relay${detail}`);
  }
  return acceptedBy;
}

async function processMagnetJob(job, sk) {
  job.status = "running";
  job.lane = "magnet";
  job.startedAt = Math.floor(Date.now() / 1000);
  job.currentFile = "Querying BitTorrent trackers & BEP-9 peers…";
  job.error = null;
  saveState();

  const t0 = Date.now();
  console.error(`[archiver:magnet] START ${job.id} btih:${job.infoHash}`);

  if (!job.force) {
    const existing = await findExistingByBtih(job.infoHash);
    if (existing) {
      job.status = "completed";
      job.completedAt = Math.floor(Date.now() / 1000);
      job.infoHash = existing.infoHash;
      job.infoHashV2 = existing.infoHashV2;
      job.eventId = existing.eventId;
      job.url = existing.url;
      job.currentFile = null;
      saveState();
      return;
    }
  }

  const resolved = await resolveMagnetMetadata(job.magnetUri, { timeoutMs: 25_000 });
  const { info, parsedMagnet, infoHashV1, infoHashV2 } = resolved;
  const check = validateAiTorrentFiles(info.files);
  if (!check.ok) {
    throw new Error(check.reason);
  }
  if (info.files.length > MAX_FILES_PER_REPO) {
    throw new Error(`Torrent has ${info.files.length} files (exceeds ${MAX_FILES_PER_REPO} limit)`);
  }
  if (info.totalSize > MAX_USER_REPO_BYTES) {
    throw new Error(
      `Torrent is ${(info.totalSize / 1024 ** 3).toFixed(1)} GiB (exceeds ${(MAX_USER_REPO_BYTES / 1024 ** 3).toFixed(0)} GiB limit)`,
    );
  }

  const displayTitle = info.name || parsedMagnet.name || `magnet-${infoHashV1.slice(0, 12)}`;
  const modelId = magnetArchiveModelId(displayTitle, infoHashV1);
  job.repoId = modelId;
  job.displayName = displayTitle;
  job.url = job.type === "dataset" ? `/datasets/${modelId}` : `/${modelId}`;
  job.filesTotal = info.files.length;
  job.filesDone = info.files.length;
  job.bytesTotal = info.totalSize;
  job.bytesDone = info.totalSize;
  job.currentFile = "Signing & publishing NIP-35 event…";
  saveState();

  const safeMagnetTrackers = [];
  for (const tr of parsedMagnet.trackers) {
    try {
      const u = new URL(tr);
      if (
        (u.protocol === "udp:" || u.protocol === "http:" || u.protocol === "https:") &&
        !u.username &&
        !u.password &&
        u.hostname &&
        u.hostname.toLowerCase() !== "localhost" &&
        !u.hostname.toLowerCase().endsWith(".local") &&
        !u.hostname.toLowerCase().endsWith(".internal")
      ) {
        safeMagnetTrackers.push(tr);
      }
    } catch {
      /* drop malformed tracker */
    }
  }
  const safeWebSeeds = [];
  for (const wsUrl of parsedMagnet.webSeeds) {
    try {
      await assertPublicUrl(wsUrl, { checkDns: true });
      safeWebSeeds.push(wsUrl);
    } catch {
      /* drop private/non-HTTPS magnet webseed */
    }
  }
  const mergedTrackers = [...new Set([...safeMagnetTrackers, ...DEFAULT_TRACKERS])];
  if (resolved.infoBytes) {
    try {
      saveVerifiedTorrentFile(
        infoHashV1,
        buildTorrentBuffer(resolved.infoBytes, { trackers: mergedTrackers, webSeeds: safeWebSeeds }),
      );
    } catch (err) {
      console.error(`[archiver:magnet] warn caching .torrent for ${infoHashV1}: ${err?.message || err}`);
    }
  }
  const filesForEvent = info.files.map((f) => ({
    name: f.name,
    size: f.size,
    ...(f.piecesRoot ? { piecesRoot: f.piecesRoot } : {}),
  }));
  const detectedFormats = detectFormats(filesForEvent.map((f) => f.name), job.type);
  const input = {
    type: job.type,
    modelId,
    title: displayTitle,
    infoHashHex: infoHashV1,
    ...(infoHashV2 ? { infoHashV2Hex: infoHashV2 } : {}),
    totalSize: info.totalSize,
    formats: detectedFormats,
    quantization: detectQuantization(displayTitle, filesForEvent.map((f) => ({ path: f.name }))),
    params: detectParams(displayTitle, null),
    description: `Archived from BitTorrent magnet swarm (btih:${infoHashV1.slice(0, 12)} · ${info.files.length} verified BEP-9 file${info.files.length === 1 ? "" : "s"}). Preserves the original publisher infohash.`,
    trackers: mergedTrackers,
    ...(safeWebSeeds.length > 0 ? { webSeeds: safeWebSeeds } : {}),
    files: filesForEvent,
  };

  const signed = createModelEvent(input, sk);
  const signedBytes = Buffer.byteLength(JSON.stringify(signed), "utf8");
  const acceptedBy = await publishSignedEventToRelays(signed, signedBytes);

  if (resolved.swarmStats && (resolved.swarmStats.seeders > 0 || resolved.swarmStats.leechers > 0)) {
    try {
      const healthEvent = createSwarmHealthEvent(
        {
          infoHashHex: infoHashV1,
          ...(infoHashV2 ? { infoHashV2Hex: infoHashV2 } : {}),
          modelId,
          seeders: resolved.swarmStats.seeders,
          leechers: resolved.swarmStats.leechers,
          completed: 0,
          trackers: resolved.swarmStats.tracker
            ? [resolved.swarmStats.tracker]
            : mergedTrackers.slice(0, 4),
        },
        sk,
      );
      await publishSignedEventToRelays(
        healthEvent,
        Buffer.byteLength(JSON.stringify(healthEvent), "utf8"),
      );
    } catch (err) {
      console.error(`[archiver:magnet] swarm health publish warn: ${err?.message || err}`);
    }
  }

  job.status = "completed";
  job.completedAt = Math.floor(Date.now() / 1000);
  job.currentFile = null;
  job.infoHash = infoHashV1;
  job.infoHashV2 = infoHashV2 || null;
  job.eventId = signed.id;
  job.acceptedBy = acceptedBy;
  recordArchivedInCache(modelId, job.type, infoHashV1.slice(0, 12), {
    infoHash: infoHashV1,
    infoHashV2: infoHashV2 || null,
    oapContentId: null,
    revision: infoHashV1.slice(0, 12),
    eventId: signed.id,
    url: job.url,
  });
  saveState();

  const dt = Math.max(0.1, (Date.now() - t0) / 1000);
  console.error(
    `[archiver:magnet] DONE ${job.id} ${modelId} (${(info.totalSize / 1024 ** 3).toFixed(2)} GiB, ${info.files.length} files in ${dt.toFixed(1)}s) -> ${infoHashV1}`,
  );
}

async function processSpaceJob(job, sk) {
  job.status = "running";
  job.lane = "space";
  job.startedAt = Math.floor(Date.now() / 1000);
  job.currentFile = "Mirroring Space to Blossom & NIP-5A…";
  job.error = null;
  saveState();

  const t0 = Date.now();
  console.error(`[archiver:space] START ${job.id} ${job.repoId} (d=${job.dTag})`);

  const baseRecipe = findSpaceRecipe(job.repoId);
  const entry = baseRecipe
    ? { ...baseRecipe, dTag: job.dTag || baseRecipe.dTag }
    : {
        repoId: job.repoId,
        dTag: job.dTag || suggestSpaceDTag(job.repoId),
        mode: job.spaceMode || "auto",
      };

  const res = await syncOneSpace(entry, {
    sk,
    force: true,
    enforcePublicCaps: true,
    maxFiles: PUBLIC_SPACE_MAX_FILES,
    maxBytes: PUBLIC_SPACE_MAX_BYTES,
    publishEvent: async (ev) => {
      await publishSignedEventToRelays(ev, Buffer.byteLength(JSON.stringify(ev), "utf8"));
      // Best-effort fanout to public NIP-5A gateway relays so nsite.lol picks up updates immediately
      await Promise.allSettled(
        ["wss://relay.primal.net", "wss://nos.lol"].map(async (url) => {
          const pool = new RelayPool([url], { timeoutMs: 8000 });
          try {
            await pool.connect();
            await pool.publish(ev);
          } catch {
            /* best-effort public relay mirror */
          } finally {
            pool.close();
          }
        }),
      );
    },
  });

  job.status = "completed";
  job.completedAt = Math.floor(Date.now() / 1000);
  job.currentFile = null;
  job.filesTotal = res.filesCount || 0;
  job.filesDone = res.filesCount || 0;
  job.bytesTotal = res.totalBytes || 0;
  job.bytesDone = res.totalBytes || 0;
  job.commitSha = res.sha || job.commitSha;
  job.eventId = res.eventId || null;
  job.url = res.nsiteUrl || "/spaces";
  saveState();

  // Persist user-submitted Space into hf-spaces-state.json so nostrface-spaces.timer
  // automatically tracks upstream commits and updates its kind:35128 Nsite going forward.
  try {
    const curSpaces = existsSync(SPACES_STATE_PATH)
      ? JSON.parse(readFileSync(SPACES_STATE_PATH, "utf8")) || {}
      : {};
    curSpaces[entry.repoId] = {
      dTag: entry.dTag,
      mode: res.mode || entry.mode || "static",
      lastModified: res.lastModified || null,
      sha: res.sha || job.commitSha,
      eventId: res.eventId || null,
      nsiteUrl: res.nsiteUrl || null,
      syncedAt: new Date().toISOString(),
    };
    mkdirSync(path.dirname(SPACES_STATE_PATH), { recursive: true });
    const tmpSp = `${SPACES_STATE_PATH}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
    writeFileSync(tmpSp, JSON.stringify(curSpaces, null, 2));
    renameSyncWithWin32Retry(tmpSp, SPACES_STATE_PATH);
  } catch (err) {
    console.error(`[archiver:space] warn saving ${SPACES_STATE_PATH}: ${err?.message || err}`);
  }

  const dt = Math.max(0.1, (Date.now() - t0) / 1000);
  console.error(
    `[archiver:space] DONE ${job.id} ${job.repoId} (${job.filesTotal} files, ${(job.bytesTotal / 1024 ** 2).toFixed(2)} MiB in ${dt.toFixed(1)}s) -> ${job.url}`,
  );
}

async function runLane(lane, sk) {
  if (activeLanes[lane]) return;
  activeLanes[lane] = true;
  try {
    while (true) {
      const next = pickNextQueuedJob(lane);
      if (!next) break;
      try {
        if (next.kind === "space") {
          await processSpaceJob(next, sk);
        } else if (next.kind === "magnet") {
          await processMagnetJob(next, sk);
        } else {
          await processJob(next, sk, lane);
        }
      } catch (err) {
        next.status = "failed";
        next.completedAt = Math.floor(Date.now() / 1000);
        next.currentFile = null;
        next.error = err?.message || String(err);
        saveState();
        console.error(`[archiver:${lane}] FAIL ${next.id} ${next.repoId}: ${next.error}`);
      }
    }
  } finally {
    activeLanes[lane] = false;
    // If both HF lanes are now idle and no jobs remain queued, schedule a debounced auto-refill
    if (
      TRENDING_ENABLED &&
      !activeLanes.fast &&
      !activeLanes.heavy &&
      !state.jobs.some((j) => j.status === "queued" || j.status === "running")
    ) {
      scheduleDrainRefill();
    }
  }
}

// ---------------------------------------------------------------------------
// Async weight-xray sidecar queue (never blocks main archive lanes)
// Runs: weight-xray health <hfRepoId> --out <tmp> --mode quick --max-gb 0.5 --quiet
// Writes compact sidecar JSON to <XRAY_DIR>/<infoHash>.json (0=healthy, 1=warn, 2=critical)
// ---------------------------------------------------------------------------
const xrayQueue = [];
let xrayRunning = false;
const xrayStats = { enabled: XRAY_ENABLED, queued: 0, completed: 0, failed: 0, active: null };

export function xrayExitStatus(code, summary = null) {
  const overall = String(summary?.overall_status || "").trim().toUpperCase();
  if (overall === "PASS" || overall === "OK" || overall === "HEALTHY") return "healthy";
  if (overall === "WARN" || overall === "WARNING") return "warning";
  if (overall === "FAIL" || overall === "CRITICAL") return "critical";
  if (code === 0) return "healthy";
  if (code === 1) return "warning";
  if (code === 2) return "critical";
  return "error";
}

export function xraySidecarPath(infoHash, dir = XRAY_DIR) {
  return path.join(dir, `${String(infoHash || "").toLowerCase()}.json`);
}

export function enqueueXrayCheck(item) {
  if (!item?.hfRepoId || !/^[0-9a-f]{40}$/i.test(String(item.infoHash || ""))) return false;
  const hash = item.infoHash.toLowerCase();
  if (existsSync(xraySidecarPath(hash))) return false;
  if (xrayQueue.some((q) => q.infoHash === hash) || xrayStats.active === hash) return false;
  if (xrayQueue.length >= 64) return false;
  xrayQueue.push({ ...item, infoHash: hash });
  xrayStats.queued = xrayQueue.length;
  void drainXrayQueue();
  return true;
}

const GGUF_XRAY_SCRIPT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "gguf-xray.py",
);
const PYTHON_BIN = (process.env.ARCHIVER_PYTHON_BIN || "python3").trim();

async function spawnXrayProc(bin, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"], env: process.env });
    let errBuf = "";
    child.stderr?.on("data", (d) => {
      if (errBuf.length < 2048) errBuf += String(d);
    });
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`${path.basename(bin)} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? 3, stderr: errBuf });
    });
  });
}

async function runGgufXraySidecar(item, tmpRoot) {
  if (!existsSync(GGUF_XRAY_SCRIPT)) return null;
  const ggufOut = path.join(tmpRoot, "gguf");
  mkdirSync(ggufOut, { recursive: true });
  const args = [GGUF_XRAY_SCRIPT, item.hfRepoId, "--out", ggufOut, "--max-files", "2"];
  if (item.commitSha && /^[0-9a-f]{7,40}$/i.test(item.commitSha)) {
    args.push("--revision", item.commitSha);
  }
  const { exitCode, stderr } = await spawnXrayProc(
    PYTHON_BIN,
    args,
    Math.min(XRAY_TIMEOUT_MS, 90_000),
  );
  const summaryPath = path.join(ggufOut, "health_summary.json");
  if ((exitCode === 0 || exitCode === 1 || exitCode === 2) && existsSync(summaryPath)) {
    const summary = JSON.parse(readFileSync(summaryPath, "utf8"));
    if (summary && typeof summary === "object" && summary.checks) {
      return { exitCode, summary, stderr };
    }
  }
  return { exitCode, summary: null, stderr };
}

async function runWeightXraySidecar(item) {
  const [xrayOrg, xrayRepo, ...xrayExtra] = String(item.hfRepoId || "").split("/");
  if (xrayExtra.length > 0 || !isSafeRepoSeg(xrayOrg) || !isSafeRepoSeg(xrayRepo)) {
    throw new Error(`Refusing unsafe weight-xray repoId: ${item.hfRepoId}`);
  }
  const tmpOut = path.join(os.tmpdir(), `nf-xray-${item.infoHash.slice(0, 12)}-${randomBytes(4).toString("hex")}`);
  mkdirSync(tmpOut, { recursive: true });
  try {
    const formats = Array.isArray(item.formats)
      ? item.formats.map((f) => String(f).toLowerCase())
      : [];
    const hasGguf = formats.includes("gguf");
    const hasSafetensors = formats.includes("safetensors");

    let tool = "weight-xray";
    let exitCode = 3;
    let summary = null;
    let lastStderr = "";

    if (hasGguf && !hasSafetensors) {
      const g = await runGgufXraySidecar(item, tmpOut);
      if (g?.summary) {
        tool = "gguf-scan";
        exitCode = g.exitCode;
        summary = g.summary;
      } else {
        lastStderr = g?.stderr || "no gguf summary";
      }
    } else {
      const args = [
        "health",
        item.hfRepoId,
        "--out",
        tmpOut,
        "--mode",
        "quick",
        "--max-gb",
        XRAY_MAX_GB,
        "--workers",
        "1",
        "--quiet",
      ];
      if (item.commitSha && /^[0-9a-f]{7,40}$/i.test(item.commitSha)) {
        args.push("--revision", item.commitSha);
      }
      const w = await spawnXrayProc(XRAY_BIN, args, XRAY_TIMEOUT_MS);
      lastStderr = w.stderr;
      const summaryPath = path.join(tmpOut, "health_summary.json");
      const wSummary =
        (w.exitCode === 0 || w.exitCode === 1 || w.exitCode === 2) && existsSync(summaryPath)
          ? JSON.parse(readFileSync(summaryPath, "utf8"))
          : null;

      if (wSummary && typeof wSummary === "object" && wSummary.checks) {
        tool = "weight-xray";
        exitCode = w.exitCode;
        summary = wSummary;
        if (hasGguf) {
          const g = await runGgufXraySidecar(item, tmpOut).catch(() => null);
          if (g?.summary) {
            tool = "weight-xray+gguf-scan";
            exitCode = Math.max(exitCode, g.exitCode);
            summary = {
              ...summary,
              overall_status: exitCode === 2 ? "FAIL" : exitCode === 1 ? "WARN" : "PASS",
              format: `${summary.format || "safetensors"}+gguf`,
              network_mb_downloaded: Number(
                ((Number(summary.network_mb_downloaded) || 0) + (Number(g.summary.network_mb_downloaded) || 0)).toFixed(2),
              ),
              ...(g.summary.template_sha256 ? { template_sha256: g.summary.template_sha256 } : {}),
              ...(g.summary.vocab_sha256 ? { vocab_sha256: g.summary.vocab_sha256 } : {}),
              ...(g.summary.files_scanned ? { files_scanned: g.summary.files_scanned } : {}),
              checks: { ...(summary.checks || {}), ...(g.summary.checks || {}) },
              flags: [
                ...(Array.isArray(summary.flags) ? summary.flags : []),
                ...(Array.isArray(g.summary.flags) ? g.summary.flags : []),
              ],
            };
          }
        }
      } else if (hasGguf || formats.length === 0) {
        const g = await runGgufXraySidecar(item, tmpOut).catch(() => null);
        if (g?.summary) {
          tool = "gguf-scan";
          exitCode = g.exitCode;
          summary = g.summary;
        }
      }
    }

    if (!summary || typeof summary !== "object" || !summary.checks) {
      xrayStats.failed += 1;
      console.error(
        `[archiver:xray] SKIP ${item.hfRepoId} (no health_summary.json, exit=${exitCode}): ${lastStderr.trim().slice(0, 180)}`,
      );
      return;
    }
    const sidecar = {
      version: 1,
      tool,
      repoId: item.repoId,
      hfRepoId: item.hfRepoId,
      commitSha: item.commitSha,
      infoHash: item.infoHash,
      exitCode,
      status: xrayExitStatus(exitCode, summary),
      checkedAt: new Date().toISOString(),
      summary,
    };
    mkdirSync(XRAY_DIR, { recursive: true });
    const dest = xraySidecarPath(item.infoHash);
    const tmpDest = `${dest}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
    writeFileSync(tmpDest, JSON.stringify(sidecar, null, 2));
    renameSyncWithWin32Retry(tmpDest, dest);
    xrayStats.completed += 1;
    console.error(`[archiver:xray] DONE ${item.hfRepoId} [${tool}] -> ${sidecar.status} (exit=${exitCode})`);
  } finally {
    rmSync(tmpOut, { recursive: true, force: true });
  }
}

async function drainXrayQueue() {
  if (xrayRunning) return;
  xrayRunning = true;
  try {
    while (xrayQueue.length > 0) {
      const next = xrayQueue.shift();
      xrayStats.queued = xrayQueue.length;
      xrayStats.active = next.infoHash;
      try {
        await runWeightXraySidecar(next);
      } catch (err) {
        xrayStats.failed += 1;
        console.error(`[archiver:xray] WARN ${next.hfRepoId}: ${err?.message || err}`);
      } finally {
        xrayStats.active = null;
      }
    }
  } finally {
    xrayRunning = false;
  }
}

async function kickWorker() {
  const sk = loadSecretKey();
  if (!sk) {
    console.error("[archiver] ERROR: no signing key (ARCHIVER_NSEC / NF_NSEC / OW_SCRAPE_NSEC)");
    return;
  }
  void runLane("fast", sk);
  void runLane("heavy", sk);
  void runLane("magnet", sk);
  void runLane("space", sk);
}

// ---------------------------------------------------------------------------
// 3-Tier Hugging Face Auto-Archiver (Trending -> Lab Watchlist -> Classics)
// ---------------------------------------------------------------------------
let trendingPollRunning = false;
let drainRefillTimer = null;
let watchlistCursor = 0;
let refreshCursor = 0;
const trendingSkipUntil = new Map(); // `${type}:${repoIdLower}` -> epoch ms
const refreshSkipUntil = new Map(); // `${type}:${repoIdLower}` -> epoch ms

function scheduleDrainRefill() {
  if (drainRefillTimer || trendingPollRunning) return;
  const now = Math.floor(Date.now() / 1000);
  const sinceLast = now - (state.trending.lastRunAt || 0);
  const waitMs = sinceLast < 60 ? (60 - sinceLast) * 1000 : 15_000;
  drainRefillTimer = setTimeout(() => {
    drainRefillTimer = null;
    void runTrendingPoll();
  }, waitMs);
  drainRefillTimer.unref?.();
}

async function fetchHfCandidateList(endpoint, type) {
  const out = [];
  try {
    const res = await fetch(endpoint, {
      headers: hfHeaders(),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return out;
    const rows = await res.json();
    if (!Array.isArray(rows)) return out;
    for (const row of rows) {
      if (!row?.id || row.private || row.gated) continue;
      out.push({ repoId: row.id, type });
    }
  } catch {
    // ignore transient HF list error
  }
  return out;
}

function interleaveByType(models, datasets) {
  const out = [];
  const maxLen = Math.max(models.length, datasets.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < models.length) out.push(models[i]);
    if (i < datasets.length) out.push(datasets[i]);
  }
  return out;
}

async function runTrendingPoll() {
  if (!TRENDING_ENABLED || trendingPollRunning) return;
  trendingPollRunning = true;
  state.trending.lastRunAt = Math.floor(Date.now() / 1000);
  state.trending.lastError = null;
  let enqueued = 0;

  try {
    // Only top up when auto-archiver queue isn't already busy
    const pendingTrending = state.jobs.filter(
      (j) =>
        (j.status === "queued" || j.status === "running") &&
        (j.source === "trending" || j.source === "refresh"),
    ).length;
    if (pendingTrending >= TRENDING_BATCH_LIMIT) {
      state.trending.lastEnqueued = 0;
      saveState();
      return;
    }

    await refreshCatalogCache();
    const nowMs = Date.now();
    // Prune expired entries from skip caches
    for (const [k, exp] of trendingSkipUntil) {
      if (exp <= nowMs) trendingSkipUntil.delete(k);
    }
    for (const [k, exp] of refreshSkipUntil) {
      if (exp <= nowMs) refreshSkipUntil.delete(k);
    }

    const seenCandidate = new Set();
    const tryEnqueueBatch = async (candidates, tierName, allowRevisionRecheck = false) => {
      for (const c of candidates) {
        if (enqueued + pendingTrending >= TRENDING_BATCH_LIMIT) return true;
        const key = `${c.type}:${c.repoId.toLowerCase()}`;
        if (seenCandidate.has(key)) continue;
        seenCandidate.add(key);

        if ((trendingSkipUntil.get(key) || 0) > nowMs) continue;

        // Skip repos already active or failed in the last 24h
        const activeOrRecentFail = state.jobs.find(
          (j) =>
            j.repoId.toLowerCase() === c.repoId.toLowerCase() &&
            j.type === c.type &&
            (j.status === "queued" ||
              j.status === "running" ||
              (j.status === "failed" && Date.now() / 1000 - (j.completedAt || 0) < 24 * 3600)),
        );
        if (activeOrRecentFail) continue;

        // O(1) pre-filter against catalogCache so we never burn HF API calls on already-archived repos
        if (!allowRevisionRecheck && catalogCache.byKey.has(key)) continue;

        try {
          const out = await enqueueRepo({
            repoId: c.repoId,
            type: c.type,
            revision: "main",
            source: "trending",
            maxBytes: MAX_TRENDING_REPO_BYTES,
            maxFiles: MAX_TRENDING_FILES_PER_REPO,
            allowIncrementalOverCap: allowRevisionRecheck,
          });
          if (out.status === "queued") {
            enqueued++;
            console.error(`[trending:${tierName}] enqueued ${c.type}:${c.repoId}`);
          } else if (out.status === "already_archived") {
            // Avoid re-checking unchanged top-25 trending repos for 2 hours
            trendingSkipUntil.set(key, nowMs + 2 * 3600_000);
          }
        } catch {
          // Oversized (>200 GiB uncached), gated, >limit files, or empty — skip for 24h
          trendingSkipUntil.set(key, nowMs + 24 * 3600_000);
        }
      }
      return enqueued + pendingTrending >= TRENDING_BATCH_LIMIT;
    };

    // Tier 1: Top 100 trending models + Top 100 trending datasets (top 25 check for new commits)
    const [t1Models, t1Datasets] = await Promise.all([
      fetchHfCandidateList("https://huggingface.co/api/models?sort=trendingScore&direction=-1&limit=100", "model"),
      fetchHfCandidateList("https://huggingface.co/api/datasets?sort=trendingScore&direction=-1&limit=100", "dataset"),
    ]);
    let full = await tryEnqueueBatch(interleaveByType(t1Models.slice(0, 25), t1Datasets.slice(0, 25)), "t1-hot", true);

    // Tier 1.5 (Incremental Revision Refresh): gently rotate through already-archived
    // HF repos (including >200 GiB datasets like Anna's Archive) with a 1-KB metadata check.
    // Only enqueues when HF HEAD has a new commit SHA AND uncached delta <= 200 GiB.
    if (!full && REFRESH_BATCH_CHECKS > 0 && catalogCache.archivedRepos.length > 0 && hfRateLimitUntil <= Date.now()) {
      const repos = catalogCache.archivedRepos;
      let checked = 0;
      let scanned = 0;
      while (
        checked < REFRESH_BATCH_CHECKS &&
        scanned < repos.length &&
        enqueued + pendingTrending < TRENDING_BATCH_LIMIT &&
        hfRateLimitUntil <= Date.now()
      ) {
        const cand = repos[refreshCursor % repos.length];
        refreshCursor = (refreshCursor + 1) % repos.length;
        scanned += 1;
        const key = `${cand.type}:${cand.repoId.toLowerCase()}`;
        if (seenCandidate.has(key) || (refreshSkipUntil.get(key) || 0) > nowMs) continue;
        seenCandidate.add(key);
        const busy = state.jobs.some(
          (j) =>
            j.repoId.toLowerCase() === cand.repoId.toLowerCase() &&
            j.type === cand.type &&
            (j.status === "queued" ||
              j.status === "running" ||
              (j.status === "failed" && Date.now() / 1000 - (j.completedAt || 0) < 24 * 3600)),
        );
        if (busy) continue;
        checked += 1;
        refreshSkipUntil.set(key, nowMs + REFRESH_COOLDOWN_MS);
        try {
          const meta = await fetchHfRepoMeta(cand.repoId, cand.type, "main");
          if (catalogCache.byKey.has(`${key}:${meta.sha.toLowerCase()}`)) continue;
          const out = await enqueueRepo({
            repoId: cand.repoId,
            type: cand.type,
            revision: "main",
            source: "refresh",
            maxBytes: MAX_TRENDING_REPO_BYTES,
            maxFiles: MAX_TRENDING_FILES_PER_REPO,
            allowIncrementalOverCap: true,
          });
          if (out.status === "queued") {
            enqueued += 1;
            console.error(
              `[trending:t4-refresh] enqueued new commit ${cand.type}:${cand.repoId}@${meta.sha.slice(0, 12)}`,
            );
          }
        } catch {
          // Deleted/gated upstream, or uncached delta exceeds 200 GiB — cooled down for REFRESH_COOLDOWN_MS
        }
      }
      full = enqueued + pendingTrending >= TRENDING_BATCH_LIMIT;
    }

    if (!full) {
      full = await tryEnqueueBatch(interleaveByType(t1Models.slice(25), t1Datasets.slice(25)), "t1-trending", false);
    }

    // Tier 2: Watchlist of top open-weight labs & quantizers (rotate 4 orgs per poll)
    if (!full && WATCHLIST_ORGS.length > 0) {
      const orgBatch = [];
      for (let i = 0; i < Math.min(4, WATCHLIST_ORGS.length); i++) {
        orgBatch.push(WATCHLIST_ORGS[(watchlistCursor + i) % WATCHLIST_ORGS.length]);
      }
      watchlistCursor = (watchlistCursor + orgBatch.length) % WATCHLIST_ORGS.length;
      const orgModels = [];
      const orgDatasets = [];
      await Promise.all(
        orgBatch.map(async (org) => {
          const enc = encodeURIComponent(org);
          const [ms, ds] = await Promise.all([
            fetchHfCandidateList(`https://huggingface.co/api/models?author=${enc}&sort=downloads&direction=-1&limit=30`, "model"),
            fetchHfCandidateList(`https://huggingface.co/api/datasets?author=${enc}&sort=downloads&direction=-1&limit=20`, "dataset"),
          ]);
          orgModels.push(...ms);
          orgDatasets.push(...ds);
        }),
      );
      full = await tryEnqueueBatch(interleaveByType(orgModels, orgDatasets), "t2-labs", false);
    }

    // Tier 3: Iconic all-time open models & datasets (most liked + most downloaded)
    if (!full) {
      const [likedModels, likedDatasets, dlModels, dlDatasets] = await Promise.all([
        fetchHfCandidateList("https://huggingface.co/api/models?sort=likes&direction=-1&limit=200", "model"),
        fetchHfCandidateList("https://huggingface.co/api/datasets?sort=likes&direction=-1&limit=200", "dataset"),
        fetchHfCandidateList("https://huggingface.co/api/models?sort=downloads&direction=-1&limit=200", "model"),
        fetchHfCandidateList("https://huggingface.co/api/datasets?sort=downloads&direction=-1&limit=200", "dataset"),
      ]);
      await tryEnqueueBatch(
        interleaveByType([...likedModels, ...dlModels], [...likedDatasets, ...dlDatasets]),
        "t3-classics",
        false,
      );
    }

    state.trending.lastEnqueued = enqueued;
  } catch (err) {
    state.trending.lastError = err?.message || String(err);
  } finally {
    trendingPollRunning = false;
  }
  saveState();
}

// ---------------------------------------------------------------------------
// HTTP Server
// ---------------------------------------------------------------------------
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 16 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.byteLength;
      if (total > maxBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function clientIpInfo(req) {
  const remote = req.socket?.remoteAddress || "";
  const trustedProxy = isLoopbackAddr(remote) || Boolean(ARCHIVER_SECRET);
  if (trustedProxy) {
    const cf = req.headers["cf-connecting-ip"];
    if (typeof cf === "string" && cf.trim()) {
      return { ip: cf.trim(), directLoopbackNoForward: false };
    }
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff.trim()) {
      return { ip: xff.split(",")[0].trim(), directLoopbackNoForward: false };
    }
    return { ip: remote, directLoopbackNoForward: isLoopbackAddr(remote) };
  }
  return { ip: remote, directLoopbackNoForward: false };
}

function checkSharedSecret(req) {
  if (!ARCHIVER_SECRET) {
    // Fail closed whenever bound beyond loopback (prevents unauthenticated queue abuse)
    return HOST === "127.0.0.1" || HOST === "::1";
  }
  const got = String(req.headers["x-archiver-secret"] || "");
  const a = Buffer.from(got);
  const b = Buffer.from(ARCHIVER_SECRET);
  return a.length === b.length && timingSafeEqual(a, b);
}

const inflightTorrentResolves = new Map();

async function fetchTorrentMetaOnMiss(hashLower) {
  const relayBase = SNAPSHOT_URL.replace(/\/snapshot\.json.*$/i, "");
  try {
    const res = await fetch(`${relayBase}/model/${hashLower}.json`, {
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    const doc = await res.json();
    const raw = doc?.model || doc?.event || doc;
    const parsed = raw ? parseModelEvent(raw, { skipSignatureVerification: true }) : null;
    if (!parsed) return null;
    const btih = String(parsed.infoHashHex || "").toLowerCase();
    const btmh = parsed.infoHashV2 ? String(parsed.infoHashV2).toLowerCase() : null;
    const entry = {
      btih,
      btmh,
      modelId: parsed.modelId,
      type: parsed.type,
      revision: parsed.revision || null,
      upstream: parsed.upstream || null,
      totalSize: parsed.totalSize || 0,
      files: parsed.files || [],
      trackers: parsed.trackers?.length ? parsed.trackers : DEFAULT_TRACKERS,
      webSeeds: (parsed.webSeedEntries || [])
        .filter((w) => !w.flat && w.url.includes("/ws/"))
        .map((w) => w.url),
    };
    if (btih) catalogCache.torrentMetaByHash.set(btih, entry);
    if (btmh) catalogCache.torrentMetaByHash.set(btmh, entry);
    return entry;
  } catch {
    return null;
  }
}

async function tryRebuildTorrentFromHashCache(meta) {
  if (!meta?.btih || !Array.isArray(meta.files) || meta.files.length === 0) return null;
  const filesSum = meta.files.reduce((s, f) => s + Number(f.size || 0), 0);
  if (filesSum !== meta.totalSize) return null; // compacted multi-thousand-file event

  let hfRepoId = meta.modelId;
  let subpath = "";
  if (meta.upstream && String(meta.upstream).includes("huggingface.co/")) {
    try {
      const p = parseHfInput(meta.upstream, meta.type);
      hfRepoId = p.repoId;
      subpath = p.subpath || "";
    } catch {
      /* keep modelId */
    }
  }
  const rev = String(meta.revision || "").trim();
  const canFetchSmallMissing =
    Boolean(meta.upstream && String(meta.upstream).includes("huggingface.co/")) &&
    /^[0-9a-f]{7,40}$/i.test(rev);
  const hfPrefix = meta.type === "dataset" ? `datasets/${hfRepoId}` : hfRepoId;
  const bep19Seed =
    canFetchSmallMissing && !meta.webSeeds?.length
      ? [`https://nostrface.co/ws/${meta.type}/${hfRepoId}/${rev}/`]
      : meta.webSeeds || [];

  const sortedFiles = [...meta.files].sort((a, b) => compareTorrentPaths(a.name, b.name));
  let lastNonEmpty = -1;
  for (let i = 0; i < sortedFiles.length; i++) {
    if (sortedFiles[i].size > 0) lastNonEmpty = i;
  }

  const pieceLengths = [...new Set([
    canonicalPieceLength(meta.totalSize),
    openFaceLegacyPieceLength(meta.totalSize),
  ])];
  const candidateNames = [...new Set([
    canonicalSubsetName(hfRepoId, subpath, rev),
    hfRepoId.replace(/\//g, "--"),
    meta.modelId.split("/").pop(),
  ].filter(Boolean))];

  for (const pl of pieceLengths) {
    let uncachedBytes = 0;
    let missingTooBig = false;
    for (const f of sortedFiles) {
      if (f.size === 0) continue;
      const hit = f.sha256 ? readHashCache(f.sha256, f.size, pl, true) : null;
      if (!hit) {
        if (!canFetchSmallMissing || f.size > 16 * 1024 * 1024) {
          missingTooBig = true;
          break;
        }
        uncachedBytes += f.size;
      }
    }
    if (missingTooBig || uncachedBytes > 48 * 1024 * 1024) continue;

    // Resolve all per-file raw hash entries (both padded & unpadded v1 piece strings)
    const rawEntries = [];
    let failed = false;
    for (const f of sortedFiles) {
      if (f.size === 0) {
        rawEntries.push({
          path: f.name,
          length: 0,
          sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
          piecesRoot: null,
          v1PiecesPaddedHex: "",
          v1PiecesUnpaddedHex: "",
        });
        continue;
      }
      const hit = f.sha256 ? readHashCache(f.sha256, f.size, pl, true) : null;
      if (hit) {
        rawEntries.push({ path: f.name, ...hit });
        continue;
      }
      try {
        const encPath = f.name.split("/").map(encodeURIComponent).join("/");
        const url = `https://huggingface.co/${hfPrefix}/resolve/${rev}/${encPath}`;
        const fresh = await streamFileZeroDisk(url, f.size, f.sha256 || null, pl, true, null, "fast");
        writeHashCache(fresh, pl);
        rawEntries.push({ path: f.name, ...fresh });
      } catch {
        failed = true;
        break;
      }
    }
    if (failed) continue;

    // Try Packing v1.1 (indexed pads on all files when >1) and Packing v1.0 (unindexed pads before lastNonEmpty)
    for (const indexedPad of [true, false]) {
      const fileResults = rawEntries.map((r, idx) => {
        const padThis = indexedPad ? sortedFiles.length > 1 : idx < lastNonEmpty;
        return {
          path: r.path,
          length: r.length,
          sha256: r.sha256,
          piecesRoot: r.piecesRoot,
          v1PiecesHex: padThis ? r.v1PiecesPaddedHex : r.v1PiecesUnpaddedHex,
          pad: padThis ? padLength(r.length, pl) : 0,
        };
      });
      for (const name of candidateNames) {
        const actual = assembleInfoHashes({
          name,
          pieceLength: pl,
          fileResults,
          forceMultiFile: true,
          indexedPad,
        });
        if (actual.infoHashV1 === meta.btih && (!meta.btmh || actual.infoHashV2 === meta.btmh)) {
          return buildTorrentBuffer(actual.infoBytes, {
            trackers: meta.trackers,
            webSeeds: bep19Seed,
          });
        }
      }
    }
  }
  return null;
}

async function resolveOrBuildTorrent(hashInput) {
  const hashLower = String(hashInput || "").trim().toLowerCase();
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(hashLower)) return null;

  if (hashLower.length === 40) {
    const disk = readCachedTorrentFile(hashLower);
    if (disk) return { btih: hashLower, buf: disk, source: "disk" };
  }

  await refreshCatalogCache();
  let meta = catalogCache.torrentMetaByHash.get(hashLower) || null;
  if (!meta) {
    meta = await fetchTorrentMetaOnMiss(hashLower);
  }
  const btih = meta?.btih || (hashLower.length === 40 ? hashLower : null);
  const btmh = meta?.btmh || (hashLower.length === 64 ? hashLower : null);

  if (btih) {
    const disk = readCachedTorrentFile(btih);
    if (disk) return { btih, buf: disk, source: "disk" };
  }

  const flightKey = btih || hashLower;
  if (inflightTorrentResolves.has(flightKey)) {
    return inflightTorrentResolves.get(flightKey);
  }

  const task = (async () => {
    // Tier 1: Zero-weight-download rebuild from Contabo hash-cache (+ tiny git files)
    if (meta) {
      const rebuilt = await tryRebuildTorrentFromHashCache(meta);
      if (rebuilt) {
        saveVerifiedTorrentFile(meta.btih, rebuilt);
        return { btih: meta.btih, buf: rebuilt, source: "hash_cache" };
      }
    }

    // Tier 2: Verified peer-mirror .torrent fetch by BEP-52 btmh (SHA-1 + SHA-256 checked)
    if (btmh) {
      try {
        const res = await fetch(`https://openface.co/api/v1/torrents/${btmh}.torrent`, {
          headers: { "User-Agent": USER_AGENT },
          signal: AbortSignal.timeout(12_000),
        });
        if (res.ok) {
          const ab = await res.arrayBuffer();
          if (ab.byteLength <= 16 * 1024 * 1024) {
            const infoBytes = extractRawInfoBytes(Buffer.from(ab));
            const gotV1 = createHash("sha1").update(infoBytes).digest("hex");
            const gotV2 = createHash("sha256").update(infoBytes).digest("hex");
            if (gotV2 === btmh && (!btih || gotV1 === btih)) {
              const hfMatch =
                meta?.upstream &&
                String(meta.upstream).includes("huggingface.co/") &&
                meta?.revision &&
                /^[0-9a-f]{7,40}$/i.test(meta.revision)
                  ? parseHfInput(meta.upstream, meta.type)
                  : null;
              const bep19 =
                meta?.webSeeds?.length
                  ? meta.webSeeds
                  : hfMatch
                    ? [`https://nostrface.co/ws/${meta.type}/${hfMatch.repoId}/${meta.revision}/`]
                    : [];
              const wrapped = buildTorrentBuffer(infoBytes, {
                trackers: meta?.trackers || DEFAULT_TRACKERS,
                webSeeds: bep19,
              });
              saveVerifiedTorrentFile(gotV1, wrapped);
              return { btih: gotV1, buf: wrapped, source: "verified_btmh" };
            }
          }
        }
      } catch {
        /* fall through to BEP-9 */
      }
    }

    // Tier 3: Live BitTorrent BEP-9 ut_metadata fetch from active swarm peers
    if (btih) {
      try {
        const trackers = meta?.trackers || DEFAULT_TRACKERS;
        const trParams = trackers.map((t) => `tr=${encodeURIComponent(t)}`).join("&");
        const magnetUri = `magnet:?xt=urn:btih:${btih}${trParams ? `&${trParams}` : ""}`;
        const resolved = await resolveMagnetMetadata(magnetUri, { timeoutMs: 14_000 });
        if (resolved?.infoBytes) {
          const gotV1 = createHash("sha1").update(resolved.infoBytes).digest("hex");
          const gotV2 = createHash("sha256").update(resolved.infoBytes).digest("hex");
          if (gotV1 === btih && (!btmh || gotV2 === btmh)) {
            const wrapped = buildTorrentBuffer(resolved.infoBytes, {
              trackers,
              webSeeds: meta?.webSeeds || [],
            });
            saveVerifiedTorrentFile(btih, wrapped);
            return { btih, buf: wrapped, source: "bep9_swarm" };
          }
        }
      } catch {
        /* not currently seeded on BEP-9 */
      }
    }

    return null;
  })();

  inflightTorrentResolves.set(flightKey, task);
  try {
    return await task;
  } finally {
    inflightTorrentResolves.delete(flightKey);
  }
}

function buildQueueResponse() {
  const laneOrder = { space: 0, magnet: 1, fast: 2, heavy: 3 };
  const running = state.jobs
    .filter((j) => j.status === "running")
    .sort((a, b) => (laneOrder[a.lane] ?? 9) - (laneOrder[b.lane] ?? 9));
  const queued = state.jobs
    .filter((j) => j.status === "queued")
    .sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt);
  const history = state.jobs
    .filter((j) => j.status === "completed" || j.status === "failed")
    .sort((a, b) => (b.completedAt || b.createdAt) - (a.completedAt || a.createdAt))
    .slice(0, 50);

  return {
    ok: true,
    active: running[0] || null,
    actives: running,
    queued,
    history,
    stats: {
      running: running.length,
      lanes: 4,
      fastLaneMaxBytes: FAST_LANE_MAX_BYTES,
      queued: queued.length,
      completed: state.jobs.filter((j) => j.status === "completed").length,
      failed: state.jobs.filter((j) => j.status === "failed").length,
      maxQueue: MAX_QUEUED_JOBS,
      maxUserBytes: MAX_USER_REPO_BYTES,
      maxTrendingBytes: MAX_TRENDING_REPO_BYTES,
    },
    trending: state.trending,
  };
}

function startServer() {
  loadState();
  const sk = loadSecretKey();
  if (!sk) {
    console.error("[archiver] FATAL: missing ARCHIVER_NSEC / NF_NSEC / OW_SCRAPE_NSEC");
    process.exit(1);
  }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url || "/", `http://${HOST}:${PORT}`);
    const pathname = u.pathname.replace(/^\/archive/, "") || "/";

    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      });
      res.end();
      return;
    }

    if (!checkSharedSecret(req)) {
      sendJson(res, 403, { ok: false, error: "forbidden" });
      return;
    }

    if (req.method === "GET" && (pathname === "/health" || pathname === "/")) {
      const q = buildQueueResponse();
      sendJson(res, 200, { ok: true, stats: q.stats, trending: q.trending });
      return;
    }

    if (req.method === "GET" && pathname === "/queue") {
      sendJson(res, 200, { ...buildQueueResponse(), xray: xrayStats });
      return;
    }

    if (req.method === "GET" && pathname === "/pickle-index.json") {
      await refreshCatalogCache();
      sendJson(res, 200, {
        ok: true,
        generatedAt: Math.floor((catalogCache.fetchedAt || Date.now()) / 1000),
        pickleBtihs: Array.from(catalogCache.pickleBtihs),
      });
      return;
    }

    if (req.method === "GET" && pathname.startsWith("/torrents/") && pathname.endsWith(".torrent")) {
      const hash = pathname.slice("/torrents/".length, -".torrent".length).trim().toLowerCase();
      if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(hash)) {
        sendJson(res, 400, { ok: false, error: "invalid_infohash" });
        return;
      }
      try {
        const hit = await resolveOrBuildTorrent(hash);
        if (!hit) {
          sendJson(res, 404, { ok: false, error: "torrent_not_available" });
          return;
        }
        res.writeHead(200, {
          "Content-Type": "application/x-bittorrent",
          "Content-Length": String(hit.buf.byteLength),
          "Content-Disposition": `attachment; filename="${hit.btih}.torrent"`,
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "public, max-age=31536000, immutable",
          "X-Torrent-Source": hit.source,
          "X-Torrent-Btih": hit.btih,
        });
        res.end(hit.buf);
      } catch (err) {
        sendJson(res, 502, { ok: false, error: err?.message || "torrent_resolve_failed" });
      }
      return;
    }

    if (req.method === "GET" && pathname.startsWith("/xray/")) {
      const hash = pathname.slice("/xray/".length).trim().toLowerCase();
      if (!/^[0-9a-f]{40}$/.test(hash)) {
        sendJson(res, 400, { ok: false, error: "invalid_infohash" });
        return;
      }
      const p = xraySidecarPath(hash);
      if (!existsSync(p)) {
        sendJson(res, 404, { ok: false, error: "not_found" });
        return;
      }
      try {
        const parsed = JSON.parse(readFileSync(p, "utf8"));
        if (!parsed?.summary?.checks) {
          sendJson(res, 404, { ok: false, error: "not_found" });
          return;
        }
        sendJson(res, 200, { ok: true, xray: parsed });
      } catch {
        sendJson(res, 500, { ok: false, error: "corrupt_sidecar" });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/scrape") {
      const { ip, directLoopbackNoForward } = clientIpInfo(req);
      if (!checkRateLimit(ip, { directLoopbackNoForward })) {
        sendJson(res, 429, {
          ok: false,
          error: "Rate limit exceeded. Please wait a few minutes before scraping again.",
        });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" });
        return;
      }
      const infoHashHex = String(body?.infoHashHex || "").trim().toLowerCase();
      if (!/^[0-9a-f]{40}$/.test(infoHashHex)) {
        sendJson(res, 400, { ok: false, error: "infoHashHex must be a 40-character hex BitTorrent v1 infohash" });
        return;
      }
      const infoHashV2Hex = typeof body?.infoHashV2Hex === "string" && /^[0-9a-f]{64}$/i.test(body.infoHashV2Hex.trim())
        ? body.infoHashV2Hex.trim().toLowerCase()
        : undefined;
      const modelId = typeof body?.modelId === "string" ? body.modelId.trim().slice(0, 200) : undefined;

      const nowMs = Date.now();
      const cached = scrapeCache.get(infoHashHex);
      if (cached && nowMs - cached.ts < SCRAPE_COOLDOWN_MS) {
        sendJson(res, 200, { ...cached.payload, cached: true });
        return;
      }

      try {
        // SEC-01: Only scrape trusted DEFAULT_TRACKERS when signing official archiver kind:2005 events
        // so unauthenticated callers cannot supply an attacker tracker returning fake seeder counts.
        const scraped = await scrapeSwarmCounts(infoHashHex, [], { timeoutMs: 4500, maxTrackers: 8 });
        if (scrapeCache.size >= MAX_SCRAPE_CACHE) {
          const oldest = scrapeCache.keys().next().value;
          if (oldest !== undefined) scrapeCache.delete(oldest);
        }
        let published = false;
        let eventId = null;
        const scrapedAt = Math.floor(Date.now() / 1000);
        if (scraped.trackers.length > 0) {
          const healthEvent = createSwarmHealthEvent(
            {
              infoHashHex,
              ...(infoHashV2Hex ? { infoHashV2Hex } : {}),
              ...(modelId ? { modelId } : {}),
              seeders: scraped.seeders,
              leechers: scraped.leechers,
              completed: 0,
              trackers: scraped.trackers.slice(0, 6),
            },
            sk,
          );
          const accepted = await publishSignedEventToRelays(
            healthEvent,
            Buffer.byteLength(JSON.stringify(healthEvent), "utf8"),
          );
          published = accepted.length > 0;
          eventId = healthEvent.id;
        }
        const payload = {
          ok: true,
          infoHashHex,
          seeders: scraped.seeders,
          leechers: scraped.leechers,
          trackers: scraped.trackers,
          queried: scraped.queried,
          scrapedAt,
          published,
          eventId,
        };
        scrapeCache.set(infoHashHex, { ts: nowMs, payload });
        if (scrapeCache.size > 500) {
          const oldestKey = scrapeCache.keys().next().value;
          if (oldestKey) scrapeCache.delete(oldestKey);
        }
        sendJson(res, 200, payload);
      } catch (err) {
        sendJson(res, 502, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/enqueue") {
      const { ip, directLoopbackNoForward } = clientIpInfo(req);
      if (!checkRateLimit(ip, { directLoopbackNoForward })) {
        sendJson(res, 429, {
          ok: false,
          error: "Rate limit exceeded (max 8 submissions per 10 minutes). Please wait a moment.",
        });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const raw = body.url || body.repo || body.modelId || body.magnet || "";
        let result;
        if (isMagnetInput(raw)) {
          result = await enqueueMagnet({
            magnetUri: raw,
            type: body.type === "dataset" ? "dataset" : "model",
            source: "user",
          });
        } else {
          const parsed = parseHfInput(raw, body.type, body.revision, body.subpath || body.subset);
          if (parsed.type === "space") {
            result = await enqueueSpace({
              spaceId: parsed.repoId,
              dTag: body.dTag,
              revision: parsed.revision,
              source: "user",
            });
          } else {
            result = await enqueueRepo({
              repoId: parsed.repoId,
              type: parsed.type,
              revision: parsed.revision,
              subpath: parsed.subpath,
              source: "user",
              priority: body.priority,
              maxBytes: MAX_USER_REPO_BYTES,
            });
          }
        }
        sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        sendJson(res, 400, {
          ok: false,
          error: err?.message || String(err),
          ...(Array.isArray(err?.subfolders) && err.subfolders.length > 0
            ? {
                subfolders: err.subfolders,
                repoId: err.repoId,
                revision: err.revision,
                type: err.type,
              }
            : {}),
        });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: "not_found" });
  });

  server.listen(PORT, HOST, () => {
    console.error(
      `[archiver] listening on http://${HOST}:${PORT} (relays=${PUBLISH_RELAYS.join(",")}, trending=${TRENDING_ENABLED})`,
    );
    void refreshCatalogCache(true);
    setInterval(() => void refreshCatalogCache(true), 60_000);
    void kickWorker();
    if (TRENDING_ENABLED) {
      // First auto-discovery poll 15s after boot (after initial catalogCache warm-up)
      setTimeout(() => {
        void runTrendingPoll();
        setInterval(() => void runTrendingPoll(), TRENDING_INTERVAL_MS);
      }, 15_000);
    }
  });
}

if (process.argv.includes("--self-test")) {
  await runSelfTest();
} else if (isDirectRunEntrypoint(import.meta.url, process.argv[1])) {
  startServer();
}
