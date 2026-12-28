/**
 * Immutable Revision History for NostrFace model & dataset archives.
 *
 * Every archived upstream commit / infohash produces an immutable kind:2003
 * manifest on Nostr relays. Grouping all signed manifests for the same modelId
 * by revision (commit SHA when present, otherwise infoHashHex) lets users
 * inspect or pin any historical snapshot — with the earliest archived snapshot
 * clearly marked as Genesis.
 */
import type { ParsedModelEvent } from "@nostrface/core";

export interface ArchivedRevision {
  /** Normalized key: commit SHA (lowercase) if present, else infoHashHex. */
  key: string;
  /** Short human-readable label (first 10 chars of commit SHA or infoHashHex). */
  shortLabel: string;
  /** Canonical manifest chosen for this revision. */
  model: ParsedModelEvent;
  /** Earliest created_at timestamp observed for this revision (unix seconds). */
  firstSeenAt: number;
  /** True when this revision carries an explicit commit SHA rather than falling back to infoHashHex. */
  hasPinnedRevision: boolean;
  /** True for the earliest archived snapshot of this modelId. */
  isGenesis: boolean;
  /** True for the newest/preferred archived snapshot of this modelId. */
  isLatest: boolean;
}

export interface RevisionHistoryOptions {
  labPubkeys?: ReadonlySet<string> | string[];
  isTrusted?: (pubkey: string) => boolean;
}

export function hasPinnedRevision(m: ParsedModelEvent): boolean {
  const rev = m.revision?.trim().toLowerCase();
  return Boolean(rev && rev !== "main" && rev !== "master");
}

function revisionKeyFor(m: ParsedModelEvent): string {
  if (hasPinnedRevision(m)) return m.revision!.trim().toLowerCase();
  return m.infoHashHex.toLowerCase();
}

function trustWeightFor(
  m: ParsedModelEvent,
  labSet: ReadonlySet<string>,
  isTrusted?: (pubkey: string) => boolean,
): number {
  const pk = m.event.pubkey.toLowerCase();
  if (labSet.has(pk)) return 3;
  if (isTrusted?.(pk)) return 2;
  return 1;
}

/**
 * Build a deduplicated, preferred-first list of immutable archived revisions.
 *
 * When multiple events share the same revision key (e.g. different publishers
 * or mirror re-publishes), we prefer higher cryptographic trust tier
 * (official_lab > trusted > unverified) and then the newest event, while
 * recording the earliest `created_at` as `firstSeenAt`.
 *
 * Across distinct keys, commit-pinned revisions sort ahead of unpinned
 * (`revision` missing / `main`) mirror imports so an unpinned mirror published
 * later cannot hijack `LATEST` over a commit-pinned archive.
 */
export function buildRevisionHistory(
  events: ParsedModelEvent[],
  opts?: RevisionHistoryOptions,
): ArchivedRevision[] {
  const labSet = new Set(Array.from(opts?.labPubkeys ?? [], (k) => k.toLowerCase()));
  const byKey = new Map<
    string,
    { model: ParsedModelEvent; firstSeenAt: number; hasPinnedRevision: boolean; trustWeight: number }
  >();

  for (const ev of events) {
    if (!ev.infoHashHex) continue;
    const key = revisionKeyFor(ev);
    const pinned = hasPinnedRevision(ev);
    const trustWeight = trustWeightFor(ev, labSet, opts?.isTrusted);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, {
        model: ev,
        firstSeenAt: ev.event.created_at,
        hasPinnedRevision: pinned,
        trustWeight,
      });
    } else {
      const firstSeenAt = Math.min(existing.firstSeenAt, ev.event.created_at);
      const preferNew =
        trustWeight > existing.trustWeight ||
        (trustWeight === existing.trustWeight &&
          ev.event.created_at > existing.model.event.created_at);
      byKey.set(key, {
        model: preferNew ? ev : existing.model,
        firstSeenAt,
        hasPinnedRevision: existing.hasPinnedRevision || pinned,
        trustWeight: Math.max(existing.trustWeight, trustWeight),
      });
    }
  }

  const sorted = [...byKey.entries()].sort(
    (a, b) =>
      Number(b[1].hasPinnedRevision) - Number(a[1].hasPinnedRevision) ||
      b[1].model.event.created_at - a[1].model.event.created_at ||
      b[1].trustWeight - a[1].trustWeight ||
      b[1].firstSeenAt - a[1].firstSeenAt,
  );

  let genesisKey: string | null = null;
  let earliestSeen = Number.POSITIVE_INFINITY;
  for (const [key, entry] of sorted) {
    if (entry.firstSeenAt < earliestSeen) {
      earliestSeen = entry.firstSeenAt;
      genesisKey = key;
    }
  }

  return sorted.map(([key, entry], idx) => ({
    key,
    shortLabel: key.slice(0, 10),
    model: entry.model,
    firstSeenAt: entry.firstSeenAt,
    hasPinnedRevision: entry.hasPinnedRevision,
    isLatest: idx === 0,
    isGenesis: key === genesisKey,
  }));
}

/**
 * Resolve a `?rev=` query parameter against the revision list by matching
 * either the revision key prefix or the infoHashHex / infoHashV2 prefix.
 */
export function findRevision(
  revisions: ArchivedRevision[],
  query: string | null | undefined,
): ArchivedRevision | null {
  const q = query?.trim().toLowerCase();
  if (!q) return null;
  return (
    revisions.find(
      (r) =>
        r.key === q ||
        r.key.startsWith(q) ||
        r.model.infoHashHex.toLowerCase().startsWith(q) ||
        Boolean(r.model.infoHashV2 && r.model.infoHashV2.toLowerCase().startsWith(q)),
    ) ?? null
  );
}
