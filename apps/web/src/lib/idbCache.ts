/**
 * Zero-dependency IndexedDB key-value SWR cache for large catalog payloads.
 *
 * Replaces `localStorage` for multi-megabyte catalog snapshots so the browser
 * never hits the 5 MiB synchronous `localStorage` quota as the catalog grows
 * past 3,000 -> 50,000+ archives.
 *
 * Falls back cleanly (returns `null` / resolves without throwing) in SSR,
 * test environments without `indexedDB`, or strict private browsing modes.
 */

const DB_NAME = "nostrface-cache-v1";
const DB_VERSION = 1;
const STORE_NAME = "kv";

export interface IdbCacheEntry<T = unknown> {
  data: T;
  savedAt: number;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function hasIndexedDb(): boolean {
  try {
    return typeof globalThis.indexedDB !== "undefined" && globalThis.indexedDB !== null;
  } catch {
    return false;
  }
}

function openDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            /* ignore */
          }
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        dbPromise = null;
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

/** Read a cached entry from IndexedDB (or `null` when unavailable/missing). */
export async function idbCacheGet<T>(key: string): Promise<IdbCacheEntry<T> | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise<IdbCacheEntry<T> | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const val = req.result as Partial<IdbCacheEntry<T>> | undefined;
        if (val && typeof val.savedAt === "number" && "data" in val) {
          resolve(val as IdbCacheEntry<T>);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** Persist a value into IndexedDB with a `savedAt` timestamp. */
export async function idbCacheSet<T>(key: string, data: T): Promise<void> {
  const db = await openDb();
  if (!db) return;
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put({ data, savedAt: Date.now() } satisfies IdbCacheEntry<T>, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** Delete a single key from IndexedDB. */
export async function idbCacheDelete(key: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** Clear all cached entries in IndexedDB. */
export async function idbCacheClear(): Promise<void> {
  const db = await openDb();
  if (!db) return;
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}
