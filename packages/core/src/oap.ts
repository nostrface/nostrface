/**
 * Open Archive Protocol (OAP v0.5) tree content identity (`oap:tree:sha256:<hex>`)
 * and `oap.nostr` dual-emission event builders (`Kind 3420` & `Kind 33420`).
 *
 * Browser-safe: uses synchronous SHA-256 so
 * `buildModelTags` and `parseModelEvent` compute deterministic OAP v0.5 Merkle
 * roots identically in browsers, Cloudflare Workers, and Node.js.
 */

import { sha256 } from "@noble/hashes/sha2.js";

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
export const sha256BytesSync = sha256;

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
