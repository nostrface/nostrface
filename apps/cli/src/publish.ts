/**
 * ow publish: build a BEP-52 hybrid (v1+v2) torrent over a model/dataset
 * directory in one streamed pass (v1 pieces + v2 merkle + per-file SHA-256),
 * write <name>.torrent, sign a NIP-35 kind-2003 event and publish it to the
 * relay pool. Files are never loaded whole into memory.
 *
 * Upstream pinning (`--from-hf`): when upstream per-file hashes are known
 * (HF LFS sha256 / git blob oid), local bytes must match them, otherwise
 * the pinned flat web seed would serve different bytes than the event
 * describes — publishing fails instead.
 */

import { createReadStream } from "node:fs";
import { readdir, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";

import {
  RelayPool,
  createHybridTorrent,
  createModelEvent,
  detectFormats,
  packingNameV11,
  pirateFacePieceLength,
  resolveTrackers,
  type ModelType,
} from "@nostrface/core/node";

import { decodeSecretKey } from "./nsec.js";

export interface UpstreamFileHash {
  /** LFS SHA-256 (hex) */
  sha256?: string;
  /** git blob oid (sha1 hex) for non-LFS files */
  gitOid?: string;
  size?: number | null;
}

export interface PublishInput {
  dir: string;
  modelId: string;
  title?: string;
  /** "model" (default) or "dataset" */
  type?: ModelType;
  license?: string;
  architecture?: string;
  quantization?: string;
  params?: string;
  description?: string;
  relays: string[];
  nsec: string;
  /** BEP-19 web seeds (go into the torrent url-list + magnet) */
  webSeeds: string[];
  /** flat web seeds (base + path), e.g. HF resolve bases; event-only */
  flatWebSeeds?: string[];
  /** optional IPFS root directory CIDs (`["ipfs", "<cid>"]`) */
  ipfsCids?: string[];
  /** power of two >= 16384; default derived from total size */
  pieceLength?: number;
  /** announce trackers; default DEFAULT_TRACKERS */
  trackers?: string[];
  /** upstream commit the bytes are pinned to */
  revision?: string;
  upstream?: string;
  /** upstream per-file hashes keyed by relative path (from hf-import) */
  upstreamFiles?: Map<string, UpstreamFileHash>;
  seeders?: number;
  leechers?: number;
  outDir?: string;
}

export interface PublishFileResult {
  name: string;
  size: number;
  sha256: string;
  piecesRoot?: string;
}

export interface PublishResult {
  ok: true;
  modelId: string;
  type: ModelType;
  name: string;
  /** v1 infohash (kept as `infoHash` for compatibility) */
  infoHash: string;
  infoHashV2: string;
  magnet: string;
  torrentPath: string;
  pieceLength: number;
  trackers: string[];
  revision?: string;
  upstream?: string;
  formats: string[];
  totalSize: number;
  files: PublishFileResult[];
  warnings: string[];
  event: unknown;
  publish:
    | { skipped: true }
    | { accepted: boolean; acceptedBy: string[]; rejectedBy: string[] };
}

interface DirEntry {
  rel: string;
  size: number;
}

/** Directories and files never published (Packing Standard v1.1 exclusions, matched case-insensitively). */
const SKIP_DIRS = new Set([".git", ".cache/huggingface", ".pad", "__pycache__"]);
const SKIP_FILES_LOWER = new Set([".gitattributes", ".ds_store", "thumbs.db", "desktop.ini"]);

export function isSkippedFileName(name: string): boolean {
  return SKIP_FILES_LOWER.has(name.toLowerCase());
}

export function fallbackPublishRootName(root: string, modelId: string): string {
  const trimmed = root.trim();
  const base = /^[a-zA-Z]:[\\/]*$/.test(trimmed)
    ? ""
    : path.basename(trimmed).replace(/[:\\/]+/g, "");
  if (base && base !== "." && base !== "..") return base;
  const fromId = modelId
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .pop()
    ?.replace(/[:\\/]+/g, "");
  return fromId || "model";
}

function isExcludedPath(rel: string): boolean {
  const parts = rel.split("/");
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (!seg) continue;
    if (seg.startsWith(".")) return true;
    if (i < parts.length - 1 && SKIP_DIRS.has(seg)) return true;
  }
  const base = parts[parts.length - 1] ?? "";
  return isSkippedFileName(base) || SKIP_DIRS.has(rel);
}

export async function walkFiles(root: string): Promise<DirEntry[]> {
  const out: DirEntry[] = [];
  const rootName = path.basename(root).replace(/[:\\/]+/g, "");
  async function walk(abs: string, rel: string): Promise<void> {
    const entries = await readdir(abs, { withFileTypes: true });
    for (const ent of entries) {
      const childRel = rel ? rel + "/" + ent.name : ent.name;
      const childAbs = path.join(abs, ent.name);
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(childRel) || SKIP_DIRS.has(ent.name) || ent.name.startsWith(".")) continue;
        await walk(childAbs, childRel);
        continue;
      }
      if (!ent.isFile() && !ent.isSymbolicLink()) continue;
      if (isSkippedFileName(ent.name) || ent.name.startsWith(".")) continue;
      if (rootName && childRel === rootName + ".torrent") continue;
      if (childRel.endsWith(".torrent.part")) continue;
      if (childRel.endsWith(".part")) continue;
      if (childRel.endsWith(".part.chunks")) continue;
      let st;
      try {
        st = await stat(childAbs);
      } catch {
        // broken symlink: skip
        continue;
      }
      if (!st.isFile()) continue;
      out.push({ rel: childRel, size: st.size });
    }
  }
  await walk(root, "");
  out.sort((a, b) => a.rel.localeCompare(b.rel));
  return out;
}

/** git blob oid: sha1("blob <size>\0" + content), streamed. */
export async function gitBlobOid(absPath: string, size: number): Promise<string> {
  const h = createHash("sha1");
  h.update(`blob ${size}\0`);
  for await (const chunk of createReadStream(absPath)) h.update(chunk as Buffer);
  return h.digest("hex");
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

export async function runPublish(
  input: PublishInput,
  write: (s: string) => void = (s) => process.stdout.write(s),
): Promise<number> {
  const root = path.resolve(input.dir);
  const st = await stat(root);
  if (!st.isDirectory()) {
    throw new Error("publish: not a directory: " + input.dir);
  }
  if (!input.modelId) throw new Error("publish: --id org/name is required");
  const type: ModelType = input.type ?? "model";
  if (type !== "model" && type !== "dataset") {
    throw new Error(`publish: --type must be model or dataset (got "${String(type)}")`);
  }

  const entries = await walkFiles(root);
  if (entries.length === 0) {
    throw new Error("publish: no files in " + input.dir);
  }
  const totalSize = entries.reduce((s, e) => s + e.size, 0);
  // Packing Standard v1.1 default piece-length ladder (256 KiB .. 256 MiB)
  const pieceLength = input.pieceLength ?? pirateFacePieceLength(totalSize);
  if (!isPowerOfTwo(pieceLength) || pieceLength < 16384) {
    throw new Error("publish: --piece-length must be a power of two >= 16384 (BEP-52)");
  }

  const warnings: string[] = [];
  const upstream = input.upstreamFiles;
  if (upstream) {
    // cheap checks first: membership + sizes
    for (const e of entries) {
      const u = upstream.get(e.rel);
      if (!u) {
        warnings.push(`${e.rel}: not in upstream revision (flat web seed cannot serve it)`);
      } else if (typeof u.size === "number" && u.size !== e.size) {
        throw new Error(
          `publish: ${e.rel} is ${e.size} bytes but upstream revision has ${u.size} — local files don't match the pinned revision`,
        );
      }
    }
    const local = new Set(entries.map((e) => e.rel));
    for (const name of upstream.keys()) {
      if (isExcludedPath(name)) continue;
      if (!local.has(name)) warnings.push(`${name}: in upstream revision but missing locally`);
    }
  }

  // Packing Standard v1.1: `<org>--<repo>@<commit_12>` for pinned revisions,
  // falling back to local folder basename (or modelId tail on Windows drive roots like D:\).
  const hasCommitRevision = Boolean(input.revision && /^[0-9a-f]{12,40}$/i.test(input.revision.trim()));
  const name = hasCommitRevision
    ? packingNameV11(input.modelId, input.revision!)
    : fallbackPublishRootName(root, input.modelId);
  const trackers = input.trackers ?? resolveTrackers();
  const torrent = await createHybridTorrent({
    name,
    pieceLength,
    files: entries.map((e) => ({ path: e.rel, source: path.join(root, e.rel), length: e.size })),
    trackers,
    urlList: input.webSeeds,
    comment: "NostrFace publish " + input.modelId,
    createdBy: "nf-cli/0.7.1",
    padStyle: "indexed",
    forceMultiFile: true,
    padLastFile: entries.length > 1,
    sha256: true,
  });

  const files: PublishFileResult[] = torrent.files.map((f) => {
    const r: PublishFileResult = { name: f.path, size: f.length, sha256: f.sha256! };
    if (f.piecesRoot) r.piecesRoot = f.piecesRoot;
    return r;
  });

  if (upstream) {
    const mismatched: string[] = [];
    for (const f of files) {
      const u = upstream.get(f.name);
      if (!u) continue;
      if (u.sha256) {
        if (u.sha256.toLowerCase() !== f.sha256) mismatched.push(f.name);
      } else if (u.gitOid) {
        const oid = await gitBlobOid(path.join(root, f.name), f.size);
        if (oid !== u.gitOid.toLowerCase()) mismatched.push(f.name);
      }
    }
    if (mismatched.length > 0) {
      throw new Error(
        `publish: local bytes differ from upstream revision${input.revision ? " " + input.revision : ""} for: ${mismatched.join(", ")}`,
      );
    }
  }

  const outDir = input.outDir ? path.resolve(input.outDir) : root;
  const torrentPath = path.join(outDir, name + ".torrent");
  await writeFile(torrentPath, torrent.torrent);

  const formats = detectFormats(files.map((f) => f.name), type);
  const secret = decodeSecretKey(input.nsec);
  const event = createModelEvent(
    {
      title: input.title ?? name,
      modelId: input.modelId,
      infoHashHex: torrent.infoHashV1,
      infoHashV2Hex: torrent.infoHashV2,
      type,
      revision: input.revision,
      upstream: input.upstream,
      formats,
      totalSize: torrent.totalLength,
      trackers,
      license: input.license,
      architecture: input.architecture,
      quantization: input.quantization,
      params: input.params,
      description: input.description,
      files: files.map((f) => ({ name: f.name, size: f.size, sha256: f.sha256, piecesRoot: f.piecesRoot })),
      webSeeds: input.webSeeds,
      flatWebSeeds: input.flatWebSeeds,
      ipfsCids: input.ipfsCids,
      seeders: input.seeders,
      leechers: input.leechers,
    },
    secret,
  );

  let publish: PublishResult["publish"] = { skipped: true };
  if (input.relays.length > 0) {
    const pool = new RelayPool(input.relays, { timeoutMs: 8000 });
    try {
      await pool.connect();
      publish = await pool.publish(event);
    } finally {
      pool.close();
    }
  }

  const result: PublishResult = {
    ok: true,
    modelId: input.modelId,
    type,
    name,
    infoHash: torrent.infoHashV1,
    infoHashV2: torrent.infoHashV2,
    magnet: torrent.magnet,
    torrentPath,
    pieceLength,
    trackers,
    formats,
    totalSize: torrent.totalLength,
    files,
    warnings,
    event,
    publish,
  };
  if (input.revision) result.revision = input.revision;
  if (input.upstream) result.upstream = input.upstream;
  write(JSON.stringify(result, null, 2) + "\n");
  return 0;
}
