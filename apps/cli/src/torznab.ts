/**
 * Torznab endpoint (PRD §4 "Local indexer" + §5.5 "Torznab endpoint for
 * Sonarr/Radarr-style automation"). Serves Torznab/Prowlarr-compatible XML
 * at /api:
 *
 *   GET /api?t=caps              capability XML
 *   GET /api?t=search&q=<text>  RSS feed of kind-2003 model events
 *   GET /api?t=tvsearch&q=<t>   same feed (Sonarr-style alias)
 *
 * kind-2003 events map to Torznab items: title, link=magnet, size=sum of
 * file sizes, pubdate=created_at, category 2000 (Newznab taxonomy), and
 * attrs for infohash / license / modelId. With `--json`, /api returns a
 * JSON list of the same items (machine-readable mode for AI agents).
 *
 * Events are fetched live from the configured relays on each request with a
 * short in-process cache to stay well under the PRD §6 "<2s on a local
 * indexer" performance target.
 */

import { createServer, type Server } from "node:http";
import { AddressInfo } from "node:net";

import { RelayPool, parseModelEvent } from "@nostrface/core/node";
import { magnetForEvent } from "./magnet.js";
import type { ParsedModelEvent } from "@nostrface/core/node";
import {
  filterAndRankModelsBySocialGraph,
  loadCliSocialGraph,
  type CliSocialGraph,
  type CliSocialGraphOptions,
  type LiveRootSubscriptionHandle,
} from "./social-graph.js";

/** Newznab category 2000 = models/AI (our mapping for PRD §5.5). */
export const TORZNAB_CATEGORY = 2000;

export interface TorznabItem {
  title: string;
  modelId: string;
  magnet: string;
  infoHash: string;
  size: number;
  pubdate: string;
  categories: string[];
  license?: string;
  sha256?: string;
  pubkey?: string;
  socialDistance?: number | null;
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Map a parsed kind-2003 event to a Torznab item. */
export function eventToTorznabItem(
  parsed: ParsedModelEvent,
  socialGraph?: CliSocialGraph | null,
): TorznabItem {
  const size = parsed.totalSize;
  const magnet = magnetForEvent(parsed);
  const rel = socialGraph ? socialGraph.getRelation(parsed.event.pubkey) : null;
  return {
    title: parsed.title,
    modelId: parsed.modelId,
    magnet,
    infoHash: parsed.infoHashHex,
    size,
    pubdate: new Date(parsed.event.created_at * 1000).toUTCString(),
    categories: parsed.categories,
    license: parsed.license,
    sha256: parsed.files.find((f) => f.sha256)?.sha256,
    pubkey: parsed.event.pubkey,
    ...(rel ? { socialDistance: rel.distance } : {}),
  };
}

export function buildCapsXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<caps>",
    "<server title=\"NostrFace\" version=\"0.2\" url=\"/\" encodewidth=\"100\" />",
    "<limits max=\"100\" />",
    "<searching>",
    "<search available=\"yes\" supportedParams=\"q\" />",
    "<tv-search available=\"yes\" supportedParams=\"q\" />",
    "<movie-search available=\"no\" supportedParams=\"\" />",
    "<audio-search available=\"no\" supportedParams=\"\" />",
    "</searching>",
    "<categories>",
    `<category id=\"${TORZNAB_CATEGORY}\" name=\"AI Models\">AI model publications (NIP-35 kind 2003)</category>`,
    "</categories>",
    "</caps>",
  ].join("\n");
}

export function buildSearchXml(items: TorznabItem[]): string {
  const rows = items.map((it) => {
    const pairs: [string, string][] = [
      ["infohash", it.infoHash],
      ["modelId", it.modelId],
      ...(it.license ? ([["license", it.license]] as [string, string][]) : []),
      ...(it.sha256 ? ([["sha256", it.sha256]] as [string, string][]) : []),
      ...(it.pubkey ? ([["pubkey", it.pubkey]] as [string, string][]) : []),
      ...(it.socialDistance !== undefined && it.socialDistance !== null
        ? ([["wotDistance", String(it.socialDistance)]] as [string, string][])
        : []),
    ];
    const attrs = pairs
      .flatMap(([k, v]) => [
        `      <torznab:attr name=\"${k}\" value=\"${xmlEscape(v)}\" />`,
        `      <attr name=\"${k}\">${xmlEscape(v)}</attr>`,
      ])
      .join("\n");
    return [
      "    <item>",
      `      <title>${xmlEscape(it.title)}</title>`,
      `      <guid isPermaLink=\"false\">${xmlEscape(it.magnet)}</guid>`,
      `      <link>${xmlEscape(it.magnet)}</link>`,
      `      <comments>${xmlEscape(it.magnet)}</comments>`,
      `      <pubDate>${it.pubdate}</pubDate>`,
      `      <size>${it.size}</size>`,
      `      <enclosure url=\"${xmlEscape(it.magnet)}\" length=\"${it.size}\" type=\"application/x-bittorrent\" />`,
      `      <category xbtid=\"${TORZNAB_CATEGORY}\" name=\"AI Models\" />`,
      attrs,
      "    </item>",
    ].join("\n");
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<rss version=\"2.0\" xmlns:torznab=\"http://torznab.com/schemas/2015/feed\" xmlns:attr=\"http://www.newznab.com/DTD/2010/feeds/attributes/\">",
    '  <channel>',
    "    <title>NostrFace</title>",
    "    <description>Nostr-native open-weight model index (NIP-35 kind 2003)</description>",
    ...rows,
    "  </channel>",
    "</rss>",
  ].join("\n");
}

/** Filter items by case-insensitive whitespace-token match on title/modelId. */
export function filterItems(items: TorznabItem[], query: string): TorznabItem[] {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return items;
  return items.filter((it) => {
    const hay = (it.title + " " + it.modelId).toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
}

export interface TorznabServerOptions {
  port: number;
  host?: string;
  relays: string[];
  /** serve JSON instead of XML (agent mode) */
  json?: boolean;
  /** cache TTL for relay queries, ms (default 3000) */
  cacheTtlMs?: number;
  /** optional Nostr social graph WoT options */
  wot?: CliSocialGraphOptions;
  /** preloaded social graph instance (overrides `wot`) */
  socialGraph?: CliSocialGraph | null;
  /** override item source for tests */
  loadItems?: () => Promise<ParsedModelEvent[]>;
}

export interface TorznabHandle {
  port: number;
  url: string;
  close: () => Promise<void>;
}

async function loadEvents(relays: string[]): Promise<ParsedModelEvent[]> {
  const pool = new RelayPool(relays, { timeoutMs: 8000 });
  await pool.connect();
  let events;
  try {
    events = await pool.query({ kinds: [2003] });
  } finally {
    pool.close();
  }
  const out: ParsedModelEvent[] = [];
  for (const ev of events) {
    const parsed = parseModelEvent(ev);
    if (parsed) out.push(parsed);
  }
  return out;
}

export async function runTorznabServer(opts: TorznabServerOptions): Promise<TorznabHandle> {
  const ttl = opts.cacheTtlMs ?? 3000;
  let cache: { at: number; items: TorznabItem[] } | null = null;
  const socialGraph =
    opts.socialGraph !== undefined
      ? opts.socialGraph
      : await loadCliSocialGraph({ relays: opts.relays, ...opts.wot });
  let liveSub: LiveRootSubscriptionHandle | null = null;
  if (socialGraph && opts.relays.length > 0 && socialGraph.source !== "injected" && !opts.loadItems) {
    liveSub = socialGraph.startLiveRootSubscription(opts.relays, {
      noPublicRelays: opts.wot?.noPublicRelays,
      persist: true,
      onUpdate: () => {
        cache = null;
      },
    });
  }

  const getItems = async (): Promise<TorznabItem[]> => {
    if (cache && Date.now() - cache.at < ttl) return cache.items;
    const parsed = opts.loadItems
      ? await opts.loadItems()
      : await loadEvents(opts.relays);
    const ranked = filterAndRankModelsBySocialGraph(parsed, socialGraph);
    const items = ranked.map((p) => eventToTorznabItem(p, socialGraph));
    cache = { at: Date.now(), items };
    return items;
  };

  const server: Server = createServer((req, res) => {
    const handle = async (): Promise<void> => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname !== "/api" && url.pathname !== "/api/torznab") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "not found; try /api?t=caps" }));
        return;
      }
      const t = url.searchParams.get("t") ?? "";
      const q = url.searchParams.get("q") ?? "";
      if (t === "caps") {
        if (opts.json) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, caps: { category: TORZNAB_CATEGORY, search: ["q"], tvsearch: ["q"] } }));
        } else {
          res.writeHead(200, { "content-type": "application/xml" });
          res.end(buildCapsXml());
        }
        return;
      }
      if (t === "search" || t === "tvsearch") {
        let items: TorznabItem[];
        try {
          items = await getItems();
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (opts.json) {
            res.writeHead(502, { "content-type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: message }));
          } else {
            res.writeHead(200, { "content-type": "application/xml" });
            res.end(buildSearchXml([]));
          }
          return;
        }
        items = filterItems(items, q).slice(0, 100);
        if (opts.json) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, t, q, count: items.length, results: items }, null, 2));
        } else {
          res.writeHead(200, { "content-type": "application/xml" });
          res.end(buildSearchXml(items));
        }
        return;
      }
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: `unsupported t="${t}" (use caps|search|tvsearch)` }));
    };
    handle().catch((err) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, opts.host ?? "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  return {
    port: addr.port,
    url: `http://${opts.host ?? "127.0.0.1"}:${addr.port}/api`,
    close: () => {
      liveSub?.stop();
      liveSub = null;
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}