/**
 * BEP-52 hybrid (v1 + v2) torrent creation, streamed, node-only.
 *
 * One pass over each file computes, simultaneously:
 *   - v1 SHA-1 piece hashes (`pieces`), with BEP-47 pad files so every file
 *     starts on a piece boundary (required for hybrid torrents);
 *   - the v2 merkle `pieces root` per file and the `piece layers` dict;
 *   - optionally the whole-file SHA-256 (what kind-2003 `sha256` tags carry).
 *
 * The layout mirrors libtorrent 2.x (golden fixtures in
 * test/fixtures/hybrid): files ordered by path components (raw byte order,
 * i.e. `file tree` traversal order), a pad file `[".pad", "<n>"]` with
 * `attr: "p"` after every unaligned file *including the last one* in
 * multi-file torrents, empty files listed without padding and without a
 * `pieces root`, and single-file torrents (one file whose path equals the
 * torrent name) using v1 `length` with no padding.
 *
 * infohash v1 = SHA-1(bencode(info)), v2 = SHA-256(bencode(info)).
 */

import { createHash, type Hash } from "node:crypto";
import { createReadStream } from "node:fs";

import { BencodeDict, bencode, bencodeRawString, type Bencodable } from "./bencode.js";
import { createMagnet } from "./magnet-uri.js";
import { MerkleFileHasher, assertV2PieceLength } from "./merkle.js";

export interface HybridFileSource {
  /** POSIX-style relative path inside the torrent (e.g. "sub/a.bin") */
  path: string;
  /** filesystem path to stream from, or the bytes themselves */
  source: string | Uint8Array;
  /** expected length; checked against the bytes actually read */
  length?: number;
}

export type PadStyle = "bare" | "indexed";

export interface HybridTorrentOptions {
  /** torrent name (directory name, or the file name for single-file) */
  name: string;
  files: HybridFileSource[];
  /** power of two >= 16 KiB */
  pieceLength: number;
  /** announce + announce-list (one tier per tracker), in order */
  trackers?: string[];
  /** BEP-19 web seeds (root-level `url-list`, outside the info dict) */
  urlList?: string[];
  comment?: string;
  createdBy?: string;
  /** unix seconds; default now. Pass null to omit. */
  creationDate?: number | null;
  private?: boolean;
  /** append a BEP-47 pad file after the final unaligned file in multi-file torrents (default true, libtorrent style; false = OpenFace/compact BEP-52 style) */
  padLastFile?: boolean;
  /** BEP-47 pad file path style: "bare" = `[".pad", "<len>"]` (libtorrent default), "indexed" = `[".pad", "<n>-<len>"]` (PirateFace PACKING_SPEC v1) */
  padStyle?: PadStyle;
  /** always emit multi-file layout (`info.files` + `file tree`, never `info.length`) even for a single file; single-file multi-file torrents emit no pad entries (PirateFace PACKING_SPEC v1) */
  forceMultiFile?: boolean;
  /** also compute the whole-file SHA-256 for each file (same read pass) */
  sha256?: boolean;
  /** called after each chunk with cumulative bytes hashed */
  onProgress?: (bytesDone: number, bytesTotal: number | undefined) => void;
}

export interface HybridFileEntry {
  path: string;
  length: number;
  /** v2 pieces root (hex); absent for empty files */
  piecesRoot?: string;
  /** whole-file SHA-256 (hex) when options.sha256 was set */
  sha256?: string;
}

export interface HybridTorrent {
  name: string;
  pieceLength: number;
  singleFile: boolean;
  /** v1 infohash, 40 hex */
  infoHashV1: string;
  /** v2 infohash, 64 hex (full SHA-256) */
  infoHashV2: string;
  /** full bencoded .torrent */
  torrent: Buffer;
  /** bencoded info dict (what both infohashes are computed over) */
  infoBytes: Buffer;
  /** real files in torrent order (pad files excluded) */
  files: HybridFileEntry[];
  totalLength: number;
  /** magnet with both xt topics, trackers, web seeds and xl */
  magnet: string;
}

/** BEP-47 pad needed after a file of `length` bytes. */
export function padLength(length: number, pieceLength: number): number {
  const r = length % pieceLength;
  return r === 0 ? 0 : pieceLength - r;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

/** Order two torrent paths like a BEP-52 `file tree` traversal: component by
 *  component, each compared as raw UTF-8 bytes. */
export function compareTorrentPaths(a: string, b: string): number {
  const ca = a.split("/");
  const cb = b.split("/");
  const n = Math.min(ca.length, cb.length);
  const enc = new TextEncoder();
  for (let i = 0; i < n; i++) {
    const d = compareBytes(enc.encode(ca[i]), enc.encode(cb[i]));
    if (d !== 0) return d;
  }
  return ca.length - cb.length;
}

function validatePath(p: string): string[] {
  if (typeof p !== "string" || p.length === 0 || p.includes("\0") || p.includes("\\") || p.includes(":")) {
    throw new Error(`hybrid torrent: invalid file path "${p}"`);
  }
  const parts = p.split("/");
  if (parts.some((c) => c === "" || c === "." || c === "..")) {
    throw new Error(`hybrid torrent: invalid file path "${p}"`);
  }
  return parts;
}

async function* readSource(source: string | Uint8Array): AsyncGenerator<Uint8Array> {
  if (typeof source !== "string") {
    yield source;
    return;
  }
  for await (const chunk of createReadStream(source, { highWaterMark: 1 << 20 })) {
    yield chunk as Buffer;
  }
}

/** Encode a dict whose keys are raw bytes (BEP-52 `piece layers`).
 *  Identical files share one `pieces root` and so one layer: a key is written
 *  once, because a bencoded dict must not repeat a key (libtorrent 2.1 rejects it). */
function bencodeBinaryKeyDict(entries: [Buffer, Buffer][]): Buffer {
  const sorted = [...entries].sort((x, y) => compareBytes(x[0], y[0]));
  const parts: Buffer[] = [Buffer.from("d")];
  let prev: Buffer | undefined;
  for (const [k, v] of sorted) {
    if (prev && compareBytes(prev, k) === 0) continue;
    parts.push(bencodeRawString(k), bencodeRawString(v));
    prev = k;
  }
  parts.push(Buffer.from("e"));
  return Buffer.concat(parts as unknown as Parameters<typeof Buffer.concat>[0]);
}

/** Build a hybrid v1+v2 torrent, streaming every file once. */
export async function createHybridTorrent(options: HybridTorrentOptions): Promise<HybridTorrent> {
  const { name, pieceLength } = options;
  assertV2PieceLength(pieceLength);
  if (!name || name === "." || name === ".." || /[/\\:\0]/.test(name)) {
    throw new Error(`hybrid torrent: invalid name "${name}"`);
  }
  if (!options.files || options.files.length === 0) {
    throw new Error("hybrid torrent: at least one file is required");
  }
  const seen = new Set<string>();
  for (const f of options.files) {
    validatePath(f.path);
    if (seen.has(f.path)) throw new Error(`hybrid torrent: duplicate path "${f.path}"`);
    seen.add(f.path);
  }
  for (const f of options.files) {
    // a path can't be both a file and a directory
    if ([...seen].some((o) => o.startsWith(f.path + "/"))) {
      throw new Error(`hybrid torrent: "${f.path}" is both a file and a directory`);
    }
  }
  const singleFile = !options.forceMultiFile && options.files.length === 1 && options.files[0].path === name;
  const padStyle: PadStyle = options.padStyle ?? "bare";
  const files = [...options.files].sort((a, b) => compareTorrentPaths(a.path, b.path));
  const declaredTotal = files.every((f) => f.length !== undefined)
    ? files.reduce((s, f) => s + (f.length ?? 0), 0)
    : undefined;

  const v1Pieces: Buffer[] = [];
  let v1: Hash = createHash("sha1");
  let v1Fill = 0;
  const feedV1 = (chunk: Uint8Array): void => {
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
  const zeroChunk = Buffer.alloc(Math.min(pieceLength, 1 << 20));

  const entries: HybridFileEntry[] = [];
  const pieceLayers: [Buffer, Buffer][] = [];
  const v1Files: BencodeDict[] = [];
  const fileTree = new BencodeDict();
  let padIndex = 0;
  let done = 0;

  for (let idx = 0; idx < files.length; idx++) {
    const f = files[idx];
    const isLast = idx === files.length - 1;
    const merkle = new MerkleFileHasher(pieceLength);
    const sha = options.sha256 ? createHash("sha256") : null;
    for await (const chunk of readSource(f.source)) {
      merkle.update(chunk);
      sha?.update(chunk);
      feedV1(chunk);
      done += chunk.byteLength;
      options.onProgress?.(done, declaredTotal);
    }
    const d = merkle.digest();
    if (f.length !== undefined && f.length !== d.length) {
      throw new Error(
        `hybrid torrent: "${f.path}" is ${d.length} bytes, expected ${f.length} (changed while hashing?)`,
      );
    }
    const pad =
      singleFile ||
      (options.forceMultiFile && files.length === 1) ||
      (isLast && options.padLastFile === false)
        ? 0
        : padLength(d.length, pieceLength);
    // v1 view: pad with zeros to the next piece boundary
    for (let left = pad; left > 0; left -= zeroChunk.length) {
      feedV1(left >= zeroChunk.length ? zeroChunk : zeroChunk.subarray(0, left));
    }

    const entry: HybridFileEntry = { path: f.path, length: d.length };
    if (d.piecesRoot) entry.piecesRoot = d.piecesRoot.toString("hex");
    if (sha) entry.sha256 = sha.digest("hex");
    entries.push(entry);
    if (d.piecesRoot && d.pieceLayer) pieceLayers.push([d.piecesRoot, d.pieceLayer]);

    // v2 file tree leaf
    const leaf = new BencodeDict();
    leaf.set("length", d.length);
    if (d.piecesRoot) leaf.set("pieces root", bencodeRawString(d.piecesRoot));
    let node = fileTree;
    const parts = singleFile ? [name] : f.path.split("/");
    for (const part of parts) {
      let child = node.get(part);
      if (!(child instanceof BencodeDict)) {
        child = new BencodeDict();
        node.set(part, child);
      }
      node = child;
    }
    node.set("", leaf);

    // v1 files list (+ BEP-47 pad entry)
    if (!singleFile) {
      const vf = new BencodeDict();
      vf.set("length", d.length);
      vf.set("path", f.path.split("/"));
      v1Files.push(vf);
      if (pad > 0) {
        padIndex += 1;
        const pf = new BencodeDict();
        pf.set("attr", "p");
        pf.set("length", pad);
        pf.set("path", [".pad", padStyle === "indexed" ? `${padIndex}-${pad}` : String(pad)]);
        v1Files.push(pf);
      }
    }
  }
  if (v1Fill > 0) v1Pieces.push(v1.digest());

  const totalLength = entries.reduce((s, e) => s + e.length, 0);
  const info = new BencodeDict();
  info.set("file tree", fileTree);
  if (singleFile) info.set("length", entries[0].length);
  else info.set("files", v1Files);
  info.set("meta version", 2);
  info.set("name", name);
  info.set("piece length", pieceLength);
  info.set(
    "pieces",
    bencodeRawString(Buffer.concat(v1Pieces as unknown as Parameters<typeof Buffer.concat>[0])),
  );
  if (options.private) info.set("private", 1);
  const infoBytes = bencode(info);
  const infoHashV1 = createHash("sha1").update(infoBytes).digest("hex");
  const infoHashV2 = createHash("sha256").update(infoBytes).digest("hex");

  const trackers = options.trackers ?? [];
  const root = new BencodeDict();
  if (trackers.length > 0) {
    root.set("announce", trackers[0]);
    root.set("announce-list", trackers.map((t) => [t] as Bencodable[]));
  }
  if (options.comment) root.set("comment", options.comment);
  if (options.createdBy) root.set("created by", options.createdBy);
  const creationDate =
    options.creationDate === undefined ? Math.floor(Date.now() / 1000) : options.creationDate;
  if (creationDate !== null) root.set("creation date", creationDate);
  root.set("info", infoBytes); // pre-bencoded: emitted as-is
  root.set("piece layers", bencodeBinaryKeyDict(pieceLayers));
  if (options.urlList && options.urlList.length > 0) root.set("url-list", options.urlList);
  const torrent = bencode(root);

  const magnet = createMagnet({
    infoHashHex: infoHashV1,
    infoHashV2Hex: infoHashV2,
    name,
    trackers,
    webSeeds: options.urlList,
    length: totalLength,
  });

  return {
    name,
    pieceLength,
    singleFile,
    infoHashV1,
    infoHashV2,
    torrent,
    infoBytes,
    files: entries,
    totalLength,
    magnet,
  };
}

/** Heuristic piece length for v2/hybrid: aim for ~1500–3000 pieces, clamped
 *  to [16 KiB, 16 MiB], always a power of two. */
export function suggestPieceLength(totalBytes: number): number {
  let pl = 16 * 1024;
  while (pl < 16 * 1024 * 1024 && totalBytes / pl > 2000) pl *= 2;
  return pl;
}

/** PirateFace Canonical Packing Standard v1.1 piece-length ladder:
 *  256 KiB..64 MiB targeting <= 2000 pieces, scaling to 128/256 MiB above 57,000 pieces. */
export function pirateFacePieceLength(totalBytes: number): number {
  let exp = 18; // 256 KiB
  while (exp < 26 && totalBytes / 2 ** exp > 2000) exp += 1;
  while (totalBytes / 2 ** exp > 57_000 && exp < 28) exp += 1;
  return 2 ** exp;
}

/** Packing Standard v1.1 repo@revision torrent root name:
 *  `<org>--<repo>@<commit_12>` (or `<repo>@<commit_12>` when unnamespaced). */
export function packingNameV11(modelId: string, revision: string): string {
  const cleanId = modelId.trim().replace(/^\/+|\/+$/g, "").replace(/\//g, "--");
  const commit12 = revision.trim().toLowerCase().slice(0, 12);
  return `${cleanId}@${commit12}`;
}
