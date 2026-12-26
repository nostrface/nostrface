/**
 * CLI Nostr Social Graph (WoT) manager powered by `nostr-social-graph` v4.4.2.
 *
 * Provides fast, offline-first multi-hop Web-of-Trust filtering & ranking for `nf`:
 *  - Bootstraps from `~/.config/nostrface/social-graph.bin` when cached, or loads
 *    and cryptographically verifies the bundled snapshot (`verifyMobileGraphSnapshot`).
 *  - Automatically roots at `--root` / `NF_SOCIAL_GRAPH_ROOT` / `NF_NSEC` pubkey
 *    (falling back to saved root or the bundled discovery root).
 *  - Fetches the user's own `kind:3` follow list, `kind:10000` mute list, `kind:1984`
 *    reports, and `kind:5` deletions on start (with 2nd-hop backfill) and persists
 *    the binary snapshot atomically on disk.
 *  - Supports live NIP-01 root subscriptions (`startLiveRootSubscription`) for
 *    long-running daemons (`nf torznab`, `nf cross-seed --daemon`, `nf pledge`).
 *  - Respects `.onion` and localhost-only test relay isolation (never leaks queries
 *    to public clearnet relays when using `.onion` or loopback-only relays).
 */

import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import {
  finalizeEvent,
  getPublicKey,
  nip19,
  verifyEvent,
  type Event,
  type EventTemplate,
} from "nostr-tools";
import {
  SocialGraph,
  type NostrEvent as SocialGraphEvent,
} from "nostr-social-graph";
import {
  verifyMobileGraphSnapshot,
  type MobileGraphReceipt,
} from "nostr-social-graph/mobileGraphSnapshot";
import {
  RelayPool,
  type ParsedModelEvent,
  type RelaySubscription,
} from "@nostrface/core/node";

import { decodeSecretKey } from "./nsec.js";

const require = createRequire(import.meta.url);

export const UNKNOWN_FOLLOW_DISTANCE = 1000;
export const DEFAULT_OVERMUTE_THRESHOLD = 1;
const SOCIAL_GRAPH_KINDS = new Set([3, 10000, 1984, 5]);
const AUTO_SYNC_TTL_MS = 10 * 60 * 1000;
const PROFILE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_STORED_PROFILES = 512;
const MAX_SECOND_HOP_BACKFILL = 64;
const SAVE_DEBOUNCE_MS = 8_000;

export const PUBLIC_SOCIAL_RELAYS = [
  "wss://graph-relay.iris.to",
  "wss://relay.ditto.pub",
  "wss://relay.damus.io",
  "wss://relay.primal.net",
] as const;

export const PUBLIC_PROFILE_RELAYS = [
  "wss://relay.damus.io",
  "wss://relay.primal.net",
] as const;

interface BundledSnapshotCache {
  bytes: Uint8Array;
  receipt: MobileGraphReceipt;
}

let bundledSnapshotPromise: Promise<BundledSnapshotCache> | null = null;

function loadBundledReceiptSync(): MobileGraphReceipt {
  const receiptPath = require.resolve("nostr-social-graph/data/socialGraph.json");
  return require(receiptPath) as MobileGraphReceipt;
}

export const DEFAULT_SOCIAL_GRAPH_ROOT = loadBundledReceiptSync().root.toLowerCase();

async function loadVerifiedBundledSnapshot(): Promise<BundledSnapshotCache> {
  if (!bundledSnapshotPromise) {
    bundledSnapshotPromise = (async () => {
      const receipt = loadBundledReceiptSync();
      const binPath = require.resolve("nostr-social-graph/data/socialGraph.bin");
      const buf = await readFile(binPath);
      const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      await verifyMobileGraphSnapshot(bytes, receipt);
      return { bytes, receipt };
    })();
  }
  return bundledSnapshotPromise;
}

export interface CliSocialGraphConfig {
  root?: string | null;
  pinnedFollows: string[];
  localMutes: string[];
  maxDistance?: number | null;
  hideOvermuted: boolean;
  overmuteThreshold: number;
  lastSyncedAt: number | null;
  syncedRoot: string | null;
}

const DEFAULT_CONFIG: CliSocialGraphConfig = {
  root: null,
  pinnedFollows: [],
  localMutes: [],
  maxDistance: null,
  hideOvermuted: true,
  overmuteThreshold: DEFAULT_OVERMUTE_THRESHOLD,
  lastSyncedAt: null,
  syncedRoot: null,
};

export interface CliSocialRelation {
  pubkey: string;
  npub: string;
  /** Effective follow distance: 0 = self/root, 1 = following, 2..N = hops, null = unconnected */
  distance: number | null;
  /** Raw distance from SocialGraph (null when >= 1000) */
  graphDistance: number | null;
  followedByFriends: number;
  isLocalFollow: boolean;
  isGraphFollow: boolean;
  isFollowed: boolean;
  isMuted: boolean;
  isOvermuted: boolean;
  description: string;
}

export interface CliSocialGraphOptions {
  relays?: string[];
  root?: string;
  nsec?: string;
  maxDistance?: number;
  includeOvermuted?: boolean;
  disabled?: boolean;
  sync?: boolean;
  /** Default true: sync user's own root kind:3/10000 when cache is stale. */
  autoSync?: boolean;
  noPublicRelays?: boolean;
  cacheDir?: string;
  /** Test injection: use a pre-populated SocialGraph instance instead of loading disk/bundled. */
  graph?: SocialGraph;
  log?: (s: string) => void;
}

export interface SyncRootResult {
  synced: boolean;
  root: string;
  relaysConnected: number;
  rootEvents: number;
  secondHopEvents: number;
  users: number;
  follows: number;
  mutes: number;
}

export interface LiveRootSubscriptionHandle {
  readonly root: string;
  waitForEose: (timeoutMs?: number) => Promise<boolean>;
  stop: () => void;
}

export function normalizeHexPubkey(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (/^[0-9a-f]{64}$/i.test(trimmed)) return trimmed.toLowerCase();
  if (/^npub1[0-9a-z]+$/i.test(trimmed)) {
    try {
      const dec = nip19.decode(trimmed);
      if (dec.type === "npub" && typeof dec.data === "string") {
        return dec.data.toLowerCase();
      }
    } catch {
      return null;
    }
  }
  return null;
}

export function pubkeyToNpub(hex: string): string {
  try {
    return nip19.npubEncode(hex.toLowerCase());
  } catch {
    return hex;
  }
}

export function defaultSocialGraphDir(): string {
  if (process.env.NF_SOCIAL_GRAPH_DIR) return path.resolve(process.env.NF_SOCIAL_GRAPH_DIR);
  return path.join(os.homedir(), ".config", "nostrface");
}

function isLoopbackRelay(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

function isOnionRelay(url: string): boolean {
  try {
    return new URL(url).hostname.toLowerCase().endsWith(".onion");
  } catch {
    return url.toLowerCase().includes(".onion");
  }
}

/**
 * Determine relays to use for social/profile lookups while preserving Tor `.onion`
 * isolation and offline determinism when running against local/test relays.
 */
export function socialRelaysFor(
  configuredRelays: string[] = [],
  noPublicRelays = false,
  publicPool: readonly string[] = PUBLIC_SOCIAL_RELAYS,
): string[] {
  const clean = configuredRelays.map((r) => r.trim()).filter(Boolean);
  const hasOnion = clean.some(isOnionRelay);
  const allLoopback = clean.length > 0 && clean.every(isLoopbackRelay);
  if (noPublicRelays || hasOnion || allLoopback) {
    return [...new Set(clean)];
  }
  return [...new Set([...clean, ...publicPool])];
}

const WIN32_RENAME_RETRY_DELAYS_MS = [25, 75, 150];

export async function renameWithWin32Retry(
  src: string,
  dest: string,
  platform: NodeJS.Platform = process.platform,
  renameFn: (oldPath: string, newPath: string) => Promise<void> = rename,
): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      await renameFn(src, dest);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const retryable = code === "EPERM" || code === "EACCES" || code === "EBUSY";
      if (platform !== "win32" || !retryable || attempt === 3) {
        throw err;
      }
      await new Promise<void>((r) => setTimeout(r, WIN32_RENAME_RETRY_DELAYS_MS[attempt]));
    }
  }
}

async function writeFileAtomic(filePath: string, data: Uint8Array | string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.tmp`;
  await writeFile(tmp, data);
  await renameWithWin32Retry(tmp, filePath);
}

async function loadConfig(configPath: string): Promise<CliSocialGraphConfig> {
  if (!existsSync(configPath)) return { ...DEFAULT_CONFIG };
  try {
    const raw = JSON.parse(await readFile(configPath, "utf8")) as Partial<CliSocialGraphConfig>;
    const pinnedFollows = Array.isArray(raw.pinnedFollows)
      ? [...new Set(raw.pinnedFollows.map((x) => normalizeHexPubkey(String(x))).filter((x): x is string => Boolean(x)))]
      : [];
    const localMutes = Array.isArray(raw.localMutes)
      ? [...new Set(raw.localMutes.map((x) => normalizeHexPubkey(String(x))).filter((x): x is string => Boolean(x)))]
      : [];
    return {
      root: normalizeHexPubkey(raw.root ?? undefined),
      pinnedFollows,
      localMutes,
      maxDistance:
        typeof raw.maxDistance === "number" && Number.isInteger(raw.maxDistance) && raw.maxDistance >= 0
          ? raw.maxDistance
          : null,
      hideOvermuted: raw.hideOvermuted !== false,
      overmuteThreshold:
        typeof raw.overmuteThreshold === "number" && raw.overmuteThreshold > 0
          ? raw.overmuteThreshold
          : DEFAULT_OVERMUTE_THRESHOLD,
      lastSyncedAt: typeof raw.lastSyncedAt === "number" ? raw.lastSyncedAt : null,
      syncedRoot: normalizeHexPubkey(raw.syncedRoot ?? undefined),
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function normalizeGraphEvent(event: Event): SocialGraphEvent | null {
  if (!event || !SOCIAL_GRAPH_KINDS.has(event.kind)) return null;
  if (!verifyEvent(event)) return null;
  return {
    id: event.id,
    pubkey: event.pubkey.toLowerCase(),
    created_at: event.created_at,
    kind: event.kind,
    tags: event.tags,
    content: event.content,
    sig: event.sig,
  };
}

export class CliSocialGraph {
  public readonly cacheDir: string;
  public readonly binPath: string;
  public readonly configPath: string;
  public readonly source: "injected" | "disk" | "bundled";
  public readonly rootedAtUser: boolean;
  public readonly maxDistance: number | null;
  public readonly includeOvermuted: boolean;

  constructor(
    public readonly graph: SocialGraph,
    public config: CliSocialGraphConfig,
    meta: {
      cacheDir: string;
      source: "injected" | "disk" | "bundled";
      rootedAtUser: boolean;
      maxDistance: number | null;
      includeOvermuted: boolean;
    },
  ) {
    this.cacheDir = meta.cacheDir;
    this.binPath = path.join(meta.cacheDir, "social-graph.bin");
    this.configPath = path.join(meta.cacheDir, "social-graph.json");
    this.source = meta.source;
    this.rootedAtUser = meta.rootedAtUser;
    this.maxDistance = meta.maxDistance;
    this.includeOvermuted = meta.includeOvermuted;
  }

  get root(): string {
    return this.graph.getRoot().toLowerCase();
  }

  stats(): {
    root: string;
    rootNpub: string;
    rootedAtUser: boolean;
    source: "injected" | "disk" | "bundled";
    cacheDir: string;
    users: number;
    follows: number;
    mutes: number;
    localFollows: number;
    localMutes: number;
    maxDistance: number | null;
    hideOvermuted: boolean;
    lastSyncedAt: number | null;
  } {
    const sz = this.graph.size();
    return {
      root: this.root,
      rootNpub: pubkeyToNpub(this.root),
      rootedAtUser: this.rootedAtUser,
      source: this.source,
      cacheDir: this.cacheDir,
      users: sz.users,
      follows: sz.follows,
      mutes: sz.mutes,
      localFollows: this.config.pinnedFollows.length,
      localMutes: this.config.localMutes.length,
      maxDistance: this.maxDistance,
      hideOvermuted: !this.includeOvermuted && this.config.hideOvermuted,
      lastSyncedAt: this.config.lastSyncedAt,
    };
  }

  getRelation(rawPubkey: string): CliSocialRelation {
    const pk = normalizeHexPubkey(rawPubkey) ?? rawPubkey.trim().toLowerCase();
    const npub = pubkeyToNpub(pk);
    const root = this.root;
    const isLocalFollow = this.config.pinnedFollows.includes(pk);
    const isLocalMute = this.config.localMutes.includes(pk);

    const rawDist = this.graph.getFollowDistance(pk);
    const graphDistance = rawDist < UNKNOWN_FOLLOW_DISTANCE ? rawDist : null;
    const isGraphFollow = graphDistance === 1;
    const isFollowed = pk === root || isLocalFollow || (this.rootedAtUser && isGraphFollow);

    const graphMutes = this.graph.getMutedByUser(root);
    const isGraphMuted = this.rootedAtUser && graphMutes.has(pk);
    const isMuted = isLocalMute || isGraphMuted;

    const friends = this.graph.followedByFriends(pk);
    const followedByFriends = friends.size;

    const isOvermuted =
      !isFollowed &&
      !isMuted &&
      this.graph.isOvermuted(pk, this.config.overmuteThreshold);

    const effectiveDistance =
      pk === root
        ? 0
        : isLocalFollow
          ? 1
          : graphDistance;

    let description: string;
    if (isMuted) {
      description = isLocalMute ? "Muted locally" : "Muted by your kind:10000 list";
    } else if (effectiveDistance === 0) {
      description = this.rootedAtUser ? "You" : "Social graph root";
    } else if (isLocalFollow) {
      description = "Following (local WoT)";
    } else if (effectiveDistance === 1) {
      description = this.rootedAtUser ? "Following" : "Followed by public graph root";
    } else if (isOvermuted) {
      description = "More mutes than follows in social graph";
    } else if (effectiveDistance === 2) {
      description =
        followedByFriends > 0
          ? `Followed by ${followedByFriends} ${followedByFriends === 1 ? "friend" : "friends"}`
          : "2nd-degree network";
    } else if (effectiveDistance !== null) {
      description = `${effectiveDistance} hops away`;
    } else {
      description = "Outside loaded social graph";
    }

    return {
      pubkey: pk,
      npub,
      distance: effectiveDistance,
      graphDistance,
      followedByFriends,
      isLocalFollow,
      isGraphFollow,
      isFollowed,
      isMuted,
      isOvermuted,
      description,
    };
  }

  shouldHideAuthor(
    rawPubkey: string,
    overrides?: { maxDistance?: number | null; includeOvermuted?: boolean },
  ): boolean {
    const rel = this.getRelation(rawPubkey);
    if (rel.isMuted) return true;
    const hideOvermuted =
      overrides?.includeOvermuted !== undefined
        ? !overrides.includeOvermuted
        : !this.includeOvermuted && this.config.hideOvermuted;
    if (hideOvermuted && rel.isOvermuted) return true;
    const maxDist =
      overrides?.maxDistance !== undefined ? overrides.maxDistance : this.maxDistance;
    if (maxDist !== null && maxDist !== undefined) {
      if (rel.distance === null || rel.distance > maxDist) return true;
    }
    return false;
  }

  /**
   * Deterministic WoT comparator for ranking events (lower return value = preferred):
   *  1. Non-muted, non-overmuted before flagged authors
   *  2. Lower social distance (0 -> 1 -> 2 -> ... -> unconnected)
   *  3. Higher `followedByFriends` count
   *  4. Newer `created_at`
   */
  compareAuthors(
    aPubkey: string,
    aCreatedAt: number,
    bPubkey: string,
    bCreatedAt: number,
  ): number {
    const ra = this.getRelation(aPubkey);
    const rb = this.getRelation(bPubkey);

    const penA = ra.isMuted ? 2 : ra.isOvermuted ? 1 : 0;
    const penB = rb.isMuted ? 2 : rb.isOvermuted ? 1 : 0;
    if (penA !== penB) return penA - penB;

    const distA = ra.distance ?? UNKNOWN_FOLLOW_DISTANCE;
    const distB = rb.distance ?? UNKNOWN_FOLLOW_DISTANCE;
    if (distA !== distB) return distA - distB;

    if (rb.followedByFriends !== ra.followedByFriends) {
      return rb.followedByFriends - ra.followedByFriends;
    }
    return bCreatedAt - aCreatedAt;
  }

  /** Verify and ingest a single Nostr event (kind 3, 10000, 1984, or 5) into the graph. */
  observeEvent(event: Event): boolean {
    const normalized = normalizeGraphEvent(event);
    if (!normalized) return false;
    this.graph.handleEvent(normalized, true);
    this.graph.recalculateFollowDistances();
    return true;
  }

  /** Persist binary graph snapshot + JSON settings atomically to `cacheDir`. */
  async save(): Promise<void> {
    const bytes = await this.graph.toBinary();
    await writeFileAtomic(this.binPath, bytes);
    await writeFileAtomic(this.configPath, JSON.stringify(this.config, null, 2) + "\n");
  }

  /** Persist only `social-graph.json` settings/overrides. */
  async saveConfig(): Promise<void> {
    await writeFileAtomic(this.configPath, JSON.stringify(this.config, null, 2) + "\n");
  }

  /**
   * Fetch the active root's own kind:3 / kind:10000 / kind:1984 / kind:5 lists
   * from relays, backfill missing 2nd-hop follows, and persist to disk.
   */
  async syncRoot(
    configuredRelays: string[],
    opts: {
      timeoutMs?: number;
      noPublicRelays?: boolean;
      persist?: boolean;
      log?: (s: string) => void;
    } = {},
  ): Promise<SyncRootResult> {
    const root = this.root;
    const relays = socialRelaysFor(configuredRelays, opts.noPublicRelays, PUBLIC_SOCIAL_RELAYS);
    if (relays.length === 0) {
      const sz = this.graph.size();
      return {
        synced: false,
        root,
        relaysConnected: 0,
        rootEvents: 0,
        secondHopEvents: 0,
        users: sz.users,
        follows: sz.follows,
        mutes: sz.mutes,
      };
    }

    const pool = new RelayPool(relays, { timeoutMs: opts.timeoutMs ?? 4000 });
    try {
      try {
        await pool.connect();
      } catch {
        /* partial connect is fine */
      }
      const relaysConnected = pool.connectedRelays.length;
      if (relaysConnected === 0) {
        const sz = this.graph.size();
        return {
          synced: false,
          root,
          relaysConnected: 0,
          rootEvents: 0,
          secondHopEvents: 0,
          users: sz.users,
          follows: sz.follows,
          mutes: sz.mutes,
        };
      }

      const rawRootEvents = await pool.query({
        kinds: [3, 10000, 1984, 5],
        authors: [root],
        limit: 40,
      });

      let rootEvents = 0;
      for (const ev of rawRootEvents) {
        const norm = normalizeGraphEvent(ev);
        if (!norm) continue;
        this.graph.handleEvent(norm, true);
        rootEvents += 1;
      }

      // Backfill missing 2nd-hop follow/mute lists for newly followed pubkeys
      const directFollows = [...this.graph.getFollowedByUser(root)];
      const missingSecondHop = directFollows
        .filter((pk) => pk !== root && this.graph.getFollowedByUser(pk).size === 0)
        .slice(0, MAX_SECOND_HOP_BACKFILL);

      let secondHopEvents = 0;
      if (missingSecondHop.length > 0) {
        const rawSecondHop = await pool.query({
          kinds: [3, 10000],
          authors: missingSecondHop,
          limit: missingSecondHop.length * 2,
        });
        for (const ev of rawSecondHop) {
          const norm = normalizeGraphEvent(ev);
          if (!norm) continue;
          this.graph.handleEvent(norm, true);
          secondHopEvents += 1;
        }
      }

      this.graph.recalculateFollowDistances();
      this.config.lastSyncedAt = Date.now();
      this.config.syncedRoot = root;

      if (opts.persist !== false) {
        try {
          await this.save();
        } catch (err) {
          opts.log?.(
            `wot: warn: failed saving graph cache (${err instanceof Error ? err.message : String(err)})\n`,
          );
        }
      }

      const sz = this.graph.size();
      return {
        synced: true,
        root,
        relaysConnected,
        rootEvents,
        secondHopEvents,
        users: sz.users,
        follows: sz.follows,
        mutes: sz.mutes,
      };
    } finally {
      pool.close();
    }
  }

  /**
   * Open a persistent NIP-01 subscription for the active root's own kind:3 /
   * kind:10000 / kind:1984 / kind:5 updates (used by long-running daemons like
   * `nf torznab`, `nf cross-seed --daemon`, and `nf pledge`).
   */
  startLiveRootSubscription(
    configuredRelays: string[],
    opts: {
      noPublicRelays?: boolean;
      persist?: boolean;
      onUpdate?: (event: Event) => void;
      log?: (s: string) => void;
    } = {},
  ): LiveRootSubscriptionHandle {
    const root = this.root;
    const relays = socialRelaysFor(configuredRelays, opts.noPublicRelays, PUBLIC_SOCIAL_RELAYS);

    let stopped = false;
    let pool: RelayPool | null = null;
    let sub: RelaySubscription | null = null;
    let reconnectTimer: NodeJS.Timeout | null = null;
    let saveTimer: NodeJS.Timeout | null = null;
    let attempt = 0;
    let eoseSettled = false;
    const eoseWaiters: ((ok: boolean) => void)[] = [];
    const backfilledAuthors = new Set<string>();

    const settleEose = (ok: boolean) => {
      if (eoseSettled) return;
      eoseSettled = true;
      while (eoseWaiters.length > 0) {
        eoseWaiters.shift()?.(ok);
      }
    };

    const scheduleSave = () => {
      if (opts.persist === false || saveTimer) return;
      saveTimer = setTimeout(() => {
        saveTimer = null;
        if (stopped) return;
        this.config.lastSyncedAt = Date.now();
        this.config.syncedRoot = root;
        void this.save().catch(() => {});
      }, SAVE_DEBOUNCE_MS);
      saveTimer.unref?.();
    };

    const backfillNewFollows = async () => {
      if (stopped || !pool || pool.connectedRelays.length === 0) return;
      const missing = [...this.graph.getFollowedByUser(root)]
        .filter(
          (pk) =>
            pk !== root &&
            !backfilledAuthors.has(pk) &&
            this.graph.getFollowedByUser(pk).size === 0,
        )
        .slice(0, MAX_SECOND_HOP_BACKFILL);
      if (missing.length === 0) return;
      for (const pk of missing) backfilledAuthors.add(pk);
      try {
        const events = await pool.query({
          kinds: [3, 10000],
          authors: missing,
          limit: missing.length * 2,
        });
        if (stopped) return;
        let changed = false;
        for (const ev of events) {
          const norm = normalizeGraphEvent(ev);
          if (!norm) continue;
          this.graph.handleEvent(norm, true);
          changed = true;
        }
        if (changed) {
          this.graph.recalculateFollowDistances();
          scheduleSave();
        }
      } catch {
        /* non-fatal backfill miss */
      }
    };

    const scheduleReconnect = () => {
      if (stopped || reconnectTimer) return;
      attempt += 1;
      const delayMs = Math.min(30_000, 2_000 * 2 ** Math.min(attempt - 1, 4));
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void connectAndSubscribe();
      }, delayMs);
      reconnectTimer.unref?.();
    };

    const connectAndSubscribe = async () => {
      if (stopped || relays.length === 0) {
        settleEose(false);
        return;
      }
      sub?.close();
      sub = null;
      pool?.close();
      pool = new RelayPool(relays, { timeoutMs: 5000 });
      try {
        await pool.connect();
      } catch {
        /* partial connect ok */
      }
      if (stopped) {
        pool.close();
        pool = null;
        return;
      }
      if (pool.connectedRelays.length === 0) {
        pool.close();
        pool = null;
        settleEose(false);
        scheduleReconnect();
        return;
      }
      attempt = 0;
      sub = pool.subscribe(
        { kinds: [3, 10000, 1984, 5], authors: [root] },
        {
          onEvent: (ev) => {
            if (stopped) return;
            const norm = normalizeGraphEvent(ev);
            if (!norm) return;
            this.graph.handleEvent(norm, true);
            this.graph.recalculateFollowDistances();
            scheduleSave();
            opts.onUpdate?.(ev);
            if (ev.kind === 3) {
              void backfillNewFollows();
            }
          },
          onAllEose: () => {
            settleEose(true);
            void backfillNewFollows();
          },
          onDisconnect: () => {
            if (!stopped) scheduleReconnect();
          },
        },
      );
    };

    void connectAndSubscribe();

    return {
      root,
      waitForEose: (timeoutMs = 5000) => {
        if (eoseSettled) return Promise.resolve(true);
        return new Promise<boolean>((resolve) => {
          let done = false;
          const finish = (ok: boolean) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve(ok);
          };
          const timer = setTimeout(() => finish(false), timeoutMs);
          timer.unref?.();
          eoseWaiters.push(finish);
        });
      },
      stop: () => {
        stopped = true;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        if (saveTimer) {
          clearTimeout(saveTimer);
          saveTimer = null;
        }
        sub?.close();
        sub = null;
        pool?.close();
        pool = null;
        settleEose(false);
      },
    };
  }
}

/**
 * Load (and optionally sync) the CLI social graph.
 * Returns `null` when `opts.disabled` is true (`--no-wot`).
 */
export async function loadCliSocialGraph(
  opts: CliSocialGraphOptions = {},
): Promise<CliSocialGraph | null> {
  if (opts.disabled) return null;

  const explicitCacheDir = Boolean(opts.cacheDir || process.env.NF_SOCIAL_GRAPH_DIR);
  const isolatedTestMode = process.env.VITEST === "true" && !explicitCacheDir;
  const cacheDir = opts.cacheDir ? path.resolve(opts.cacheDir) : defaultSocialGraphDir();
  const binPath = path.join(cacheDir, "social-graph.bin");
  const configPath = path.join(cacheDir, "social-graph.json");
  const config = isolatedTestMode ? { ...DEFAULT_CONFIG } : await loadConfig(configPath);

  // Resolve effective root: explicit --root > env > nsec pubkey > saved root > bundled default
  let userRoot: string | null = null;
  const explicitRootRaw =
    opts.root ?? process.env.NF_SOCIAL_GRAPH_ROOT ?? process.env.OW_SOCIAL_GRAPH_ROOT;
  if (explicitRootRaw) {
    const parsed = normalizeHexPubkey(explicitRootRaw);
    if (!parsed) {
      throw new Error(`wot: invalid --root pubkey "${explicitRootRaw}" (expected npub1... or 64-char hex)`);
    }
    userRoot = parsed;
  } else {
    const nsec = opts.nsec ?? process.env.NF_NSEC ?? process.env.OW_NSEC;
    if (nsec) {
      try {
        userRoot = getPublicKey(decodeSecretKey(nsec)).toLowerCase();
      } catch {
        userRoot = null;
      }
    } else if (config.root) {
      userRoot = config.root;
    }
  }

  const effectiveRoot = userRoot ?? DEFAULT_SOCIAL_GRAPH_ROOT;
  const rootedAtUser = userRoot !== null && userRoot !== DEFAULT_SOCIAL_GRAPH_ROOT;

  let maxDistance: number | null = config.maxDistance ?? null;
  if (opts.maxDistance !== undefined) {
    maxDistance = opts.maxDistance;
  } else {
    const envMax = process.env.NF_WOT_MAX_DISTANCE ?? process.env.OW_WOT_MAX_DISTANCE;
    if (envMax !== undefined && envMax.trim() !== "") {
      const n = Number(envMax);
      if (Number.isInteger(n) && n >= 0) maxDistance = n;
    }
  }

  let graph: SocialGraph;
  let source: "injected" | "disk" | "bundled";

  if (opts.graph) {
    graph = opts.graph;
    if (graph.getRoot().toLowerCase() !== effectiveRoot) {
      graph.setRoot(effectiveRoot);
    }
    source = "injected";
  } else {
    let loadedFromDisk: SocialGraph | null = null;
    if (!isolatedTestMode && existsSync(binPath)) {
      try {
        const buf = await readFile(binPath);
        const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        loadedFromDisk = await SocialGraph.fromBinary(effectiveRoot, bytes);
      } catch {
        loadedFromDisk = null;
      }
    }
    if (loadedFromDisk) {
      graph = loadedFromDisk;
      source = "disk";
    } else {
      const bundled = await loadVerifiedBundledSnapshot();
      graph = await SocialGraph.fromBinary(effectiveRoot, bundled.bytes);
      source = "bundled";
    }
  }

  const cliGraph = new CliSocialGraph(graph, config, {
    cacheDir,
    source,
    rootedAtUser,
    maxDistance,
    includeOvermuted: Boolean(opts.includeOvermuted),
  });

  // Sync user's own follow/mute list on start if explicitly requested or stale for a user root
  const staleForRoot =
    config.syncedRoot !== effectiveRoot ||
    config.lastSyncedAt === null ||
    Date.now() - config.lastSyncedAt > AUTO_SYNC_TTL_MS;

  const shouldSync =
    source !== "injected" &&
    (Boolean(opts.sync) ||
      (opts.autoSync !== false &&
        rootedAtUser &&
        staleForRoot &&
        (opts.relays?.length ?? 0) > 0));

  if (shouldSync) {
    try {
      await cliGraph.syncRoot(opts.relays ?? [], {
        timeoutMs: opts.sync ? 5000 : 3000,
        noPublicRelays: opts.noPublicRelays,
        persist: !isolatedTestMode,
        log: opts.log,
      });
    } catch (err) {
      opts.log?.(
        `wot: warn: root sync skipped (${err instanceof Error ? err.message : String(err)})\n`,
      );
    }
  }

  return cliGraph;
}

// ---------------------------------------------------------------------------
// Batched kind:0 profile name cache for CLI output (search, info, wot check)
// ---------------------------------------------------------------------------

interface StoredProfileEntry {
  name: string | null;
  createdAt: number;
  fetchedAt: number;
}

export function extractProfileDisplayName(content: string): string | null {
  try {
    const data = JSON.parse(content) as Record<string, unknown>;
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const dn =
      typeof data.display_name === "string"
        ? data.display_name.trim()
        : typeof data.displayName === "string"
          ? data.displayName.trim()
          : "";
    const n = typeof data.name === "string" ? data.name.trim() : "";
    const chosen = (dn || n).replace(/\s+/g, " ").slice(0, 80);
    return chosen.length > 0 ? chosen : null;
  } catch {
    return null;
  }
}

export async function resolveCliProfileNames(
  pubkeys: string[],
  configuredRelays: string[],
  opts: {
    cacheDir?: string;
    noPublicRelays?: boolean;
    timeoutMs?: number;
  } = {},
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of pubkeys) {
    const pk = normalizeHexPubkey(raw);
    if (!pk || seen.has(pk)) continue;
    seen.add(pk);
    unique.push(pk);
  }
  if (unique.length === 0) return result;

  const cacheDir = opts.cacheDir ? path.resolve(opts.cacheDir) : defaultSocialGraphDir();
  const profilesPath = path.join(cacheDir, "profiles.json");
  const cache = new Map<string, StoredProfileEntry>();
  const now = Date.now();

  if (existsSync(profilesPath)) {
    try {
      const parsed = JSON.parse(await readFile(profilesPath, "utf8")) as Record<string, StoredProfileEntry>;
      for (const [pk, entry] of Object.entries(parsed)) {
        if (!/^[0-9a-f]{64}$/.test(pk) || !entry || typeof entry.fetchedAt !== "number") continue;
        if (now - entry.fetchedAt > PROFILE_TTL_MS) continue;
        cache.set(pk, entry);
      }
    } catch {
      /* ignore corrupt profile cache */
    }
  }

  const missing: string[] = [];
  for (const pk of unique) {
    const hit = cache.get(pk);
    if (hit) {
      if (hit.name) result.set(pk, hit.name);
    } else if (missing.length < 64) {
      missing.push(pk);
    }
  }

  if (missing.length === 0) return result;

  const relays = socialRelaysFor(configuredRelays, opts.noPublicRelays, PUBLIC_PROFILE_RELAYS);
  if (relays.length === 0) return result;

  const pool = new RelayPool(relays, { timeoutMs: opts.timeoutMs ?? 2500 });
  try {
    try {
      await pool.connect();
    } catch {
      /* partial connect ok */
    }
    if (pool.connectedRelays.length === 0) return result;

    const events = await pool.query({
      kinds: [0],
      authors: missing,
      limit: missing.length * 2,
    });

    const latestByAuthor = new Map<string, Event>();
    for (const ev of events) {
      if (ev.kind !== 0 || !verifyEvent(ev)) continue;
      const pk = ev.pubkey.toLowerCase();
      const prev = latestByAuthor.get(pk);
      if (!prev || ev.created_at > prev.created_at) latestByAuthor.set(pk, ev);
    }

    let dirty = false;
    for (const [pk, ev] of latestByAuthor) {
      const name = extractProfileDisplayName(ev.content);
      if (name) result.set(pk, name);
      cache.set(pk, { name, createdAt: ev.created_at, fetchedAt: now });
      dirty = true;
    }

    if (dirty) {
      const trimmed = [...cache.entries()]
        .filter(([, v]) => v.name !== null)
        .sort((a, b) => b[1].fetchedAt - a[1].fetchedAt)
        .slice(0, MAX_STORED_PROFILES);
      await writeFileAtomic(profilesPath, JSON.stringify(Object.fromEntries(trimmed), null, 2) + "\n").catch(
        () => {},
      );
    }
  } finally {
    pool.close();
  }

  return result;
}

/**
 * Filter & sort parsed model events using the active CLI social graph.
 * When `socialGraph` is null (`--no-wot`), preserves recency order without filtering.
 */
export function filterAndRankModelsBySocialGraph(
  models: ParsedModelEvent[],
  socialGraph: CliSocialGraph | null,
  overrides?: { maxDistance?: number | null; includeOvermuted?: boolean },
): ParsedModelEvent[] {
  if (!socialGraph) {
    return [...models].sort((a, b) => b.event.created_at - a.event.created_at);
  }
  const filtered = models.filter(
    (m) => !socialGraph.shouldHideAuthor(m.event.pubkey, overrides),
  );
  filtered.sort((a, b) =>
    socialGraph.compareAuthors(
      a.event.pubkey,
      a.event.created_at,
      b.event.pubkey,
      b.event.created_at,
    ),
  );
  return filtered;
}

// ---------------------------------------------------------------------------
// `nf wot` subcommand handler
// ---------------------------------------------------------------------------

export interface RunWotInput {
  action: string;
  target?: string;
  relays: string[];
  root?: string;
  nsec?: string;
  maxDistance?: number;
  includeOvermuted?: boolean;
  publish?: boolean;
  noPublicRelays?: boolean;
  cacheDir?: string;
  log?: (s: string) => void;
}

export async function runWot(
  input: RunWotInput,
  write: (s: string) => void = (s) => process.stdout.write(s),
): Promise<number> {
  const action = (input.action || "status").toLowerCase();

  if (action === "root") {
    const cacheDir = input.cacheDir ? path.resolve(input.cacheDir) : defaultSocialGraphDir();
    const configPath = path.join(cacheDir, "social-graph.json");
    const cfg = await loadConfig(configPath);
    if (!input.target) {
      throw new Error("wot root: pass <npub|hex> or 'default' to reset");
    }
    if (input.target === "default" || input.target === "reset") {
      cfg.root = null;
      cfg.syncedRoot = null;
      cfg.lastSyncedAt = null;
    } else {
      const hex = normalizeHexPubkey(input.target);
      if (!hex) throw new Error(`wot root: invalid pubkey "${input.target}"`);
      cfg.root = hex;
      cfg.syncedRoot = null;
      cfg.lastSyncedAt = null;
    }
    await writeFileAtomic(configPath, JSON.stringify(cfg, null, 2) + "\n");
    const effective = cfg.root ?? DEFAULT_SOCIAL_GRAPH_ROOT;
    write(
      JSON.stringify(
        {
          ok: true,
          action: "root",
          root: effective,
          rootNpub: pubkeyToNpub(effective),
          custom: cfg.root !== null,
          configPath,
        },
        null,
        2,
      ) + "\n",
    );
    return 0;
  }

  const sg = await loadCliSocialGraph({
    relays: input.relays,
    root: input.root,
    nsec: input.nsec,
    maxDistance: input.maxDistance,
    includeOvermuted: input.includeOvermuted,
    sync: false,
    autoSync: action === "status" || action === "check",
    noPublicRelays: input.noPublicRelays,
    cacheDir: input.cacheDir,
    log: input.log,
  });
  if (!sg) {
    write(JSON.stringify({ ok: true, disabled: true }) + "\n");
    return 0;
  }

  switch (action) {
    case "status": {
      write(JSON.stringify({ ok: true, ...sg.stats() }, null, 2) + "\n");
      return 0;
    }
    case "sync": {
      const syncResult = await sg.syncRoot(input.relays, {
        timeoutMs: 5000,
        noPublicRelays: input.noPublicRelays,
        persist: true,
        log: input.log,
      });
      write(JSON.stringify({ ok: true, ...syncResult, rootNpub: pubkeyToNpub(syncResult.root) }, null, 2) + "\n");
      return 0;
    }
    case "check": {
      if (!input.target) throw new Error("wot check: <npub|hex> is required");
      const pk = normalizeHexPubkey(input.target);
      if (!pk) throw new Error(`wot check: invalid pubkey "${input.target}"`);
      const rel = sg.getRelation(pk);
      const names = await resolveCliProfileNames([pk], input.relays, {
        cacheDir: sg.cacheDir,
        noPublicRelays: input.noPublicRelays,
      });
      write(
        JSON.stringify(
          {
            ok: true,
            root: sg.root,
            publisherName: names.get(pk) ?? null,
            hidden: sg.shouldHideAuthor(pk),
            ...rel,
          },
          null,
          2,
        ) + "\n",
      );
      return 0;
    }
    case "follow":
    case "unfollow":
    case "mute":
    case "unmute": {
      if (!input.target) throw new Error(`wot ${action}: <npub|hex> is required`);
      const pk = normalizeHexPubkey(input.target);
      if (!pk) throw new Error(`wot ${action}: invalid pubkey "${input.target}"`);

      if (action === "follow") {
        if (!sg.config.pinnedFollows.includes(pk)) sg.config.pinnedFollows.push(pk);
        sg.config.localMutes = sg.config.localMutes.filter((x) => x !== pk);
      } else if (action === "unfollow") {
        sg.config.pinnedFollows = sg.config.pinnedFollows.filter((x) => x !== pk);
      } else if (action === "mute") {
        if (!sg.config.localMutes.includes(pk)) sg.config.localMutes.push(pk);
        sg.config.pinnedFollows = sg.config.pinnedFollows.filter((x) => x !== pk);
      } else {
        sg.config.localMutes = sg.config.localMutes.filter((x) => x !== pk);
      }
      await sg.saveConfig();

      let published: { kind: number; eventId: string; accepted: boolean; acceptedBy: string[] } | undefined;
      if (input.publish) {
        if (!input.nsec) throw new Error(`wot ${action} --publish requires --nsec or NF_NSEC`);
        const sk = decodeSecretKey(input.nsec);
        const me = getPublicKey(sk).toLowerCase();
        const isMuteOp = action === "mute" || action === "unmute";
        const kind = isMuteOp ? 10000 : 3;
        const currentSet = new Set<string>(
          isMuteOp
            ? [...sg.graph.getMutedByUser(me), ...sg.config.localMutes]
            : [...sg.graph.getFollowedByUser(me), ...sg.config.pinnedFollows],
        );
        if (action === "follow" || action === "mute") currentSet.add(pk);
        else currentSet.delete(pk);

        const ev = finalizeEvent(
          {
            kind,
            created_at: Math.floor(Date.now() / 1000),
            tags: [...currentSet].map((p) => ["p", p]),
            content: "",
          } as EventTemplate,
          sk,
        );
        sg.observeEvent(ev);
        await sg.save();

        const relays = socialRelaysFor(input.relays, input.noPublicRelays, PUBLIC_SOCIAL_RELAYS);
        const pool = new RelayPool(relays, { timeoutMs: 5000 });
        try {
          try {
            await pool.connect();
          } catch {
            /* partial ok */
          }
          const res = await pool.publish(ev);
          published = {
            kind,
            eventId: ev.id,
            accepted: res.accepted,
            acceptedBy: res.acceptedBy,
          };
        } finally {
          pool.close();
        }
      }

      write(
        JSON.stringify(
          {
            ok: true,
            action,
            pubkey: pk,
            npub: pubkeyToNpub(pk),
            relation: sg.getRelation(pk),
            ...(published ? { published } : {}),
          },
          null,
          2,
        ) + "\n",
      );
      return 0;
    }
    default:
      throw new Error(
        `wot: unknown subcommand "${action}" (use status | sync | check <npub> | follow <npub> | unfollow <npub> | mute <npub> | unmute <npub> | root <npub|default>)`,
      );
  }
}
