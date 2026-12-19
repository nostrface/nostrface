/**
 * Default public BitTorrent trackers (browser-safe, no deps).
 *
 * Shipped by default so freshly published torrents are discoverable before
 * DHT bootstraps. Privacy note: trackers see the announcing IP. Callers can
 * override with explicit trackers and/or disable the defaults
 * (`ow ... --tracker <url> --no-default-trackers`).
 */

export const DEFAULT_TRACKERS: readonly string[] = Object.freeze([
  "udp://tracker.nostrface.co:6969/announce",
  "udp://tracker.opentrackr.org:1337/announce",
  "udp://open.stealth.si:80/announce",
  "udp://tracker.torrent.eu.org:451/announce",
  "udp://exodus.desync.com:6969/announce",
]);

export interface ResolveTrackersOptions {
  /** explicit trackers (e.g. repeatable `--tracker`) */
  trackers?: string[];
  /** drop DEFAULT_TRACKERS (e.g. `--no-default-trackers`) */
  noDefaultTrackers?: boolean;
}

/** Explicit trackers first, then the defaults (unless disabled); de-duplicated,
 *  order-preserving, blank entries dropped. */
export function resolveTrackers(options: ResolveTrackersOptions = {}): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (t: string): void => {
    const s = t.trim();
    if (!s || seen.has(s)) return;
    seen.add(s);
    out.push(s);
  };
  for (const t of options.trackers ?? []) add(t);
  if (!options.noDefaultTrackers) for (const t of DEFAULT_TRACKERS) add(t);
  return out;
}
