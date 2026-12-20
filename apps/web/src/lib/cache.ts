/**
 * Offline-first localStorage cache (PRD §6): TTL + stale-while-revalidate.
 *
 * Entries are written by the feed hooks after a successful relay query and
 * read back when the relay pool is unreachable, so Discover/Search/Detail keep
 * working offline. Fresh entries (< TTL) are served as-is; stale entries are
 * served immediately (stale-while-revalidate) while the caller refreshes.
 */

import { idbCacheClear } from "./idbCache";

const PREFIX = "openweights:cache:";
const INDEX_KEY = "openweights:cache:index";
/** Freshness window: 30 minutes. */
export const CACHE_TTL_MS = 30 * 60 * 1000;

export interface CacheEntry<T = unknown> {
  data: T;
  savedAt: number;
}

function ls(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readIndex(): string[] {
  const raw = ls()?.getItem(INDEX_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter((k) => typeof k === "string");
  } catch {
    /* corrupted */
  }
  return [];
}

function writeIndex(keys: string[]): void {
  ls()?.setItem(INDEX_KEY, JSON.stringify(keys));
}

/** Read a cached entry (or null). */
export function cacheGet<T>(key: string): CacheEntry<T> | null {
  const raw = ls()?.getItem(PREFIX + key);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed?.savedAt !== "number") return null;
    return parsed as CacheEntry<T>;
  } catch {
    return null;
  }
}

/** Write an entry and update the index. */
export function cacheSet<T>(key: string, data: T): void {
  const store = ls();
  if (!store) return;
  try {
    store.setItem(PREFIX + key, JSON.stringify({ data, savedAt: Date.now() }));
    const idx = readIndex();
    if (!idx.includes(key)) {
      idx.push(key);
      writeIndex(idx);
    }
  } catch {
    /* quota exceeded — drop silently */
  }
}

/** Remove a single key from localStorage and its index. */
export function cacheRemove(key: string): void {
  const store = ls();
  if (!store) return;
  try {
    store.removeItem(PREFIX + key);
    const idx = readIndex();
    const next = idx.filter((k) => k !== key);
    if (next.length !== idx.length) writeIndex(next);
  } catch {
    /* ignore */
  }
}

export function isFresh(entry: CacheEntry<unknown>): boolean {
  return Date.now() - entry.savedAt < CACHE_TTL_MS;
}

export function cacheClear(): void {
  void idbCacheClear();
  const store = ls();
  if (!store) return;
  const doomed: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (k && k.startsWith(PREFIX)) doomed.push(k);
  }
  for (const k of doomed) store.removeItem(k);
  store.removeItem(INDEX_KEY);
}

/** Approximate cache size in bytes (UTF-16 aware). */
export function cacheSizeBytes(): number {
  const store = ls();
  if (!store) return 0;
  let chars = 0;
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (k && k.startsWith(PREFIX)) {
      chars += k.length + (store.getItem(k)?.length ?? 0);
    }
  }
  return chars * 2;
}

export function cacheKeyCount(): number {
  return readIndex().length;
}

export function cacheKeyList(): string[] {
  return readIndex();
}