/**
 * Community Seeder & Publisher Leaderboard scoring for `/seed`.
 *
 * Design principles (anti-gaming, newcomer-friendly, zero-token):
 *  - Separates the official NostrFace Protocol Indexer into its own pinned row
 *    so community labs & seeders compete cleanly for Community #1.
 *  - Only live tracker-confirmed swarms (`seeders > 0`) earn rescue score.
 *  - Rarity weighting (`1 seeder ×5`, `2 ×3`, `3 ×1.5`, `4+ ×0.5`) multiplied
 *    by `sqrt(size_gb)` rewards rescuing endangered open weights rather than
 *    spamming tiny files or piling onto already-saturated swarms.
 *  - Supports `30d` rolling window (default) and `all` time.
 */
import type { ParsedModelEvent, ParsedSeedingStatus } from "@nostrface/core";
import type { ModelHealth } from "./health";

export const OFFICIAL_INDEXER_PUBKEYS = new Set<string>([
  "abab7fb1838a7aa61cedb1398107651aba219b79c5835eb0c70b58a676d46742",
]);

export type LeaderboardTab = "rescuers" | "disk" | "publishers";
export type LeaderboardWindow = "30d" | "all";

export interface LeaderboardRowInput {
  m: ParsedModelEvent;
  health: ModelHealth;
}

export interface GuardianStats {
  pubkey: string;
  isOfficialIndexer: boolean;
  archives: number;
  liveSwarms: number;
  endangeredSaved: number;
  totalBytes: number;
  liveBytes: number;
  totalSeeders: number;
  rescueScore: number;
}

export interface LeaderboardResult {
  indexer: GuardianStats | null;
  community: GuardianStats[];
}

export function rarityWeight(seeders: number): number {
  if (seeders <= 0) return 0;
  if (seeders === 1) return 5;
  if (seeders === 2) return 3;
  if (seeders === 3) return 1.5;
  return 0.5;
}

export function swarmRescuePoints(sizeBytes: number, seeders: number): number {
  if (seeders <= 0 || sizeBytes <= 0) return 0;
  const sizeGb = Math.max(0.01, sizeBytes / 1_000_000_000);
  return Math.sqrt(sizeGb) * rarityWeight(seeders);
}

export function computeGuardianLeaderboard(
  rows: readonly LeaderboardRowInput[],
  opts: {
    tab: LeaderboardTab;
    window: LeaderboardWindow;
    nowSec?: number;
    limit?: number;
    /** Signed kind:2005 seed-status events from active guardians (nf pledge / nf seed). */
    seedingStatuses?: readonly ParsedSeedingStatus[];
  },
): LeaderboardResult {
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const cutoffSec = opts.window === "30d" ? nowSec - 30 * 86400 : 0;
  const limit = opts.limit ?? 8;

  const byPubkey = new Map<string, GuardianStats>();
  const ensureStat = (pk: string): GuardianStats => {
    let cur = byPubkey.get(pk);
    if (!cur) {
      cur = {
        pubkey: pk,
        isOfficialIndexer: OFFICIAL_INDEXER_PUBKEYS.has(pk),
        archives: 0,
        liveSwarms: 0,
        endangeredSaved: 0,
        totalBytes: 0,
        liveBytes: 0,
        totalSeeders: 0,
        rescueScore: 0,
      };
      byPubkey.set(pk, cur);
    }
    return cur;
  };

  // Deduplicate rows by infoHashHex within indexer and community buckets so duplicate
  // kind:2003 re-announcements of the same infohash (self-spam or copycats) cannot
  // double-farm or hijack rescueScore, while keeping the Official Indexer's pinned tally exact.
  const seenIndexerHashes = new Set<string>();
  const canonicalCommunityByHash = new Map<string, LeaderboardRowInput>();
  const canonicalByHash = new Map<string, LeaderboardRowInput>();

  for (const r of rows) {
    const h = r.m.infoHashHex.toLowerCase();
    const pk = r.m.event.pubkey.toLowerCase();
    if (!pk || !h) continue;

    const prevAny = canonicalByHash.get(h);
    if (!prevAny || (OFFICIAL_INDEXER_PUBKEYS.has(prevAny.m.event.pubkey.toLowerCase()) && !OFFICIAL_INDEXER_PUBKEYS.has(pk))) {
      canonicalByHash.set(h, r);
    }

    if (OFFICIAL_INDEXER_PUBKEYS.has(pk)) {
      if (seenIndexerHashes.has(h)) continue;
      seenIndexerHashes.add(h);
      if (cutoffSec > 0 && r.m.event.created_at < cutoffSec) continue;
      const cur = ensureStat(pk);
      cur.archives += 1;
      cur.totalBytes += r.m.totalSize;
      cur.totalSeeders += r.health.seeders;
      if (r.health.seeders > 0) {
        cur.liveSwarms += 1;
        cur.liveBytes += r.m.totalSize;
        cur.rescueScore += swarmRescuePoints(r.m.totalSize, r.health.seeders);
        if (r.health.seeders <= 2) cur.endangeredSaved += 1;
      }
    } else {
      const prevComm = canonicalCommunityByHash.get(h);
      // Earliest original community publisher wins canonical manifest ownership
      if (!prevComm || r.m.event.created_at < prevComm.m.event.created_at) {
        canonicalCommunityByHash.set(h, r);
      }
    }
  }

  for (const { m, health } of canonicalCommunityByHash.values()) {
    if (cutoffSec > 0 && m.event.created_at < cutoffSec) continue;
    const pk = m.event.pubkey.toLowerCase();
    if (!pk) continue;
    const cur = ensureStat(pk);

    cur.archives += 1;
    cur.totalBytes += m.totalSize;
    cur.totalSeeders += health.seeders;

    if (health.seeders > 0) {
      cur.liveSwarms += 1;
      cur.liveBytes += m.totalSize;
      cur.rescueScore += swarmRescuePoints(m.totalSize, health.seeders);
      if (health.seeders <= 2) {
        cur.endangeredSaved += 1;
      }
    }
  }

  // Credit verified kind:2005 seed-status guardians (`nf pledge` / `nf seed`) on
  // Rescuers & Disk Live tabs when backed by tracker-confirmed `health.seeders > 0`.
  if (opts.tab !== "publishers" && opts.seedingStatuses && opts.seedingStatuses.length > 0) {
    const latestByPair = new Map<string, ParsedSeedingStatus>();
    for (const st of opts.seedingStatuses) {
      const pk = st.event.pubkey.toLowerCase();
      const h = st.infoHashHex.toLowerCase();
      if (!pk || !h) continue;
      const key = `${pk}:${h}`;
      const prev = latestByPair.get(key);
      if (!prev || st.event.created_at > prev.event.created_at) {
        latestByPair.set(key, st);
      }
    }

    // Group active seeders per infohash and cap credited guardians to `health.seeders` slots
    const guardiansByHash = new Map<string, ParsedSeedingStatus[]>();
    for (const st of latestByPair.values()) {
      const isStopped = st.event.tags.some((t) => t[0] === "status" && t[1] === "stopped");
      if (isStopped) continue;
      if (cutoffSec > 0 && st.event.created_at < cutoffSec) continue;
      const h = st.infoHashHex.toLowerCase();
      const list = guardiansByHash.get(h) ?? [];
      list.push(st);
      guardiansByHash.set(h, list);
    }

    for (const [h, list] of guardiansByHash) {
      const rowEntry = canonicalByHash.get(h);
      if (!rowEntry || rowEntry.health.seeders <= 0) continue;
      const manifestAuthor = rowEntry.m.event.pubkey.toLowerCase();
      // Earliest sustained guardians get slot priority up to tracker-confirmed seeder count
      const sorted = [...list].sort((a, b) => a.event.created_at - b.event.created_at);
      let slotsLeft = rowEntry.health.seeders;
      for (const st of sorted) {
        if (slotsLeft <= 0) break;
        const pk = st.event.pubkey.toLowerCase();
        // Avoid double-counting if this guardian was already credited above as the manifest author
        if (pk === manifestAuthor && !(cutoffSec > 0 && rowEntry.m.event.created_at < cutoffSec)) {
          slotsLeft -= 1;
          continue;
        }
        slotsLeft -= 1;
        const cur = ensureStat(pk);
        cur.liveSwarms += 1;
        cur.liveBytes += rowEntry.m.totalSize;
        cur.totalBytes += rowEntry.m.totalSize;
        cur.totalSeeders += 1;
        cur.rescueScore += swarmRescuePoints(rowEntry.m.totalSize, rowEntry.health.seeders);
        if (rowEntry.health.seeders <= 2) {
          cur.endangeredSaved += 1;
        }
      }
    }
  }

  let indexer: GuardianStats | null = null;
  let community: GuardianStats[] = [];
  for (const stat of byPubkey.values()) {
    if (stat.isOfficialIndexer) indexer = stat;
    else community.push(stat);
  }

  // Keep Rescuers & Disk Live tabs earned-only (no 0-point dead rows)
  if (opts.tab === "rescuers") {
    community = community.filter((s) => s.rescueScore > 0);
  } else if (opts.tab === "disk") {
    community = community.filter((s) => s.liveBytes > 0);
  }

  const compare = (a: GuardianStats, b: GuardianStats): number => {
    if (opts.tab === "disk") {
      return (
        b.liveBytes - a.liveBytes ||
        b.totalBytes - a.totalBytes ||
        b.liveSwarms - a.liveSwarms
      );
    }
    if (opts.tab === "publishers") {
      return (
        b.totalSeeders - a.totalSeeders ||
        b.archives - a.archives ||
        b.totalBytes - a.totalBytes
      );
    }
    // Default: "rescuers" — rarity-weighted rescue score
    return (
      b.rescueScore - a.rescueScore ||
      b.endangeredSaved - a.endangeredSaved ||
      b.liveBytes - a.liveBytes ||
      b.archives - a.archives
    );
  };

  community.sort(compare);

  return {
    indexer,
    community: community.slice(0, limit),
  };
}
