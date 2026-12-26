/**
 * NKIP-0002: Verifiable Monero Tips on Nostr ("Xaps").
 * Spec: https://nkips.org/nkip-0002/ (version `nkip02/1`).
 *
 * Implements:
 *  - Mainnet Monero address decoding (base58 block codec) + Keccak-256 checksum
 *    validation for standard (4..., 95ch), subaddress (8..., 95ch), and
 *    integrated (4..., 106ch) mainnet addresses.
 *  - Recipient address discovery: newest NIP-A3 (`kind:10133`) `["payto",
 *    "monero"|"xmr", <address>]`, falling back to `kind:0` (`monero` / `xmr` /
 *    `monero_address`).
 *  - R13 unique piconero jitter (1–999,999 random piconero) for wallet-match.
 *  - R1/R8/R12 `kind:9042` receipt builder (zero txid/tx-key/proof leakage).
 *  - R4/R5/R6/R7/R10/R12 counting & verification of `kind:9042` receipts,
 *    `kind:9044` confirmations (deduped by `(signer, transfer_tag)` keeping
 *    lowest lexicographic receipt id), and `kind:5` NIP-09 deletions.
 */
import {
  finalizeEvent,
  verifyEvent,
  type Event,
  type EventTemplate,
} from "nostr-tools";
import {
  isNip07Available,
  loadOrCreateLocalKey,
  RelayPool,
  signWithNip07,
} from "@nostrface/core";
import { allowPublicSocialRelays, loadRelays } from "./store";

export const XAP_PAYTO_KIND = 10133;
export const XAP_RECEIPT_KIND = 9042;
export const XAP_CONFIRM_KIND = 9044;
export const XAP_VERSION = "nkip02/1";

const HEX64 = /^[0-9a-f]{64}$/;
const PICONERO_PER_XMR = 1_000_000_000_000n; // 10^12

const PUBLIC_PROFILE_RELAYS = [
  "wss://purplepag.es",
  "wss://relay.damus.io",
  "wss://relay.primal.net",
];

/* ------------------------------------------------------------------ */
/* Zero-dependency Keccak-256 (for Monero base58 checksum validation) */
/* ------------------------------------------------------------------ */

const KECCAK_RC: readonly bigint[] = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];

const KECCAK_ROTC = [
  1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14,
  27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44,
];

const KECCAK_PILN = [
  10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4,
  15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1,
];

const MASK64 = 0xffffffffffffffffn;

function rotl64(x: bigint, s: number): bigint {
  const b = BigInt(s);
  return ((x << b) | (x >> (64n - b))) & MASK64;
}

export function keccak256(input: Uint8Array): Uint8Array {
  const rate = 136; // (1600 - 512) / 8
  const state = new Array<bigint>(25).fill(0n);

  // Pad with Keccak domain delimiter 0x01 ... 0x80
  const padLen = rate - (input.length % rate);
  const padded = new Uint8Array(input.length + padLen);
  padded.set(input);
  padded[input.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;

  const bc = new Array<bigint>(5);
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = 0n;
      for (let b = 0; b < 8; b++) {
        lane |= BigInt(padded[off + i * 8 + b]) << BigInt(8 * b);
      }
      state[i] ^= lane;
    }

    for (let round = 0; round < 24; round++) {
      // Theta
      for (let x = 0; x < 5; x++) {
        bc[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
      }
      for (let x = 0; x < 5; x++) {
        const t = bc[(x + 4) % 5] ^ rotl64(bc[(x + 1) % 5], 1);
        for (let y = 0; y < 25; y += 5) state[y + x] ^= t;
      }
      // Rho & Pi
      let t = state[1];
      for (let i = 0; i < 24; i++) {
        const j = KECCAK_PILN[i];
        bc[0] = state[j];
        state[j] = rotl64(t, KECCAK_ROTC[i]);
        t = bc[0];
      }
      // Chi
      for (let y = 0; y < 25; y += 5) {
        for (let x = 0; x < 5; x++) bc[x] = state[y + x];
        for (let x = 0; x < 5; x++) {
          state[y + x] ^= ~bc[(x + 1) % 5] & bc[(x + 2) % 5] & MASK64;
        }
      }
      // Iota
      state[0] ^= KECCAK_RC[round];
    }
  }

  const out = new Uint8Array(32);
  for (let i = 0; i < 4; i++) {
    let lane = state[i];
    for (let b = 0; b < 8; b++) {
      out[i * 8 + b] = Number((lane >> BigInt(8 * b)) & 0xffn);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Monero Mainnet Base58 Checksum Validation                          */
/* ------------------------------------------------------------------ */

const B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const B58_MAP = new Map<string, bigint>(
  Array.from(B58_ALPHABET).map((ch, idx) => [ch, BigInt(idx)]),
);
const ENCODED_BLOCK_SIZES = [0, 2, 3, 5, 6, 7, 9, 10, 11];
const FULL_BLOCK_BYTES = 8;
const FULL_BLOCK_CHARS = 11;

function decodeMoneroBase58(addr: string): Uint8Array | null {
  const fullBlocks = Math.floor(addr.length / FULL_BLOCK_CHARS);
  const remChars = addr.length % FULL_BLOCK_CHARS;
  const remBytes = ENCODED_BLOCK_SIZES.indexOf(remChars);
  if (remBytes === -1) return null;

  const out = new Uint8Array(fullBlocks * FULL_BLOCK_BYTES + remBytes);
  let outPos = 0;

  const decodeBlock = (chunk: string, byteLen: number): boolean => {
    let num = 0n;
    for (let i = 0; i < chunk.length; i++) {
      const digit = B58_MAP.get(chunk[i]);
      if (digit === undefined) return false;
      num = num * 58n + digit;
    }
    const maxVal = 1n << BigInt(byteLen * 8);
    if (num >= maxVal) return false;
    for (let i = byteLen - 1; i >= 0; i--) {
      out[outPos + i] = Number(num & 0xffn);
      num >>= 8n;
    }
    outPos += byteLen;
    return true;
  };

  for (let b = 0; b < fullBlocks; b++) {
    const start = b * FULL_BLOCK_CHARS;
    if (!decodeBlock(addr.slice(start, start + FULL_BLOCK_CHARS), FULL_BLOCK_BYTES)) {
      return null;
    }
  }
  if (remChars > 0) {
    if (!decodeBlock(addr.slice(fullBlocks * FULL_BLOCK_CHARS), remBytes)) {
      return null;
    }
  }
  return out;
}

/**
 * Validates a Monero mainnet address (standard `4...`, subaddress `8...`, or
 * integrated `4...`) including exact 4-byte Keccak-256 checksum.
 */
export function isValidMoneroMainnetAddress(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const addr = raw.trim();
  if (addr.length !== 95 && addr.length !== 106) return false;
  const decoded = decodeMoneroBase58(addr);
  if (!decoded) return null !== null && false;
  const netByte = decoded[0];
  // Mainnet: 18 (standard, 69B), 42 (subaddress, 69B), 19 (integrated, 77B)
  const validShape =
    (decoded.length === 69 && (netByte === 18 || netByte === 42)) ||
    (decoded.length === 77 && netByte === 19);
  if (!validShape) return false;

  const payload = decoded.subarray(0, decoded.length - 4);
  const checksum = decoded.subarray(decoded.length - 4);
  const hash = keccak256(payload);
  for (let i = 0; i < 4; i++) {
    if (checksum[i] !== hash[i]) return false;
  }
  return true;
}

/* ------------------------------------------------------------------ */
/* Exact Decimal XMR / Piconero Helpers (NKIP-0002 R13)               */
/* ------------------------------------------------------------------ */

/** Parse a positive decimal XMR string to piconero (BigInt), or null if invalid. */
export function parseXmrToPiconero(raw: string | undefined): bigint | null {
  if (!raw || typeof raw !== "string") return null;
  const clean = raw.trim();
  if (!/^\d+(?:\.\d{1,12})?$/.test(clean)) return null;
  const [wholeStr, fracStr = ""] = clean.split(".");
  const whole = BigInt(wholeStr);
  const frac = BigInt(fracStr.padEnd(12, "0"));
  const total = whole * PICONERO_PER_XMR + frac;
  return total > 0n ? total : null;
}

/** Format piconero (BigInt) cleanly as decimal XMR. */
export function formatPiconero(pico: bigint, maxDecimals = 12): string {
  if (pico <= 0n) return "0";
  const whole = pico / PICONERO_PER_XMR;
  const frac = (pico % PICONERO_PER_XMR).toString().padStart(12, "0");
  const trimmed = frac.slice(0, maxDecimals).replace(/0+$/, "");
  return trimmed ? `${whole}.${trimmed}` : `${whole}`;
}

/** Compact UI formatting (up to 4 significant decimals for display tallies). */
export function formatXmrCompact(pico: bigint): string {
  if (pico <= 0n) return "0";
  const whole = pico / PICONERO_PER_XMR;
  const frac = (pico % PICONERO_PER_XMR).toString().padStart(12, "0");
  const places = whole >= 1n ? 3 : 4;
  const trimmed = frac.slice(0, places).replace(/0+$/, "");
  if (whole === 0n && !trimmed) {
    // Tiny tip < 0.0001 XMR: preserve first non-zero digit
    const firstNonZero = frac.search(/[1-9]/);
    return firstNonZero === -1 ? "0" : `0.${frac.slice(0, Math.min(12, firstNonZero + 2))}`;
  }
  return trimmed ? `${whole}.${trimmed}` : `${whole}`;
}

/**
 * NKIP-0002 R13: adds 1–999,999 random piconero to a chosen XMR amount so the
 * exact 12-decimal transfer amount is unique for wallet-match verification.
 * Truncates sub-micro-XMR digits (decimals 7..12) first so jitter never carries into digit 6.
 */
export function makeUniqueXmrAmount(baseXmr: number | string, randomPico?: number): string {
  const baseStr =
    typeof baseXmr === "number"
      ? Number.isFinite(baseXmr) && baseXmr > 0
        ? baseXmr.toFixed(12)
        : ""
      : String(baseXmr).trim();
  const parsedPico = parseXmrToPiconero(baseStr);
  if (!parsedPico) throw new Error("Invalid XMR amount");
  // Floor to 1e6 piconero (6 decimals) when >= 1e-6 XMR so adding 1..999,999 never carries into digit 6
  const basePico =
    parsedPico >= 1_000_000n ? (parsedPico / 1_000_000n) * 1_000_000n : parsedPico;

  let jitter: number;
  if (typeof randomPico === "number" && Number.isInteger(randomPico) && randomPico >= 1 && randomPico <= 999_999) {
    jitter = randomPico;
  } else {
    const buf = new Uint32Array(1);
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      crypto.getRandomValues(buf);
      jitter = (buf[0] % 999_999) + 1;
    } else {
      jitter = Math.floor(Math.random() * 999_999) + 1;
    }
  }
  const exact = basePico + BigInt(jitter);
  const whole = exact / PICONERO_PER_XMR;
  const frac = (exact % PICONERO_PER_XMR).toString().padStart(12, "0");
  return `${whole}.${frac}`;
}

export function buildMoneroUri(address: string, exactAmountXmr?: string, description?: string): string {
  const params = new URLSearchParams();
  if (exactAmountXmr) params.set("tx_amount", exactAmountXmr);
  if (description && description.trim()) params.set("tx_description", description.trim().slice(0, 120));
  const qs = params.toString().replace(/\+/g, "%20");
  return qs ? `monero:${address}?${qs}` : `monero:${address}`;
}

/* ------------------------------------------------------------------ */
/* Recipient Address Discovery (NIP-A3 kind:10133 + kind:0 fallback)  */
/* ------------------------------------------------------------------ */

export interface XapAddressResult {
  address: string;
  source: "nip-a3" | "kind-0";
}

/** Extract first valid mainnet Monero address from a NIP-A3 kind:10133 event. */
export function extractMoneroFromNipA3(ev: Event): string | null {
  if (ev.kind !== XAP_PAYTO_KIND) return null;
  for (const tag of ev.tags) {
    if (tag[0] !== "payto") continue;
    const scheme = (tag[1] || "").trim().toLowerCase();
    if (scheme !== "monero" && scheme !== "xmr") continue;
    const candidate = (tag[2] || "").trim();
    if (isValidMoneroMainnetAddress(candidate)) return candidate;
  }
  return null;
}

/** Extract valid mainnet Monero address from a kind:0 profile event content. */
export function extractMoneroFromKind0(ev: Event): string | null {
  if (ev.kind !== 0) return null;
  try {
    const meta = JSON.parse(ev.content) as Record<string, unknown>;
    for (const key of ["monero", "xmr", "monero_address"]) {
      const candidate = meta?.[key];
      if (isValidMoneroMainnetAddress(candidate)) return candidate.trim();
    }
  } catch {
    /* malformed kind:0 JSON */
  }
  return null;
}

const XAP_ADDRESS_TTL_MS = 15 * 60_000;
const XAP_ADDRESS_NEGATIVE_TTL_MS = 2 * 60_000;
const MAX_XAP_ADDRESS_CACHE = 512;
const xapAddressCache = new Map<string, { value: XapAddressResult | null; expiresAt: number }>();
const xapAddressInFlight = new Map<string, Promise<XapAddressResult | null>>();

function setCachedXapAddress(key: string, value: XapAddressResult | null): void {
  if (xapAddressCache.size >= MAX_XAP_ADDRESS_CACHE && !xapAddressCache.has(key)) {
    const oldest = xapAddressCache.keys().next().value;
    if (oldest !== undefined) xapAddressCache.delete(oldest);
  }
  xapAddressCache.set(key, {
    value,
    expiresAt: Date.now() + (value ? XAP_ADDRESS_TTL_MS : XAP_ADDRESS_NEGATIVE_TTL_MS),
  });
}

function xapQueryRelays(): string[] {
  const configured = loadRelays().filter((r) => /^wss?:\/\//i.test(r));
  if (!allowPublicSocialRelays(configured)) return configured;
  return Array.from(new Set([...configured, ...PUBLIC_PROFILE_RELAYS]));
}

export function fetchXapAddress(pubkey: string): Promise<XapAddressResult | null> {
  const key = pubkey.trim().toLowerCase();
  if (!HEX64.test(key)) return Promise.resolve(null);
  const hit = xapAddressCache.get(key);
  if (hit && hit.expiresAt > Date.now()) {
    return Promise.resolve(hit.value);
  }
  if (hit) xapAddressCache.delete(key);
  let pending = xapAddressInFlight.get(key);
  if (!pending) {
    pending = loadXapAddress(key).finally(() => xapAddressInFlight.delete(key));
    xapAddressInFlight.set(key, pending);
  }
  return pending;
}

async function connectXapPool(relays: string[], timeoutMs = 4000): Promise<RelayPool | null> {
  if (relays.length === 0) return null;
  const pool = new RelayPool(relays, { timeoutMs });
  try {
    await pool.connect();
  } catch {
    /* partial relay connectivity is normal */
  }
  if (pool.connectedRelays.length === 0) {
    pool.close();
    return null;
  }
  return pool;
}

async function loadXapAddress(pubkey: string): Promise<XapAddressResult | null> {
  const relays = xapQueryRelays();
  const pool = await connectXapPool(relays, 4000);
  if (!pool) return null;
  try {
    const [a3Events, k0Events] = await Promise.all([
      pool.query({ kinds: [XAP_PAYTO_KIND], authors: [pubkey], limit: 4 }),
      pool.query({ kinds: [0], authors: [pubkey], limit: 4 }),
    ]);
    let bestA3: Event | null = null;
    let bestK0: Event | null = null;
    for (const raw of [...a3Events, ...k0Events]) {
      const ev = raw as unknown as Event;
      if (ev.pubkey.toLowerCase() !== pubkey || !verifyEvent(ev)) continue;
      if (ev.kind === XAP_PAYTO_KIND && (!bestA3 || ev.created_at > bestA3.created_at)) {
        bestA3 = ev;
      } else if (ev.kind === 0 && (!bestK0 || ev.created_at > bestK0.created_at)) {
        bestK0 = ev;
      }
    }
    if (bestA3) {
      const addr = extractMoneroFromNipA3(bestA3);
      if (addr) {
        const res: XapAddressResult = { address: addr, source: "nip-a3" };
        setCachedXapAddress(pubkey, res);
        return res;
      }
    }
    if (bestK0) {
      const addr = extractMoneroFromKind0(bestK0);
      if (addr) {
        const res: XapAddressResult = { address: addr, source: "kind-0" };
        setCachedXapAddress(pubkey, res);
        return res;
      }
    }
    setCachedXapAddress(pubkey, null);
    return null;
  } catch {
    return null;
  } finally {
    pool.close();
  }
}

/* ------------------------------------------------------------------ */
/* NKIP-0002 Receipt Builder & Counting / Verification Engine         */
/* ------------------------------------------------------------------ */

export function buildXapReceiptTemplate(opts: {
  recipientPubkey: string;
  noteId?: string;
  exactAmountXmr: string;
  address: string;
}): EventTemplate {
  if (!HEX64.test(opts.recipientPubkey.toLowerCase())) {
    throw new Error("Invalid recipient pubkey");
  }
  if (!isValidMoneroMainnetAddress(opts.address)) {
    throw new Error("Invalid Monero mainnet address");
  }
  if (!parseXmrToPiconero(opts.exactAmountXmr)) {
    throw new Error("Invalid XMR amount");
  }
  const tags: string[][] = [];
  if (opts.noteId && HEX64.test(opts.noteId.toLowerCase())) {
    tags.push(["e", opts.noteId.toLowerCase()]);
  }
  tags.push(
    ["p", opts.recipientPubkey.toLowerCase()],
    ["amount", opts.exactAmountXmr.trim()],
    ["unit", "xmr"],
    ["address", opts.address.trim()],
    ["client", "nostrface"],
    ["v", XAP_VERSION],
  );
  return {
    kind: XAP_RECEIPT_KIND,
    created_at: Math.floor(Date.now() / 1000),
    tags,
    content: "",
  };
}

/** Sign & publish a kind:9042 Xap receipt after explicit user send confirmation (R8). */
export async function publishXapReceipt(opts: {
  recipientPubkey: string;
  noteId?: string;
  exactAmountXmr: string;
  address: string;
}): Promise<{ event: Event; publishedTo: number }> {
  const template = buildXapReceiptTemplate(opts);
  let signed: Event;
  if (isNip07Available()) {
    signed = (await signWithNip07(template)) as unknown as Event;
  } else {
    const { secretKey } = loadOrCreateLocalKey();
    signed = finalizeEvent(template, secretKey);
  }
  const configured = loadRelays().filter((r) => /^wss?:\/\//i.test(r));
  const isOnion =
    typeof window !== "undefined" && window.location.hostname.toLowerCase().endsWith(".onion");
  const relays = isOnion
    ? configured
    : Array.from(new Set([...configured, "wss://relay.damus.io", "wss://relay.primal.net"]));
  const pool = await connectXapPool(relays, 4500);
  if (!pool) throw new Error("No Nostr relays reachable to publish kind:9042 receipt");
  try {
    const res = await pool.publish(signed as never);
    return { event: signed, publishedTo: res.acceptedBy.length };
  } finally {
    pool.close();
  }
}

export interface XapTally {
  verifiedPico: bigint;
  verifiedCount: number;
  claimedPico: bigint;
  claimedCount: number;
}

const FORBIDDEN_SECRET_TAGS = new Set(["txid", "tx_key", "txkey", "proof", "tx_proof"]);

function allTagValues(ev: Event, name: string): string[] {
  return ev.tags.filter((t) => t[0] === name && typeof t[1] === "string").map((t) => t[1]);
}

function firstTag(ev: Event, name: string): string | undefined {
  return ev.tags.find((t) => t[0] === name)?.[1];
}

/**
 * NKIP-0002 Counting & Verification (R1, R4, R5, R6, R7, R10, R12):
 * - Separates `verified` (recipient-signed `kind:9044`, deduped by `(signer, t)`
 *   keeping lowest receipt id) from `claimed` (unconfirmed, matching current
 *   address, capped at 1 smallest receipt per tipper).
 */
export function tallyXapReceipts(opts: {
  receipts: readonly Event[];
  confirmations: readonly Event[];
  deletions?: readonly Event[];
  recipientPubkey: string;
  /** When set, counts note tips for this exact note id; when omitted, counts profile tips (no `e` tag). */
  noteId?: string;
  currentAddress?: string | null;
}): XapTally {
  const recipient = opts.recipientPubkey.toLowerCase();
  const targetNote = opts.noteId?.toLowerCase();
  const currentAddr = opts.currentAddress?.trim() || null;

  // 1. Collect NIP-09 deleted confirmation ids signed by the recipient
  const deletedIds = new Set<string>();
  for (const del of opts.deletions ?? []) {
    if (del.kind !== 5) continue;
    if (del.pubkey.toLowerCase() !== recipient) continue;
    if (!verifyEvent(del)) continue;
    for (const eid of allTagValues(del, "e")) {
      deletedIds.add(eid.toLowerCase());
    }
  }

  // 2. Validate & dedupe receipts (kind:9042)
  interface ValidReceipt {
    id: string;
    tipper: string;
    amountPico: bigint;
    address: string;
    legacy: boolean;
  }
  const validReceipts = new Map<string, ValidReceipt>();

  for (const r of opts.receipts) {
    if (r.kind !== XAP_RECEIPT_KIND) continue;
    const rid = r.id.toLowerCase();
    if (validReceipts.has(rid)) continue;
    // R1: reject receipts leaking txid / tx_key / proof tags
    if (r.tags.some((t) => FORBIDDEN_SECRET_TAGS.has((t[0] || "").toLowerCase()))) continue;
    const pTags = allTagValues(r, "p");
    const eTags = allTagValues(r, "e");
    if (pTags.length !== 1 || eTags.length > 1) continue;
    const p = pTags[0].toLowerCase();
    if (p !== recipient) continue;
    // Drop self-tips
    if (r.pubkey.toLowerCase() === recipient) continue;
    if (targetNote) {
      if (eTags.length !== 1 || eTags[0].toLowerCase() !== targetNote) continue;
    } else {
      if (eTags.length !== 0) continue;
    }
    const unit = (firstTag(r, "unit") || "").toLowerCase();
    if (unit !== "xmr") continue;
    const amountPico = parseXmrToPiconero(firstTag(r, "amount"));
    if (!amountPico) continue;
    const address = (firstTag(r, "address") || "").trim();
    if (!isValidMoneroMainnetAddress(address)) continue;
    if (!verifyEvent(r)) continue;

    validReceipts.set(rid, {
      id: rid,
      tipper: r.pubkey.toLowerCase(),
      amountPico,
      address,
      legacy: !firstTag(r, "v"),
    });
  }

  // 3. Validate confirmations (kind:9044) & dedupe by (signer, transfer tag) -> lowest receipt id (R6)
  interface ValidConfirm {
    receiptId: string;
    confirmedPico: bigint;
    transferTag: string;
  }
  const bestByTransferTag = new Map<string, ValidConfirm>();

  for (const c of opts.confirmations) {
    if (c.kind !== XAP_CONFIRM_KIND) continue;
    if (deletedIds.has(c.id.toLowerCase())) continue;
    if (c.pubkey.toLowerCase() !== recipient) continue; // R4 / R12
    if (c.tags.some((t) => FORBIDDEN_SECRET_TAGS.has((t[0] || "").toLowerCase()))) continue;
    const receiptId = firstTag(c, "e")?.toLowerCase();
    if (!receiptId || !validReceipts.has(receiptId)) continue;
    const rec = validReceipts.get(receiptId)!;
    const method = (firstTag(c, "method") || "").toLowerCase();
    if (method !== "tx-proof" && method !== "wallet-match") continue;
    // R13: legacy receipts (no v tag) can NEVER be confirmed by wallet-match
    if (rec.legacy && method === "wallet-match") continue;
    const confirmedPico = parseXmrToPiconero(firstTag(c, "amount"));
    if (!confirmedPico) continue;
    const transferTag = (firstTag(c, "t") || "").toLowerCase();
    if (!HEX64.test(transferTag)) continue;
    if (!verifyEvent(c)) continue;

    const existing = bestByTransferTag.get(transferTag);
    if (!existing || receiptId < existing.receiptId) {
      bestByTransferTag.set(transferTag, { receiptId, confirmedPico, transferTag });
    }
  }

  const confirmedByReceipt = new Map<string, bigint>();
  for (const conf of bestByTransferTag.values()) {
    const prev = confirmedByReceipt.get(conf.receiptId);
    if (prev === undefined || conf.confirmedPico < prev) {
      confirmedByReceipt.set(conf.receiptId, conf.confirmedPico);
    }
  }

  // 4. Tally verified (uncapped distinct transfers) vs claimed (R10 address match + 1 smallest per tipper)
  let verifiedPico = 0n;
  let verifiedCount = 0;
  const claimedSmallestByTipper = new Map<string, bigint>();

  for (const rec of validReceipts.values()) {
    const confirmed = confirmedByReceipt.get(rec.id);
    if (confirmed !== undefined) {
      verifiedPico += rec.amountPico < confirmed ? rec.amountPico : confirmed;
      verifiedCount += 1;
    } else {
      // R10: claimed receipts only count if address matches recipient's current published address
      if (currentAddr && rec.address !== currentAddr) continue;
      const prev = claimedSmallestByTipper.get(rec.tipper);
      if (prev === undefined || rec.amountPico < prev) {
        claimedSmallestByTipper.set(rec.tipper, rec.amountPico);
      }
    }
  }

  let claimedPico = 0n;
  for (const amt of claimedSmallestByTipper.values()) claimedPico += amt;

  return {
    verifiedPico,
    verifiedCount,
    claimedPico,
    claimedCount: claimedSmallestByTipper.size,
  };
}

/** Query relays for kind:9042 receipts + kind:9044 confirmations + kind:5 deletions. */
export async function fetchXapTally(opts: {
  recipientPubkey: string;
  noteId?: string;
  currentAddress?: string | null;
}): Promise<XapTally> {
  const relays = xapQueryRelays().filter((r) => r !== "wss://purplepag.es");
  const pool = await connectXapPool(relays, 4000);
  if (!pool) {
    return { verifiedPico: 0n, verifiedCount: 0, claimedPico: 0n, claimedCount: 0 };
  }
  const recipient = opts.recipientPubkey.toLowerCase();
  try {
    const receiptFilter: Record<string, unknown> = opts.noteId
      ? { kinds: [XAP_RECEIPT_KIND], "#e": [opts.noteId.toLowerCase()], "#p": [recipient], limit: 200 }
      : { kinds: [XAP_RECEIPT_KIND], "#p": [recipient], limit: 200 };
    const confirmFilter: Record<string, unknown> = {
      kinds: [XAP_CONFIRM_KIND],
      authors: [recipient],
      limit: 200,
    };
    const deleteFilter: Record<string, unknown> = {
      kinds: [5],
      authors: [recipient],
      "#k": [String(XAP_CONFIRM_KIND)],
      limit: 200,
    };
    const [receiptsRaw, confirmsRaw, deletesRaw] = await Promise.all([
      pool.query(receiptFilter),
      pool.query(confirmFilter),
      pool.query(deleteFilter),
    ]);
    const receipts = receiptsRaw as unknown as Event[];
    const confirmations = (confirmsRaw as unknown as Event[]).filter((e) => e.kind === XAP_CONFIRM_KIND);
    const deletions = (deletesRaw as unknown as Event[]).filter((e) => e.kind === 5);

    return tallyXapReceipts({
      receipts,
      confirmations,
      deletions,
      recipientPubkey: recipient,
      noteId: opts.noteId,
      currentAddress: opts.currentAddress,
    });
  } catch {
    return { verifiedPico: 0n, verifiedCount: 0, claimedPico: 0n, claimedCount: 0 };
  } finally {
    pool.close();
  }
}
