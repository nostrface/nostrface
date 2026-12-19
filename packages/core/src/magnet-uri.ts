/**
 * Magnet URI build/parse (browser-safe, dependency-free). Shared by the
 * browser entry (./browser/magnet.ts) and the node entry (./metainfo.ts).
 *
 * Hybrid torrents carry two exact topics: `xt=urn:btih:<v1 sha1 hex>` and
 * `xt=urn:btmh:1220<v2 sha256 hex>` (BEP-9 + BEP-52 multihash form).
 */

export interface MagnetOptions {
  /** v1 infohash (40 hex). At least one of v1/v2 is required. */
  infoHashHex?: string;
  /** v2 infohash (64 hex sha-256, without the 1220 multihash prefix) */
  infoHashV2Hex?: string;
  name?: string;
  trackers?: string[];
  /** BEP-19 web seeds (one `ws=` per seed) */
  webSeeds?: string[];
  /** exact total length (xl) */
  length?: number;
}

export interface ParsedMagnet {
  /** v1 infohash (40 hex), when the magnet carries `urn:btih` */
  infoHashHex?: string;
  /** v2 infohash (64 hex), when the magnet carries `urn:btmh:1220…` */
  infoHashV2Hex?: string;
  name?: string;
  trackers: string[];
  webSeeds: string[];
  length?: number;
}

/** multihash prefix for sha2-256 (code 0x12) with a 32-byte digest (0x20) */
export const BTMH_SHA256_PREFIX = "1220";

const V1_RE = /^[0-9a-f]{40}$/;
const V2_RE = /^[0-9a-f]{64}$/;

export function createMagnet(options: MagnetOptions): string {
  const v1 = options.infoHashHex?.toLowerCase();
  const v2 = options.infoHashV2Hex?.toLowerCase();
  if (v1 === undefined && v2 === undefined) {
    throw new Error("createMagnet: invalid v1 infohash (none given)");
  }
  if (v1 !== undefined && !V1_RE.test(v1)) {
    throw new Error(`createMagnet: invalid v1 infohash "${options.infoHashHex}"`);
  }
  if (v2 !== undefined && !V2_RE.test(v2)) {
    throw new Error(`createMagnet: invalid v2 infohash "${options.infoHashV2Hex}"`);
  }
  // Build the query string manually: URLSearchParams would percent-encode the
  // colons of `urn:btih:`, which conventional magnet URIs keep raw.
  const parts: string[] = [];
  if (v1) parts.push(`xt=urn:btih:${v1}`);
  if (v2) parts.push(`xt=urn:btmh:${BTMH_SHA256_PREFIX}${v2}`);
  if (options.name) parts.push(`dn=${encodeURIComponent(options.name)}`);
  for (const tr of options.trackers ?? []) parts.push(`tr=${encodeURIComponent(tr)}`);
  for (const ws of options.webSeeds ?? []) parts.push(`ws=${encodeURIComponent(ws)}`);
  if (options.length !== undefined) parts.push(`xl=${options.length}`);
  return `magnet:?${parts.join("&")}`;
}

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32ToHex(b32: string): string | null {
  const s = b32.toUpperCase();
  if (!/^[A-Z2-7]{32}$/.test(s)) return null;
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(s[i]);
    if (idx < 0) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  if (out.length !== 20) return null;
  return out.map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function parseMagnet(rawUri: string): ParsedMagnet {
  const uri = String(rawUri || "").replace(/[\r\n]+/g, "").trim();
  const prefix = "magnet:?";
  if (!uri.toLowerCase().startsWith(prefix)) throw new Error("parseMagnet: not a magnet URI");
  const params = new URLSearchParams(uri.slice(prefix.length));
  const xts = params.getAll("xt");
  if (xts.length === 0) throw new Error("parseMagnet: missing xt");

  let infoHashHex: string | undefined;
  let infoHashV2Hex: string | undefined;
  for (const xt of xts) {
    const lowerXt = xt.toLowerCase();
    if (lowerXt.startsWith("urn:btih:")) {
      const rawHash = xt.slice("urn:btih:".length).trim();
      if (/^[0-9a-fA-F]{40}$/.test(rawHash)) {
        infoHashHex ??= rawHash.toLowerCase();
      } else {
        const decoded = base32ToHex(rawHash);
        if (!decoded) {
          throw new Error("parseMagnet: invalid infohash (expected 40 hex or 32 base32 chars)");
        }
        infoHashHex ??= decoded;
      }
    } else if (lowerXt.startsWith("urn:btmh:")) {
      const mh = lowerXt.slice("urn:btmh:".length).trim();
      if (!mh.startsWith(BTMH_SHA256_PREFIX) || !V2_RE.test(mh.slice(4))) {
        throw new Error("parseMagnet: invalid v2 infohash (expected urn:btmh:1220<64 hex>)");
      }
      infoHashV2Hex ??= mh.slice(4);
    }
  }
  if (!infoHashHex && !infoHashV2Hex) {
    throw new Error(`parseMagnet: unsupported xt "${xts[0]}" (expected urn:btih or urn:btmh)`);
  }

  // `ws`: one per seed (standard), or the legacy comma-joined single value.
  const webSeeds: string[] = [];
  for (const raw of params.getAll("ws")) {
    const pieces = raw.split(",");
    const legacyJoined = pieces.length > 1 && pieces.every((p) => /^[a-z][a-z0-9+.-]*:\/\//i.test(p));
    for (const p of legacyJoined ? pieces : [raw]) if (p) webSeeds.push(p);
  }
  const xl = params.get("xl");
  const xlNum = xl && /^\d+$/.test(xl) ? Number(xl) : undefined;
  const out: ParsedMagnet = {
    name: params.get("dn") ?? undefined,
    trackers: params.getAll("tr").map((t) => t.trim()).filter(Boolean),
    webSeeds,
    length: xlNum !== undefined && Number.isSafeInteger(xlNum) ? xlNum : undefined,
  };
  if (infoHashHex) out.infoHashHex = infoHashHex;
  if (infoHashV2Hex) out.infoHashV2Hex = infoHashV2Hex;
  return out;
}
