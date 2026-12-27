/**
 * Reactive batched kind:0 profile store (display name, avatar picture, nip05)
 * with localStorage SWR persistence + lazy bundled `nostr-social-graph`
 * profileData.json fallback.
 *
 * Components call `useProfile(pubkey)` (or `useProfileName(pubkey)`) to render
 * a user's avatar, display name, and `SocialDistanceBadge`. Missing pubkeys are
 * coalesced into batched NIP-01 `{ kinds: [0], authors }` queries with strict
 * Schnorr signature verification and Tor `.onion` relay isolation.
 */
import { useEffect, useSyncExternalStore } from "react";
import type { Event } from "nostr-tools";
import { RelayPool, verifySignedEvent } from "@nostrface/core";
import bundledProfileDataUrl from "nostr-social-graph/data/profileData.json?url";
import { allowPublicSocialRelays, isOnionOrigin, loadRelays } from "./store";
import { isTabActive } from "./tabActivity";

const STORAGE_KEY = "openweights:profiles:v2";
const PROFILE_TTL_MS = 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 10 * 60 * 1000;
const MAX_STORED_ENTRIES = 512;
const BATCH_DELAY_MS = 40;
const MAX_BATCH_AUTHORS = 64;

export interface ProfileMeta {
  name: string | null;
  picture: string | null;
  nip05: string | null;
}

interface CachedProfileEntry extends ProfileMeta {
  createdAt: number;
  fetchedAt: number;
}

const PUBLIC_PROFILE_RELAYS = [
  "wss://purplepag.es",
  "wss://relay.damus.io",
  "wss://relay.primal.net",
  "wss://relay.nos.social",
] as const;

const memoryCache = new Map<string, CachedProfileEntry>();
const bundledProfiles = new Map<string, ProfileMeta>();
const pendingQueue = new Set<string>();
const inFlight = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
let hydratedFromStorage = false;
let bundledLoadStarted = false;
let batchTimer: ReturnType<typeof setTimeout> | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function isHex64(value: string | null | undefined): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function normalize(pubkey: string | null | undefined): string | null {
  if (typeof pubkey !== "string") return null;
  const clean = pubkey.trim().toLowerCase();
  return isHex64(clean) ? clean : null;
}

function cleanText(value: unknown, maxLen = 80): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim().replace(/\s+/g, " ").slice(0, maxLen);
  return s.length > 0 ? s : null;
}

/** Validate and normalize an avatar URL (strictly `https://`, never javascript:/data:/http:). */
export function sanitizeAvatarUrl(raw: unknown, allowBareHost = false): string | null {
  if (typeof raw !== "string") return null;
  let candidate = raw.trim();
  if (!candidate || candidate.length > 512) return null;
  if (allowBareHost && !/^[a-z][a-z0-9+.-]*:/i.test(candidate)) {
    candidate = `https://${candidate.replace(/^\/+/, "")}`;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:") return null;
    if (!parsed.hostname || parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function notify(): void {
  version += 1;
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      /* isolate UI listener errors */
    }
  }
}

function hydrateStorageOnce(): void {
  if (hydratedFromStorage) return;
  hydratedFromStorage = true;
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, Partial<CachedProfileEntry>>;
    if (!parsed || typeof parsed !== "object") return;
    const now = Date.now();
    for (const [pk, entry] of Object.entries(parsed)) {
      if (!isHex64(pk) || !entry || typeof entry !== "object") continue;
      const hasData = Boolean(entry.name || entry.picture);
      const ttl = hasData ? PROFILE_TTL_MS : MISS_TTL_MS;
      if (typeof entry.fetchedAt !== "number" || now - entry.fetchedAt > ttl) continue;
      memoryCache.set(pk, {
        name: cleanText(entry.name),
        picture: sanitizeAvatarUrl(entry.picture),
        nip05: cleanText(entry.nip05, 120),
        createdAt: typeof entry.createdAt === "number" ? entry.createdAt : 0,
        fetchedAt: entry.fetchedAt,
      });
    }
  } catch {
    /* ignore malformed storage */
  }
}

/**
 * Lazily hydrate the bundled `nostr-social-graph` profile index (~19.5k Nostr
 * display names & avatar URLs) from a same-origin static asset so known graph
 * members resolve immediately even before relay kind:0 queries return.
 */
function ensureBundledProfilesLoaded(): void {
  if (bundledLoadStarted) return;
  if (typeof window === "undefined" || typeof fetch !== "function") return;
  if (!bundledProfileDataUrl || bundledProfileDataUrl.startsWith("data:")) return;
  // Never eagerly pull 1.88 MB profileData.json over Tor .onion, Save-Data, or background tabs
  const conn = (navigator as unknown as { connection?: { saveData?: boolean } }).connection;
  if (isOnionOrigin() || conn?.saveData || !isTabActive()) return;
  bundledLoadStarted = true;

  const startFetch = () => {
    if (!isTabActive()) {
      bundledLoadStarted = false;
      return;
    }
    void fetch(bundledProfileDataUrl)
      .then((res) => (res.ok ? res.json() : null))
      .then((rows: unknown) => {
        if (!Array.isArray(rows)) return;
        let added = 0;
        for (const row of rows) {
          if (!Array.isArray(row) || typeof row[0] !== "string") continue;
          const pk = normalize(row[0]);
          if (!pk) continue;
          const name = cleanText(row[1]);
          const nip05 = cleanText(row[2], 120);
          const picture = sanitizeAvatarUrl(row[3], true);
          if (!name && !picture) continue;
          bundledProfiles.set(pk, { name, picture, nip05 });
          added += 1;
        }
        if (added > 0) notify();
      })
      .catch(() => {
        /* offline or unavailable asset is fine */
      });
  };

  const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
  if (typeof ric === "function") {
    ric(startFetch, { timeout: 3500 });
  } else {
    window.setTimeout(startFetch, 1500);
  }
}

function schedulePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      const entries = [...memoryCache.entries()]
        .filter(([, v]) => v.name !== null || v.picture !== null)
        .sort((a, b) => b[1].fetchedAt - a[1].fetchedAt)
        .slice(0, MAX_STORED_ENTRIES);
      globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch {
      /* storage quota or unavailable */
    }
  }, 800);
}

/** Parse display_name/name, avatar picture, and nip05 from a kind:0 content string. */
export function extractProfileMeta(content: string): ProfileMeta {
  try {
    const data = JSON.parse(content) as Record<string, unknown>;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return { name: null, picture: null, nip05: null };
    }
    const name =
      cleanText(data.display_name) ??
      cleanText(data.displayName) ??
      cleanText(data.name) ??
      cleanText(data.username) ??
      cleanText(data.nickname);
    const picture = sanitizeAvatarUrl(data.picture) ?? sanitizeAvatarUrl(data.image);
    const nip05 = cleanText(data.nip05, 120);
    return { name, picture, nip05 };
  } catch {
    return { name: null, picture: null, nip05: null };
  }
}

/** Parse display_name / name cleanly from a kind:0 content string. */
export function extractProfileName(content: string): string | null {
  return extractProfileMeta(content).name;
}

/** Store known profile metadata (e.g. from kind:0 profile fetch). */
export function rememberProfile(
  rawPubkey: string,
  meta: Partial<ProfileMeta>,
  createdAt = 0,
): void {
  hydrateStorageOnce();
  const pk = normalize(rawPubkey);
  if (!pk) return;
  const cleanName = meta.name !== undefined ? cleanText(meta.name) : undefined;
  const cleanPicture = meta.picture !== undefined ? sanitizeAvatarUrl(meta.picture) : undefined;
  const cleanNip05 = meta.nip05 !== undefined ? cleanText(meta.nip05, 120) : undefined;

  const prev = memoryCache.get(pk);
  if (prev && createdAt > 0 && prev.createdAt > createdAt) return;

  const nextName = cleanName !== undefined ? (cleanName ?? prev?.name ?? null) : (prev?.name ?? null);
  const nextPicture =
    cleanPicture !== undefined ? (cleanPicture ?? prev?.picture ?? null) : (prev?.picture ?? null);
  const nextNip05 =
    cleanNip05 !== undefined ? (cleanNip05 ?? prev?.nip05 ?? null) : (prev?.nip05 ?? null);

  if (
    prev &&
    prev.name === nextName &&
    prev.picture === nextPicture &&
    prev.nip05 === nextNip05 &&
    prev.createdAt >= createdAt
  ) {
    return;
  }

  memoryCache.set(pk, {
    name: nextName,
    picture: nextPicture,
    nip05: nextNip05,
    createdAt: Math.max(createdAt, prev?.createdAt ?? 0),
    fetchedAt: Date.now(),
  });
  if (nextName || nextPicture) schedulePersist();
  notify();
}

/** Store a known profile name (compat wrapper for `rememberProfile`). */
export function rememberProfileName(
  rawPubkey: string,
  name: string | null,
  createdAt = 0,
): void {
  rememberProfile(rawPubkey, { name }, createdAt);
}

/** Ingest a verified kind:0 Nostr event into the profile store. */
export function observeProfileEvent(event: Event): boolean {
  hydrateStorageOnce();
  if (!event || event.kind !== 0 || !verifySignedEvent(event)) return false;
  const pk = normalize(event.pubkey);
  if (!pk) return false;
  const prev = memoryCache.get(pk);
  if (prev && prev.createdAt > event.created_at) return false;
  const meta = extractProfileMeta(event.content);
  memoryCache.set(pk, {
    ...meta,
    createdAt: event.created_at,
    fetchedAt: Date.now(),
  });
  if (meta.name || meta.picture) schedulePersist();
  notify();
  return true;
}

function needsFetch(pk: string): boolean {
  const entry = memoryCache.get(pk);
  if (!entry) return true;
  const ttl = entry.name || entry.picture ? PROFILE_TTL_MS : MISS_TTL_MS;
  return Date.now() - entry.fetchedAt > ttl;
}

function profileRelays(): string[] {
  const configured = loadRelays();
  if (!allowPublicSocialRelays(configured)) return configured;
  return [...new Set([...configured, ...PUBLIC_PROFILE_RELAYS])];
}

async function flushBatch(): Promise<void> {
  if (pendingQueue.size === 0) return;
  const batch: string[] = [];
  for (const pk of pendingQueue) {
    pendingQueue.delete(pk);
    if (inFlight.has(pk) || !needsFetch(pk)) continue;
    inFlight.add(pk);
    batch.push(pk);
    if (batch.length >= MAX_BATCH_AUTHORS) break;
  }
  if (pendingQueue.size > 0 && !batchTimer) {
    batchTimer = setTimeout(() => {
      batchTimer = null;
      void flushBatch();
    }, BATCH_DELAY_MS);
  }
  if (batch.length === 0) return;

  const relays = profileRelays();
  if (relays.length === 0) {
    for (const pk of batch) inFlight.delete(pk);
    return;
  }

  const pool = new RelayPool(relays, { timeoutMs: 4500 });
  try {
    try {
      await pool.connect();
    } catch {
      /* partial relay connect ok */
    }
    if (pool.connectedRelays.length === 0) return;

    const events = await pool.query({
      kinds: [0],
      authors: batch,
      limit: batch.length * 2,
    });

    const latestByAuthor = new Map<string, Event>();
    for (const ev of events) {
      if (ev.kind !== 0 || !verifySignedEvent(ev)) continue;
      const pk = normalize(ev.pubkey);
      if (!pk) continue;
      const prev = latestByAuthor.get(pk);
      if (!prev || ev.created_at > prev.created_at) latestByAuthor.set(pk, ev);
    }

    const now = Date.now();
    let changed = false;
    for (const pk of batch) {
      const ev = latestByAuthor.get(pk);
      const prev = memoryCache.get(pk);
      if (ev && (!prev || ev.created_at >= prev.createdAt)) {
        const meta = extractProfileMeta(ev.content);
        if (
          !prev ||
          prev.name !== meta.name ||
          prev.picture !== meta.picture ||
          prev.nip05 !== meta.nip05 ||
          prev.createdAt !== ev.created_at
        ) {
          changed = true;
        }
        memoryCache.set(pk, { ...meta, createdAt: ev.created_at, fetchedAt: now });
      } else if (!prev) {
        memoryCache.set(pk, { name: null, picture: null, nip05: null, createdAt: 0, fetchedAt: now });
      }
    }
    if (changed) {
      schedulePersist();
      notify();
    }
  } finally {
    for (const pk of batch) inFlight.delete(pk);
    pool.close();
  }
}

export function requestProfileName(rawPubkey: string | null | undefined): void {
  hydrateStorageOnce();
  ensureBundledProfilesLoaded();
  const pk = normalize(rawPubkey);
  if (!pk || inFlight.has(pk) || !needsFetch(pk)) return;
  pendingQueue.add(pk);
  if (!batchTimer) {
    batchTimer = setTimeout(() => {
      batchTimer = null;
      void flushBatch();
    }, BATCH_DELAY_MS);
  }
}

export function getCachedProfile(rawPubkey: string | null | undefined): ProfileMeta | null {
  hydrateStorageOnce();
  const pk = normalize(rawPubkey);
  if (!pk) return null;
  const live = memoryCache.get(pk);
  const bundled = bundledProfiles.get(pk);
  if (live && (live.name || live.picture || live.nip05)) {
    return {
      name: live.name ?? bundled?.name ?? null,
      picture: live.picture ?? bundled?.picture ?? null,
      nip05: live.nip05 ?? bundled?.nip05 ?? null,
    };
  }
  return bundled ?? null;
}

export function getCachedProfileName(rawPubkey: string | null | undefined): string | null {
  return getCachedProfile(rawPubkey)?.name ?? null;
}

function subscribeProfiles(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getProfilesVersion(): number {
  return version;
}

/** Reactive React hook returning resolved kind:0 metadata (name, avatar picture, nip05). */
export function useProfile(rawPubkey: string | null | undefined): ProfileMeta | null {
  useSyncExternalStore(subscribeProfiles, getProfilesVersion, getProfilesVersion);
  useEffect(() => {
    if (rawPubkey) requestProfileName(rawPubkey);
  }, [rawPubkey]);
  return getCachedProfile(rawPubkey);
}

/** Reactive React hook returning the resolved kind:0 user name (or null while loading / unnamed). */
export function useProfileName(rawPubkey: string | null | undefined): string | null {
  return useProfile(rawPubkey)?.name ?? null;
}

/** Test-only helper to clear profile memory cache cleanly. */
export function __resetProfilesForTest(): void {
  if (batchTimer) {
    clearTimeout(batchTimer);
    batchTimer = null;
  }
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  memoryCache.clear();
  bundledProfiles.clear();
  pendingQueue.clear();
  inFlight.clear();
  hydratedFromStorage = false;
  bundledLoadStarted = false;
  notify();
}
