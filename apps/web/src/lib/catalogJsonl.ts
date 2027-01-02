/**
 * Builder & deduplicator for `GET /api/catalog.jsonl`.
 *
 * Because Nostr `kind:2003` (NIP-35) events are immutable and non-replaceable,
 * re-packing an existing Git commit under a newer packing standard (e.g.
 * Packing v1.0 -> Packing Standard v1.1) or independent multi-party publishing
 * leaves multiple torrents on relays for the same `(type, modelId, revision)`.
 *
 * This module enriches every NDJSON row with:
 *  - `license`, `formats`, `hashesPublished`, `leechers` (so preservation tools
 *    like Lastcopy can filter free licenses and safe tensor formats directly
 *    from `catalog.jsonl` without pulling `stats.json`),
 *  - `revisionSeeders`: max live seeder count across all torrents holding the
 *    exact same pinned `(type, modelId, revision)` (prevents "false-rare"
 *    rescues when a sibling torrent for the same commit already has 16 seeders),
 *  - `supersededBy`: newer `btih` when the same publisher re-published a newer
 *    manifest for the exact same pinned `(type, modelId, revision)`.
 *
 * It also supports optional server-side deduplication per `(type, modelId, revision)`:
 *  - `dedupe = "swarm"` (`?dedupe=swarm`): keeps the single healthiest live
 *    BitTorrent swarm per revision (ideal for tracker-scraping preservation daemons),
 *  - `dedupe = "canonical"` (`?canonical=1` / `?dedupe=canonical`): keeps the
 *    newest BEP-52 verified manifest per revision.
 */

export type CatalogDedupeMode = "none" | "swarm" | "canonical";

export interface CatalogArchiveInput {
  modelId: string;
  type: "model" | "dataset";
  infoHashHex: string;
  infoHashV2: string | null;
  oapContentId?: string | null;
  totalSize: number;
  formats?: string[];
  license?: string | null;
  revision?: string | null;
  pubkey?: string | null;
  hashesPublished?: boolean;
  hasPickle?: boolean;
  filesCount: number;
  seeders: number;
  leechers?: number;
  createdAt: number;
}

export interface CatalogJsonlRow {
  modelId: string;
  type: "model" | "dataset";
  revision: string | null;
  license: string | null;
  formats: string[];
  hasPickle: boolean;
  hashesPublished: boolean;
  btih: string;
  btmh: string | null;
  oapContentId: string | null;
  totalSize: number;
  filesCount: number;
  seeders: number;
  leechers: number;
  revisionSeeders: number;
  supersededBy: string | null;
  pubkey: string | null;
  createdAt: number;
}

const PICKLE_FILE_RE =
  /\.(?:pkl|pickle|pt|pth|ckpt|joblib|dill|bin)(?:\.(?:gz|bz2|xz|zst|lz4))?$/i;
const PICKLE_FORMAT_RE = /^(?:pickle|pytorch|ckpt|bin)$/i;

export function isPickleFilePath(filePath: string): boolean {
  return PICKLE_FILE_RE.test(String(filePath || "").trim());
}

export function normalizeCatalogLicense(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().toLowerCase();
  if (!clean || clean === "other" || clean === "unknown") return null;
  return clean;
}

export function isPinnedRevisionSha(rev: string | null | undefined): boolean {
  if (typeof rev !== "string") return false;
  const clean = rev.trim().toLowerCase();
  return Boolean(clean && clean !== "main" && clean !== "master");
}

export function revisionGroupKey(a: {
  type?: string | null;
  modelId: string;
  revision?: string | null;
  infoHashHex: string;
}): string {
  const kind = a.type === "dataset" ? "dataset" : "model";
  const id = a.modelId.trim().toLowerCase();
  if (isPinnedRevisionSha(a.revision)) {
    return `${kind}:${id}@${a.revision!.trim().toLowerCase()}`;
  }
  return `${kind}:${id}#${a.infoHashHex.trim().toLowerCase()}`;
}

function compareCanonicalPreference(a: CatalogArchiveInput, b: CatalogArchiveInput): number {
  const aV2 = a.infoHashV2 ? 1 : 0;
  const bV2 = b.infoHashV2 ? 1 : 0;
  if (aV2 !== bV2) return bV2 - aV2;
  const aHash = a.hashesPublished !== false ? 1 : 0;
  const bHash = b.hashesPublished !== false ? 1 : 0;
  if (aHash !== bHash) return bHash - aHash;
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
  if (a.seeders !== b.seeders) return b.seeders - a.seeders;
  return a.infoHashHex.toLowerCase().localeCompare(b.infoHashHex.toLowerCase());
}

export function parseCatalogDedupeMode(searchParams: URLSearchParams): CatalogDedupeMode {
  const dedupe = (searchParams.get("dedupe") ?? "").trim().toLowerCase();
  if (dedupe === "swarm" || dedupe === "health" || dedupe === "seeders") {
    return "swarm";
  }
  if (dedupe === "canonical" || dedupe === "latest" || dedupe === "1" || dedupe === "true") {
    return "canonical";
  }
  const canonical = (searchParams.get("canonical") ?? "").trim().toLowerCase();
  if (canonical === "1" || canonical === "true" || canonical === "yes") {
    return "canonical";
  }
  return "none";
}

export function buildCatalogJsonlRows(
  archives: readonly CatalogArchiveInput[],
  mode: CatalogDedupeMode = "none",
  pickleBtihOverlay?: ReadonlySet<string> | null,
): CatalogJsonlRow[] {
  // 1. Deduplicate identical btih entries (keeping newest createdAt)
  const byBtih = new Map<string, CatalogArchiveInput>();
  for (const a of archives) {
    if (!a.modelId || !a.infoHashHex) continue;
    const btih = a.infoHashHex.trim().toLowerCase();
    const prev = byBtih.get(btih);
    if (!prev || a.createdAt > prev.createdAt) {
      byBtih.set(btih, a);
    }
  }
  const uniqueArchives = Array.from(byBtih.values());

  // 2. Compute per-revision max seeders and same-publisher supersession map
  const revSeedersMap = new Map<string, number>();
  const byRevAndPub = new Map<string, CatalogArchiveInput[]>();

  for (const a of uniqueArchives) {
    const revKey = revisionGroupKey(a);
    const curMax = revSeedersMap.get(revKey) ?? 0;
    const s = Math.max(0, Number(a.seeders) || 0);
    if (s > curMax) revSeedersMap.set(revKey, s);

    if (isPinnedRevisionSha(a.revision) && a.pubkey) {
      const pubKey = `${revKey}|${a.pubkey.trim().toLowerCase()}`;
      const list = byRevAndPub.get(pubKey);
      if (list) list.push(a);
      else byRevAndPub.set(pubKey, [a]);
    }
  }

  const supersededByMap = new Map<string, string>();
  for (const group of byRevAndPub.values()) {
    if (group.length < 2) continue;
    const sorted = [...group].sort(compareCanonicalPreference);
    const newestBtih = sorted[0].infoHashHex.trim().toLowerCase();
    for (let i = 1; i < sorted.length; i++) {
      const olderBtih = sorted[i].infoHashHex.trim().toLowerCase();
      if (olderBtih !== newestBtih) {
        supersededByMap.set(olderBtih, newestBtih);
      }
    }
  }

  const toRow = (a: CatalogArchiveInput): CatalogJsonlRow => {
    const btih = a.infoHashHex.trim().toLowerCase();
    const revKey = revisionGroupKey(a);
    const seeders = Math.max(0, Number(a.seeders) || 0);
    const leechers = Math.max(0, Number(a.leechers) || 0);
    const formats = Array.isArray(a.formats) ? a.formats : [];
    const hasPickle =
      typeof a.hasPickle === "boolean"
        ? a.hasPickle
        : Boolean(pickleBtihOverlay?.has(btih)) ||
          formats.some((fmt) => PICKLE_FORMAT_RE.test(fmt));
    return {
      modelId: a.modelId,
      type: a.type,
      revision: a.revision ?? null,
      license: normalizeCatalogLicense(a.license),
      formats,
      hasPickle,
      hashesPublished: a.hashesPublished !== false,
      btih,
      btmh: a.infoHashV2 ? a.infoHashV2.trim().toLowerCase() : null,
      oapContentId: a.oapContentId ?? null,
      totalSize: a.totalSize,
      filesCount: a.filesCount,
      seeders,
      leechers,
      revisionSeeders: Math.max(seeders, revSeedersMap.get(revKey) ?? seeders),
      supersededBy: supersededByMap.get(btih) ?? null,
      pubkey: a.pubkey ?? null,
      createdAt: a.createdAt,
    };
  };

  const allRows = uniqueArchives.map(toRow);
  if (mode === "none") return allRows;

  // 3. Optional per-revision deduplication (`swarm` vs `canonical`)
  const chosenByRev = new Map<string, { raw: CatalogArchiveInput; row: CatalogJsonlRow }>();
  for (let i = 0; i < uniqueArchives.length; i++) {
    const raw = uniqueArchives[i];
    const row = allRows[i];
    const revKey = revisionGroupKey(raw);
    const prev = chosenByRev.get(revKey);
    if (!prev) {
      chosenByRev.set(revKey, { raw, row });
      continue;
    }

    let takeCurrent = false;
    if (mode === "swarm") {
      // Healthiest active swarm first; tie-break by BEP-52 btmh -> verified hashes -> non-superseded -> leechers -> newest
      if (row.seeders !== prev.row.seeders) {
        takeCurrent = row.seeders > prev.row.seeders;
      } else if (Boolean(row.btmh) !== Boolean(prev.row.btmh)) {
        takeCurrent = Boolean(row.btmh);
      } else if (row.hashesPublished !== prev.row.hashesPublished) {
        takeCurrent = row.hashesPublished;
      } else if ((row.supersededBy === null) !== (prev.row.supersededBy === null)) {
        takeCurrent = row.supersededBy === null;
      } else if (row.leechers !== prev.row.leechers) {
        takeCurrent = row.leechers > prev.row.leechers;
      } else {
        takeCurrent = row.createdAt > prev.row.createdAt;
      }
    } else {
      // mode === "canonical": prefer non-superseded, BEP-52 btmh, verified hashes, newest createdAt
      if ((row.supersededBy === null) !== (prev.row.supersededBy === null)) {
        takeCurrent = row.supersededBy === null;
      } else {
        takeCurrent = compareCanonicalPreference(raw, prev.raw) < 0;
      }
    }

    if (takeCurrent) {
      chosenByRev.set(revKey, { raw, row });
    }
  }

  return Array.from(chosenByRev.values(), (entry) => entry.row);
}

function skipBencodeValue(buf: Uint8Array, i: number, depth = 0): number {
  if (depth > 32 || i >= buf.length) return -1;
  const c = buf[i];
  if (c === 0x64 /* d */ || c === 0x6c /* l */) {
    let cur = i + 1;
    while (cur < buf.length && buf[cur] !== 0x65 /* e */) {
      cur = skipBencodeValue(buf, cur, depth + 1);
      if (cur < 0) return -1;
    }
    return cur < buf.length ? cur + 1 : -1;
  }
  if (c === 0x69 /* i */) {
    let cur = i + 1;
    while (cur < buf.length && buf[cur] !== 0x65 /* e */) cur++;
    return cur < buf.length ? cur + 1 : -1;
  }
  if (c >= 0x30 && c <= 0x39) {
    let len = 0;
    let cur = i;
    while (cur < buf.length && buf[cur] >= 0x30 && buf[cur] <= 0x39) {
      len = len * 10 + (buf[cur] - 0x30);
      if (len > buf.length) return -1;
      cur++;
    }
    if (cur >= buf.length || buf[cur] !== 0x3a /* : */) return -1;
    const end = cur + 1 + len;
    return end <= buf.length ? end : -1;
  }
  return -1;
}

/** Extract the exact raw `info` dictionary slice from a bencoded `.torrent` byte buffer. */
export function extractBencodedInfoSlice(buf: Uint8Array): Uint8Array | null {
  if (buf.length < 12 || buf[0] !== 0x64 /* d */) return null;
  let i = 1;
  while (i < buf.length && buf[i] !== 0x65 /* e */) {
    const kEnd = skipBencodeValue(buf, i, 1);
    if (kEnd < 0) return null;
    const isInfoKey =
      kEnd - i === 6 &&
      buf[i] === 0x34 &&
      buf[i + 1] === 0x3a &&
      buf[i + 2] === 0x69 &&
      buf[i + 3] === 0x6e &&
      buf[i + 4] === 0x66 &&
      buf[i + 5] === 0x6f;
    const vStart = kEnd;
    const vEnd = skipBencodeValue(buf, vStart, 1);
    if (vEnd < 0) return null;
    if (isInfoKey) {
      return buf[vStart] === 0x64 ? buf.subarray(vStart, vEnd) : null;
    }
    i = vEnd;
  }
  return null;
}

/** Verify that a `.torrent` buffer's raw `info` dict hashes to `expectedHashHex` (40-hex btih or 64-hex btmh). */
export async function verifyTorrentInfoHash(
  buf: Uint8Array,
  expectedHashHex: string,
): Promise<{ ok: boolean; btih?: string; btmh?: string }> {
  const clean = expectedHashHex.trim().toLowerCase();
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(clean)) return { ok: false };
  const info = extractBencodedInfoSlice(buf);
  if (!info) return { ok: false };
  const copy = info.slice();
  const [d1, d2] = await Promise.all([
    crypto.subtle.digest("SHA-1", copy),
    crypto.subtle.digest("SHA-256", copy),
  ]);
  const toHex = (ab: ArrayBuffer) =>
    Array.from(new Uint8Array(ab), (b) => b.toString(16).padStart(2, "0")).join("");
  const btih = toHex(d1);
  const btmh = toHex(d2);
  const ok = clean.length === 40 ? btih === clean : btmh === clean;
  return ok ? { ok: true, btih, btmh } : { ok: false };
}
