/**
 * BEP-3 metainfo + magnet, browser-safe (main entry): pure logic plus
 * WebCrypto-based v1 infohash (SHA-1) and metainfo bytes as Uint8Array.
 * The node-flavored variants (node:crypto SHA-1, Buffer output, fs streaming)
 * live in ../metainfo.ts and are exported from the `@nostrface/core/node`
 * subpath.
 */

import { BencodeDict, bencode, bencodeRawString, bytesToHex } from "./bencode.js";
import { sha1Hex } from "./crypto.js";
import { createMagnet } from "../magnet-uri.js";

export interface MetainfoFile {
  /** POSIX-style relative path inside the torrent */
  path: string;
  length: number;
}

export interface MetainfoOptions {
  name: string;
  files: MetainfoFile[];
  pieceLength: number;
  /** Concatenated 20-byte SHA-1 piece digests across all files (BEP-3). */
  pieces?: Uint8Array;
  /** BEP-19 web seed URLs (placed at top-level metainfo root per BEP-19). */
  urlList?: string[];
  /** BEP-12 / BEP-3 announce tracker URLs. */
  trackers?: string[];
  comment?: string;
  "created by"?: string;
  private?: boolean;
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * Stream browser `Blob`/`File` slices in piece-aligned chunks to compute real
 * concatenated 20-byte BEP-3 SHA-1 `pieces` without loading whole multi-GB files into RAM.
 */
export async function hashBlobsPiecesAsync(
  blobs: Blob[],
  pieceLength: number,
): Promise<Uint8Array> {
  if (!Number.isInteger(pieceLength) || pieceLength <= 0) {
    throw new Error("metainfo: pieceLength must be a positive integer");
  }
  const totalBytes = blobs.reduce((sum, b) => sum + b.size, 0);
  if (totalBytes === 0) {
    return new Uint8Array(20);
  }
  const numPieces = Math.ceil(totalBytes / pieceLength);
  const pieces = new Uint8Array(numPieces * 20);
  const pieceBuf = new Uint8Array(pieceLength);
  let fill = 0;
  let pieceIdx = 0;

  for (const blob of blobs) {
    let offset = 0;
    while (offset < blob.size) {
      const take = Math.min(pieceLength - fill, blob.size - offset);
      const sliceBytes = new Uint8Array(await blob.slice(offset, offset + take).arrayBuffer());
      pieceBuf.set(sliceBytes, fill);
      fill += sliceBytes.byteLength;
      offset += take;
      if (fill === pieceLength) {
        const digestHex = await sha1Hex(pieceBuf);
        pieces.set(hexToBytes(digestHex), pieceIdx * 20);
        pieceIdx += 1;
        fill = 0;
      }
    }
  }
  if (fill > 0) {
    const digestHex = await sha1Hex(pieceBuf.subarray(0, fill));
    pieces.set(hexToBytes(digestHex), pieceIdx * 20);
  }
  return pieces;
}

function validateMetainfoPath(p: string): string[] {
  if (typeof p !== "string" || p.length === 0 || p.includes("\0") || p.includes("\\") || p.includes(":")) {
    throw new Error(`metainfo: invalid file path "${p}"`);
  }
  const parts = p.split("/");
  if (parts.some((c) => c === "" || c === "." || c === "..")) {
    throw new Error(`metainfo: invalid file path "${p}"`);
  }
  return parts;
}

/** Build the `info` dictionary. Key order is irrelevant (bencode sorts), but
 *  the encoder sorts deterministically so the infohash is reproducible. */
export function createInfoDict(options: MetainfoOptions): BencodeDict {
  if (
    !options.name ||
    options.name === "." ||
    options.name === ".." ||
    /[/\\:\0]/.test(options.name)
  ) {
    throw new Error(`metainfo: invalid name "${options.name}"`);
  }
  if (!options.files || options.files.length === 0) {
    throw new Error("metainfo: at least one file is required");
  }
  if (!Number.isInteger(options.pieceLength) || options.pieceLength <= 0) {
    throw new Error("metainfo: pieceLength must be a positive integer");
  }
  const validatedPaths = options.files.map((f) => validateMetainfoPath(f.path));
  const info = new BencodeDict();
  const totalLength = options.files.reduce((sum, f) => sum + f.length, 0);
  if (options.files.length === 1) {
    // single-file torrent: `length` instead of `files`
    info.set("length", options.files[0].length);
  } else {
    info.set(
      "files",
      options.files.map((f, idx) => {
        const d = new BencodeDict();
        d.set("path", validatedPaths[idx]);
        d.set("length", f.length);
        return d;
      }),
    );
  }
  info.set("name", options.name);
  info.set("piece length", options.pieceLength);
  if (options.private) info.set("private", 1);
  let piecesBytes: Uint8Array;
  if (options.pieces) {
    if (options.pieces.byteLength === 0 || options.pieces.byteLength % 20 !== 0) {
      throw new Error("metainfo: pieces buffer length must be a positive multiple of 20");
    }
    piecesBytes = options.pieces;
  } else {
    const pieceCount = Math.max(1, Math.ceil(totalLength / options.pieceLength));
    piecesBytes = new Uint8Array(pieceCount * 20);
  }
  info.set("pieces", bencodeRawString(piecesBytes));
  return info;
}

/** Full .torrent file content (bencoded metainfo), browser-safe bytes. */
export function createMetainfoBytes(options: MetainfoOptions): Uint8Array {
  const root = new BencodeDict();
  if (options.trackers && options.trackers.length > 0) {
    root.set("announce", options.trackers[0]);
    if (options.trackers.length > 1) {
      root.set("announce-list", options.trackers.map((tr) => [tr]));
    }
  }
  root.set("info", createInfoDict(options));
  if (options.urlList && options.urlList.length > 0) {
    root.set("url-list", options.urlList); // BEP-19 root-level web seeds
  }
  if (options.comment) root.set("comment", options.comment);
  if (options["created by"]) root.set("created by", options["created by"]);
  return bencode(root);
}

/** v1 infohash: SHA-1 over the bencoded info dict, lowercase hex. */
export async function computeInfoHashAsync(
  options: MetainfoOptions,
): Promise<string> {
  return sha1Hex(bencode(createInfoDict(options)));
}

export {
  createMagnet,
  parseMagnet,
  BTMH_SHA256_PREFIX,
  type MagnetOptions,
  type ParsedMagnet,
} from "../magnet-uri.js";
export { DEFAULT_TRACKERS, resolveTrackers, type ResolveTrackersOptions } from "../trackers.js";

/** Convenience: metainfo bytes + infohash + magnet in one async shot. */
export async function buildTorrentAsync(options: MetainfoOptions): Promise<{
  metainfo: Uint8Array;
  infoHashHex: string;
  magnet: string;
}> {
  const metainfo = createMetainfoBytes(options);
  const infoHashHex = await computeInfoHashAsync(options);
  const magnet = createMagnet({
    infoHashHex,
    name: options.name,
    trackers: options.trackers,
    webSeeds: options.urlList,
    length:
      options.files.length === 1
        ? options.files[0].length
        : options.files.reduce((s, f) => s + f.length, 0),
  });
  return { metainfo, infoHashHex, magnet };
}

/** Convenience sync re-export so consumers can hex-dump browser metainfo. */
export { bytesToHex };