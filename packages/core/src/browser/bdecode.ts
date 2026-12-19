/**
 * Browser-safe BEP-3 bdecoder + exact raw `info` slice extraction (browser + Node).
 * Preserves the exact raw `info` dictionary byte range when decoding `.torrent`
 * files so SHA-1 (`btih`) and SHA-256 (`btmh`) infohashes match third-party
 * torrents bit-for-bit without re-encoding.
 */

import { bytesToHex } from "./bencode.js";

const utf8Dec = new TextDecoder("utf-8", { fatal: false });

export type BencodeDecoded =
  | number
  | Uint8Array
  | BencodeDecoded[]
  | { [key: string]: BencodeDecoded };

export interface BdecodeResult {
  value: BencodeDecoded;
  nextOffset: number;
  /** Exact raw byte range of the top-level `info` value when decoding a .torrent dict */
  infoSlice?: Uint8Array;
}

export function bdecode(bytes: Uint8Array, start = 0): BdecodeResult {
  let infoStart = -1;
  let infoEnd = -1;

  const parse = (off: number, depth: number, isRoot: boolean): { value: BencodeDecoded; next: number } => {
    if (depth > 64) throw new Error("bdecode: maximum nesting depth exceeded");
    if (off >= bytes.length) throw new Error("bdecode: unexpected end of input");
    const ch = bytes[off];

    // Integer: i<digits>e
    if (ch === 0x69 /* 'i' */) {
      let end = off + 1;
      while (end < bytes.length && bytes[end] !== 0x65 /* 'e' */) end++;
      if (end >= bytes.length) throw new Error("bdecode: unterminated integer");
      const str = utf8Dec.decode(bytes.subarray(off + 1, end));
      if (!/^-?(?:0|[1-9]\d*)$/.test(str)) throw new Error(`bdecode: invalid integer "${str}"`);
      const num = Number(str);
      if (!Number.isSafeInteger(num)) throw new Error(`bdecode: unsafe integer "${str}"`);
      return { value: num, next: end + 1 };
    }

    // List: l<items>e
    if (ch === 0x6c /* 'l' */) {
      const list: BencodeDecoded[] = [];
      let cur = off + 1;
      while (cur < bytes.length && bytes[cur] !== 0x65 /* 'e' */) {
        const item = parse(cur, depth + 1, false);
        list.push(item.value);
        cur = item.next;
      }
      if (cur >= bytes.length) throw new Error("bdecode: unterminated list");
      return { value: list, next: cur + 1 };
    }

    // Dict: d<key><val>...e
    if (ch === 0x64 /* 'd' */) {
      const dict: Record<string, BencodeDecoded> = Object.create(null);
      let cur = off + 1;
      while (cur < bytes.length && bytes[cur] !== 0x65 /* 'e' */) {
        const k = parse(cur, depth + 1, false);
        if (!(k.value instanceof Uint8Array)) throw new Error("bdecode: dict key must be byte string");
        const keyStr = utf8Dec.decode(k.value);
        const valStart = k.next;
        const v = parse(valStart, depth + 1, false);
        if (isRoot && keyStr === "info") {
          infoStart = valStart;
          infoEnd = v.next;
        }
        dict[keyStr] = v.value;
        cur = v.next;
      }
      if (cur >= bytes.length) throw new Error("bdecode: unterminated dict");
      return { value: dict, next: cur + 1 };
    }

    // Byte string: <len>:<bytes>
    if (ch >= 0x30 && ch <= 0x39) {
      let colon = off;
      while (colon < bytes.length && bytes[colon] !== 0x3a /* ':' */) colon++;
      if (colon >= bytes.length) throw new Error("bdecode: missing colon in byte string");
      const lenStr = utf8Dec.decode(bytes.subarray(off, colon));
      if (!/^\d+$/.test(lenStr)) throw new Error(`bdecode: invalid byte string length "${lenStr}"`);
      const len = Number(lenStr);
      const dataStart = colon + 1;
      const dataEnd = dataStart + len;
      if (dataEnd > bytes.length) throw new Error("bdecode: byte string exceeds buffer");
      return { value: bytes.subarray(dataStart, dataEnd), next: dataEnd };
    }

    throw new Error(`bdecode: unexpected byte 0x${ch.toString(16)} at offset ${off}`);
  };

  const res = parse(start, 0, true);
  return {
    value: res.value,
    nextOffset: res.next,
    ...(infoStart >= 0 && infoEnd > infoStart ? { infoSlice: bytes.subarray(infoStart, infoEnd) } : {}),
  };
}

function asUtf8(v: BencodeDecoded | undefined): string {
  return v instanceof Uint8Array ? utf8Dec.decode(v) : "";
}

function isDict(v: BencodeDecoded | undefined): v is Record<string, BencodeDecoded> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Uint8Array));
}

export interface ParsedTorrentFileEntry {
  name: string;
  size: number;
  piecesRoot?: string;
}

export interface ParsedTorrentInfo {
  name: string;
  pieceLength: number;
  metaVersion: 1 | 2;
  files: ParsedTorrentFileEntry[];
  totalSize: number;
}

export interface ParsedTorrentMetainfo extends ParsedTorrentInfo {
  infoBytes: Uint8Array;
  trackers: string[];
  webSeeds: string[];
}

function walkFileTree(
  node: Record<string, BencodeDecoded>,
  prefix: string[],
  out: ParsedTorrentFileEntry[],
): void {
  for (const key of Object.keys(node)) {
    const child = node[key];
    if (!isDict(child)) continue;
    if (key === "") {
      const length = typeof child.length === "number" ? child.length : 0;
      const pr = child["pieces root"] instanceof Uint8Array ? bytesToHex(child["pieces root"]) : undefined;
      if (prefix.length > 0) {
        out.push({
          name: prefix.join("/"),
          size: length,
          ...(pr && pr.length === 64 ? { piecesRoot: pr } : {}),
        });
      }
    } else {
      walkFileTree(child, [...prefix, key], out);
    }
  }
}

/** Parse a raw bencoded BitTorrent `info` dictionary (e.g. from BEP-9 `ut_metadata`). */
export function parseTorrentInfoDict(infoBytes: Uint8Array): ParsedTorrentInfo {
  const { value } = bdecode(infoBytes);
  if (!isDict(value)) throw new Error("parseTorrentInfoDict: info is not a dictionary");
  const name = asUtf8(value.name).trim();
  const pieceLength = typeof value["piece length"] === "number" ? value["piece length"] : 0;
  const metaVersion: 1 | 2 = value["meta version"] === 2 ? 2 : 1;
  const files: ParsedTorrentFileEntry[] = [];

  if (Array.isArray(value.files)) {
    for (const entry of value.files) {
      if (!isDict(entry)) continue;
      // Skip BEP-47 padding files (attr contains "p" or path starts with ".pad")
      const attr = asUtf8(entry.attr);
      if (attr.includes("p")) continue;
      const pathParts = Array.isArray(entry.path)
        ? entry.path.map((p) => asUtf8(p)).filter(Boolean)
        : [];
      if (pathParts.length === 0 || pathParts[0] === ".pad") continue;
      const size = typeof entry.length === "number" ? entry.length : 0;
      if (size < 0) continue;
      files.push({ name: pathParts.join("/"), size });
    }
  } else if (typeof value.length === "number") {
    files.push({ name: name || "payload", size: value.length });
  } else if (isDict(value["file tree"])) {
    walkFileTree(value["file tree"], [], files);
  }

  // Merge BEP-52 pieces roots if both v1 `files` and v2 `file tree` exist (hybrid)
  if (isDict(value["file tree"]) && Array.isArray(value.files)) {
    const v2Files: ParsedTorrentFileEntry[] = [];
    walkFileTree(value["file tree"], [], v2Files);
    const rootByPath = new Map(v2Files.map((f) => [f.name, f.piecesRoot]));
    for (const f of files) {
      const pr = rootByPath.get(f.name);
      if (pr) f.piecesRoot = pr;
    }
  }

  const totalSize = files.reduce((s, f) => s + f.size, 0);
  return { name, pieceLength, metaVersion, files, totalSize };
}

/** Parse a full `.torrent` file, preserving the exact raw `infoBytes` slice for SHA-1/SHA-256 infohash computation. */
export function parseTorrentMetainfo(torrentBytes: Uint8Array): ParsedTorrentMetainfo {
  const decoded = bdecode(torrentBytes);
  if (!isDict(decoded.value) || !decoded.infoSlice) {
    throw new Error("parseTorrentMetainfo: missing top-level info dictionary");
  }
  const root = decoded.value;
  const info = parseTorrentInfoDict(decoded.infoSlice);

  const trackers = new Set<string>();
  const announce = asUtf8(root.announce).trim();
  if (announce) trackers.add(announce);
  if (Array.isArray(root["announce-list"])) {
    for (const tier of root["announce-list"]) {
      if (Array.isArray(tier)) {
        for (const item of tier) {
          const u = asUtf8(item).trim();
          if (u) trackers.add(u);
        }
      } else {
        const u = asUtf8(tier).trim();
        if (u) trackers.add(u);
      }
    }
  }

  const webSeeds = new Set<string>();
  const ul = root["url-list"];
  if (ul instanceof Uint8Array) {
    const u = asUtf8(ul).trim();
    if (u) webSeeds.add(u);
  } else if (Array.isArray(ul)) {
    for (const item of ul) {
      const u = asUtf8(item).trim();
      if (u) webSeeds.add(u);
    }
  }

  return {
    ...info,
    infoBytes: decoded.infoSlice,
    trackers: [...trackers],
    webSeeds: [...webSeeds],
  };
}
