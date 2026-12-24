/**
 * `nf profile` — Configure Nostr seeder/lab identity (`kind:0`), Lightning Zaps
 * (`lud16`), and NKIP-0002 Monero Xaps (`kind:10133` NIP-A3 + `kind:0` `monero`).
 */
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, type Event } from "nostr-tools";
import { RelayPool } from "@nostrface/core/node";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { decodeSecretKey } from "./nsec.js";

export const NIP_A3_KIND = 10133;

const LUD16_RE = /^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const BASE58_RE = /^[123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz]+$/;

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

export function resolvePublisherKeyPath(explicit?: string): string {
  if (explicit && explicit.trim()) return explicit.trim();
  const cfg = process.env.NF_CONFIG_DIR?.trim();
  if (cfg) return path.join(cfg, "publisher.key");
  return path.join(os.homedir(), ".config", "nostrface", "publisher.key");
}

export function loadOrCreateProfileSecretKey(opts: {
  nsec?: string;
  keyFile?: string;
}): { sk: Uint8Array; created: boolean; keyPath: string | null } {
  const envOrFlag = opts.nsec?.trim() || process.env.NF_NSEC?.trim() || process.env.OW_NSEC?.trim();
  if (envOrFlag) {
    return { sk: decodeSecretKey(envOrFlag), created: false, keyPath: null };
  }
  const keyPath = resolvePublisherKeyPath(opts.keyFile);
  if (existsSync(keyPath)) {
    const raw = readFileSync(keyPath, "utf8").trim();
    if (!raw) throw new Error(`profile: key file ${keyPath} is empty`);
    return { sk: decodeSecretKey(raw), created: false, keyPath };
  }
  const sk = generateSecretKey();
  const dir = path.dirname(keyPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(keyPath, `${nip19.nsecEncode(sk)}\n`, { mode: 0o600 });
  try {
    chmodSync(keyPath, 0o600);
  } catch {
    /* non-posix */
  }
  return { sk, created: true, keyPath };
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
  if (opts.xmr !== undefined && !isValidMoneroAddressShape(opts.xmr)) {
    throw new Error(
      "profile: invalid Monero mainnet address --xmr (expected 95-char 4.../8... or 106-char 4... base58)",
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
    const events = (await pool
      .query({ kinds: [0, NIP_A3_KIND], authors: [pubkey], limit: 8 })
      .catch(() => [])) as unknown as Event[];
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
