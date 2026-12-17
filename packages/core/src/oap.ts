/**
 * Open Archive Protocol (OAP v0.5) tree content identity (`oap:tree:sha256:<hex>`)
 * and `oap.nostr` dual-emission event builders (`Kind 3420` & `Kind 33420`).
 *
 * Browser-safe: uses a zero-dependency synchronous SHA-256 implementation so
 * `buildModelTags` and `parseModelEvent` compute deterministic OAP v0.5 Merkle
 * roots identically in browsers, Cloudflare Workers, and Node.js.
 */

import { finalizeEvent, getPublicKey, type Event, type EventTemplate } from "nostr-tools";

export const OAP_VERSION = "0.5";
/** NIP-01 regular append-only event kind (1000..9999) so unmodified Nostr relays never overwrite manifests per pubkey. */
export const OAP_MANIFEST_EVENT_KIND = 3420;
/** Legacy v0.5 draft catalog kind (accepted as append-only by OAP-aware relays for backward compatibility). */
export const OAP_LEGACY_MANIFEST_EVENT_KIND = 13420;
export const OAP_LOCATION_EVENT_KIND = 33420;

const LEAF_DOMAIN_PREFIX = new TextEncoder().encode("OAP-TREE-LEAF-v0.5\x00");
const NODE_DOMAIN_PREFIX = new TextEncoder().encode("OAP-TREE-NODE-v0.5\x00");

const HEX64_RE = /^[0-9a-f]{64}$/;
const OAP_CONTENT_ID_RE = /^oap:(?:tree|blob):(?:blake3|sha256|sha3-256):[0-9a-f]{64}$/;

const EXCLUDED_DIR_NAMES = new Set([
  ".git",
  ".pad",
  ".huggingface",
  ".cache",
  "__pycache__",
]);

const EXCLUDED_EXACT_FILES = new Set([
  ".DS_Store",
  "Thumbs.db",
  "desktop.ini",
  ".env",
]);

const EXCLUDED_FILE_SUFFIXES = [
  ".lock",
  ".tmp",
  ".part",
  ".partial",
  ".aria2",
  ".crdownload",
];

// ---------------------------------------------------------------------------
// Synchronous zero-dependency SHA-256
// ---------------------------------------------------------------------------

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256BytesSync(data: Uint8Array): Uint8Array {
  const len = data.length;
  const bitLen = len * 8;
  const padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
  padded.set(data);
  padded[len] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000));
  dv.setUint32(padded.length - 4, bitLen >>> 0);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3];
    let e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, h[i]);
  return out;
}

function hexToBytes32(hex: string): Uint8Array {
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

// ---------------------------------------------------------------------------
// OAP v0.5 Path Validation, Exclusions & Component-Wise UTF-8 Ordering
// ---------------------------------------------------------------------------

export function isValidOapContentId(id: string): boolean {
  return OAP_CONTENT_ID_RE.test(id);
}

/**
 * Checks whether a relative POSIX path is excluded under OAP Core v0.5 §4.4 /
 * Canonical Packing Standard v1.1. Note that `.gitattributes` is preserved.
 */
export function shouldExcludeOapPath(relPath: string): boolean {
  const parts = relPath.split("/");
  for (let i = 0; i < parts.length - 1; i++) {
    if (EXCLUDED_DIR_NAMES.has(parts[i])) return true;
  }
  const base = parts[parts.length - 1] ?? "";
  if (base === ".gitattributes") return false;
  if (EXCLUDED_DIR_NAMES.has(base)) return true;
  if (EXCLUDED_EXACT_FILES.has(base)) return true;
  if (base.startsWith(".env.")) return true;
  for (const suffix of EXCLUDED_FILE_SUFFIXES) {
    if (base.endsWith(suffix)) return true;
  }
  return false;
}

export function isValidOapRelativePath(relPath: string): boolean {
  if (!relPath) return false;
  if (relPath.includes("\x00") || relPath.includes("\\")) return false;
  if (relPath.startsWith("/") || relPath.endsWith("/")) return false;
  for (let i = 0; i < relPath.length; i++) {
    const code = relPath.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = relPath.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  const parts = relPath.split("/");
  for (const seg of parts) {
    if (!seg || seg === "." || seg === "..") return false;
  }
  return true;
}

const utf8Enc = new TextEncoder();

/**
 * Compares two relative `/` paths component by component using raw unsigned
 * UTF-8 byte order (zero Unicode normalization). `"a/b"` sorts BEFORE `"a.txt"`.
 */
export function compareOapPathsComponentWise(a: string, b: string): number {
  if (a === b) return 0;
  let curA = a;
  let curB = b;
  for (;;) {
    const idxA = curA.indexOf("/");
    const segA = idxA >= 0 ? curA.slice(0, idxA) : curA;
    const restA = idxA >= 0 ? curA.slice(idxA + 1) : "";

    const idxB = curB.indexOf("/");
    const segB = idxB >= 0 ? curB.slice(0, idxB) : curB;
    const restB = idxB >= 0 ? curB.slice(idxB + 1) : "";

    if (segA !== segB) {
      const bytesA = utf8Enc.encode(segA);
      const bytesB = utf8Enc.encode(segB);
      const minLen = Math.min(bytesA.length, bytesB.length);
      for (let i = 0; i < minLen; i++) {
        if (bytesA[i] !== bytesB[i]) return bytesA[i] - bytesB[i];
      }
      if (bytesA.length !== bytesB.length) return bytesA.length - bytesB.length;
    }

    if (!restA && !restB) return 0;
    if (!restA) return -1;
    if (!restB) return 1;
    curA = restA;
    curB = restB;
  }
}

export interface OapTreeFileInput {
  name: string;
  size: number;
  sha256?: string;
}

function computeOapLeafSha256(relPath: string, size: number, fileDigest32: Uint8Array): Uint8Array {
  const pathBytes = utf8Enc.encode(relPath);
  const sizeBytes = utf8Enc.encode(String(size));
  const buf = new Uint8Array(
    LEAF_DOMAIN_PREFIX.length + pathBytes.length + 1 + sizeBytes.length + 1 + 32,
  );
  let off = 0;
  buf.set(LEAF_DOMAIN_PREFIX, off);
  off += LEAF_DOMAIN_PREFIX.length;
  buf.set(pathBytes, off);
  off += pathBytes.length;
  buf[off++] = 0x00;
  buf.set(sizeBytes, off);
  off += sizeBytes.length;
  buf[off++] = 0x00;
  buf.set(fileDigest32, off);
  return sha256BytesSync(buf);
}

/**
 * Computes the deterministic OAP v0.5 `oap:tree:sha256:<64-lowercase-hex>`
 * binary Merkle root (odd trailing nodes promoted unchanged without duplication).
 *
 * Returns `null` if zero eligible files remain after Canonical Packing v1.1
 * exclusion filtering, if any eligible file lacks a 64-hex `sha256`, or if any
 * path is invalid or duplicated.
 */
export function computeOapTreeSha256(files: readonly OapTreeFileInput[]): string | null {
  const normalized: Array<{ path: string; size: number; digest: Uint8Array }> = [];

  for (const f of files) {
    if (!isValidOapRelativePath(f.name)) return null;
    if (shouldExcludeOapPath(f.name)) continue;
    if (!Number.isSafeInteger(f.size) || f.size < 0) return null;
    const sha = f.sha256?.toLowerCase();
    if (!sha || !HEX64_RE.test(sha)) return null;
    normalized.push({
      path: f.name,
      size: f.size,
      digest: hexToBytes32(sha),
    });
  }

  if (normalized.length === 0) return null;

  normalized.sort((a, b) => compareOapPathsComponentWise(a.path, b.path));
  for (let i = 1; i < normalized.length; i++) {
    if (normalized[i].path === normalized[i - 1].path) return null;
  }

  let level: Uint8Array[] = normalized.map((e) =>
    computeOapLeafSha256(e.path, e.size, e.digest),
  );

  const nodeBuf = new Uint8Array(NODE_DOMAIN_PREFIX.length + 64);
  nodeBuf.set(NODE_DOMAIN_PREFIX, 0);

  while (level.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 < level.length) {
        nodeBuf.set(level[i], NODE_DOMAIN_PREFIX.length);
        nodeBuf.set(level[i + 1], NODE_DOMAIN_PREFIX.length + 32);
        next.push(sha256BytesSync(nodeBuf));
      } else {
        next.push(level[i]);
      }
    }
    level = next;
  }

  return `oap:tree:sha256:${bytesToHex(level[0])}`;
}

// ---------------------------------------------------------------------------
// OAP Discovery Profile `oap.nostr`: Kind 3420 & Kind 33420 Builders
// ---------------------------------------------------------------------------

export type OapNostrRecordType = "keyset" | "manifest" | "event";
export type OapNostrDeliveryMode = "inline" | "ref";

export interface OapManifestEventInput {
  /** Exact OAP content identifier (`oap:tree:...` or `oap:blob:...`). */
  contentId: string;
  /** Logical item identifier (`oap-item:ai:org/repo`). */
  logicalItemId: string;
  /** Authoritative OAP publisher ID (`oap-pub:blake3:...` or `nostr:pubkey:<hex>`). */
  publisherId?: string;
  /** Core record type (`"manifest"` default). */
  recordType?: OapNostrRecordType;
  /** Delivery mode (`"inline"` default, or `"ref"` for `oap-ref` pointers). */
  mode?: OapNostrDeliveryMode;
  /** 64-char hex raw object digest; defaults to SHA-256 of `payloadJson`. */
  objectIdHex?: string;
  /** Serialized UTF-8 JSON (recommended JCS) of the OAP record or `oap-ref`. */
  payloadJson: string;
  /** Optional declared sub-tree slice IDs (`s_oap` tags). */
  slices?: string[];
  /** Domain hashtag (`"ai-models"` default). */
  domainTag?: string;
  /** Optional Unix timestamp override (seconds). */
  createdAt?: number;
}

/**
 * Builds and signs an OAP `Kind 3420` append-only catalog event.
 */
export function createOapManifestEvent(
  input: OapManifestEventInput,
  secretKey: Uint8Array,
): Event {
  if (!isValidOapContentId(input.contentId)) {
    throw new Error(`createOapManifestEvent: invalid contentId "${input.contentId}"`);
  }
  if (!input.logicalItemId.trim()) {
    throw new Error("createOapManifestEvent: logicalItemId is required");
  }
  const recordType = input.recordType ?? "manifest";
  const mode = input.mode ?? "inline";
  const objectHex = input.objectIdHex
    ? input.objectIdHex.toLowerCase()
    : bytesToHex(sha256BytesSync(utf8Enc.encode(input.payloadJson)));
  if (!HEX64_RE.test(objectHex)) {
    throw new Error(`createOapManifestEvent: invalid objectIdHex "${input.objectIdHex}"`);
  }
  const pubId = input.publisherId ?? `nostr:pubkey:${getPublicKey(secretKey)}`;

  const tags: string[][] = [
    ["oap", OAP_VERSION],
    ["t_oap", recordType],
    ["m", mode],
    ["x", objectHex],
    ["c_oap", input.contentId],
    ["i_oap", input.logicalItemId],
    ["p_oap", pubId],
  ];
  for (const s of input.slices ?? []) {
    if (s) tags.push(["s_oap", s]);
  }
  const domainTag = input.domainTag ?? "ai-models";
  if (domainTag) tags.push(["t", domainTag]);

  const template: EventTemplate = {
    kind: OAP_MANIFEST_EVENT_KIND,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
    tags,
    content: input.payloadJson,
  };
  return finalizeEvent(template, secretKey);
}

export interface OapLocationEndpoint {
  protocol: "bittorrent" | "https" | "blossom" | "ipfs";
  uri: string;
  priority?: number;
}

export interface OapLocationEventInput {
  /** Exact `oap:tree:...` or `oap:blob:...` content identifier. */
  contentId: string;
  /** Seeder / mirror announcer identifier (defaults to `nostr:pubkey:<hex>`). */
  announcerId?: string;
  /** Live transport endpoints serving `contentId`. */
  endpoints: OapLocationEndpoint[];
  /** Optional partial slice IDs mirrored by this announcer. */
  slices?: string[];
  /** Announcement Unix timestamp (seconds). */
  announcedAt?: number;
  /** Expiration Unix timestamp (seconds; defaults to `announcedAt + 7 days`). */
  expiresAt?: number;
}

/**
 * Builds and signs an OAP `oap.nostr@1.0` `Kind 33420` addressable location
 * heartbeat (`d` = `<content_id>:<announcer_id>`).
 */
export function createOapLocationEvent(
  input: OapLocationEventInput,
  secretKey: Uint8Array,
): Event {
  if (!isValidOapContentId(input.contentId)) {
    throw new Error(`createOapLocationEvent: invalid contentId "${input.contentId}"`);
  }
  if (!input.endpoints || input.endpoints.length === 0) {
    throw new Error("createOapLocationEvent: at least one endpoint is required");
  }
  const announcerId = input.announcerId ?? `nostr:pubkey:${getPublicKey(secretKey)}`;
  const announcedAt = input.announcedAt ?? Math.floor(Date.now() / 1000);
  const expiresAt = input.expiresAt ?? announcedAt + 7 * 86400;

  const tags: string[][] = [
    ["d", `${input.contentId}:${announcerId}`],
    ["oap", OAP_VERSION],
    ["c_oap", input.contentId],
    ["p_oap", announcerId],
  ];
  for (const s of input.slices ?? []) {
    if (s) tags.push(["s_oap", s]);
  }
  tags.push(["expiration", String(expiresAt)]);

  const locationPayload: Record<string, unknown> = {
    announced_at: announcedAt,
    announcer_id: announcerId,
    content_id: input.contentId,
    endpoints: input.endpoints,
    expires_at: expiresAt,
    oap_version: OAP_VERSION,
    type: "location",
  };
  if (input.slices && input.slices.length > 0) {
    locationPayload.slices = input.slices;
  }

  const template: EventTemplate = {
    kind: OAP_LOCATION_EVENT_KIND,
    created_at: announcedAt,
    tags,
    content: JSON.stringify(locationPayload),
  };
  return finalizeEvent(template, secretKey);
}
