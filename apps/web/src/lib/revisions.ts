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
  /** True for the earliest archived snapshot of this modelId. */
  isGenesis: boolean;
  /** True for the newest archived snapshot of this modelId. */
  isLatest: boolean;
}

function revisionKeyFor(m: ParsedModelEvent): string {
  const rev = m.revision?.trim().toLowerCase();
  if (rev && rev !== "main" && rev !== "master") return rev;
  return m.infoHashHex.toLowerCase();
}

/**
 * Build a deduplicated, newest-first list of immutable archived revisions.
 *
 * When multiple events share the same revision key (e.g. different publishers
 * or mirror re-publishes), we keep the newest event as the representative
 * manifest while recording the earliest `created_at` as `firstSeenAt`.
 */
export function buildRevisionHistory(events: ParsedModelEvent[]): ArchivedRevision[] {
  const byKey = new Map<string, { model: ParsedModelEvent; firstSeenAt: number }>();

  for (const ev of events) {
    if (!ev.infoHashHex) continue;
    const key = revisionKeyFor(ev);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { model: ev, firstSeenAt: ev.event.created_at });
    } else {
      const firstSeenAt = Math.min(existing.firstSeenAt, ev.event.created_at);
      const model =
        ev.event.created_at > existing.model.event.created_at ? ev : existing.model;
      byKey.set(key, { model, firstSeenAt });
    }
  }

  const sorted = [...byKey.entries()].sort(
    (a, b) =>
      b[1].model.event.created_at - a[1].model.event.created_at ||
      b[1].firstSeenAt - a[1].firstSeenAt,
  );

  return sorted.map(([key, entry], idx) => ({
    key,
    shortLabel: key.slice(0, 10),
    model: entry.model,
    firstSeenAt: entry.firstSeenAt,
    isLatest: idx === 0,
    isGenesis: idx === sorted.length - 1,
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
