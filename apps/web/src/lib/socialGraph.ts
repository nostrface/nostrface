/**
 * Nostr Social Graph integration powered by `nostr-social-graph` (v4.4.2),
 * following the patterns established by iris-social, iris-market, and iris-git:
 *
 *  - Bootstraps from IndexedDB when a retained local graph exists, otherwise
 *    loads and cryptographically verifies the bundled pinned mobile snapshot
 *    (`nostr-social-graph/data/socialGraph.bin` + `socialGraph.json`) offline
 *    via `verifyMobileGraphSnapshot`.
 *  - On clearnet (never on `.onion`), optionally upgrades a cold start from the
 *    signed Hashtree snapshot (`loadGraphBootstrap`) while replaying any live
 *    events observed in flight, and runs bounded NIP-77 catch-up
 *    (`startGraphSync`) against public graph relays.
 *  - Uses the connected viewer or an explicit custom root for discovery.
 *    Without either, only local follows and mutes influence relationships.
 *  - Separates multi-hop discovery/filtering from nondelegated author authority
 *    (`chooseTrustedAuthors`) for trusted swarm-health reporters.
 */
import { useEffect, useSyncExternalStore } from "react";
import { nip19, type Event } from "nostr-tools";
import { getLocale, t, tCount } from "./i18n";
import type {
  SocialGraph,
  NostrEvent as SocialGraphEvent,
} from "nostr-social-graph";
import type { MobileGraphReceipt } from "nostr-social-graph/mobileGraphSnapshot";
import socialGraphReceiptJson from "nostr-social-graph/data/socialGraph.json";
import socialGraphBinUrl from "nostr-social-graph/data/socialGraph.bin?url";
import {
  RelayPool,
  verifySignedEvent,
  type RelaySocketFactory,
  type RelaySubscription,
} from "@nostrface/core";
import {
  FOLLOWS_CHANGED_EVENT,
  MUTES_CHANGED_EVENT,
  RELAYS_CHANGED_EVENT,
  SOCIAL_GRAPH_SETTINGS_CHANGED_EVENT,
  allowPublicSocialRelays,
  isOnionOrigin,
  loadFollows,
  loadMutes,
  loadRelays,
  loadSocialGraphSettings,
  saveFollows,
  saveMutes,
  saveSocialGraphSettings,
  type SocialGraphSettings,
} from "./store";
import { isTabActive, subscribeTabActivity } from "./tabActivity";

const RECEIPT = socialGraphReceiptJson as MobileGraphReceipt;

export const SNAPSHOT_ROOT = RECEIPT.root.toLowerCase();
// The graph library requires a key even when no perspective is selected.
// Never use this placeholder for discovery, trust, or relay lookups.
const NO_ROOT = "0".repeat(64);
type RootMode = "none" | "nip07" | "local" | "custom";
export const UNKNOWN_FOLLOW_DISTANCE = 1000;

/** Dedicated NIP-77 & public social relays (clearnet only; skipped on .onion). */
export const PUBLIC_GRAPH_SYNC_RELAYS = [
  "wss://graph-relay.iris.to",
  "wss://relay.ditto.pub",
  "wss://relay.damus.io",
] as const;

export const PUBLIC_SOCIAL_READ_RELAYS = [
  "wss://graph-relay.iris.to",
  "wss://relay.ditto.pub",
  "wss://relay.damus.io",
  "wss://relay.primal.net",
] as const;

const SOCIAL_GRAPH_KINDS = new Set([3, 10000, 1984, 5]);
const SOCIAL_GRAPH_DB_NAME = "nostrface:social-graph";
const SOCIAL_GRAPH_DB_VERSION = 1;
const SOCIAL_GRAPH_STORE = "snapshots";
const SOCIAL_GRAPH_SNAPSHOT_KEY = "default";
const MAX_STORED_SNAPSHOT_BYTES = 16 * 1024 * 1024;
const SAVE_DEBOUNCE_MS = 12_000;
const MAX_SECOND_HOP_FETCH = 32;
const MAX_INBOUND_FOLLOWERS = 64;
const MAX_REPLAY_EVENTS = 1024;
const MAX_REPLAY_CODE_UNITS = 2 * 1024 * 1024;

export type SocialGraphSource =
  | "empty"
  | "indexeddb"
  | "bundled"
  | "signed-snapshot"
  | "imported";

export type SocialBadgeState =
  | "muted"
  | "self"
  | "following"
  | "warning"
  | "trusted"
  | "friend"
  | null;

export interface SocialRelation {
  isViewer: boolean;
  pubkey: string;
  /** Effective distance: 0 = self/root, 1 = following (local or graph), 2..N = graph hops, null = unconnected */
  distance: number | null;
  /** Raw distance directly from the SocialGraph instance (null when >= 1000) */
  graphDistance: number | null;
  /** Direct follows of the active root who also follow this pubkey */
  followedByFriends: string[];
  followedByFriendsCount: number;
  followerCount: number;
  followingCount: number;
  mutedByFriendsCount: number;
  isLocalFollow: boolean;
  isGraphFollow: boolean;
  /** True if directly followed locally or in the viewer's Nostr kind:3 list */
  isFollowed: boolean;
  isMuted: boolean;
  isOvermuted: boolean;
  /** Nondelegated authority: eligible for trusted swarm-health reporting */
  isTrustedAuthority: boolean;
  rootedAtViewer: boolean;
  /** Exact Iris SocialDistanceBadge classification */
  badgeState: SocialBadgeState;
  /** Human-readable relationship summary */
  description: string;
}

export interface SocialGraphDistanceBucket {
  distance: number;
  count: number;
}

export interface SocialGraphStats {
  loaded: boolean;
  loading: boolean;
  syncing: boolean;
  liveSubscribed: boolean;
  source: SocialGraphSource;
  root: string | null;
  rootedAtViewer: boolean;
  rootMode: RootMode;
  viewerPubkey: string | null;
  users: number;
  follows: number;
  mutes: number;
  localFollowsCount: number;
  localMutesCount: number;
  distances: SocialGraphDistanceBucket[];
  unreachable: number;
  lastSyncedAt: number | null;
  bundledCapturedAt: number;
  error: string | null;
}

export interface SocialGraphSnapshot {
  version: number;
  stats: SocialGraphStats;
  settings: SocialGraphSettings;
  localFollows: string[];
  localMutes: string[];
  trustedAuthorities: ReadonlySet<string>;
}

interface StoredSnapshotRecord {
  key: string;
  root: string;
  source: SocialGraphSource;
  syncedAt: number;
  bytes: ArrayBuffer | Uint8Array;
}

export function normalizeHexPubkey(input: string | null | undefined): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (/^[0-9a-f]{64}$/i.test(trimmed)) return trimmed.toLowerCase();
  if (/^npub1[0-9a-z]+$/i.test(trimmed)) {
    try {
      const dec = nip19.decode(trimmed);
      if (dec.type === "npub" && typeof dec.data === "string" && /^[0-9a-f]{64}$/i.test(dec.data)) {
        return dec.data.toLowerCase();
      }
    } catch {
      return null;
    }
  }
  return null;
}

function isHex64(value: string | null | undefined): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

/** Exact Iris SocialDistanceBadge state resolution. */
export function resolveSocialBadgeState(params: {
  distance: number | null;
  followedByFriendsCount: number;
  muted: boolean;
  overmuted: boolean;
}): SocialBadgeState {
  if (params.muted) return "muted";
  if (params.distance === 0) return "self";
  if (params.distance === 1) return "following";
  if (params.overmuted) return "warning";
  if (params.distance === 2) {
    return params.followedByFriendsCount > 10 ? "trusted" : "friend";
  }
  return null;
}

function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

export function describeSocialRelation(params: {
  isViewer: boolean;
  distance: number | null;
  followedByFriendsCount: number;
  muted: boolean;
  overmuted: boolean;
  isLocalFollow: boolean;
  isGraphFollow: boolean;
  rootedAtViewer: boolean;
}): string {
  if (params.muted) return t("social.muted");
  if (params.distance === 0) {
    return params.isViewer ? t("social.you") : t("social.selectedRoot");
  }
  if (params.distance === 1) {
    if (params.isGraphFollow && params.isLocalFollow) return t("social.following");
    if (params.isGraphFollow) return t("social.followingNostr");
    if (params.isLocalFollow) return t("social.followingLocal");
    return t("social.direct");
  }
  if (params.overmuted) return t("social.overmuted");
  if (params.distance === 2) {
    if (params.followedByFriendsCount > 0) {
      return params.rootedAtViewer
        ? tCount("social.followedBy", params.followedByFriendsCount)
        : tCount("social.followedByKnown", params.followedByFriendsCount);
    }
    return t("social.second");
  }
  if (params.distance !== null && params.distance > 2) {
    if (getLocale() === "en") return `${ordinal(params.distance)} degree in social graph`;
    return t("social.degree", { n: params.distance });
  }
  return t("social.outside");
}

// ---------------------------------------------------------------------------
// IndexedDB helpers
// ---------------------------------------------------------------------------

function canUseIndexedDb(): boolean {
  return typeof indexedDB !== "undefined";
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SOCIAL_GRAPH_DB_NAME, SOCIAL_GRAPH_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SOCIAL_GRAPH_STORE)) {
        db.createObjectStore(SOCIAL_GRAPH_STORE, { keyPath: "key" });
      }
    };
    req.onerror = () => reject(req.error ?? new Error("Failed to open social graph IndexedDB"));
    req.onsuccess = () => resolve(req.result);
  });
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
    req.onsuccess = () => resolve(req.result);
  });
}

async function readStoredSnapshot(): Promise<StoredSnapshotRecord | null> {
  if (!canUseIndexedDb()) return null;
  const db = await openDb();
  try {
    const tx = db.transaction(SOCIAL_GRAPH_STORE, "readonly");
    const rec = await idbReq<StoredSnapshotRecord | undefined>(
      tx.objectStore(SOCIAL_GRAPH_STORE).get(SOCIAL_GRAPH_SNAPSHOT_KEY),
    );
    return rec ?? null;
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

async function writeStoredSnapshotRecord(record: StoredSnapshotRecord): Promise<void> {
  if (!canUseIndexedDb()) return;
  const db = await openDb();
  try {
    const tx = db.transaction(SOCIAL_GRAPH_STORE, "readwrite");
    await idbReq(tx.objectStore(SOCIAL_GRAPH_STORE).put(record));
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

async function clearStoredSnapshot(): Promise<void> {
  if (!canUseIndexedDb()) return;
  const db = await openDb();
  try {
    const tx = db.transaction(SOCIAL_GRAPH_STORE, "readwrite");
    await idbReq(tx.objectStore(SOCIAL_GRAPH_STORE).delete(SOCIAL_GRAPH_SNAPSHOT_KEY));
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

function extractRecordBytes(rec: StoredSnapshotRecord): Uint8Array | null {
  if (rec.bytes instanceof Uint8Array) return rec.bytes;
  if (rec.bytes instanceof ArrayBuffer) return new Uint8Array(rec.bytes);
  return null;
}

// ---------------------------------------------------------------------------
// Singleton Social Graph Manager
// ---------------------------------------------------------------------------

let graphInstance: SocialGraph | null = null;
let loadedSocialGraphModule: typeof import("nostr-social-graph") | null = null;
let loadPromise: Promise<SocialGraph> | null = null;

async function loadSocialGraphModule(): Promise<typeof import("nostr-social-graph")> {
  if (loadedSocialGraphModule) return loadedSocialGraphModule;
  const mod = await import("nostr-social-graph");
  loadedSocialGraphModule = mod;
  return mod;
}
let loaded = false;
let loading = false;
let syncing = false;
let graphSource: SocialGraphSource = "empty";
let lastSyncedAt: number | null = null;
let lastError: string | null = null;
let persistenceAllowed = true;
let untouchedFallback = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let stopCatchup: (() => void) | null = null;

// In-flight signed Hashtree bootstrap replay buffer
let bootstrapAbort: AbortController | null = null;
let bootstrapReplayEvents: Event[] | null = null;
let bootstrapReplayUnits = 0;

// Identity & root state
let connectedViewerPubkey: string | null = null;
let connectedViewerSource: "nip07" | "local" | null = null;
let requestedRoot = NO_ROOT;
let rootMode: RootMode = "none";
let rootActivationPromise: Promise<void> | null = null;
const fetchedRootSocial = new Set<string>();
const fetchedProfileSocial = new Set<string>();
const inFlightProfileSocial = new Set<string>();

// Live persistent subscription for the active user / root's own kind 3 / 10000 / 1984 / 5
interface LiveRootSubscriptionState {
  pubkey: string;
  relaysKey: string;
  pool: RelayPool | null;
  sub: RelaySubscription | null;
  connecting: boolean;
  connected: boolean;
  disposed: boolean;
}
let liveRootSub: LiveRootSubscriptionState | null = null;
let liveReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let liveReconnectAttempts = 0;
let liveBackfillTimer: ReturnType<typeof setTimeout> | null = null;
const LIVE_RECONNECT_BASE_MS = 5_000;
const LIVE_RECONNECT_MAX_MS = 60_000;

// Reactive snapshot cache for useSyncExternalStore
let stateVersion = 0;
let cachedSnapshot: SocialGraphSnapshot | null = null;
let cachedStatsVersion = -1;
let cachedStats: SocialGraphStats | null = null;
const listeners = new Set<() => void>();
let windowListenersAttached = false;

function notify(): void {
  stateVersion += 1;
  cachedSnapshot = null;
  cachedStats = null;
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      /* isolate UI listener errors */
    }
  }
}

function ensureWindowListeners(): void {
  if (windowListenersAttached || typeof window === "undefined") return;
  windowListenersAttached = true;

  const onLocalListsChanged = () => {
    notify();
  };
  const onSettingsChanged = () => {
    void reconcileRootAndSync();
    notify();
  };
  const onRelaysChanged = () => {
    void ensureLiveRootSubscription();
  };
  const onWake = () => {
    if (!isTabActive()) return;
    if (!liveRootSub || (!liveRootSub.connected && !liveRootSub.connecting)) {
      liveReconnectAttempts = 0;
      void ensureLiveRootSubscription();
    }
    if (graphInstance && !stopCatchup && !isOnionOrigin() && loadSocialGraphSettings().relayGraphSync) {
      void startBackgroundCatchup();
    }
  };

  window.addEventListener(FOLLOWS_CHANGED_EVENT, onLocalListsChanged);
  window.addEventListener(MUTES_CHANGED_EVENT, onLocalListsChanged);
  window.addEventListener(SOCIAL_GRAPH_SETTINGS_CHANGED_EVENT, onSettingsChanged);
  window.addEventListener(RELAYS_CHANGED_EVENT, onRelaysChanged);
  window.addEventListener("online", onWake);
  subscribeTabActivity((active) => {
    if (!active) {
      stopCatchup?.();
      stopCatchup = null;
      stopLiveRootSubscription();
    } else {
      onWake();
    }
  });
}

function getTrackedOwnPubkey(): string | null {
  const settings = loadSocialGraphSettings();
  if (settings.customRoot && isHex64(settings.customRoot)) return settings.customRoot;
  if (connectedViewerPubkey && isHex64(connectedViewerPubkey)) return connectedViewerPubkey;
  return null;
}

function computeDesiredRoot(): { root: string; mode: RootMode } {
  const settings = loadSocialGraphSettings();
  if (settings.customRoot && isHex64(settings.customRoot)) {
    return { root: settings.customRoot, mode: "custom" };
  }
  if (connectedViewerPubkey && isHex64(connectedViewerPubkey)) {
    return {
      root: connectedViewerPubkey,
      mode: connectedViewerSource === "local" ? "local" : "nip07",
    };
  }
  return { root: NO_ROOT, mode: "none" };
}

function hasActivePerspective(): boolean {
  return rootMode !== "none" && graphInstance?.getRoot() === requestedRoot;
}

function buildStats(): SocialGraphStats {
  if (cachedStats && cachedStatsVersion === stateVersion) return cachedStats;
  const localFollows = loadFollows();
  const localMutes = loadMutes();
  const g = graphInstance;
  const size = g
    ? g.size()
    : { users: 0, follows: 0, mutes: 0, sizeByDistance: {} as Record<number, number> };

  const distances: SocialGraphDistanceBucket[] = [];
  let reachable = 0;
  for (const [k, count] of Object.entries(hasActivePerspective() ? size.sizeByDistance : {})) {
    const d = Number(k);
    if (!Number.isInteger(d) || d < 0 || d >= UNKNOWN_FOLLOW_DISTANCE || count <= 0) continue;
    distances.push({ distance: d, count });
    reachable += count;
  }
  distances.sort((a, b) => a.distance - b.distance);

  const totalIdentities = g ? g.getInternalData().ids.size : 0;
  const unreachable = Math.max(0, totalIdentities - reachable);
  const activeRoot = g ? g.getRoot() : requestedRoot;
  const rootedAtViewer = hasActivePerspective();

  cachedStats = {
    loaded,
    loading,
    syncing,
    liveSubscribed: Boolean(liveRootSub?.connected && !liveRootSub.disposed),
    source: graphSource,
    root: rootedAtViewer ? activeRoot : null,
    rootedAtViewer,
    rootMode,
    viewerPubkey: connectedViewerPubkey,
    users: size.users,
    follows: size.follows,
    mutes: size.mutes,
    localFollowsCount: localFollows.length,
    localMutesCount: localMutes.length,
    distances,
    unreachable,
    lastSyncedAt,
    bundledCapturedAt: RECEIPT.source.graphCompletedAt * 1000,
    error: lastError,
  };
  cachedStatsVersion = stateVersion;
  return cachedStats;
}

/**
 * Nondelegated author authority (per `nostr-social-graph`'s `chooseTrustedAuthors`):
 * Only local pinned follows and (when rooted at viewer) the viewer + their direct
 * kind:3 follows receive trusted authority (e.g. for swarm health scrapes).
 * Muted pubkeys are always excluded; 2nd-hop follows never gain delegated authority.
 */
export function getTrustedAuthoritySet(): ReadonlySet<string> {
  const localFollows = loadFollows();
  const localMutes = loadMutes();
  const g = graphInstance;
  const rootedAtViewer = hasActivePerspective();
  const activeRoot = g ? g.getRoot() : requestedRoot;

  const directFollows = new Set<string>(localFollows);
  const mutedAuthors = new Set<string>(localMutes);

  if (g && rootedAtViewer && isHex64(activeRoot)) {
    for (const pk of g.getFollowedByUser(activeRoot)) {
      if (isHex64(pk)) directFollows.add(pk);
    }
    for (const pk of g.getMutedByUser(activeRoot)) {
      if (isHex64(pk)) mutedAuthors.add(pk);
    }
  }

  const authorityRoot =
    rootedAtViewer && isHex64(activeRoot)
      ? activeRoot
      : "0000000000000000000000000000000000000000000000000000000000000000";
  const eligible = new Set<string>(directFollows);
  if (rootedAtViewer && isHex64(activeRoot)) eligible.add(activeRoot);

  if (loadedSocialGraphModule) {
    return loadedSocialGraphModule.chooseTrustedAuthors({
      rootPubkey: authorityRoot,
      eligibleAuthors: eligible,
      directFollows,
      mutedAuthors,
    });
  }

  // Lightweight identical pre-load fallback before the async chunk arrives.
  const out = new Set<string>();
  for (const pk of eligible) {
    if (pk === authorityRoot || (directFollows.has(pk) && !mutedAuthors.has(pk))) {
      out.add(pk);
    }
  }
  return out;
}

export function getSocialGraphSnapshot(): SocialGraphSnapshot {
  ensureWindowListeners();
  if (cachedSnapshot) return cachedSnapshot;
  const localFollows = loadFollows();
  const localMutes = loadMutes();
  const settings = loadSocialGraphSettings();
  const stats = buildStats();
  const trustedAuthorities = getTrustedAuthoritySet();
  cachedSnapshot = {
    version: stateVersion,
    stats,
    settings,
    localFollows,
    localMutes,
    trustedAuthorities,
  };
  return cachedSnapshot;
}

export function subscribeSocialGraph(listener: () => void): () => void {
  ensureWindowListeners();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Reactive React hook bound to the Nostr Social Graph + local WoT follows/mutes. */
export function useSocialGraph(): SocialGraphSnapshot {
  useEffect(() => {
    void warmSocialGraph();
  }, []);
  return useSyncExternalStore(
    subscribeSocialGraph,
    getSocialGraphSnapshot,
    getSocialGraphSnapshot,
  );
}

// ---------------------------------------------------------------------------
// Query API
// ---------------------------------------------------------------------------

/** Compute the full SocialRelation for a pubkey against the active graph + local WoT. */
export function getSocialRelation(rawPubkey: string | null | undefined): SocialRelation {
  const pubkey = normalizeHexPubkey(rawPubkey) ?? "";
  const localFollows = loadFollows();
  const localMutes = loadMutes();
  const isLocalFollow = Boolean(pubkey && localFollows.includes(pubkey));
  const isLocalMute = Boolean(pubkey && localMutes.includes(pubkey));

  const g = graphInstance;
  const rootedAtViewer = hasActivePerspective();
  const activeRoot = g ? g.getRoot() : requestedRoot;

  let graphDistance: number | null = null;
  let followedByFriends: string[] = [];
  let followerCount = 0;
  let followingCount = 0;
  let mutedByFriendsCount = 0;
  let isGraphFollow = false;
  let isGraphMute = false;
  let graphOvermuted = false;

  if (g && pubkey) {
    followerCount = g.followerCount(pubkey);
    followingCount = g.getFollowedByUser(pubkey).size;
  }
  if (g && pubkey && rootedAtViewer) {
    const rawDist = g.getFollowDistance(pubkey);
    graphDistance = rawDist < UNKNOWN_FOLLOW_DISTANCE ? rawDist : null;
    const friends = g.followedByFriends(pubkey);
    if (friends.size > 0) {
      followedByFriends = [...friends].filter(isHex64).sort();
    }
    mutedByFriendsCount = g.mutedByFriendsCount(pubkey);
    isGraphFollow = g.isFollowing(activeRoot, pubkey);
    isGraphMute = g.isMuting(activeRoot, pubkey);
    graphOvermuted = g.isOvermuted(pubkey);
  }

  const isMuted = isLocalMute || isGraphMute;
  const isSelf =
    Boolean(pubkey) &&
    ((connectedViewerPubkey !== null && pubkey === connectedViewerPubkey) ||
      (rootedAtViewer && pubkey === activeRoot));
  const isFollowed = !isMuted && (isLocalFollow || isGraphFollow);

  let distance: number | null;
  if (isSelf) {
    distance = 0;
  } else if (isFollowed) {
    distance = 1;
  } else {
    distance = graphDistance;
  }

  // Direct follows (local or viewer kind:3) and self are never flagged overmuted.
  const isOvermuted = !isSelf && !isFollowed && !isMuted && graphOvermuted;
  const isTrustedAuthority = !isMuted && (isSelf || isLocalFollow || isGraphFollow);

  const badgeState = resolveSocialBadgeState({
    distance,
    followedByFriendsCount: followedByFriends.length,
    muted: isMuted,
    overmuted: isOvermuted,
  });

  const description = describeSocialRelation({
    isViewer: pubkey === connectedViewerPubkey,
    distance,
    followedByFriendsCount: followedByFriends.length,
    muted: isMuted,
    overmuted: isOvermuted,
    isLocalFollow,
    isGraphFollow,
    rootedAtViewer,
  });

  return {
    pubkey,
    isViewer: pubkey === connectedViewerPubkey,
    distance,
    graphDistance,
    followedByFriends,
    followedByFriendsCount: followedByFriends.length,
    followerCount,
    followingCount,
    mutedByFriendsCount,
    isLocalFollow,
    isGraphFollow,
    isFollowed,
    isMuted,
    isOvermuted,
    isTrustedAuthority,
    rootedAtViewer,
    badgeState,
    description,
  };
}

/** True when a pubkey should be hidden by local mutes, graph mutes, or overmute protection. */
export function shouldHideAuthor(rawPubkey: string | null | undefined): boolean {
  const pubkey = normalizeHexPubkey(rawPubkey);
  if (!pubkey) return false;
  const rel = getSocialRelation(pubkey);
  if (rel.isMuted) return true;
  const settings = loadSocialGraphSettings();
  if (settings.hideOvermuted && rel.isOvermuted) return true;
  return false;
}

/** True when a pubkey lies within `maxDistance` hops (inclusive) of the active graph / local WoT. */
export function isWithinFollowDistance(
  rawPubkey: string | null | undefined,
  maxDistance: number,
): boolean {
  const rel = getSocialRelation(rawPubkey);
  if (rel.isMuted) return false;
  if (rel.distance === null) return false;
  return rel.distance <= maxDistance;
}

/** Get the set of users followed by `pubkey` in the loaded graph (plus local follows if self). */
export function getUserFollowsFromGraph(rawPubkey: string | null | undefined): string[] {
  const pubkey = normalizeHexPubkey(rawPubkey);
  if (!pubkey || !graphInstance) return [];
  return [...graphInstance.getFollowedByUser(pubkey)].filter(isHex64).sort();
}

/** Get known followers of `pubkey` in the loaded graph, closest follow-distance first. */
export function getUserFollowersFromGraph(
  rawPubkey: string | null | undefined,
  limit = 64,
): string[] {
  const pubkey = normalizeHexPubkey(rawPubkey);
  if (!pubkey || !graphInstance) return [];
  const g = graphInstance;
  const ranked = hasActivePerspective();
  return [...g.getFollowersByUser(pubkey)]
    .filter(isHex64)
    .sort((a, b) => (ranked ? g.getFollowDistance(a) - g.getFollowDistance(b) : 0) || a.localeCompare(b))
    .slice(0, limit);
}

/** Direct access to the loaded SocialGraph instance (or null before load completes). */
export function getLoadedSocialGraph(): SocialGraph | null {
  return graphInstance;
}

// ---------------------------------------------------------------------------
// Persistence & Bootstrap
// ---------------------------------------------------------------------------

function schedulePersist(): void {
  if (!persistenceAllowed || untouchedFallback || bootstrapAbort) return;
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void persistNow();
  }, SAVE_DEBOUNCE_MS);
}

async function persistNow(): Promise<void> {
  if (!graphInstance || !persistenceAllowed || untouchedFallback || bootstrapAbort) return;
  try {
    const bytes = await graphInstance.toBinary();
    if (bytes.byteLength > MAX_STORED_SNAPSHOT_BYTES) return;
    await writeStoredSnapshotRecord({
      key: SOCIAL_GRAPH_SNAPSHOT_KEY,
      root: graphInstance.getRoot(),
      source: graphSource === "empty" ? "indexeddb" : graphSource,
      syncedAt: lastSyncedAt ?? Date.now(),
      bytes,
    });
  } catch {
    /* IndexedDB may be unavailable in private browsing */
  }
}

function recordForBootstrapReplay(event: Event): void {
  if (!bootstrapReplayEvents || !bootstrapAbort || bootstrapAbort.signal.aborted) return;
  const approxUnits = event.content.length + event.tags.length * 96 + 256;
  if (
    bootstrapReplayEvents.length >= MAX_REPLAY_EVENTS ||
    bootstrapReplayUnits + approxUnits > MAX_REPLAY_CODE_UNITS
  ) {
    bootstrapReplayEvents = null;
    bootstrapAbort.abort();
    return;
  }
  bootstrapReplayEvents.push(event);
  bootstrapReplayUnits += approxUnits;
}

async function loadBundledVerifiedSnapshot(): Promise<SocialGraph | null> {
  if (typeof fetch === "undefined") return null;
  try {
    const [res, { verifyMobileGraphSnapshot }] = await Promise.all([
      fetch(socialGraphBinUrl, { cache: "force-cache" }),
      import("nostr-social-graph/mobileGraphSnapshot"),
    ]);
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    return await verifyMobileGraphSnapshot(bytes, RECEIPT);
  } catch {
    return null;
  }
}

function startFreshHashtreeUpgrade(embeddedGraph: SocialGraph): void {
  if (isOnionOrigin() || !allowPublicSocialRelays()) return;
  const settings = loadSocialGraphSettings();
  if (!settings.publicGraphSnapshot) return;

  bootstrapAbort?.abort();
  const controller = new AbortController();
  bootstrapAbort = controller;
  bootstrapReplayEvents = [];
  bootstrapReplayUnits = 0;

  void (async () => {
    try {
      const { loadGraphBootstrap } = await import("nostr-social-graph/publicGraphSync");
      const fresh = await loadGraphBootstrap({
        root: SNAPSHOT_ROOT,
        signal: controller.signal,
      });
      if (controller.signal.aborted || graphInstance !== embeddedGraph) return;

      const replay = bootstrapReplayEvents ?? [];
      if (replay.length > 0) {
        fresh.handleEvent(replay as unknown as SocialGraphEvent[], true);
      }

      const desired = computeDesiredRoot();
      if (fresh.getRoot() !== desired.root) {
        await fresh.setRoot(desired.root);
      }
      if (controller.signal.aborted || graphInstance !== embeddedGraph) return;

      graphInstance = fresh;
      graphSource = "signed-snapshot";
      untouchedFallback = false;
      lastSyncedAt = Date.now();
      bootstrapAbort = null;
      bootstrapReplayEvents = null;
      notify();
      await persistNow();
    } catch {
      /* Keep bundled snapshot when signed Hashtree seed is unreachable */
    } finally {
      if (bootstrapAbort === controller) {
        bootstrapAbort = null;
        bootstrapReplayEvents = null;
      }
    }
  })();
}

async function startBackgroundCatchup(): Promise<void> {
  stopCatchup?.();
  stopCatchup = null;

  if (isOnionOrigin() || !isTabActive() || !allowPublicSocialRelays()) return;
  const settings = loadSocialGraphSettings();
  if (!settings.relayGraphSync || !graphInstance) return;

  try {
    const { startGraphSync } = await import("nostr-social-graph/publicGraphSync");
    if (isOnionOrigin() || !isTabActive() || !allowPublicSocialRelays() || !loadSocialGraphSettings().relayGraphSync || !graphInstance) return;
    stopCatchup = startGraphSync({
      getGraph: () => graphInstance!,
      relays: [...PUBLIC_GRAPH_SYNC_RELAYS],
      intervalMs: 30 * 60_000,
      maxAuthors: 100,
      maxBytes: 512 * 1024,
      onEvent: (ev) => {
        const event = ev as unknown as Event;
        untouchedFallback = false;
        recordForBootstrapReplay(event);
        graphInstance?.handleEvent(ev, true);
      },
      onChange: () => {
        lastSyncedAt = Date.now();
        notify();
        schedulePersist();
      },
      onError: () => {
        /* Transient relay failures are non-fatal */
      },
    });
  } catch {
    /* Catch-up unavailable */
  }
}

async function activateDesiredRoot(): Promise<void> {
  if (!graphInstance) return;
  if (rootActivationPromise) return rootActivationPromise;

  rootActivationPromise = (async () => {
    while (graphInstance) {
      const { root, mode } = computeDesiredRoot();
      requestedRoot = root;
      rootMode = mode;
      if (graphInstance.getRoot() !== root) {
        await graphInstance.setRoot(root);
      }
      const next = computeDesiredRoot();
      if (next.root === root && next.mode === mode) {
        notify();
        return;
      }
    }
  })().finally(() => {
    rootActivationPromise = null;
  });

  return rootActivationPromise;
}

async function createInitialSocialGraph(): Promise<SocialGraph> {
  loading = true;
  lastError = null;
  notify();

  const { SocialGraph } = await loadSocialGraphModule();
  let maySeedFresh = true;
  const stored = await readStoredSnapshot().catch(() => {
    maySeedFresh = false;
    return null;
  });
  if (stored) maySeedFresh = false;

  const storedBytes = stored ? extractRecordBytes(stored) : null;
  if (storedBytes && storedBytes.byteLength <= MAX_STORED_SNAPSHOT_BYTES) {
    try {
      const restored = await SocialGraph.fromBinary(computeDesiredRoot().root, storedBytes);
      if (restored.size().users > 0) {
        graphSource = stored?.source ?? "indexeddb";
        lastSyncedAt = typeof stored?.syncedAt === "number" ? stored.syncedAt : null;
        persistenceAllowed = true;
        untouchedFallback = false;
        return restored;
      }
    } catch {
      /* Corrupt/newer retained cache: do not overwrite it with fallback */
    }
  }

  persistenceAllowed = maySeedFresh;
  untouchedFallback = true;

  const bundled = await loadBundledVerifiedSnapshot();
  if (bundled) {
    graphSource = "bundled";
    lastSyncedAt = RECEIPT.source.graphCompletedAt * 1000;
    return bundled;
  }

  graphSource = "empty";
  return new SocialGraph(computeDesiredRoot().root);
}

/** Warm the social graph asynchronously (idempotent, never blocks initial render). */
export async function warmSocialGraph(): Promise<SocialGraph> {
  ensureWindowListeners();
  if (graphInstance) return graphInstance;
  if (!loadPromise) {
    loadPromise = createInitialSocialGraph()
      .then(async (graph) => {
        graphInstance = graph;
        loaded = true;
        loading = false;
        await activateDesiredRoot();
        if (graphSource === "bundled" && persistenceAllowed) {
          startFreshHashtreeUpgrade(graph);
        }
        await startBackgroundCatchup();
        // Start persistent live subscription + initial lookup for the active user / root.
        void ensureLiveRootSubscription();
        return graph;
      })
      .catch(async (err) => {
        loading = false;
        lastError = err instanceof Error ? err.message : String(err);
        const { SocialGraph } = await loadSocialGraphModule();
        const fallback = new SocialGraph(computeDesiredRoot().root);
        graphInstance = fallback;
        await activateDesiredRoot();
        loaded = true;
        notify();
        return fallback;
      })
      .finally(() => {
        loadPromise = null;
      });
  }
  return loadPromise;
}

// ---------------------------------------------------------------------------
// Live Relay Ingestion (kind 3, 10000, 1984, 5)
// ---------------------------------------------------------------------------

function readRelaysForSocial(): string[] {
  const configured = loadRelays();
  if (!allowPublicSocialRelays(configured)) return configured;
  return [...new Set([...PUBLIC_SOCIAL_READ_RELAYS, ...configured])];
}

function ingestVerifiedEvents(events: Event[]): number {
  if (!graphInstance || events.length === 0) return 0;
  const valid: Event[] = [];
  for (const ev of events) {
    if (!ev || !SOCIAL_GRAPH_KINDS.has(ev.kind)) continue;
    if (!verifySignedEvent(ev)) continue;
    valid.push(ev);
    recordForBootstrapReplay(ev);
  }
  if (valid.length === 0) return 0;
  const changed = graphInstance.handleEvent(valid as unknown as SocialGraphEvent[], true);
  if (changed) {
    untouchedFallback = false;
    lastSyncedAt = Date.now();
    schedulePersist();
    notify();
  }
  return valid.length;
}

/** Feed a verified Nostr event (kind 3, 10000, 1984, or 5) into the social graph. */
export function observeSocialGraphEvent(event: Event | null | undefined): boolean {
  if (!event || !SOCIAL_GRAPH_KINDS.has(event.kind)) return false;
  if (!verifySignedEvent(event)) return false;
  if (!graphInstance) {
    void warmSocialGraph().then(() => {
      ingestVerifiedEvents([event]);
    });
    return false;
  }
  recordForBootstrapReplay(event);
  const changed = graphInstance.handleEvent(event as unknown as SocialGraphEvent[], true);
  if (changed) {
    untouchedFallback = false;
    lastSyncedAt = Date.now();
    schedulePersist();
    notify();
  }
  return changed;
}

async function backfillMissingSecondHop(
  pubkey: string,
  relays: string[],
  socketFactory?: RelaySocketFactory,
): Promise<number> {
  if (!graphInstance || relays.length === 0) return 0;
  const direct = [...graphInstance.getFollowedByUser(pubkey)].filter(isHex64);
  const missingSecondHop = direct
    .filter((pk) => graphInstance!.getFollowListCreatedAt(pk) === undefined)
    .slice(0, MAX_SECOND_HOP_FETCH);
  if (missingSecondHop.length === 0) return 0;

  const pool = new RelayPool(relays, { timeoutMs: 7000, socketFactory });
  try {
    try {
      await pool.connect();
    } catch {
      /* partial relay connect ok */
    }
    if (pool.connectedRelays.length === 0) return 0;
    const secondHopEvents = await pool.query({
      kinds: [3, 10000],
      authors: missingSecondHop,
      limit: missingSecondHop.length * 2,
    });
    return ingestVerifiedEvents(secondHopEvents);
  } finally {
    pool.close();
  }
}

function scheduleSecondHopBackfill(
  pubkey: string,
  relays: string[],
  socketFactory?: RelaySocketFactory,
): void {
  if (liveBackfillTimer) clearTimeout(liveBackfillTimer);
  liveBackfillTimer = setTimeout(() => {
    liveBackfillTimer = null;
    void backfillMissingSecondHop(pubkey, relays, socketFactory);
  }, 400);
}

function stopLiveRootSubscription(): void {
  if (liveReconnectTimer) {
    clearTimeout(liveReconnectTimer);
    liveReconnectTimer = null;
  }
  if (liveBackfillTimer) {
    clearTimeout(liveBackfillTimer);
    liveBackfillTimer = null;
  }
  if (liveRootSub) {
    liveRootSub.disposed = true;
    liveRootSub.connecting = false;
    try {
      liveRootSub.sub?.close();
    } catch {
      /* ignore */
    }
    liveRootSub.pool?.close();
    liveRootSub = null;
    notify();
  }
}

function scheduleLiveReconnect(): void {
  if (liveReconnectTimer) return;
  const delay = Math.min(
    LIVE_RECONNECT_MAX_MS,
    LIVE_RECONNECT_BASE_MS * Math.pow(2, Math.min(liveReconnectAttempts, 4)),
  );
  liveReconnectAttempts += 1;
  liveReconnectTimer = setTimeout(() => {
    liveReconnectTimer = null;
    void ensureLiveRootSubscription();
  }, delay);
}

/**
 * Subscribe persistently to a pubkey's own kind 3 (follows), kind 10000 (mutes),
 * kind 1984 (reports), and kind 5 (deletions). Receives the latest lists on
 * start AND streams live updates straight into SocialGraph whenever the user
 * edits their follow/mute list in any Nostr client.
 */
export async function startLiveRootSubscription(
  rawPubkey: string,
  options: { relays?: string[]; socketFactory?: RelaySocketFactory } = {},
): Promise<{ close: () => void; connectedRelays: string[] }> {
  const pubkey = normalizeHexPubkey(rawPubkey);
  if (!pubkey) return { close: () => {}, connectedRelays: [] };

  const relays = options.relays ?? readRelaysForSocial();
  const relaysKey = JSON.stringify(relays);

  if (
    liveRootSub &&
    !liveRootSub.disposed &&
    liveRootSub.pubkey === pubkey &&
    liveRootSub.relaysKey === relaysKey &&
    (liveRootSub.connected || liveRootSub.connecting)
  ) {
    return {
      close: () => stopLiveRootSubscription(),
      connectedRelays: liveRootSub.pool?.connectedRelays ?? [],
    };
  }

  stopLiveRootSubscription();
  if (relays.length === 0) return { close: () => {}, connectedRelays: [] };

  const state: LiveRootSubscriptionState = {
    pubkey,
    relaysKey,
    pool: null,
    sub: null,
    connecting: true,
    connected: false,
    disposed: false,
  };
  liveRootSub = state;

  await warmSocialGraph();
  if (state.disposed || liveRootSub !== state) {
    return { close: () => {}, connectedRelays: [] };
  }

  const pool = new RelayPool(relays, {
    timeoutMs: 7000,
    socketFactory: options.socketFactory,
  });
  state.pool = pool;

  try {
    await pool.connect();
  } catch {
    /* partial relay connect ok */
  }

  if (state.disposed || liveRootSub !== state) {
    pool.close();
    return { close: () => {}, connectedRelays: [] };
  }

  state.connecting = false;

  if (pool.connectedRelays.length === 0) {
    pool.close();
    state.disposed = true;
    if (liveRootSub === state) liveRootSub = null;
    if (!options.socketFactory) scheduleLiveReconnect();
    notify();
    return { close: () => {}, connectedRelays: [] };
  }

  liveReconnectAttempts = 0;
  state.connected = true;
  state.sub = pool.subscribe(
    { kinds: [3, 10000, 1984, 5], authors: [pubkey] },
    {
      onEvent: (ev) => {
        if (state.disposed) return;
        const applied = ingestVerifiedEvents([ev]);
        if (applied > 0) {
          void activateDesiredRoot();
          if (ev.kind === 3) {
            scheduleSecondHopBackfill(pubkey, relays, options.socketFactory);
          }
        }
      },
      onAllEose: () => {
        if (state.disposed) return;
        fetchedRootSocial.add(pubkey);
        void activateDesiredRoot();
        scheduleSecondHopBackfill(pubkey, relays, options.socketFactory);
      },
      onDisconnect: () => {
        if (state.disposed) return;
        state.connected = false;
        notify();
        if (!options.socketFactory) scheduleLiveReconnect();
      },
    },
  );
  notify();

  return {
    close: () => {
      if (liveRootSub === state) stopLiveRootSubscription();
      else {
        state.disposed = true;
        state.sub?.close();
        pool.close();
      }
    },
    connectedRelays: pool.connectedRelays,
  };
}

async function ensureLiveRootSubscription(): Promise<void> {
  const pubkey = getTrackedOwnPubkey();
  if (!pubkey || !isTabActive()) {
    stopLiveRootSubscription();
    return;
  }
  await startLiveRootSubscription(pubkey);
}

/** Fetch a root pubkey's kind:3 + kind:10000 and bounded 2nd-hop kind:3 lists. */
export async function fetchRootSocialLists(
  rawPubkey: string,
  options: { force?: boolean } = {},
): Promise<number> {
  const pubkey = normalizeHexPubkey(rawPubkey);
  if (!pubkey) return 0;
  if (!options.force && fetchedRootSocial.has(pubkey)) return 0;
  fetchedRootSocial.add(pubkey);

  await warmSocialGraph();
  const relays = readRelaysForSocial();
  if (relays.length === 0) return 0;

  const pool = new RelayPool(relays, { timeoutMs: 7000 });
  let ingested = 0;
  try {
    try {
      await pool.connect();
    } catch {
      /* partial relay connect ok */
    }
    if (pool.connectedRelays.length === 0) return 0;

    const rootEvents = await pool.query({
      kinds: [3, 10000],
      authors: [pubkey],
      limit: 8,
    });
    ingested += ingestVerifiedEvents(rootEvents);

    // Also pull NIP-56 reports & deletions from configured relays if present
    const reports = await pool.query({
      kinds: [1984, 5],
      authors: [pubkey],
      limit: 64,
    });
    ingested += ingestVerifiedEvents(reports);

    // Bounded 2nd-hop backfill for direct follows missing a follow list in the graph
    ingested += await backfillMissingSecondHop(pubkey, relays);

    await activateDesiredRoot();
  } finally {
    pool.close();
  }
  return ingested;
}

/** Fetch live kind:3 follows + bounded confirmed followers when visiting `/p/:id`. */
export async function fetchProfileSocial(rawPubkey: string): Promise<number> {
  const pubkey = normalizeHexPubkey(rawPubkey);
  if (!pubkey) return 0;
  if (fetchedProfileSocial.has(pubkey) || inFlightProfileSocial.has(pubkey)) return 0;
  inFlightProfileSocial.add(pubkey);

  await warmSocialGraph();
  const relays = readRelaysForSocial();
  if (relays.length === 0) {
    inFlightProfileSocial.delete(pubkey);
    return 0;
  }

  const pool = new RelayPool(relays, { timeoutMs: 6000 });
  let ingested = 0;
  try {
    try {
      await pool.connect();
    } catch {
      /* partial connect ok */
    }
    if (pool.connectedRelays.length === 0) return 0;

    const ownEvents = await pool.query({
      kinds: [3, 10000],
      authors: [pubkey],
      limit: 4,
    });
    ingested += ingestVerifiedEvents(ownEvents);

    // Bounded inbound follower probe: fetch #p kind:3 candidates, then verify
    // their latest author kind:3 so older unfollows never resurrect.
    const inbound = await pool.query({
      kinds: [3],
      "#p": [pubkey],
      limit: MAX_INBOUND_FOLLOWERS,
    });
    const candidates = [
      ...new Set(
        inbound
          .map((e) => e.pubkey?.toLowerCase())
          .filter((pk): pk is string => isHex64(pk) && pk !== pubkey),
      ),
    ].slice(0, MAX_INBOUND_FOLLOWERS);

    if (candidates.length > 0) {
      const latestLists = await pool.query({
        kinds: [3],
        authors: candidates,
        limit: candidates.length * 2,
      });
      ingested += ingestVerifiedEvents(latestLists);
    }

    fetchedProfileSocial.add(pubkey);
  } finally {
    inFlightProfileSocial.delete(pubkey);
    pool.close();
  }
  return ingested;
}

// ---------------------------------------------------------------------------
// Viewer Identity, Settings & Maintenance Operations
// ---------------------------------------------------------------------------

/**
 * Report the currently connected Nostr identity (NIP-07 or explicitly imported
 * local key, or null for anonymous / pristine auto-generated local keys).
 * Starts a persistent live kind-3/10000/1984/5 subscription immediately.
 */
export function setSocialGraphViewer(
  viewerPubkey: string | null,
  source: "nip07" | "local" = "nip07",
): void {
  const normalized = normalizeHexPubkey(viewerPubkey);
  const nextSource = normalized ? source : null;
  if (normalized === connectedViewerPubkey && nextSource === connectedViewerSource) return;
  connectedViewerPubkey = normalized;
  connectedViewerSource = nextSource;
  notify();

  void ensureLiveRootSubscription();
  if (graphInstance) {
    void activateDesiredRoot();
  }
}

async function reconcileRootAndSync(): Promise<void> {
  const settings = loadSocialGraphSettings();
  void ensureLiveRootSubscription();
  if (graphInstance) {
    await activateDesiredRoot();
    if (!isOnionOrigin() && settings.relayGraphSync && allowPublicSocialRelays()) {
      if (!stopCatchup) await startBackgroundCatchup();
    } else {
      stopCatchup?.();
      stopCatchup = null;
    }
  }
}

export function setCustomSocialGraphRoot(rawPubkeyOrNpub: string | null): SocialGraphSettings {
  const normalized = rawPubkeyOrNpub ? normalizeHexPubkey(rawPubkeyOrNpub) : null;
  if (rawPubkeyOrNpub && !normalized) {
    throw new Error("expected npub1… or 64-hex pubkey");
  }
  return saveSocialGraphSettings({ customRoot: normalized });
}

/** Toggle local follow and reflect immediately across the app. */
export function toggleLocalFollow(rawPubkey: string): boolean {
  const pubkey = normalizeHexPubkey(rawPubkey);
  if (!pubkey) return false;
  const current = loadFollows();
  const exists = current.includes(pubkey);
  const next = exists ? current.filter((p) => p !== pubkey) : [...current, pubkey];
  saveFollows(next);
  return !exists;
}

/** Toggle local mute and reflect immediately across the app. */
export function toggleLocalMute(rawPubkey: string): boolean {
  const pubkey = normalizeHexPubkey(rawPubkey);
  if (!pubkey) return false;
  const current = loadMutes();
  const exists = current.includes(pubkey);
  const next = exists ? current.filter((p) => p !== pubkey) : [...current, pubkey];
  saveMutes(next);
  return !exists;
}

/** Trigger an immediate sync: fetch active root lists + one-shot NIP-77 catch-up. */
export async function syncSocialGraphNow(): Promise<{
  appliedEvents: number;
  error: string | null;
}> {
  if (syncing) return { appliedEvents: 0, error: null };
  syncing = true;
  lastError = null;
  notify();

  let appliedEvents = 0;
  try {
    const graph = await warmSocialGraph();
    const activeRoot = getTrackedOwnPubkey();
    if (activeRoot) appliedEvents += await fetchRootSocialLists(activeRoot, { force: true });
    void ensureLiveRootSubscription();

    if (!isOnionOrigin() && loadSocialGraphSettings().relayGraphSync && allowPublicSocialRelays()) {
      const { syncGraphLists } = await import("nostr-social-graph/publicGraphSync");
      const stats = await syncGraphLists({
        graph,
        relays: [...PUBLIC_GRAPH_SYNC_RELAYS],
        maxAuthors: 500,
        maxBytes: 2 * 1024 * 1024,
        onEvent: (ev) => {
          untouchedFallback = false;
          recordForBootstrapReplay(ev as unknown as Event);
        },
        onChange: () => {
          lastSyncedAt = Date.now();
          notify();
        },
      });
      appliedEvents += stats.appliedEvents;
    }

    lastSyncedAt = Date.now();
    await persistNow();
    return { appliedEvents, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    lastError = message;
    return { appliedEvents, error: message };
  } finally {
    syncing = false;
    notify();
  }
}

export async function recalculateSocialGraph(): Promise<void> {
  const graph = await warmSocialGraph();
  await graph.recalculateFollowDistances(5000, Number.MAX_SAFE_INTEGER, () => {});
  notify();
  schedulePersist();
}

export async function exportSocialGraphBinary(): Promise<Uint8Array> {
  const graph = await warmSocialGraph();
  return graph.toBinary();
}

export async function importSocialGraphBinary(bytes: Uint8Array): Promise<SocialGraphStats> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new Error("Empty social graph file");
  }
  if (bytes.byteLength > MAX_STORED_SNAPSHOT_BYTES) {
    throw new Error("Social graph file exceeds 16 MiB limit");
  }
  const { SocialGraph } = await loadSocialGraphModule();
  const desired = computeDesiredRoot();
  const imported = await SocialGraph.fromBinary(desired.root, bytes);
  if (imported.size().users === 0) {
    throw new Error("Social graph file contains no users");
  }
  bootstrapAbort?.abort();
  bootstrapAbort = null;
  bootstrapReplayEvents = null;

  graphInstance = imported;
  loaded = true;
  graphSource = "imported";
  persistenceAllowed = true;
  untouchedFallback = false;
  lastSyncedAt = Date.now();
  lastError = null;
  await activateDesiredRoot();
  await persistNow();
  return buildStats();
}

export async function resetSocialGraphToBundled(): Promise<SocialGraphStats> {
  bootstrapAbort?.abort();
  bootstrapAbort = null;
  bootstrapReplayEvents = null;

  await clearStoredSnapshot().catch(() => {});
  const { SocialGraph } = await loadSocialGraphModule();
  const bundled = await loadBundledVerifiedSnapshot();
  const desired = computeDesiredRoot();
  const next = bundled ?? new SocialGraph(desired.root);
  if (next.getRoot() !== desired.root) {
    await next.setRoot(desired.root);
  }
  graphInstance = next;
  loaded = true;
  graphSource = bundled ? "bundled" : "empty";
  persistenceAllowed = true;
  untouchedFallback = true;
  lastSyncedAt = bundled ? RECEIPT.source.graphCompletedAt * 1000 : null;
  lastError = null;
  fetchedRootSocial.clear();
  fetchedProfileSocial.clear();
  notify();
  return buildStats();
}

/** Test-only helper to install a deterministic in-memory SocialGraph instance. */
export function __setSocialGraphForTest(
  graph: SocialGraph | null,
  options: {
    source?: SocialGraphSource;
    nip07Pubkey?: string | null;
    rootMode?: RootMode;
  } = {},
): void {
  stopCatchup?.();
  stopCatchup = null;
  stopLiveRootSubscription();
  bootstrapAbort?.abort();
  bootstrapAbort = null;
  bootstrapReplayEvents = null;
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  graphInstance = graph;
  loaded = Boolean(graph);
  loading = false;
  syncing = false;
  graphSource = options.source ?? (graph ? "bundled" : "empty");
  connectedViewerPubkey = options.nip07Pubkey ?? null;
  connectedViewerSource = options.nip07Pubkey
    ? options.rootMode === "local"
      ? "local"
      : "nip07"
    : null;
  rootMode = options.rootMode ?? (options.nip07Pubkey ? "nip07" : "none");
  requestedRoot = graph?.getRoot() ?? NO_ROOT;
  lastError = null;
  fetchedRootSocial.clear();
  fetchedProfileSocial.clear();
  notify();
}
