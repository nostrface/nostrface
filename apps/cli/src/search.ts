/**
 * ow search <query>: query the relay pool for kind-2003 events, filter by
 * name/org and Nostr Social Graph (WoT), rank by social distance then recency,
 * and enrich hits with resolved kind:0 publisher names.
 */

import { RelayPool, parseModelEvent, type ParsedModelEvent } from "@nostrface/core/node";
import { normalizePubkey } from "./download.js";
import {
  filterAndRankModelsBySocialGraph,
  loadCliSocialGraph,
  resolveCliProfileNames,
  type CliSocialGraph,
  type CliSocialGraphOptions,
} from "./social-graph.js";

export interface SearchHit {
  title: string;
  modelId: string;
  license?: string;
  architecture?: string;
  quantization?: string;
  params?: string;
  type: "model" | "dataset";
  revision?: string;
  formats: string[];
  totalSize: number;
  infoHash: string;
  infoHashV2?: string;
  oapContentId?: string;
  files: { name: string; size: number; sha256?: string }[];
  webSeeds: string[];
  pubkey: string;
  publisherName?: string;
  social?: {
    distance: number | null;
    followedByFriends: number;
    isFollowed: boolean;
    isMuted: boolean;
    isOvermuted: boolean;
  };
  created_at: number;
}

export interface SearchOptions {
  authors?: string[];
  wot?: CliSocialGraphOptions;
  socialGraph?: CliSocialGraph | null;
}

export async function runSearch(
  query: string,
  relays: string[],
  write: (s: string) => void = (s) => process.stdout.write(s),
  opts: SearchOptions = {},
): Promise<number> {
  if (relays.length === 0) {
    throw new Error("search: no relays configured (use --relay or --relays)");
  }
  const hasExplicitAuthors = Boolean(opts.authors && opts.authors.length > 0);
  const authorSet = hasExplicitAuthors
    ? new Set(opts.authors!.map(normalizePubkey))
    : null;
  const socialGraph =
    opts.socialGraph !== undefined
      ? opts.socialGraph
      : hasExplicitAuthors
        ? null
        : await loadCliSocialGraph({ relays, ...opts.wot });

  const pool = new RelayPool(relays, { timeoutMs: 30_000 });
  await pool.connect();
  let events;
  try {
    events = await pool.query({ kinds: [2003] });
  } finally {
    pool.close();
  }

  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matched: ParsedModelEvent[] = [];
  for (const ev of events) {
    const parsed = parseModelEvent(ev);
    if (!parsed) continue;
    if (authorSet && !authorSet.has(parsed.event.pubkey.toLowerCase())) continue;
    const haystack = (
      parsed.title +
      " " +
      parsed.modelId +
      (parsed.oapContentId ? " " + parsed.oapContentId : "")
    ).toLowerCase();
    if (!tokens.every((t) => haystack.includes(t))) continue;
    matched.push(parsed);
  }

  const ranked = filterAndRankModelsBySocialGraph(matched, socialGraph);
  const filteredOut = matched.length - ranked.length;

  const uniquePubkeys = [...new Set(ranked.slice(0, 64).map((p) => p.event.pubkey))];
  const profileNames = await resolveCliProfileNames(uniquePubkeys, relays, {
    cacheDir: socialGraph?.cacheDir ?? opts.wot?.cacheDir,
    noPublicRelays: opts.wot?.noPublicRelays,
  }).catch(() => new Map<string, string>());

  const results: SearchHit[] = ranked.map((parsed) => {
    const pk = parsed.event.pubkey.toLowerCase();
    const publisherName = profileNames.get(pk);
    const rel = socialGraph ? socialGraph.getRelation(pk) : null;
    return {
      title: parsed.title,
      modelId: parsed.modelId,
      license: parsed.license,
      architecture: parsed.architecture,
      quantization: parsed.quantization,
      params: parsed.params,
      type: parsed.type,
      revision: parsed.revision,
      formats: parsed.formats,
      totalSize: parsed.totalSize,
      infoHash: parsed.infoHashHex,
      infoHashV2: parsed.infoHashV2,
      ...(parsed.oapContentId ? { oapContentId: parsed.oapContentId } : {}),
      files: parsed.files,
      webSeeds: parsed.webSeeds,
      pubkey: parsed.event.pubkey,
      ...(publisherName ? { publisherName } : {}),
      ...(rel
        ? {
            social: {
              distance: rel.distance,
              followedByFriends: rel.followedByFriends,
              isFollowed: rel.isFollowed,
              isMuted: rel.isMuted,
              isOvermuted: rel.isOvermuted,
            },
          }
        : {}),
      created_at: parsed.event.created_at,
    };
  });

  write(
    JSON.stringify(
      {
        ok: true,
        query,
        count: results.length,
        ...(filteredOut > 0 ? { filteredOut } : {}),
        results,
      },
      null,
      2,
    ) + "\n",
  );
  return 0;
}
