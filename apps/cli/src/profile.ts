/**
 * `nf profile` — Configure Nostr seeder/lab identity (`kind:0`), Lightning Zaps
 * (`lud16`), and NKIP-0002 Monero Xaps (`kind:10133` NIP-A3 + `kind:0` `monero`).
 */
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, type Event } from "nostr-tools";
import { RelayPool } from "@nostrface/core/node";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { decodeSecretKey } from "./nsec.js";
import {
  defaultLegacyPublisherKeyPath,
  defaultNkeyPath,
  resolveNsec,
  writeSecretKeyFile,
} from "./key.js";

export const NIP_A3_KIND = 10133;

const LUD16_RE = /^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_RE = /^[123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz]+$/;
const BASE58_MAP = new Map<string, bigint>(
  Array.from(BASE58_ALPHABET).map((ch, idx) => [ch, BigInt(idx)]),
);
const ENCODED_BLOCK_SIZES = [0, 2, 3, 5, 6, 7, 9, 10, 11];

const KECCAK_RC: readonly bigint[] = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const KECCAK_ROTC = [1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14, 27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44];
const KECCAK_PILN = [10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4, 15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1];
const MASK64 = 0xffffffffffffffffn;

function rotl64(x: bigint, s: number): bigint {
  const b = BigInt(s);
  return ((x << b) | (x >> (64n - b))) & MASK64;
}

function keccak256(input: Uint8Array): Uint8Array {
  const rate = 136;
  const state = new Array<bigint>(25).fill(0n);
  const padLen = rate - (input.length % rate);
  const padded = new Uint8Array(input.length + padLen);
  padded.set(input);
  padded[input.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  const bc = new Array<bigint>(5);
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < 17; i++) {
      let lane = 0n;
      for (let b = 0; b < 8; b++) lane |= BigInt(padded[off + i * 8 + b]) << BigInt(8 * b);
      state[i] ^= lane;
    }
    for (let round = 0; round < 24; round++) {
      for (let x = 0; x < 5; x++) bc[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
      for (let x = 0; x < 5; x++) {
        const t = bc[(x + 4) % 5] ^ rotl64(bc[(x + 1) % 5], 1);
        for (let y = 0; y < 25; y += 5) state[y + x] ^= t;
      }
      let t = state[1];
      for (let i = 0; i < 24; i++) {
        const j = KECCAK_PILN[i];
        bc[0] = state[j];
        state[j] = rotl64(t, KECCAK_ROTC[i]);
        t = bc[0];
      }
      for (let y = 0; y < 25; y += 5) {
        for (let x = 0; x < 5; x++) bc[x] = state[y + x];
        for (let x = 0; x < 5; x++) state[y + x] ^= ~bc[(x + 1) % 5] & bc[(x + 2) % 5] & MASK64;
      }
      state[0] ^= KECCAK_RC[round];
    }
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 4; i++) {
    for (let b = 0; b < 8; b++) out[i * 8 + b] = Number((state[i] >> BigInt(8 * b)) & 0xffn);
  }
  return out;
}

function decodeMoneroBase58(addr: string): Uint8Array | null {
  const fullBlocks = Math.floor(addr.length / 11);
  const remChars = addr.length % 11;
  const remBytes = ENCODED_BLOCK_SIZES.indexOf(remChars);
  if (remBytes === -1) return null;
  const out = new Uint8Array(fullBlocks * 8 + remBytes);
  let outPos = 0;
  const decodeBlock = (chunk: string, byteLen: number): boolean => {
    let num = 0n;
    for (let i = 0; i < chunk.length; i++) {
      const d = BASE58_MAP.get(chunk[i]);
      if (d === undefined) return false;
      num = num * 58n + d;
    }
    if (num >= 1n << BigInt(byteLen * 8)) return false;
    for (let i = byteLen - 1; i >= 0; i--) {
      out[outPos + i] = Number(num & 0xffn);
      num >>= 8n;
    }
    outPos += byteLen;
    return true;
  };
  for (let b = 0; b < fullBlocks; b++) {
    if (!decodeBlock(addr.slice(b * 11, b * 11 + 11), 8)) return null;
  }
  if (remChars > 0 && !decodeBlock(addr.slice(fullBlocks * 11), remBytes)) return null;
  return out;
}

export function isValidLud16(addr: string): boolean {
  return LUD16_RE.test(addr.trim());
}

export function isValidMoneroAddressShape(addr: string): boolean {
  const s = addr.trim();
  if (!BASE58_RE.test(s)) return false;
  if (s.length === 95 && (s.startsWith("4") || s.startsWith("8"))) return true;
  if (s.length === 106 && s.startsWith("4")) return true;
  return false;
}

/** Full Monero mainnet Base58 + network-byte (18/42/19) + 4-byte Keccak-256 checksum validation. */
export function isValidMoneroAddress(addr: string): boolean {
  const s = addr.trim();
  if (!isValidMoneroAddressShape(s)) return false;
  const decoded = decodeMoneroBase58(s);
  if (!decoded) return false;
  const netByte = decoded[0];
  const validNet =
    (decoded.length === 69 && (netByte === 18 || netByte === 42)) ||
    (decoded.length === 77 && netByte === 19);
  if (!validNet) return false;
  const hash = keccak256(decoded.subarray(0, decoded.length - 4));
  const csum = decoded.subarray(decoded.length - 4);
  return csum[0] === hash[0] && csum[1] === hash[1] && csum[2] === hash[2] && csum[3] === hash[3];
}

export function resolvePublisherKeyPath(explicit?: string): string {
  if (explicit && explicit.trim()) return explicit.trim();
  const cfg = process.env.NF_CONFIG_DIR?.trim();
  if (cfg) return path.join(cfg, "publisher.key");
  return path.join(os.homedir(), ".config", "nostrface", "publisher.key");
}

export function loadOrCreateProfileSecretKey(opts: {
  nsec?: string;
  nsecFile?: string;
  keyFile?: string;
}): { sk: Uint8Array; created: boolean; keyPath: string | null } {
  const explicitKeyFile = opts.keyFile?.trim();
  if (explicitKeyFile) {
    const resolved = resolveNsec({ nsec: opts.nsec, nsecFile: opts.nsecFile });
    if (resolved && (resolved.source === "flag" || resolved.source === "nsec-file" || resolved.source === "env")) {
      return { sk: resolved.secret, created: false, keyPath: resolved.path };
    }
    if (existsSync(explicitKeyFile)) {
      const raw = readFileSync(explicitKeyFile, "utf8").trim();
      if (!raw) throw new Error(`profile: key file ${explicitKeyFile} is empty`);
      return { sk: decodeSecretKey(raw), created: false, keyPath: explicitKeyFile };
    }
    const sk = generateSecretKey();
    writeSecretKeyFile(explicitKeyFile, sk);
    return { sk, created: true, keyPath: explicitKeyFile };
  }

  const resolved = resolveNsec({ nsec: opts.nsec, nsecFile: opts.nsecFile });
  if (resolved) {
    return { sk: resolved.secret, created: false, keyPath: resolved.path };
  }
  const legacy = defaultLegacyPublisherKeyPath();
  if (existsSync(legacy)) {
    const raw = readFileSync(legacy, "utf8").trim();
    if (!raw) throw new Error(`profile: key file ${legacy} is empty`);
    return { sk: decodeSecretKey(raw), created: false, keyPath: legacy };
  }
  const nkeyPath = defaultNkeyPath();
  const sk = generateSecretKey();
  writeSecretKeyFile(nkeyPath, sk);
  return { sk, created: true, keyPath: nkeyPath };
}

export function mergeKind0Metadata(
  existingRaw: string | null,
  patch: {
    name?: string;
    about?: string;
    lud16?: string;
    xmr?: string;
    website?: string;
    picture?: string;
  },
): Record<string, unknown> {
  let base: Record<string, unknown> = {};
  if (existingRaw) {
    try {
      const parsed = JSON.parse(existingRaw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        base = { ...(parsed as Record<string, unknown>) };
      }
    } catch {
      /* ignore corrupt existing content */
    }
  }
  if (patch.name !== undefined) {
    base.name = patch.name.trim();
    base.display_name = patch.name.trim();
  }
  if (patch.about !== undefined) base.about = patch.about.trim();
  if (patch.lud16 !== undefined) base.lud16 = patch.lud16.trim();
  if (patch.xmr !== undefined) base.monero = patch.xmr.trim();
  if (patch.website !== undefined) base.website = patch.website.trim();
  if (patch.picture !== undefined) base.picture = patch.picture.trim();
  return base;
}

export function buildNipA3Tags(existingTags: readonly string[][] | null, xmrAddress: string): string[][] {
  const preserved = (existingTags ?? []).filter(
    (t) => !(t[0] === "payto" && ((t[1] || "").toLowerCase() === "monero" || (t[1] || "").toLowerCase() === "xmr")),
  );
  return [["payto", "monero", xmrAddress.trim()], ...preserved];
}

export interface ProfileRunOptions {
  nsec?: string;
  nsecFile?: string;
  keyFile?: string;
  relays: string[];
  show?: boolean;
  name?: string;
  about?: string;
  lud16?: string;
  xmr?: string;
  website?: string;
  picture?: string;
}

export interface ProfileRunResult {
  ok: true;
  pubkey: string;
  npub: string;
  profileUrl: string;
  keyPath: string | null;
  keyCreated: boolean;
  updated: boolean;
  metadata: Record<string, unknown>;
  xmrNipA3: string | null;
  published: {
    kind0?: { eventId: string; acceptedBy: string[]; rejectedBy: string[] };
    kind10133?: { eventId: string; acceptedBy: string[]; rejectedBy: string[] };
  };
}

export async function runProfile(opts: ProfileRunOptions): Promise<ProfileRunResult> {
  if (opts.lud16 !== undefined && !isValidLud16(opts.lud16)) {
    throw new Error(`profile: invalid Lightning address --lud16 "${opts.lud16}" (expected user@domain)`);
  }
  if (opts.xmr !== undefined && !isValidMoneroAddress(opts.xmr)) {
    throw new Error(
      "profile: invalid Monero mainnet address --xmr (expected checksum-valid 95-char 4.../8... or 106-char 4... base58)",
    );
  }
  if (opts.website !== undefined && !opts.website.trim().startsWith("https://")) {
    throw new Error("profile: --website must start with https://");
  }
  if (opts.picture !== undefined && !opts.picture.trim().startsWith("https://")) {
    throw new Error("profile: --picture must start with https://");
  }

  const { sk, created, keyPath } = loadOrCreateProfileSecretKey({
    nsec: opts.nsec,
    nsecFile: opts.nsecFile,
    keyFile: opts.keyFile,
  });
  const pubkey = getPublicKey(sk);
  const npub = nip19.npubEncode(pubkey);
  const relays = Array.from(new Set([...opts.relays, "wss://purplepag.es"]));

  let latestK0: Event | null = null;
  let latestA3: Event | null = null;

  const pool = new RelayPool(relays, { timeoutMs: 6000 });
  try {
    await pool.connect().catch(() => {});
    const [k0Raw, a3Raw] = await Promise.all([
      pool.query({ kinds: [0], authors: [pubkey], limit: 4 }).catch(() => []),
      pool.query({ kinds: [NIP_A3_KIND], authors: [pubkey], limit: 4 }).catch(() => []),
    ]);
    const events = [...k0Raw, ...a3Raw] as unknown as Event[];
    for (const ev of events) {
      if (ev.pubkey.toLowerCase() !== pubkey.toLowerCase()) continue;
      if (ev.kind === 0 && (!latestK0 || ev.created_at > latestK0.created_at)) latestK0 = ev;
      if (ev.kind === NIP_A3_KIND && (!latestA3 || ev.created_at > latestA3.created_at)) latestA3 = ev;
    }

    const hasMutations =
      !opts.show &&
      (opts.name !== undefined ||
        opts.about !== undefined ||
        opts.lud16 !== undefined ||
        opts.xmr !== undefined ||
        opts.website !== undefined ||
        opts.picture !== undefined);

    const published: ProfileRunResult["published"] = {};
    let metadata = mergeKind0Metadata(latestK0?.content ?? null, {});
    let xmrNipA3: string | null =
      latestA3?.tags.find(
        (t) => t[0] === "payto" && ((t[1] || "").toLowerCase() === "monero" || (t[1] || "").toLowerCase() === "xmr"),
      )?.[2] ?? null;

    if (hasMutations) {
      metadata = mergeKind0Metadata(latestK0?.content ?? null, {
        name: opts.name,
        about: opts.about,
        lud16: opts.lud16,
        xmr: opts.xmr,
        website: opts.website,
        picture: opts.picture,
      });
      const k0Event = finalizeEvent(
        {
          kind: 0,
          created_at: Math.floor(Date.now() / 1000),
          tags: [],
          content: JSON.stringify(metadata),
        },
        sk,
      );
      const k0Pub = await pool.publish(k0Event);
      published.kind0 = {
        eventId: k0Event.id,
        acceptedBy: k0Pub.acceptedBy,
        rejectedBy: k0Pub.rejectedBy,
      };

      if (opts.xmr !== undefined) {
        xmrNipA3 = opts.xmr.trim();
        const a3Event = finalizeEvent(
          {
            kind: NIP_A3_KIND,
            created_at: Math.floor(Date.now() / 1000),
            tags: buildNipA3Tags(latestA3?.tags ?? null, xmrNipA3),
            content: "",
          },
          sk,
        );
        const a3Pub = await pool.publish(a3Event);
        published.kind10133 = {
          eventId: a3Event.id,
          acceptedBy: a3Pub.acceptedBy,
          rejectedBy: a3Pub.rejectedBy,
        };
      }
    }

    return {
      ok: true,
      pubkey,
      npub,
      profileUrl: `https://nostrface.co/p/${npub}`,
      keyPath,
      keyCreated: created,
      updated: hasMutations,
      metadata,
      xmrNipA3,
      published,
    };
  } finally {
    pool.close();
  }
}
