/**
 * Cloudflare Worker entrypoint for nostrface.co.
 *
 * Serves static SPA assets from env.ASSETS while adding:
 *  - Edge-cached /api/stats.json and /api/catalog.json (backed by relay.nostrface.co)
 *  - Live /llms.txt for AI agents & crawlers
 *  - Dynamic /robots.txt and /sitemap.xml
 *  - Streaming HTMLRewriter SSR content inside <div id="root"> on /, /discover,
 *    /swarm, and /model/:infohash (plus per-model <title>/OG meta tags) so bots,
 *    curl, search engines, and AI fetchers see the live catalog with zero JS needed.
 */

interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

import { verifyEvent, type Event as VerifiedNostrEvent } from "nostr-tools/pure";
import {
  buildCatalogJsonlRows,
  parseCatalogDedupeMode,
  verifyTorrentInfoHash,
} from "./src/lib/catalogJsonl";
import { buildModelOgSvg, buildPageOgSvg, buildProfileOgSvg } from "./og-svg.mjs";
import {
  PINNED_MAINNET_GENESIS_LINEAGE,
  renderCliSsr,
  renderDiscoverSsr,
  renderDonateSsr,
  renderHomeSsr,
  renderModelSsr,
  renderPersistenceSsr,
  renderPrivacySsr,
  renderSwarmSsr,
  renderTermsSsr,
} from "./ssr-html.mjs";

interface ExecutionCtx {
  waitUntil(promise: Promise<unknown>): void;
}

interface Env {
  ASSETS: AssetsBinding;
}

const OAP_CONTENT_ID_RE = /^oap:(?:tree|blob):(?:blake3|sha256|sha3-256):[0-9a-f]{64}$/i;

interface ArchiveSummary {
  modelId: string;
  title: string;
  type: "model" | "dataset";
  infoHashHex: string;
  infoHashV2: string | null;
  oapContentId?: string | null;
  totalSize: number;
  formats: string[];
  license: string | null;
  architecture: string | null;
  quantization: string | null;
  params: string | null;
  baseModel?: string | null;
  revision?: string | null;
  upstream?: string | null;
  pubkey?: string;
  eventId?: string;
  hashesPublished?: boolean;
  hasPickle?: boolean;
  filesCount: number;
  ipfsCids?: string[];
  seeders: number;
  leechers: number;
  likes?: number;
  hfLikes?: number;
  trendingScore?: number;
  completed?: number | null;
  scrapedAt?: number | null;
  healthPubkey?: string | null;
  pullCmd: string;
  url: string;
  createdAt: number;
}

interface RelayStats {
  generatedAt: number;
  totalArchives: number;
  models: number;
  datasets: number;
  totalBytes: number;
  seeders: number;
  leechers: number;
  endangered: number;
  verifiedCount: number;
  topArchives: ArchiveSummary[];
  archives: ArchiveSummary[];
}

interface RawEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig?: string;
}

interface RelaySnapshot {
  generatedAt: number;
  models: RawEvent[];
}

interface ResolvedProfile {
  pubkeyHex: string;
  npub: string;
  shortNpub: string;
  displayName: string;
  nip05: string | null;
  website: string | null;
  verified: boolean;
  slug: string;
  archivesCount: number;
  modelsCount: number;
  datasetsCount: number;
  totalBytes: number;
  totalSeeders: number;
  topTitles: string[];
}

interface Kind0ProfileMeta {
  name: string | null;
  nip05: string | null;
  website: string | null;
}

const PROFILE_WS_RELAYS = [
  "https://relay.nostrface.co/",
  "https://purplepag.es/",
  "https://relay.primal.net/",
] as const;

function cleanWebsiteHost(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const host = u.hostname.replace(/^www\./i, "");
    return host || null;
  } catch {
    return null;
  }
}

async function queryRelayKind0(
  relayHttpUrl: string,
  pubkeyHex: string,
  timeoutMs = 2200,
): Promise<{ createdAt: number; meta: Kind0ProfileMeta } | null> {
  let ws: WebSocket | null = null;
  try {
    const resp = await fetch(relayHttpUrl, {
      headers: { Upgrade: "websocket" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const socket = (resp as unknown as { webSocket?: WebSocket }).webSocket ?? null;
    if (!socket) return null;
    ws = socket;
    (socket as unknown as { accept(): void }).accept();

    return await new Promise<{ createdAt: number; meta: Kind0ProfileMeta } | null>((resolve) => {
      let settled = false;
      let best: { createdAt: number; meta: Kind0ProfileMeta } | null = null;
      const done = (val: { createdAt: number; meta: Kind0ProfileMeta } | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          socket.close(1000, "done");
        } catch {
          /* ignore */
        }
        resolve(val);
      };
      const timer = setTimeout(() => done(best), timeoutMs);

      socket.addEventListener("message", (ev: MessageEvent) => {
        try {
          const msg = JSON.parse(typeof ev.data === "string" ? ev.data : "");
          if (!Array.isArray(msg)) return;
          if (msg[0] === "EVENT" && msg[1] === "ogp0" && msg[2]) {
            const e = msg[2] as RawEvent;
            if (e.kind !== 0 || e.pubkey?.toLowerCase() !== pubkeyHex) return;
            if (!e.sig || !verifyEvent(e as unknown as VerifiedNostrEvent)) return;
            const c = JSON.parse(e.content || "{}") as Record<string, unknown>;
            const rawName =
              (typeof c.display_name === "string" && c.display_name.trim()) ||
              (typeof c.displayName === "string" && c.displayName.trim()) ||
              (typeof c.name === "string" && c.name.trim()) ||
              null;
            const rawNip05 =
              typeof c.nip05 === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.nip05.trim())
                ? c.nip05.trim().toLowerCase()
                : null;
            const website = cleanWebsiteHost(c.website);
            const createdAt = Number(e.created_at) || 0;
            if ((rawName || rawNip05 || website) && (!best || createdAt >= best.createdAt)) {
              best = { createdAt, meta: { name: rawName, nip05: rawNip05, website } };
            }
          } else if (msg[0] === "EOSE" && msg[1] === "ogp0") {
            done(best);
          }
        } catch {
          /* ignore malformed frame */
        }
      });
      socket.addEventListener("error", () => done(best));
      socket.addEventListener("close", () => done(best));

      try {
        socket.send(JSON.stringify(["REQ", "ogp0", { kinds: [0], authors: [pubkeyHex], limit: 1 }]));
      } catch {
        done(null);
      }
    });
  } catch {
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
    return null;
  }
}

async function fetchKind0Profile(
  pubkeyHex: string,
  ctx?: ExecutionCtx,
): Promise<Kind0ProfileMeta | null> {
  const cache = (caches as unknown as { default: Cache }).default;
  const cacheKey = new Request(`https://nostrface.co/__cache/kind0/${pubkeyHex}`, { method: "GET" });
  try {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const parsed = (await cached.json()) as Kind0ProfileMeta | null;
      return parsed;
    }
  } catch {
    /* ignore cache error */
  }

  const results = await Promise.all(
    PROFILE_WS_RELAYS.map((relayUrl) => queryRelayKind0(relayUrl, pubkeyHex, 2200)),
  );
  let best: { createdAt: number; meta: Kind0ProfileMeta } | null = null;
  for (const r of results) {
    if (!r) continue;
    if (!best || r.createdAt > best.createdAt) best = r;
  }
  const meta = best?.meta ?? null;
  const ttl = meta?.name ? 3600 : 300;
  const putPromise = cache
    .put(
      cacheKey,
      new Response(JSON.stringify(meta), {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": `public, max-age=${ttl}`,
        },
      }),
    )
    .catch(() => {});
  if (ctx) ctx.waitUntil(putPromise);
  else await putPromise;
  return meta;
}

const RELAY_ORIGINS = [
  { id: "eu", url: "https://relay.nostrface.co" },
  { id: "de", url: "https://relay3.nostrface.co" },
  { id: "us", url: "https://relay2.nostrface.co" },
] as const;
const ONION_HOST = "nostrfacer765mwwdv5rktad4zxdbs33x3d2bbnxpkd4juk4f6v5ityd.onion";
const ONION_URL = `http://${ONION_HOST}/`;
const ONION_RELAY = `ws://${ONION_HOST}/relay`;

/* Minimal Bech32 npub encode/decode (zero extra bundle deps) */
const B32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function b32Polymod(values: number[]): number {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const b = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((b >>> i) & 1) chk ^= GEN[i];
  }
  return chk;
}
function b32HrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >>> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
  return out;
}
function convertBits(data: number[], from: number, to: number, pad: boolean): number[] | null {
  let acc = 0, bits = 0;
  const ret: number[] = [];
  const maxv = (1 << to) - 1;
  for (const v of data) {
    if (v < 0 || v >>> from !== 0) return null;
    acc = (acc << from) | v;
    bits += from;
    while (bits >= to) {
      bits -= to;
      ret.push((acc >>> bits) & maxv);
    }
  }
  if (pad) {
    if (bits > 0) ret.push((acc << (to - bits)) & maxv);
  } else if (bits >= from || ((acc << (to - bits)) & maxv)) {
    return null;
  }
  return ret;
}
function decodeNpub(bech: string): string | null {
  const s = bech.trim().toLowerCase();
  if (!s.startsWith("npub1")) return null;
  const data: number[] = [];
  for (let i = 5; i < s.length; i++) {
    const idx = B32_CHARSET.indexOf(s[i]);
    if (idx === -1) return null;
    data.push(idx);
  }
  if (data.length < 7) return null;
  if (b32Polymod([...b32HrpExpand("npub"), ...data]) !== 1) return null;
  const bytes = convertBits(data.slice(0, -6), 5, 8, false);
  if (!bytes || bytes.length !== 32) return null;
  return bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
}
function encodeNpub(hex: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < 64; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  const words = convertBits(bytes, 8, 5, true) ?? [];
  const pm = b32Polymod([...b32HrpExpand("npub"), ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = Array.from({ length: 6 }, (_, i) => (pm >>> (5 * (5 - i))) & 31);
  return "npub1" + [...words, ...checksum].map((v) => B32_CHARSET[v]).join("");
}
function truncNpub(npub: string): string {
  return npub.length > 26 ? `${npub.slice(0, 15)}...${npub.slice(-8)}` : npub;
}

let cachedFonts: Uint8Array[] | null = null;
async function loadOgFonts(env: Env, origin: string): Promise<Uint8Array[]> {
  if (cachedFonts) return cachedFonts;
  const paths = [
    "/fonts/space-grotesk-700.ttf",
    "/fonts/jetbrains-mono-400.ttf",
    "/fonts/jetbrains-mono-700.ttf",
  ];
  const bufs = await Promise.all(
    paths.map(async (p) => {
      const r = await env.ASSETS.fetch(new Request(`${origin}${p}`));
      if (!r.ok) throw new Error(`font asset missing: ${p}`);
      return new Uint8Array(await r.arrayBuffer());
    }),
  );
  cachedFonts = bufs;
  return bufs;
}

async function renderSvgToPng(svg: string, env: Env, origin: string): Promise<Uint8Array> {
  const [{ Resvg }, fontBuffers] = await Promise.all([
    import("@cf-wasm/resvg"),
    loadOgFonts(env, origin),
  ]);
  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: 1200 },
    font: {
      fontBuffers,
      defaultFontFamily: "JetBrains Mono",
    },
  });
  return resvg.render().asPng();
}

async function resolveProfileForOg(
  rawId: string,
  env: Env,
  origin: string,
  ctx?: ExecutionCtx,
): Promise<ResolvedProfile | null> {
  const id = decodeURIComponent(rawId).trim();
  if (!id) return null;

  // Load verified NIP-05 registry from static asset
  let nip05Names: Record<string, string> = {};
  try {
    const r = await env.ASSETS.fetch(new Request(`${origin}/.well-known/nostr.json`));
    if (r.ok) {
      const j = (await r.json()) as { names?: Record<string, string> };
      nip05Names = j.names ?? {};
    }
  } catch {
    /* ignore */
  }

  let pubkeyHex: string | null = null;
  let matchedNip05Name: string | null = null;

  if (/^[0-9a-f]{64}$/i.test(id)) {
    pubkeyHex = id.toLowerCase();
  } else if (/^npub1[0-9a-z]+$/i.test(id)) {
    pubkeyHex = decodeNpub(id);
  } else {
    const handle = id.toLowerCase().replace(/@nostrface\.co$/, "");
    if (nip05Names[handle]) {
      pubkeyHex = nip05Names[handle].toLowerCase();
      matchedNip05Name = handle;
    }
  }

  if (!pubkeyHex) return null;

  // Reverse lookup in NIP-05 registry for verified badge
  if (!matchedNip05Name) {
    for (const [name, hex] of Object.entries(nip05Names)) {
      if (hex.toLowerCase() === pubkeyHex) {
        matchedNip05Name = name;
        if (name === "_") break;
      }
    }
  }

  const npub = encodeNpub(pubkeyHex);
  const shortNpub = truncNpub(npub);
  const verified = Boolean(matchedNip05Name);
  const registryNip05 = matchedNip05Name ? `${matchedNip05Name}@nostrface.co` : null;

  const [stats, kind0] = await Promise.all([
    fetchRelayJson<RelayStats>("/stats.json", 120, ctx),
    matchedNip05Name === "_" || matchedNip05Name === "nostrface" || matchedNip05Name === "indexer"
      ? Promise.resolve<Kind0ProfileMeta | null>(null)
      : fetchKind0Profile(pubkeyHex, ctx),
  ]);

  // Only display NIP-05 handles verified against nostrface.co/.well-known/nostr.json in SSR/OG cards
  const nip05 = registryNip05 ?? null;
  const website = kind0?.website ?? null;

  // Collect unique archives published by this pubkey directly from lightweight /stats.json
  const pubArchives: ArchiveSummary[] = [];
  const seenHashes = new Set<string>();
  for (const a of stats?.archives ?? []) {
    if (a.pubkey?.toLowerCase() !== pubkeyHex) continue;
    const h = a.infoHashHex.toLowerCase();
    if (seenHashes.has(h)) continue;
    seenHashes.add(h);
    pubArchives.push(a);
  }

  pubArchives.sort((a, b) => b.seeders - a.seeders || b.createdAt - a.createdAt);
  let modelsCount = 0;
  let datasetsCount = 0;
  let totalBytes = 0;
  let totalSeeders = 0;
  for (const a of pubArchives) {
    if (a.type === "dataset") datasetsCount++;
    else modelsCount++;
    totalBytes += a.totalSize;
    totalSeeders += a.seeders;
  }

  const displayName =
    matchedNip05Name === "_" || matchedNip05Name === "nostrface" || matchedNip05Name === "indexer"
      ? "NostrFace Indexer"
      : kind0?.name || (matchedNip05Name ? matchedNip05Name : shortNpub);

  return {
    pubkeyHex,
    npub,
    shortNpub,
    displayName,
    nip05,
    website,
    verified,
    slug: matchedNip05Name && matchedNip05Name !== "_" ? matchedNip05Name : npub,
    archivesCount: pubArchives.length,
    modelsCount,
    datasetsCount,
    totalBytes,
    totalSeeders,
    topTitles: pubArchives.slice(0, 3).map((a) => a.title),
  };
}

function humanSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let v = bytes;
  let u = 0;
  while (v >= 1000 && u < units.length - 1) {
    v /= 1000;
    u++;
  }
  return `${u === 0 || (v >= 100 && u < 4) ? Math.round(v) : v.toFixed(1)} ${units[u]}`;
}

function edgeCache(): Cache | null {
  try {
    return (caches as unknown as { default?: Cache }).default ?? null;
  } catch {
    return null;
  }
}

async function serveCachedRelayJson(
  cacheUrl: string,
  upstreamPath: string,
  ttlSeconds: number,
  swrSeconds: number,
  ctx?: ExecutionCtx,
): Promise<Response> {
  const cache = edgeCache();
  const cacheKey = new Request(cacheUrl, { method: "GET" });

  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) {
      const headers = new Headers(hit.headers);
      headers.set("X-Edge-Cache", "HIT");
      return new Response(hit.body, { status: hit.status, headers });
    }
  }

  let sawNotFound = false;
  const upstreamTimeoutMs =
    upstreamPath === "/snapshot.json" || upstreamPath === "/patches.json" ? 15_000 : 4_500;
  for (const origin of RELAY_ORIGINS) {
    try {
      const upstream = await fetch(`${origin.url}${upstreamPath}`, {
        cf: { cacheTtl: ttlSeconds, cacheEverything: true },
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(upstreamTimeoutMs),
      } as RequestInit);
      if (upstream.status === 404) {
        sawNotFound = true;
        continue;
      }
      if (!upstream.ok) continue;
      const baseHeaders = {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": `public, max-age=${ttlSeconds}, s-maxage=${ttlSeconds}, stale-while-revalidate=${swrSeconds}`,
        "Access-Control-Allow-Origin": "*",
        "X-Relay-Origin": origin.id,
      };
      const res = new Response(upstream.body, {
        status: 200,
        headers: { ...baseHeaders, "X-Edge-Cache": "MISS" },
      });
      if (cache) {
        const toCache = res.clone();
        const putPromise = cache.put(cacheKey, toCache).catch(() => undefined);
        if (ctx) ctx.waitUntil(putPromise);
        else await putPromise;
      }
      return res;
    } catch {
      /* fail over to next relay origin */
    }
  }

  if (sawNotFound) {
    return new Response(JSON.stringify({ error: "not_found" }), {
      status: 404,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=30",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }
  return new Response(JSON.stringify({ error: "relay_unavailable" }), {
    status: 503,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

interface RawPatchEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

async function fetchRelayPatchesPayload(): Promise<{
  originId: string;
  patches: RawPatchEvent[];
  updatedAt?: number;
} | null> {
  for (const origin of RELAY_ORIGINS) {
    try {
      const upstream = await fetch(`${origin.url}/patches.json`, {
        cf: { cacheTtl: 60, cacheEverything: true },
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      } as RequestInit);
      if (!upstream.ok) continue;
      const data = (await upstream.json()) as {
        patches?: RawPatchEvent[];
        updatedAt?: number;
      };
      if (!Array.isArray(data?.patches)) continue;
      return {
        originId: origin.id,
        patches: data.patches,
        updatedAt: typeof data.updatedAt === "number" ? data.updatedAt : undefined,
      };
    } catch {
      /* fail over to next relay origin */
    }
  }
  return null;
}

const PATCH_INLINE_MAX_CONTENT_CHARS = 4096;

/**
 * Lightweight edge-cached metadata index for `/patches` & `ModelDetail`.
 * Omits large (>4 KiB) base64 payloads so 8+ GLP patches load in ~3 KiB gzip (<50 ms)
 * instead of 4.75 MB, while keeping tiny QR-ready payloads inline.
 */
async function serveCachedPatchesIndex(
  cacheUrl: string,
  ctx?: ExecutionCtx,
): Promise<Response> {
  const cache = edgeCache();
  const cacheKey = new Request(cacheUrl, { method: "GET" });
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) {
      const headers = new Headers(hit.headers);
      headers.set("X-Edge-Cache", "HIT");
      return new Response(hit.body, { status: hit.status, headers });
    }
  }

  const fetched = await fetchRelayPatchesPayload();
  if (!fetched) {
    return new Response(JSON.stringify({ error: "relay_unavailable" }), {
      status: 503,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  const slim = fetched.patches.map((ev) => {
    const content = typeof ev.content === "string" ? ev.content : "";
    const omit = content.length > PATCH_INLINE_MAX_CONTENT_CHARS;
    return {
      id: ev.id,
      pubkey: ev.pubkey,
      created_at: ev.created_at,
      kind: ev.kind,
      tags: ev.tags,
      sig: ev.sig,
      content: omit ? "" : content,
      ...(omit ? { payloadOmitted: true, contentLength: content.length } : {}),
    };
  });

  const body = JSON.stringify({
    count: slim.length,
    updatedAt: fetched.updatedAt ?? Math.floor(Date.now() / 1000),
    patches: slim,
  });
  const res = new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=60, s-maxage=60, stale-while-revalidate=600",
      "Access-Control-Allow-Origin": "*",
      "X-Relay-Origin": fetched.originId,
      "X-Edge-Cache": "MISS",
    },
  });
  if (cache) {
    const putPromise = cache.put(cacheKey, res.clone()).catch(() => undefined);
    if (ctx) ctx.waitUntil(putPromise);
    else await putPromise;
  }
  return res;
}

/**
 * Immutable edge-cached single kind:2006 event with full binary `content` payload,
 * fetched on demand when a user clicks "Verify & Inspect" or downloads `.gguf`/`.safetensors`.
 */
async function serveCachedSinglePatch(
  cacheUrl: string,
  eventId: string,
  ctx?: ExecutionCtx,
): Promise<Response> {
  const cache = edgeCache();
  const cacheKey = new Request(cacheUrl, { method: "GET" });
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) {
      const headers = new Headers(hit.headers);
      headers.set("X-Edge-Cache", "HIT");
      return new Response(hit.body, { status: hit.status, headers });
    }
  }

  const fetched = await fetchRelayPatchesPayload();
  if (!fetched) {
    return new Response(JSON.stringify({ error: "relay_unavailable" }), {
      status: 503,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  const target = eventId.toLowerCase();
  const hit = fetched.patches.find((ev) => String(ev.id || "").toLowerCase() === target);
  if (!hit) {
    return new Response(JSON.stringify({ error: "not_found" }), {
      status: 404,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=30",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  const res = new Response(JSON.stringify({ ok: true, event: hit }), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=86400, s-maxage=86400, immutable",
      "Access-Control-Allow-Origin": "*",
      "X-Relay-Origin": fetched.originId,
      "X-Edge-Cache": "MISS",
    },
  });
  if (cache) {
    const putPromise = cache.put(cacheKey, res.clone()).catch(() => undefined);
    if (ctx) ctx.waitUntil(putPromise);
    else await putPromise;
  }
  return res;
}

interface CompactCatalogIndex {
  v: 2;
  generatedAt: number;
  totalArchives: number;
  models: number;
  datasets: number;
  totalBytes: number;
  seeders: number;
  leechers: number;
  endangered: number;
  verifiedCount: number;
  pubkeys: string[];
  rows: [
    string,
    string | null,
    0 | 1,
    string,
    string | null,
    string | null,
    number,
    string[],
    string | null,
    string | null,
    string | null,
    string | null,
    string | null,
    string | null,
    string | 0 | null,
    number,
    0 | 1,
    number,
    string[] | null,
    number,
    number,
    number | null,
    number | null,
    number,
    number,
    number?,
    number?,
    number?,
  ][];
}

function rehydrateCompactCatalog(c: CompactCatalogIndex): RelayStats {
  const pubkeys = Array.isArray(c.pubkeys) ? c.pubkeys : [];
  const archives: ArchiveSummary[] = (Array.isArray(c.rows) ? c.rows : []).map((r) => {
    const modelId = r[0];
    const type: "model" | "dataset" = r[2] === 1 ? "dataset" : "model";
    const infoHashHex = r[3];
    const revision = r[13];
    const upCode = r[14];
    const upstream =
      upCode === 0
        ? type === "dataset"
          ? `https://huggingface.co/datasets/${modelId}`
          : `https://huggingface.co/${modelId}`
        : upCode;
    const revFlag = revision ? ` --revision ${shellQuote(revision)}` : "";
    return {
      modelId,
      title: r[1] ?? modelId,
      type,
      infoHashHex,
      infoHashV2: r[4],
      oapContentId: r[5],
      totalSize: r[6],
      formats: r[7] ?? [],
      license: r[8],
      architecture: r[9],
      quantization: r[10],
      params: r[11],
      baseModel: r[12],
      revision,
      upstream,
      pubkey: r[15] >= 0 ? pubkeys[r[15]] : undefined,
      hashesPublished: r[16] === 1,
      filesCount: r[17],
      ...(r[18] && r[18].length > 0 ? { ipfsCids: r[18] } : {}),
      seeders: r[19],
      leechers: r[20],
      likes: typeof r[25] === "number" ? r[25] : 0,
      hfLikes: typeof r[26] === "number" ? r[26] : 0,
      trendingScore: typeof r[27] === "number" ? r[27] : 0,
      completed: r[21],
      scrapedAt: r[22],
      healthPubkey: r[23] >= 0 ? pubkeys[r[23]] ?? null : null,
      pullCmd: `nf pull ${shellQuote(modelId)}${revFlag} --seed`,
      url: `https://nostrface.co/model/${infoHashHex}`,
      createdAt: r[24],
    };
  });
  const topArchives = [...archives]
    .sort((a, b) => b.seeders - a.seeders || b.createdAt - a.createdAt)
    .slice(0, 30);
  return {
    generatedAt: c.generatedAt,
    totalArchives: c.totalArchives,
    models: c.models,
    datasets: c.datasets,
    totalBytes: c.totalBytes,
    seeders: c.seeders,
    leechers: c.leechers,
    endangered: c.endangered,
    verifiedCount: c.verifiedCount,
    topArchives,
    archives,
  };
}

async function fetchRelayJson<T>(
  path: "/stats.json" | "/catalog-index.json" | "/snapshot.json" | "/oap-lineage.json",
  ttlSeconds = 120,
  ctx?: ExecutionCtx,
): Promise<T | null> {
  if (path === "/stats.json") {
    try {
      const compactRes = await serveCachedRelayJson(
        "https://nostrface.co/api/catalog-index.json",
        "/catalog-index.json",
        ttlSeconds,
        ttlSeconds * 5,
        ctx,
      );
      if (compactRes.ok) {
        const compact = (await compactRes.json()) as CompactCatalogIndex;
        if (compact && compact.v === 2 && Array.isArray(compact.rows)) {
          return rehydrateCompactCatalog(compact) as unknown as T;
        }
      }
    } catch {
      /* fall through to legacy /stats.json */
    }
  }
  const apiPath =
    path === "/stats.json"
      ? "/api/stats.json"
      : path === "/catalog-index.json"
        ? "/api/catalog-index.json"
        : path === "/oap-lineage.json"
          ? "/api/oap-lineage.json"
          : "/api/catalog.json";
  try {
    const res = await serveCachedRelayJson(
      `https://nostrface.co${apiPath}`,
      path,
      ttlSeconds,
      ttlSeconds * 5,
      ctx,
    );
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

const SAFE_SHELL_ARG = /^[A-Za-z0-9._/@:+-]+$/;
function shellQuote(arg: string): string {
  const s = String(arg);
  if (s.length > 0 && SAFE_SHELL_ARG.test(s) && !s.startsWith("-")) return s;
  return `'${s.replace(/'/g, "'\\''")}'`;
}

const HTML_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' wss: https: http://127.0.0.1:*",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join("; ");

function applyHtmlSecurityHeaders(headers: Headers): void {
  headers.set("Content-Security-Policy", HTML_CSP);
  headers.set("X-Frame-Options", "DENY");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
}

function buildLlmsTxt(stats: RelayStats | null): string {
  const lines: string[] = [
    "# NostrFace (https://nostrface.co)",
    "",
    "> Uncensorable open-weight AI model & dataset archive indexed via cryptographically signed Nostr kind:2003 events and distributed peer-to-peer over BEP-52 hybrid BitTorrent v1+v2 swarms and HTTP WebSeeds.",
    "",
    "- Canonical Web: https://nostrface.co",
    "- Default Nostr Relays (WebSocket): wss://relay.nostrface.co (UK), wss://relay3.nostrface.co (DE), wss://relay2.nostrface.co (US)",
    `- Tor v3 .onion Mirror: ${ONION_URL}`,
    `- Tor v3 .onion Relay: ${ONION_RELAY}`,
    "- Source Code (MIT): https://github.com/nostrface/nostrface",
    "- Support / Donate: https://pwa.cash/s/xbtoshi?r=nostrface",
    "- X: https://x.com/nostrface",
    "",
    "## Live Network Stats",
  ];

  if (stats) {
    lines.push(
      `- Total Indexed Archives: ${stats.totalArchives} (${stats.models} models, ${stats.datasets} datasets)`,
      `- Total Indexed Payload: ${humanSize(stats.totalBytes)}`,
      `- Active Swarm Peers: ${stats.seeders} seeders / ${stats.leechers} leechers`,
      `- SHA-256 Verified Manifests: ${stats.verifiedCount}/${stats.totalArchives}`,
      `- Endangered Archives (<3 seeders): ${stats.endangered}`,
      `- Snapshot Updated: ${new Date(stats.generatedAt * 1000).toISOString()}`,
    );
  } else {
    lines.push("- Live relay stats temporarily unavailable; query wss://relay.nostrface.co directly.");
  }

  lines.push(
    "",
    "## Machine-Readable Endpoints",
    "- GET https://nostrface.co/api/stats.json — Live catalog counts and parsed archive summaries",
    "- GET https://nostrface.co/api/catalog.jsonl — Newline-delimited JSON catalog (modelId, revision, license, formats, hasPickle, btih, btmh, oapContentId, totalSize, filesCount, seeders, revisionSeeders, supersededBy; supports ?dedupe=swarm or ?canonical=1)",
    "- GET https://nostrface.co/api/torrents/<btih-or-btmh>.torrent — SHA-1/SHA-256 verified BitTorrent metainfo (.torrent) file",
    "- GET https://nostrface.co/api/catalog.json — Raw cryptographically signed Nostr kind:2003 & kind:2005 events",
    "- GET https://nostrface.co/sitemap.xml — Full index of model & dataset pages",
    "- WSS wss://relay.nostrface.co — Primary Nostr NIP-01 / NIP-35 WebSocket relay (UK)",
    "- WSS wss://relay3.nostrface.co — Secondary Nostr NIP-01 / NIP-35 WebSocket mirror (DE)",
    "- WSS wss://relay2.nostrface.co — Secondary Nostr NIP-01 / NIP-35 WebSocket mirror (US)",
    "- Tor .onion Relays: ws://nostrfacer765mwwdv5rktad4zxdbs33x3d2bbnxpkd4juk4f6v5ityd.onion/relay (EU), ws://nfrelayts5ygocgfl3ndw7xehmh2mvpnqab7v4pfvtkssn7dyr4ptcqd.onion (US)",
    "",
    "## CLI Quickstart (`nf` and `nf-relay`)",
    "```sh",
    "curl -fsSL https://nostrface.co/install.sh | sh",
    "nf search \"qwen\"",
    "nf pledge --disk 50G --upload-limit 5M",
    "nf pull Qwen/Qwen4-35B-A3B --seed",
    "nf run OBLITERATUS/Inkling-2-Mini-OBLITERATED --port 8080",
    "nf cross-seed --auto --daemon --upload-limit 5M",
    "docker run -d -p 51413:51413/tcp -p 51413:51413/udp -v nf-data:/data ghcr.io/nostrface/nf pledge --disk 50G --upload-limit 5M --yes",
    "```",
  );

  if (stats && stats.topArchives.length > 0) {
    lines.push("", "## Top Active Archives (Models & Datasets)");
    for (const a of stats.topArchives.slice(0, 25)) {
      const fmt = a.formats.length > 0 ? a.formats.join("/") : a.type;
      const lic = a.license ? ` · ${a.license}` : "";
      const cmd = `nf pull ${shellQuote(a.modelId)} --seed`;
      lines.push(
        `- [${a.title}](${a.url}) (${a.modelId}) — ${a.type} · ${fmt} · ${humanSize(a.totalSize)}${lic} · ${a.seeders} seeders · \`${cmd}\``,
      );
    }
  }

  return lines.join("\n") + "\n";
}

function xmlEscape(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function magnetForSummary(a: ArchiveSummary): string {
  const parts = [`xt=urn:btih:${encodeURIComponent(a.infoHashHex.toLowerCase())}`];
  if (a.infoHashV2 && /^[0-9a-f]{64}$/i.test(a.infoHashV2)) {
    parts.push(`xt=urn:btmh:1220${encodeURIComponent(a.infoHashV2.toLowerCase())}`);
  }
  parts.push(`dn=${encodeURIComponent(a.modelId || a.title)}`);
  if (a.totalSize > 0) parts.push(`xl=${a.totalSize}`);
  parts.push(`tr=${encodeURIComponent("udp://tracker.nostrface.co:6969/announce")}`);
  parts.push("tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce");
  parts.push("tr=udp%3A%2F%2Fopen.stealth.si%3A80%2Fannounce");
  return `magnet:?${parts.join("&")}`;
}

function buildRssFeedXml(stats: RelayStats | null, params: URLSearchParams): string {
  const typeFilter = (params.get("type") || "").toLowerCase();
  const endangeredOnly = params.get("endangered") === "1" || params.get("endangered") === "true";
  const limit = Math.max(1, Math.min(200, Number(params.get("limit") || "50") || 50));
  let items = [...(stats?.archives ?? [])];
  if (typeFilter === "model" || typeFilter === "dataset") {
    items = items.filter((a) => a.type === typeFilter);
  }
  if (endangeredOnly) {
    items = items.filter((a) => a.seeders < 3);
  }
  items.sort((a, b) => b.createdAt - a.createdAt);
  items = items.slice(0, limit);

  const xmlItems = items
    .map((a) => {
      const magnet = magnetForSummary(a);
      const link = `https://nostrface.co/model/${encodeURIComponent(a.infoHashHex)}`;
      const pubDate = new Date((a.createdAt || Math.floor(Date.now() / 1000)) * 1000).toUTCString();
      const desc = `${a.modelId} (${a.type}, ${humanSize(a.totalSize)}, ${a.filesCount} files, ${a.seeders} seeders)`;
      return `  <item>
    <title>${xmlEscape(a.modelId || a.title)}</title>
    <link>${xmlEscape(link)}</link>
    <guid isPermaLink="false">${xmlEscape(a.infoHashHex.toLowerCase())}</guid>
    <pubDate>${xmlEscape(pubDate)}</pubDate>
    <description>${xmlEscape(desc)}</description>
    <enclosure url="${xmlEscape(magnet)}" length="${Math.max(0, a.totalSize)}" type="application/x-bittorrent" />
  </item>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
  <title>NostrFace Open-Weight AI Archives</title>
  <link>https://nostrface.co/</link>
  <description>Censorship-resistant open-weight AI models and datasets indexed on Nostr NIP-35 (kind:2003) and distributed via BEP-52 hybrid BitTorrent.</description>
  <atom:link href="https://nostrface.co/feed.xml" rel="self" type="application/rss+xml" />
${xmlItems}
</channel>
</rss>
`;
}

function buildTorznabXml(stats: RelayStats | null, params: URLSearchParams): string {
  const t = (params.get("t") || "caps").toLowerCase();
  if (t === "caps") {
    return `<?xml version="1.0" encoding="UTF-8"?>
<caps>
  <server version="1.0" title="NostrFace" strapline="Uncensorable Open-Weight AI Archive (Nostr NIP-35 + BEP-52)" url="https://nostrface.co/" />
  <limits max="200" default="50" />
  <registration available="no" open="no" />
  <searching>
    <search available="yes" supportedParams="q" />
    <tv-search available="no" supportedParams="" />
    <movie-search available="no" supportedParams="" />
  </searching>
  <categories>
    <category id="8000" name="Other">
      <subcat id="8010" name="AI Models" />
      <subcat id="8020" name="AI Datasets" />
    </category>
  </categories>
</caps>
`;
  }
  const q = (params.get("q") || "").trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  const limit = Math.max(1, Math.min(200, Number(params.get("limit") || "50") || 50));
  const offset = Math.max(0, Number(params.get("offset") || "0") || 0);
  const cat = (params.get("cat") || "").trim();

  let items = [...(stats?.archives ?? [])];
  if (cat === "8010") items = items.filter((a) => a.type === "model");
  else if (cat === "8020") items = items.filter((a) => a.type === "dataset");
  if (tokens.length > 0) {
    items = items.filter((a) => {
      const hay = `${a.modelId} ${a.title} ${a.type} ${a.formats.join(" ")} ${a.quantization ?? ""} ${a.infoHashHex}`.toLowerCase();
      return tokens.every((tok) => hay.includes(tok));
    });
  }
  items.sort((a, b) => b.seeders - a.seeders || b.createdAt - a.createdAt);
  const total = items.length;
  const page = items.slice(offset, offset + limit);

  const xmlItems = page
    .map((a) => {
      const magnet = magnetForSummary(a);
      const link = `https://nostrface.co/model/${encodeURIComponent(a.infoHashHex)}`;
      const pubDate = new Date((a.createdAt || Math.floor(Date.now() / 1000)) * 1000).toUTCString();
      const subcat = a.type === "dataset" ? "8020" : "8010";
      return `    <item>
      <title>${xmlEscape(a.modelId || a.title)}</title>
      <guid isPermaLink="true">${xmlEscape(link)}</guid>
      <link>${xmlEscape(magnet)}</link>
      <comments>${xmlEscape(link)}</comments>
      <pubDate>${xmlEscape(pubDate)}</pubDate>
      <size>${Math.max(0, a.totalSize)}</size>
      <enclosure url="${xmlEscape(magnet)}" length="${Math.max(0, a.totalSize)}" type="application/x-bittorrent" />
      <torznab:attr name="category" value="8000" />
      <torznab:attr name="category" value="${subcat}" />
      <torznab:attr name="size" value="${Math.max(0, a.totalSize)}" />
      <torznab:attr name="infohash" value="${xmlEscape(a.infoHashHex.toLowerCase())}" />
      <torznab:attr name="magneturl" value="${xmlEscape(magnet)}" />
      <torznab:attr name="seeders" value="${Math.max(0, a.seeders)}" />
      <torznab:attr name="peers" value="${Math.max(0, a.seeders + a.leechers)}" />
      <torznab:attr name="downloadvolumefactor" value="0" />
      <torznab:attr name="uploadvolumefactor" value="1" />
    </item>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:torznab="http://torznab.com/schemas/2015/feed">
  <channel>
    <title>NostrFace Torznab</title>
    <link>https://nostrface.co/</link>
    <description>NostrFace decentralized open-weight AI Torznab feed</description>
    <torznab:response offset="${offset}" total="${total}" />
${xmlItems}
  </channel>
</rss>
`;
}

const GUIDE_SSR_META: Record<string, { title: string; description: string }> = {
  "what-are-open-weights": {
    title: "DOC-01: What Are Open-Weight AI Models? — NostrFace Field Manual",
    description:
      "Closed APIs rent intelligence behind rate limits and logging. Learn what open-weight models (.safetensors, .gguf, MLX) are and why holding weights locally matters.",
  },
  "why-decentralization": {
    title: "DOC-02: Why Decentralize AI Weights? — NostrFace Field Manual",
    description:
      "Why centralized model hubs create a single point of takedown, geoblocking, and silent edits — and how NostrFace unbundles discovery, transport, and verification.",
  },
  "what-is-nostr": {
    title: "DOC-03: What Is Nostr? Keys, Relays, kind:2003 & Web of Trust — NostrFace Field Manual",
    description:
      "A clear, zero-jargon guide to Nostr keypairs (npub/nsec), dumb relays, NIP-35 kind:2003 model manifests, NIP-05 identity, Web of Trust, and Lightning Zaps.",
  },
  "what-is-nsite": {
    title: "DOC-04: What Is Nsite & Blossom? Zero-DNS Web Hosting — NostrFace Field Manual",
    description:
      "How Nsite (kind:34128) and Blossom SHA-256 blob servers make the NostrFace web app runnable with zero DNS alongside Tor v3 .onion mirrors.",
  },
  quickstart: {
    title: "DOC-05: Pull Any Open-Weight Model in 30 Seconds — NostrFace Field Manual",
    description:
      "Install nf (Rust) or nf-go (Go), pull full repos or single GGUF quants over BitTorrent v1+v2 and 8× parallel WebSeeds, and verify every byte against SHA-256.",
  },
  "bep52-webseed": {
    title: "DOC-06: BEP-52 Hybrid Torrents & 8× Parallel WebSeeds — NostrFace Field Manual",
    description:
      "How NostrFace combines BitTorrent v1+v2 hybrid infohashes, stateless BEP-19 HTTP WebSeeds, and Packing Standard v1.1 for line-speed pulls and unified swarms.",
  },
  "python-hf": {
    title: "DOC-07: Drop-In HF_ENDPOINT for Transformers, vLLM & Diffusers — NostrFace Field Manual",
    description:
      "Run nf serve locally and point Hugging Face transformers, vLLM, and diffusers at HF_ENDPOINT=http://127.0.0.1:8787 with zero code changes.",
  },
  "ollama-llamacpp": {
    title: "DOC-08: Run GGUF Quants in Ollama, llama.cpp & LM Studio — NostrFace Field Manual",
    description:
      "Pull only the exact GGUF quantization slice you need with --slice and run locally via llama-server, Ollama Modelfiles, LM Studio, or Apple Silicon MLX.",
  },
  "airgapped-cluster": {
    title: "DOC-09: Air-Gapped & Offline GPU Cluster Verification — NostrFace Field Manual",
    description:
      "Stage verified weights + signed kind:2003 JSON manifests on a bastion host and verify Schnorr signatures and SHA-256 hashes completely offline.",
  },
  "cross-seed": {
    title: "DOC-10: Zero-Copy Cross-Seed Existing Weights — NostrFace Field Manual",
    description:
      "Match existing Hugging Face, Ollama, or LM Studio weights against Packing Standard v1.1 swarms and seed immediately with 0 GB duplicate disk.",
  },
  "seedbox-nas": {
    title: "DOC-11: Run a 24/7 Seedbox, NAS or Automated Node — NostrFace Field Manual",
    description:
      "Auto-rescue endangered (<3 seeder) weights with nf pledge, Docker, systemd, or wire qBittorrent and Prowlarr via NostrFace RSS 2.0 and Torznab.",
  },
  "publish-archive": {
    title: "DOC-12: Archive & Publish Signed Releases on Nostr — NostrFace Field Manual",
    description:
      "Archive public Hugging Face repos with zero local disk via our stream-hasher or sign local weights as NIP-35 kind:2003 events with Packing Standard v1.1.",
  },
  "verify-trust": {
    title: "DOC-13: 3-Layer Verification, NIP-05 & Web of Trust — NostrFace Field Manual",
    description:
      "How NostrFace protects downloads with Nostr Schnorr signatures, NIP-05 identity, --author pinning, and BitTorrent v2 SHA-256 Merkle trees.",
  },
  "zaps-bounties": {
    title: "DOC-14: Lightning Zaps (NIP-57) & Monero Xaps (NKIP-0002) — NostrFace Field Manual",
    description:
      "Configure NIP-57 Lightning Zaps (lud16) and NKIP-0002 verifiable Monero Xaps (nkips.org, kind:10133 + kind:9042) in one nf profile command for zero-KYC publisher & seeder tips.",
  },
  "lineage-3d-api": {
    title: "DOC-15: 3D Model Lineage Forest, Swarm Galaxy & Open APIs — NostrFace Field Manual",
    description:
      "Explore 1,600+ models in the 60fps 3D Model Forest (/discover/3d), 3D Swarm Galaxy (/swarm/3d), and zero-auth public NDJSON (/api/catalog.jsonl), JSON, RSS, Torznab, and llms.txt endpoints.",
  },
  "relay-mirror": {
    title: "DOC-16: Tor v3 .onion, Nsite & Sovereign Relay Mirrors — NostrFace Field Manual",
    description:
      "Mirror the full NostrFace catalog on a $4/mo VPS (~60 MB RAM, zero weight binaries), over Tor v3 .onion, or locally via Nsite with zero DNS.",
  },
  "lab-self-publishing": {
    title: "DOC-17: Self-Publish & Claim Models as an Official AI Lab — NostrFace Field Manual",
    description:
      "Zero-KYC cryptographic model claiming for AI labs: declare your npub in README.md, sign canonical Packing v1.1 kind:2003 releases, receive direct NIP-57 Zaps, and turn indexers into co-signers.",
  },
  beginners: {
    title: "DOC-18: Run Private AI Offline on Your Laptop (Zero Terminal Guide) — NostrFace",
    description:
      "No-terminal beginner guide, curated laptop Starter Pack (.gguf), and 100% open-source offline desktop clients for Windows, macOS, and Linux (KoboldCpp, Jan, GPT4All, Ollama).",
  },
};

interface PageOgCard {
  label: string;
  value: string;
  sub: string;
  accent?: string;
}

interface PageOgSpec {
  kicker: string;
  accent?: string;
  title: string;
  subtitle: string;
  cards?: PageOgCard[];
  command?: string;
  pills?: string[];
  routePath: string;
}

const GUIDE_OG_DETAILS: Record<
  string,
  {
    accent?: string;
    cards: PageOgCard[];
    command?: string;
    pills?: string[];
  }
> = {
  beginners: {
    accent: "#39FF88",
    cards: [
      { label: "TERMINAL NEEDED", value: "ZERO CLI", sub: "Double-click desktop apps" },
      { label: "STARTER PACK", value: "6 GGUF MODELS", sub: "Matched for 8–32 GB laptops" },
      { label: "OFFLINE CLIENTS", value: "100% FOSS", sub: "KoboldCpp · Jan · GPT4All · Ollama" },
    ],
    pills: ["BEGINNER FRIENDLY", "WINDOWS · MACOS · LINUX", "100% PRIVATE OFFLINE", "NO ACCOUNT NEEDED"],
  },
  "lab-self-publishing": {
    accent: "#39FF88",
    cards: [
      { label: "TRUST MODEL", value: "ZERO KYC", sub: "No approval gate or waitlist" },
      { label: "CLAIM PROOF", value: "1-LINE BADGE", sub: "Declare ?npub= in HF README.md" },
      { label: "INDEXER ROLE", value: "CO-SIGNER", sub: "Reproducible builds + NIP-57 Zaps" },
    ],
    pills: ["OFFICIAL LAB TIER", "PACKING v1.1", "SCHNORR SIGNED", "DIRECT ZAPS"],
  },
  "what-are-open-weights": {
    accent: "#39FF88",
    cards: [
      { label: "WEIGHT FORMATS", value: "GGUF · MLX", sub: "Plus Safetensors & Parquet" },
      { label: "OWNERSHIP", value: "LOCAL FIRST", sub: "Zero rate limits or prompt logs" },
      { label: "INTEGRITY", value: "SHA-256", sub: "Every shard hash-verified" },
    ],
    pills: ["DOC-01 · FUNDAMENTALS", "OPEN WEIGHTS", "LOCAL AI", "ZERO TELEMETRY"],
  },
  "why-decentralization": {
    accent: "#FFB000",
    cards: [
      { label: "DISCOVERY", value: "NOSTR RELAYS", sub: "Signed kind:2003 manifests" },
      { label: "TRANSPORT", value: "P2P + WEBSEED", sub: "BitTorrent v1+v2 + HTTP mirrors" },
      { label: "RESILIENCE", value: "NO KILLSWITCH", sub: "Tor .onion + Nsite + local clones" },
    ],
    pills: ["DOC-02 · ARCHITECTURE", "ANTI-TAKEDOWN", "UNBUNDLED STACK", "OPEN COMMONS"],
  },
  "what-is-nostr": {
    accent: "#4DD8FF",
    cards: [
      { label: "IDENTITY", value: "NPUB / NSEC", sub: "Ed25519 / Schnorr keypairs" },
      { label: "CATALOG SPEC", value: "KIND:2003", sub: "NIP-35 torrent manifests" },
      { label: "TRUST & TIPS", value: "WOT + ZAPS", sub: "NIP-05 handles & NIP-57 Lightning" },
    ],
    pills: ["DOC-03 · NOSTR PRIMER", "ZERO ACCOUNTS", "DUMB RELAYS", "WEB OF TRUST"],
  },
  "what-is-nsite": {
    accent: "#4DD8FF",
    cards: [
      { label: "SITE MANIFEST", value: "KIND:34128", sub: "Signed path → SHA-256 maps" },
      { label: "BLOB STORAGE", value: "3× BLOSSOM", sub: "Content-addressed static assets" },
      { label: "DNS REQUIRED", value: "ZERO DNS", sub: "Alongside Tor v3 .onion mirrors" },
    ],
    pills: ["DOC-04 · NSITE & BLOSSOM", "ZERO-DNS WEB", "SHA-256 VERIFIED", "CENSORSHIP RESISTANT"],
  },
  quickstart: {
    accent: "#39FF88",
    cards: [
      { label: "CLI BINARIES", value: "RUST & GO", sub: "Single static nf / nf-go binary" },
      { label: "HYBRID PULL", value: "8× WEBSEEDS", sub: "BitTorrent v1+v2 + HTTP fallback" },
      { label: "VERIFICATION", value: "AUTO SHA-256", sub: "Piece & file Merkle validation" },
    ],
    command: "curl -fsSL https://nostrface.co/install.sh | sh && nf pull <org/model> --seed",
  },
  "bep52-webseed": {
    accent: "#4DD8FF",
    cards: [
      { label: "TORRENT SPEC", value: "BEP-52 HYBRID", sub: "Dual v1 SHA-1 + v2 SHA-256" },
      { label: "HTTP BRIDGE", value: "BEP-19 EDGE", sub: "Stateless parallel WebSeed pulls" },
      { label: "SWARM MERGE", value: "PACKING v1.1", sub: "Shared infohashes across networks" },
    ],
    pills: ["DOC-06 · PROTOCOL", "BEP-52", "BEP-19 WEBSEED", "MERKLE VERIFIED"],
  },
  "python-hf": {
    accent: "#39FF88",
    cards: [
      { label: "INTEGRATION", value: "1 ENV VAR", sub: "Zero Python code changes" },
      { label: "LOCAL PROXY", value: "NF SERVE", sub: "Serves Hugging Face Hub API" },
      { label: "COMPATIBLE", value: "VLLM · TORCH", sub: "Transformers, Diffusers, Accelerate" },
    ],
    command: "HF_ENDPOINT=http://127.0.0.1:8787 python train.py",
  },
  "ollama-llamacpp": {
    accent: "#39FF88",
    cards: [
      { label: "SELECTIVE PULL", value: "--SLICE", sub: "Fetch only your piece-aligned slice" },
      { label: "RUNTIMES", value: "LLAMA.CPP", sub: "Ollama, LM Studio, Apple MLX" },
      { label: "INSTANT CHAT", value: "NF RUN", sub: "Local OpenAI API + browser UI" },
    ],
    command: "nf run bartowski/Qwen3-8B-GGUF --file Qwen3-8B-Q4_K_M.gguf",
  },
  "airgapped-cluster": {
    accent: "#FFB000",
    cards: [
      { label: "TRANSFER", value: "JSON + WEIGHTS", sub: "Stage signed kind:2003 bundle" },
      { label: "CRYPTO CHECK", value: "100% OFFLINE", sub: "Schnorr sig + SHA-256 Merkle" },
      { label: "TARGET", value: "GPU CLUSTERS", sub: "Zero outbound internet needed" },
    ],
    command: "nf verify --event-file ./model.json --dir ./model-dir",
  },
  "cross-seed": {
    accent: "#39FF88",
    cards: [
      { label: "EXTRA DISK", value: "0 GB COPY", sub: "Hardlinks & in-place verification" },
      { label: "SOURCES", value: "HF · OLLAMA", sub: "Reuse existing local weight caches" },
      { label: "STANDARD", value: "PACKING v1.1", sub: "Instant match to active swarms" },
    ],
    command: "nf cross-seed --dir ~/.cache/huggingface/hub",
  },
  "seedbox-nas": {
    accent: "#FFB000",
    cards: [
      { label: "AUTO-RESCUE", value: "NF PLEDGE", sub: "Prioritizes <3 seeder archives" },
      { label: "AUTOMATION", value: "RSS + TORZNAB", sub: "Native qBittorrent & Prowlarr feeds" },
      { label: "DEPLOY", value: "DOCKER / SYS", sub: "Unattended 24/7 systemd service" },
    ],
    command: "nf pledge --disk 2T --yes",
  },
  "publish-archive": {
    accent: "#39FF88",
    cards: [
      { label: "WEB ARCHIVER", value: "ZERO DISK", sub: "RAM stream-hashing from HF" },
      { label: "LOCAL SIGN", value: "NF PUBLISH", sub: "Packs BEP-52 + signs kind:2003" },
      { label: "FANOUT", value: "MULTI-RELAY", sub: "Broadcasts across public Nostr" },
    ],
    command: "nf publish ./my-model --license apache-2.0 --relay wss://relay.nostrface.co",
  },
  "verify-trust": {
    accent: "#4DD8FF",
    cards: [
      { label: "LAYER 1", value: "SCHNORR SIG", sub: "Cryptographic event authorship" },
      { label: "LAYER 2", value: "NIP-05 + WOT", sub: "Author pinning & social trust" },
      { label: "LAYER 3", value: "SHA-256 TREE", sub: "BEP-52 per-block Merkle roots" },
    ],
    pills: ["DOC-13 · SECURITY", "3-LAYER VERIFICATION", "AUTHOR PINNING", "ZERO BLIND TRUST"],
  },
  "zaps-bounties": {
    accent: "#FFB000",
    cards: [
      { label: "LIGHTNING", value: "NIP-57 ZAPS", sub: "lud16 + verified kind:9735" },
      { label: "MONERO", value: "NKIP-0002 XAPS", sub: "kind:10133 + 9042 (nkips.org)" },
      { label: "CLI SETUP", value: "NF PROFILE", sub: "--lud16 & --xmr in 1 command" },
    ],
    pills: ["DOC-14 · INCENTIVES", "NIP-57 LIGHTNING", "NKIP-0002 MONERO", "NKIPS.ORG"],
  },
  "lineage-3d-api": {
    accent: "#4DD8FF",
    cards: [
      { label: "3D VIEWS", value: "FOREST · GALAXY", sub: "60fps WebGL lineage & swarms" },
      { label: "OPEN APIS", value: "ZERO AUTH", sub: "NDJSON, JSON, RSS, Torznab" },
      { label: "CATALOG", value: "CATALOG.JSONL", sub: "1 line/archive + /llms.txt" },
    ],
    pills: ["DOC-15 · 3D & APIS", "/DISCOVER/3D", "/SWARM/3D", "/API/CATALOG.JSONL"],
  },
  "relay-mirror": {
    accent: "#4DD8FF",
    cards: [
      { label: "FOOTPRINT", value: "~60 MB RAM", sub: "Metadata only — zero weight files" },
      { label: "COST", value: "$4/MO VPS", sub: "Full catalog mirror in minutes" },
      { label: "ACCESS", value: "TOR + NSITE", sub: "Onion v3 & zero-DNS gateways" },
    ],
    command: "docker run -p 7777:7777 ghcr.io/nostrface/relay",
  },
};

function buildGuideOgSpec(slug: string): PageOgSpec | null {
  const meta = GUIDE_SSR_META[slug];
  if (!meta) return null;
  const details = GUIDE_OG_DETAILS[slug];
  const docMatch = meta.title.match(/^(DOC-\d+):\s*(.+?)\s*(?:—.*)?$/);
  const kicker = docMatch ? `${docMatch[1]} · FIELD MANUAL` : "OPERATOR FIELD MANUAL";
  const cleanTitle = docMatch ? docMatch[2] : meta.title.replace(/\s*—.*$/, "");
  return {
    kicker,
    accent: details?.accent ?? "#39FF88",
    title: cleanTitle,
    subtitle: meta.description,
    cards: details?.cards,
    command: details?.command,
    pills: details?.pills,
    routePath: `/guides/${slug}`,
  };
}

function buildPageOgSpec(slug: string, stats: RelayStats | null): PageOgSpec | null {
  const archivesVal = stats ? stats.totalArchives.toLocaleString("en-US") : "2,100+";
  const bytesVal = stats ? humanSize(stats.totalBytes) : "170+ TB";
  const seedersVal = stats ? stats.seeders.toLocaleString("en-US") : "1,400+";
  const leechersVal = stats ? stats.leechers.toLocaleString("en-US") : "Live";
  const modelsVal = stats ? stats.models.toLocaleString("en-US") : "1,900+";
  const datasetsVal = stats ? stats.datasets.toLocaleString("en-US") : "200+";
  const endangeredVal = stats ? stats.endangered.toLocaleString("en-US") : "Tracked";

  switch (slug) {
    case "seed":
      return {
        kicker: "RESCUE & SEED · ZERO-COORDINATOR P2P",
        accent: "#39FF88",
        title: "Rescue Endangered Open Weights",
        subtitle:
          "Dial your spare disk budget, auto-rescue 1–2 seeder AI swarms over BitTorrent v1+v2, and zero-copy cross-seed your local Hugging Face cache.",
        cards: [
          { label: "LIVE SEEDERS", value: seedersVal, sub: `${leechersVal} active leechers` },
          { label: "ENDANGERED", value: endangeredVal, sub: "Priority auto-rescue pool", accent: "#FFB000" },
          { label: "ZERO-DISK BUILD", value: "UP TO 4 TiB", sub: "BEP-52 hybrid streaming pack" },
        ],
        command: "nf pledge --disk 500G --upload-limit 5M",
        routePath: "/seed",
      };
    case "spaces":
      return {
        kicker: "NIP-5A · KIND:35128 STATIC SPACES",
        accent: "#39FF88",
        title: "Decentralized Static AI Spaces",
        subtitle:
          "Curated static leaderboards, eval viewers, and WebGPU tools mirrored onto SHA-256 Blossom blobs & isolated *.nsite.lol subdomains — zero central server.",
        cards: [
          { label: "ISOLATED ORIGIN", value: "*.nsite.lol", sub: "Dedicated NIP-5A subdomain per Space" },
          { label: "CONTENT STORAGE", value: "BLOSSOM", sub: "SHA-256 deduplicated static blobs" },
          { label: "LAB HANDOFF", value: "ZERO-NSEC", sub: "1-command nf claim README takeover" },
        ],
        command: "nf claim OpenEvals --space OpenEvals/local-llm-leaderboard",
        routePath: "/spaces",
      };
    case "patches":
      return {
        kicker: "KIND:2006 · QR MICRO-ADAPTERS",
        accent: "#39FF88",
        title: "Weight Patches & QR Micro-Adapters",
        subtitle:
          "Signed .safetensors deltas (rank-1 Q4, micro-LoRAs, steering vectors) stored inline on Nostr relays & scannable Version-40 binary QR codes.",
        cards: [
          { label: "SINGLE-QR PAYLOAD", value: "<= 2,953 B", sub: "Version-40 QR · air-gap ready" },
          { label: "INLINE NOSTR EVENT", value: "kind:2006", sub: "Up to 64 KB zlib · zero seeders" },
          { label: "ANY OPEN MODEL", value: "7B -> 422B+", sub: "SHA-256 + Web-of-Trust verified" },
        ],
        command: "nf patch apply <event-id> --model ./weights",
        routePath: "/patches",
      };
    case "models":
      return {
        kicker: "CATALOG · OPEN MODELS",
        accent: "#39FF88",
        title: "Uncensorable Open-Weight AI Models",
        subtitle:
          "Browse SHA-256 verified LLMs, VLMs, and GGUF/Safetensors/MLX checkpoints indexed on Nostr relays — pull via BitTorrent v1+v2 or 8× WebSeeds.",
        cards: [
          { label: "OPEN MODELS", value: modelsVal, sub: `${archivesVal} total indexed archives` },
          { label: "PRESERVED WEIGHTS", value: bytesVal, sub: "BEP-52 Merkle + SHA-256" },
          { label: "LIVE SEEDERS", value: seedersVal, sub: "P2P swarm + WebSeed mirrors" },
        ],
        command: "nf search qwen",
        routePath: "/models",
      };
    case "datasets": {
      const dsBytes = stats
        ? stats.archives.filter((a) => a.type === "dataset").reduce((s, a) => s + a.totalSize, 0)
        : 0;
      const dsBytesVal = dsBytes > 0 ? humanSize(dsBytes) : "Verified";
      return {
        kicker: "CATALOG · OPEN DATASETS",
        accent: "#4DD8FF",
        title: "Uncensorable Open AI Datasets",
        subtitle:
          "Parquet, JSONL, audio, and code training corpora indexed as signed Nostr kind:2003 events and distributed over Packing v1.1 BitTorrent swarms.",
        cards: [
          { label: "OPEN DATASETS", value: datasetsVal, sub: "SHA-256 + BEP-52 verified" },
          { label: "DATASET VOLUME", value: dsBytesVal, sub: "Zero central storage" },
          { label: "LIVE SEEDERS", value: seedersVal, sub: "Shared Packing v1.1 swarms" },
        ],
        command: "nf search fineweb",
        routePath: "/datasets",
      };
    }
    case "discover":
      return {
        kicker: "CATALOG · DISCOVER",
        accent: "#39FF88",
        title: "Discover Uncensorable Open-Weight AI Archives",
        subtitle:
          "Browse SHA-256 verified models and datasets indexed across public Nostr relays — pull via BitTorrent v1+v2 or 8× HTTP WebSeeds.",
        cards: [
          { label: "INDEXED ARCHIVES", value: archivesVal, sub: `${modelsVal} models · ${datasetsVal} datasets` },
          { label: "PRESERVED WEIGHTS", value: bytesVal, sub: "BEP-52 Merkle + SHA-256" },
          { label: "LIVE SEEDERS", value: seedersVal, sub: "P2P swarm + WebSeed mirrors" },
        ],
        command: "nf search qwen",
        routePath: "/discover",
      };
    case "discover-3d":
      return {
        kicker: "WEBGL · 3D MODEL FOREST",
        accent: "#4DD8FF",
        title: "3D Model Lineage Forest",
        subtitle:
          "Explore open-weight AI family trees as a living 3D botanical forest — sunlit meadow by day, bioluminescent Pandora glow by night.",
        cards: [
          { label: "LIVING ARCHIVES", value: archivesVal, sub: "Grouped by base-model lineage" },
          { label: "PRESERVED VOLUME", value: bytesVal, sub: `${modelsVal} models · ${datasetsVal} datasets` },
          { label: "VISUAL MODE", value: "DAY / PANDORA", sub: "60fps Three.js canopy & roots", accent: "#4DD8FF" },
        ],
        pills: ["3D LINEAGE TREES", "PANDORA NIGHT GLOW", "INTERACTIVE ORBIT", "LIVE NOSTR CATALOG"],
        routePath: "/discover/3d",
      };
    case "search":
      return {
        kicker: "CATALOG · SEARCH",
        accent: "#39FF88",
        title: "Search Verified Models & Datasets",
        subtitle:
          "Filter by quantization, architecture, format (GGUF, Safetensors, MLX), license, and Web of Trust publisher across Nostr relays.",
        cards: [
          { label: "SEARCHABLE INDEX", value: archivesVal, sub: `${bytesVal} preserved open weights` },
          { label: "FORMATS", value: "GGUF · MLX", sub: "Safetensors, Parquet & PyTorch" },
          { label: "VERIFICATION", value: "3-LAYER", sub: "Schnorr + NIP-05 + SHA-256" },
        ],
        command: "nf search deepseek",
        routePath: "/search",
      };
    case "swarm":
      return {
        kicker: "NETWORK · SWARM HEALTH",
        accent: "#39FF88",
        title: "Live BitTorrent Swarm Health & Seeding",
        subtitle:
          "Real-time tracker & DHT seeder telemetry signed as Nostr events. Rescue endangered (<3 seeder) open-weight models before they vanish.",
        cards: [
          { label: "ACTIVE SEEDERS", value: seedersVal, sub: `Across ${archivesVal} archives` },
          { label: "ACTIVE LEECHERS", value: leechersVal, sub: "Live BitTorrent + WebSeed peers" },
          {
            label: "ENDANGERED (<3)",
            value: endangeredVal,
            sub: "Priority rescue targets",
            accent: "#FFB000",
          },
        ],
        command: "nf pledge --endangered",
        routePath: "/swarm",
      };
    case "swarm-3d":
      return {
        kicker: "WEBGL · 3D SWARM GALAXY",
        accent: "#4DD8FF",
        title: "3D Swarm Galaxy",
        subtitle:
          "Interactive 3D orbital topology of live open-weight AI BitTorrent swarms — inspect immortal clusters, endangered nodes, and real-time peers.",
        cards: [
          { label: "ORBITAL ARCHIVES", value: archivesVal, sub: `${bytesVal} total swarm mass` },
          { label: "LIVE SEEDERS", value: seedersVal, sub: `${leechersVal} active leechers` },
          { label: "ENDANGERED NODES", value: endangeredVal, sub: "Highlighted for auto-rescue", accent: "#FFB000" },
        ],
        pills: ["3D ORBITAL TOPOLOGY", "REAL-TIME TELEMETRY", "BITTORRENT V1+V2", "WEBGL 60FPS"],
        routePath: "/swarm/3d",
      };
    case "archive":
      return {
        kicker: "STREAM-HASHER · ARCHIVE",
        accent: "#39FF88",
        title: "Archive Any Hugging Face Repo",
        subtitle:
          "Paste any public Hugging Face model or dataset URL. Workers stream-hash every file in RAM with zero disk and publish a signed kind:2003 event.",
        cards: [
          { label: "WORKER DISK", value: "ZERO DISK", sub: "Pure RAM streaming SHA-256" },
          { label: "TORRENT FORMAT", value: "BEP-52 V1+V2", sub: "Packing Standard v1.1 hybrid" },
          { label: "WEBSEED BRIDGE", value: "8× PARALLEL", sub: "Instant downloads from day 0" },
        ],
        pills: ["ZERO-DISK ARCHIVER", "SHA-256 VERIFIED", "PACKING v1.1", "SIGNED KIND:2003"],
        routePath: "/archive",
      };
    case "publish":
      return {
        kicker: "NOSTR · PUBLISH & CLAIM",
        accent: "#39FF88",
        title: "Publish & Claim Open Weights on Nostr",
        subtitle:
          "Sign NIP-35 kind:2003 manifests with your own keypair, claim official AI lab repos via a 1-line README badge, and receive direct Lightning Zaps.",
        cards: [
          { label: "GATEKEEPERS", value: "ZERO KYC", sub: "Permissionless Schnorr publishing" },
          { label: "LAB CLAIMS", value: "README ?NPUB=", sub: "Cryptographic official badge" },
          { label: "INCENTIVES", value: "NIP-57 ZAPS", sub: "Direct Lightning tips per model" },
        ],
        pills: ["KIND:2003 MANIFEST", "OFFICIAL LAB CLAIMS", "CO-SIGNED RELEASES", "NIP-07 / NIP-46"],
        routePath: "/publish",
      };
    case "cli":
      return {
        kicker: "TOOLS · NATIVE CLI",
        accent: "#39FF88",
        title: "nf CLI & Self-Hosted Relay",
        subtitle:
          "Single static Rust (nf) and Go (nf-go) binaries for BitTorrent + 8× WebSeed pulls, drop-in Python HF_ENDPOINT, cross-seeding, and local chat.",
        cards: [
          { label: "NATIVE CLIENTS", value: "RUST & GO", sub: "macOS · Linux · Windows binaries" },
          { label: "PYTHON DROP-IN", value: "HF_ENDPOINT", sub: "Transformers, vLLM & Diffusers" },
          { label: "RELAY FOOTPRINT", value: "~60 MB RAM", sub: "Self-host full catalog mirror" },
        ],
        command: "curl -fsSL https://nostrface.co/install.sh | sh",
        routePath: "/cli",
      };
    case "guides":
      return {
        kicker: "DOCUMENTATION · 18 DOSSIERS",
        accent: "#39FF88",
        title: "Operator Field Manual",
        subtitle:
          "From zero-terminal offline laptop AI Starter Packs to BEP-52 WebSeeds, Python HF_ENDPOINT, zero-copy cross-seeding, Nsite, and lab claims.",
        cards: [
          { label: "BEGINNERS", value: "ZERO CLI", sub: "Laptop Starter Pack & desktop apps" },
          { label: "DEVELOPERS", value: "CLI & PYTHON", sub: "nf, nf-go, HF_ENDPOINT, Ollama" },
          { label: "OPERATORS", value: "18 GUIDES", sub: "Seedboxes, Relays, Nsite & Claims" },
        ],
        pills: ["NO-TERMINAL START", "18 VISUAL DOSSIERS", "RUST & GO CLI", "NOSTR + BITTORRENT"],
        routePath: "/guides",
      };
    case "donate":
      return {
        kicker: "COMMONS · SUPPORT",
        accent: "#FFB000",
        title: "Fund the Uncensorable AI Commons",
        subtitle:
          "100% open-source MIT, zero VC, zero ads, zero tracking. Support relays, stream-hasher workers, and 24/7 seeding of endangered open weights.",
        cards: [
          { label: "PRESERVED SO FAR", value: bytesVal, sub: `${archivesVal} verified archives` },
          { label: "LICENSE", value: "100% MIT", sub: "Public code, relays & protocol" },
          { label: "RAILS", value: "LN · BTC · XMR", sub: "Non-custodial & private support", accent: "#FFB000" },
        ],
        pills: ["LIGHTNING ZAPS", "MONERO (XMR)", "BITCOIN", "ZERO CENTRAL SERVER"],
        routePath: "/donate",
      };
    case "settings":
      return {
        kicker: "SOVEREIGN · SETTINGS",
        accent: "#4DD8FF",
        title: "Relays, Signer & Web of Trust",
        subtitle:
          "Configure custom Nostr relays, connect your NIP-07 browser extension or NIP-46 remote bunker, and tune Web of Trust publisher filtering.",
        cards: [
          { label: "SIGNERS", value: "NIP-07 · 46", sub: "Extension, bunker or read-only" },
          { label: "TRUST FILTER", value: "WEB OF TRUST", sub: "Follow graph & official labs" },
          { label: "RELAYS", value: "BRING YOUR OWN", sub: "Add, remove & verify endpoints" },
        ],
        pills: ["CLIENT-SIDE KEYS", "ZERO ACCOUNTS", "CUSTOM RELAYS", "SOVEREIGN CONFIG"],
        routePath: "/settings",
      };
    case "persistence":
      return {
        kicker: "OAP v0.6 · BITCOIN ANCHOR",
        accent: "#FFB000",
        title: "Bitcoin Catalog Persistence & Baton Lineage",
        subtitle:
          "Verify the NostrFace catalog Genesis transaction, rolling UTXO Baton Tip, post-quantum checkpoint digests, and offline oap recover commands.",
        cards: [
          { label: "WIRE PROFILE", value: "OAP\\x06 80B", sub: "OP_RETURN + BTIH locator", accent: "#FFB000" },
          { label: "SPOOF DEFENSE", value: "UTXO BATON", sub: "vin[0] spends prev:vout[1]" },
          { label: "CATALOG SCOPE", value: archivesVal, sub: "Ed25519 + ML-DSA-65 signed" },
        ],
        pills: ["GENESIS PINNING", "BATON CONTINUITY", "POST-QUANTUM SIGNED", "OFFLINE RECOVERY"],
        routePath: "/persistence",
      };
    default:
      return null;
  }
}

const FAMILY_SSR_META: Record<string, { name: string; badge: string; description: string }> = {
  deepseek: {
    name: "DeepSeek",
    badge: "MLA · 671B MOE",
    description: "671B MoE reasoning and base open weights with Multi-Head Latent Attention (MLA), SHA-256 verified on Nostr + BitTorrent v1+v2.",
  },
  qwen: {
    name: "Qwen",
    badge: "DENSE & MOE · 0.5B–397B",
    description: "Multilingual dense and MoE open-weight series leading open coding and reasoning, archived with BitTorrent v1+v2 and parallel WebSeeds.",
  },
  llama: {
    name: "Llama",
    badge: "GQA · 1B–405B",
    description: "General-purpose GQA foundation models and the largest open fine-tune, merge, and GGUF quantization lineage on NostrFace.",
  },
  mistral: {
    name: "Mistral",
    badge: "SWA & MOE · 7B–422B",
    description: "Sliding-window attention and sparse MoE open weights built for low-latency local inference, archived permanently on Nostr.",
  },
  gemma: {
    name: "Gemma",
    badge: "HYBRID ATTN · 1B–27B",
    description: "Lightweight multimodal open weights engineered for on-device quantization, GGUF, and QAT.",
  },
  glm: {
    name: "GLM",
    badge: "AGENTIC · 9B–744B",
    description: "Bilingual agentic open weights optimized for tool calling, reasoning, and 128K context.",
  },
  flux: {
    name: "FLUX",
    badge: "DIT · IMAGE GEN",
    description: "Rectified-flow DiT image generation weights, FP8/NF4 quants, and LoRAs archived on NostrFace.",
  },
  phi: {
    name: "Phi",
    badge: "SLM · 3.8B–14B",
    description: "High-capability small language models trained on curated synthetic data, ready for offline GGUF and vLLM inference.",
  },
  muse: {
    name: "Muse",
    badge: "GLIMMER · 30B MOE",
    description: "Muse Glimmer 1.5 open-weight MoE releases, abliterated fine-tunes, and GGUF/EXL3 community quants archived on NostrFace.",
  },
  nemotron: {
    name: "Nemotron",
    badge: "NVIDIA · HYBRID",
    description: "NVIDIA Nemotron open-weight reasoning, Nano, Super, and speech diarization checkpoints verified with SHA-256.",
  },
  hunyuan: {
    name: "Hunyuan",
    badge: "VIDEO · 3D · MOE",
    description: "Tencent HunyuanVideo, Hunyuan3D, and multimodal generative open weights mirrored over BitTorrent v1+v2.",
  },
  minimax: {
    name: "MiniMax",
    badge: "LIGHTNING ATTN",
    description: "MiniMax hybrid-attention LLMs and H3 video generation weights indexed permanently on decentralized Nostr relays.",
  },
  kimi: {
    name: "Kimi",
    badge: "MOONSHOT · MOE",
    description: "Moonshot AI Kimi K2, Kimi-Linear, and Kimi-Audio open weights with multi-token prediction and long-context reasoning.",
  },
  olmo: {
    name: "OLMo",
    badge: "ALLENAI · OPEN",
    description: "AllenAI fully open OLMo 2/3 language models and Molmo multimodal checkpoints with transparent training recipes.",
  },
  "gpt-oss": {
    name: "GPT-OSS",
    badge: "MOE · 20B–120B",
    description: "Open-weight 20B and 120B MoE reasoning models and community uncensored / GGUF builds seeded P2P.",
  },
  whisper: {
    name: "Whisper",
    badge: "SPEECH · ASR",
    description: "Multilingual open-weight speech recognition models, Distil-Whisper, IPA variants, and GGML/ONNX edge builds.",
  },
};

function buildSitemapXml(stats: RelayStats | null): string {
  const staticPaths = [
    "/",
    "/models",
    "/datasets",
    "/trending",
    "/patches",
    "/families",
    ...Object.keys(FAMILY_SSR_META).map((slug) => `/families/${slug}`),
    "/discover",
    "/discover/3d",
    "/search",
    "/swarm",
    "/swarm/3d",
    "/persistence",
    "/mirrors",
    "/cli",
    "/guides",
    ...Object.keys(GUIDE_SSR_META).map((slug) => `/guides/${slug}`),
    "/donate",
    "/privacy",
    "/terms",
  ];
  const urls: string[] = staticPaths.map(
    (p) => `  <url><loc>https://nostrface.co${p}</loc></url>`,
  );
  if (stats) {
    for (const a of stats.archives) {
      const lastmod = new Date(a.createdAt * 1000).toISOString().slice(0, 10);
      urls.push(
        `  <url><loc>https://nostrface.co/model/${encodeURIComponent(a.infoHashHex)}</loc><lastmod>${lastmod}</lastmod></url>`,
      );
    }
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
}

const MAX_PAD_BYTES = 256 * 1024 * 1024; // 256 MiB (max PirateFace/BEP-52 piece size)
const ZERO_CHUNK = new Uint8Array(64 * 1024);

function makeZeroStream(length: number): ReadableStream<Uint8Array> {
  let remaining = length;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (remaining <= 0) {
        controller.close();
        return;
      }
      const n = Math.min(remaining, ZERO_CHUNK.byteLength);
      controller.enqueue(n === ZERO_CHUNK.byteLength ? ZERO_CHUNK : ZERO_CHUNK.subarray(0, n));
      remaining -= n;
    },
  });
}

function parseByteRange(header: string | null, total: number): { start: number; end: number } | "invalid" | null {
  if (!header) return null;
  const m = header.trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!m) return "invalid";
  const [, rawStart, rawEnd] = m;
  if (!rawStart && !rawEnd) return "invalid";
  if (total === 0) return "invalid";
  let start: number;
  let end: number;
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return "invalid";
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Math.min(total - 1, Number(rawEnd)) : total - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= total) {
    return "invalid";
  }
  return { start, end };
}

/**
 * Stateless BEP-19 WebSeed adapter:
 *   GET/HEAD /ws/<model|dataset>/<org>/<repo>/<rev>/<torrent-name>/<rel-path...>
 *   - `.pad/<len>` or PirateFace `.pad/<n>-<len>` → virtual zero bytes (200/206, O(1) RAM)
 *   - Real files (preserving nested subdirectories) → 302 redirect straight to HF CDN (0 bandwidth cost)
 */
function handleBep19WebSeed(request: Request, pathname: string): Response | null {
  if (!pathname.startsWith("/ws/")) return null;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const rest = pathname.slice("/ws/".length);
  const rawSegs = rest.split("/");
  if (rawSegs.length < 5) {
    return new Response("NostrFace BEP-19 WebSeed: expected /ws/<model|dataset>/<org>/<repo>/<rev>/<torrent>/<file>", {
      status: 400,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  const [kind, org, repo, rev, ...tail] = rawSegs;
  const SAFE = /^[A-Za-z0-9._-]+$/;
  if ((kind !== "model" && kind !== "dataset") || !SAFE.test(org) || !SAFE.test(repo) || !SAFE.test(rev)) {
    return new Response("Invalid WebSeed coordinates", { status: 400 });
  }

  let decodedTail: string[];
  try {
    decodedTail = tail.filter((s) => s.length > 0).map((s) => decodeURIComponent(s));
  } catch {
    return new Response("Malformed path encoding", { status: 400 });
  }
  if (decodedTail.length === 0) {
    return new Response("Missing file path", { status: 400 });
  }

  // BEP-19 multi-file clients prepend `<torrent-name>/` before `<rel-path>`, whereas
  // flat/direct HTTP callers pass `<rel-path>` directly (e.g. `1_Pooling/config.json`).
  // Strip `decodedTail[0]` only when it is a torrent root name or precedes `.pad/`,
  // preserving real subdirectories cleanly.
  const firstLow = decodedTail[0].toLowerCase();
  const orgLow = org.toLowerCase();
  const repoLow = repo.toLowerCase();
  const looksLikeTorrentName =
    decodedTail.length >= 2 &&
    (decodedTail[1] === ".pad" ||
      firstLow === repoLow ||
      firstLow === `${orgLow}--${repoLow}` ||
      firstLow === `${orgLow}-${repoLow}` ||
      firstLow === `${orgLow}_${repoLow}` ||
      firstLow.startsWith(`${orgLow}--${repoLow}--`) ||
      firstLow.startsWith(`${orgLow}--${repoLow}@`) ||
      firstLow.startsWith(`${repoLow}@`));
  const relSegs = looksLikeTorrentName ? decodedTail.slice(1) : decodedTail;
  if (relSegs.some((s) => s === "" || s === ".." || s === ".")) {
    return new Response("Invalid file path", { status: 400 });
  }
  const relPath = relSegs.join("/");

  // Virtual BEP-47 zero-padding files: `.pad/<len>` (bare) or `.pad/<n>-<len>` (PirateFace indexed)
  const padMatch = relPath.match(/^\.pad\/(?:\d+-)?(\d+)$/);
  if (padMatch) {
    const padLen = Number(padMatch[1]);
    if (!Number.isSafeInteger(padLen) || padLen < 0 || padLen > MAX_PAD_BYTES) {
      return new Response("Invalid pad length", { status: 400 });
    }
    const baseHeaders: Record<string, string> = {
      "Content-Type": "application/octet-stream",
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=31536000, immutable",
      "Access-Control-Allow-Origin": "*",
    };
    const range = parseByteRange(request.headers.get("Range"), padLen);
    if (range === "invalid") {
      return new Response("Range Not Satisfiable", {
        status: 416,
        headers: { ...baseHeaders, "Content-Range": `bytes */${padLen}` },
      });
    }
    if (range) {
      const sliceLen = range.end - range.start + 1;
      return new Response(request.method === "HEAD" ? null : makeZeroStream(sliceLen), {
        status: 206,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes ${range.start}-${range.end}/${padLen}`,
          "Content-Length": String(sliceLen),
        },
      });
    }
    return new Response(request.method === "HEAD" ? null : makeZeroStream(padLen), {
      status: 200,
      headers: {
        ...baseHeaders,
        "Content-Length": String(padLen),
      },
    });
  }

  const encodedRel = relSegs.map((s) => encodeURIComponent(s)).join("/");
  const hfPrefix = kind === "dataset" ? "datasets/" : "";
  const location = `https://huggingface.co/${hfPrefix}${org}/${repo}/resolve/${rev}/${encodedRel}`;
  return new Response(null, {
    status: 302,
    headers: {
      Location: location,
      "Cache-Control": "public, max-age=3600",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

function escapeBadgeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildReadmeBadgeSvg(rightLabel: string, rightBg: string, titleText: string): string {
  const leftLabel = "NostrFace";
  const leftWidth = 86;
  const charPx = 6.6;
  const rightWidth = Math.max(68, Math.round(rightLabel.length * charPx + 18));
  const totalWidth = leftWidth + rightWidth;
  const rightCenterX = leftWidth + rightWidth / 2;
  const safeRight = escapeBadgeXml(rightLabel);
  const safeTitle = escapeBadgeXml(titleText);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="20" role="img" aria-label="${safeTitle}">
  <title>${safeTitle}</title>
  <linearGradient id="nf-s" x2="0" y2="100%">
    <stop offset="0" stop-color="#fff" stop-opacity=".08"/>
    <stop offset="1" stop-opacity=".14"/>
  </linearGradient>
  <clipPath id="nf-r"><rect width="${totalWidth}" height="20" rx="3" fill="#fff"/></clipPath>
  <g clip-path="url(#nf-r)">
    <rect width="${leftWidth}" height="20" fill="#0d1114"/>
    <rect x="${leftWidth}" width="${rightWidth}" height="20" fill="${rightBg}"/>
    <rect width="${totalWidth}" height="20" fill="url(#nf-s)"/>
  </g>
  <g transform="translate(6,3)">
    <rect width="14" height="14" rx="2.5" fill="#39ff88"/>
    <rect x="2" y="2" width="10" height="10" rx="1.2" fill="#0d1114"/>
    <rect x="4" y="4.5" width="2" height="2" fill="#39ff88"/>
    <rect x="8" y="4.5" width="2" height="2" fill="#39ff88"/>
    <rect x="4.5" y="9" width="5" height="1.3" fill="#39ff88"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="DejaVu Sans,Verdana,Geneva,sans-serif" font-size="11">
    <text x="53" y="14.5" fill="#e6ede8" font-weight="600">${leftLabel}</text>
    <text x="${rightCenterX}" y="14.5" fill="#ffffff" font-weight="600">${safeRight}</text>
  </g>
</svg>`;
}

async function handleReadmeBadge(
  pathname: string,
  origin: string,
  searchParams: URLSearchParams,
  ctx: ExecutionCtx,
): Promise<Response | null> {
  if (!pathname.startsWith("/badge/") || !pathname.endsWith(".svg")) return null;
  const raw = pathname.slice("/badge/".length, -".svg".length);
  const segs = raw.split("/").filter(Boolean).map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });
  if (segs.length === 0 || segs.length > 3) return null;

  // Static Space & Lab verification badges:
  //   /badge/spaces/<org>/<space>.svg?npub=...
  //   /badge/org/<org>.svg?npub=...
  if (segs.length === 3 && /^spaces?$/i.test(segs[0])) {
    const spaceId = `${segs[1]}/${segs[2]}`;
    return new Response(
      buildReadmeBadgeSvg("decentralized space", "#087a3e", `NostrFace Space: ${spaceId}`),
      {
        status: 200,
        headers: {
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Cache-Control": "public, max-age=300, stale-while-revalidate=600",
          "Access-Control-Allow-Origin": "*",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  }
  if (segs.length === 2 && /^(orgs?|labs?)$/i.test(segs[0])) {
    const orgName = segs[1];
    let verifiedClaim = false;
    const requestedNpub = searchParams.get("npub")?.trim() || "";
    const requestedHex = requestedNpub.startsWith("npub1")
      ? decodeNpub(requestedNpub)
      : /^[0-9a-f]{64}$/i.test(requestedNpub)
        ? requestedNpub.toLowerCase()
        : null;
    if (/^[A-Za-z0-9._-]{1,80}$/.test(orgName)) {
      try {
        const claimRes = await fetch(
          `https://huggingface.co/${encodeURIComponent(orgName)}/README/resolve/main/README.md`,
          {
            headers: { "User-Agent": "nostrface-worker/1.0" },
            redirect: "follow",
            signal: AbortSignal.timeout(3500),
            cf: { cacheTtl: 600, cacheEverything: true },
          } as RequestInit,
        );
        if (claimRes.ok) {
          const text = (await claimRes.text()).slice(0, 65536);
          const npubMatches = text.match(/npub1[0-9a-z]{58}/gi) || [];
          const hexMatches =
            text.match(/(?:nostr(?:_npub|-pubkey)?|pubkey)\s*[:=]\s*['"]?([0-9a-f]{64})/gi) || [];
          const declaredHex = new Set<string>();
          for (const tok of npubMatches) {
            const h = decodeNpub(tok.toLowerCase());
            if (h) declaredHex.add(h);
          }
          for (const line of hexMatches) {
            const m = line.match(/([0-9a-f]{64})/i);
            if (m) declaredHex.add(m[1].toLowerCase());
          }
          if (declaredHex.size > 0) {
            verifiedClaim = requestedHex ? declaredHex.has(requestedHex) : true;
          }
        }
      } catch {
        verifiedClaim = false;
      }
    }
    const label = verifiedClaim ? "verified lab" : "unclaimed org";
    const color = verifiedClaim ? "#087a3e" : "#4b5563";
    const titleText = verifiedClaim
      ? `NostrFace Verified Lab: ${orgName}`
      : `NostrFace Unclaimed Org: ${orgName} (declare npub in HF org README to verify)`;
    return new Response(
      buildReadmeBadgeSvg(label, color, titleText),
      {
        status: 200,
        headers: {
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Cache-Control": "public, max-age=300, stale-while-revalidate=600",
          "Access-Control-Allow-Origin": "*",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  }

  const stats = await fetchRelayJson<RelayStats>("/stats.json", 120, ctx);
  let match: ArchiveSummary | undefined;

  if (segs.length === 1 && /^[0-9a-f]{40,64}$/i.test(segs[0])) {
    const h = segs[0].toLowerCase();
    match = stats?.archives.find(
      (a) => a.infoHashHex.toLowerCase() === h || a.infoHashV2?.toLowerCase() === h,
    );
    if (!match) {
      try {
        const res = await serveCachedRelayJson(
          `${origin}/api/model/${encodeURIComponent(h)}.json`,
          `/model/${encodeURIComponent(h)}.json`,
          60,
          300,
          ctx,
        );
        if (res.ok) {
          const data = (await res.json()) as {
            model?: Partial<ArchiveSummary>;
            summary?: Partial<ArchiveSummary>;
            event?: RawEvent;
            health?: { seeders?: number; leechers?: number };
          };
          const base = data.model ?? data.summary;
          if (base && (base.modelId || base.infoHashHex)) {
            match = {
              modelId: base.modelId || h,
              title: base.title || base.modelId || h,
              type: base.type === "dataset" ? "dataset" : "model",
              infoHashHex: base.infoHashHex || h,
              infoHashV2: base.infoHashV2 ?? null,
              totalSize: Number(base.totalSize || 0),
              formats: base.formats ?? [],
              license: base.license ?? null,
              architecture: base.architecture ?? null,
              quantization: base.quantization ?? null,
              params: base.params ?? null,
              filesCount: Number(base.filesCount || 0),
              seeders: Number(base.seeders ?? data.health?.seeders ?? 0),
              leechers: Number(base.leechers ?? data.health?.leechers ?? 0),
              pullCmd: "",
              url: "",
              createdAt: Number(base.createdAt || 0),
            };
          } else if (data.event && Array.isArray(data.event.tags)) {
            const tags = data.event.tags;
            const tagVal = (k: string) => tags.find((t) => t[0] === k)?.[1] ?? "";
            const fileSizeSum = tags
              .filter((t) => t[0] === "file" && t[2])
              .reduce((s, t) => s + (Number(t[2]) || 0), 0);
            const totalSize = Number(tagVal("size") || 0) || fileSizeSum;
            match = {
              modelId: tagVal("d") || tagVal("title") || h,
              title: tagVal("title") || tagVal("d") || h,
              type: tagVal("type") === "dataset" ? "dataset" : "model",
              infoHashHex: h,
              infoHashV2: null,
              totalSize,
              formats: [],
              license: null,
              architecture: null,
              quantization: null,
              params: null,
              filesCount: tags.filter((t) => t[0] === "file").length,
              seeders: Number(data.health?.seeders ?? 0),
              leechers: Number(data.health?.leechers ?? 0),
              pullCmd: "",
              url: "",
              createdAt: Number(data.event.created_at || 0),
            };
          }
        }
      } catch {
        /* ignore fallback error */
      }
    }
  } else {
    let targetType: "model" | "dataset" | null = null;
    let idPair: string | null = null;
    if (segs.length === 3 && /^(models?|datasets?)$/i.test(segs[0])) {
      targetType = segs[0].toLowerCase().startsWith("dataset") ? "dataset" : "model";
      idPair = `${segs[1]}/${segs[2]}`.toLowerCase();
    } else if (segs.length === 2) {
      idPair = `${segs[0]}/${segs[1]}`.toLowerCase();
    }
    if (idPair && stats) {
      const candidates = stats.archives.filter(
        (a) =>
          a.modelId.toLowerCase() === idPair &&
          (!targetType || a.type === targetType),
      );
      candidates.sort((a, b) => b.seeders - a.seeders || b.createdAt - a.createdAt);
      match = candidates[0];
    }
  }

  let rightLabel = "not archived";
  let rightBg = "#4b5563";
  let titleText = "NostrFace: not archived";

  if (match) {
    if (match.seeders > 0) {
      const sWord = match.seeders === 1 ? "seeder" : "seeders";
      rightLabel = `archived · ${match.seeders} ${sWord}`;
      rightBg = match.seeders >= 10 ? "#087a3e" : "#0e7490";
    } else {
      rightLabel = `archived · ${humanSize(match.totalSize)}`;
      rightBg = "#087a3e";
    }
    titleText = `NostrFace: ${match.modelId} (${rightLabel})`;
  }

  return new Response(buildReadmeBadgeSvg(rightLabel, rightBg, titleText), {
    status: 200,
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": match
        ? "public, max-age=300, stale-while-revalidate=600"
        : "public, max-age=15",
      "Access-Control-Allow-Origin": "*",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionCtx): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === "/robots.txt") {
      const body = [
        "User-agent: *",
        "Allow: /",
        "Sitemap: https://nostrface.co/sitemap.xml",
        "# AI Agent Briefing: https://nostrface.co/llms.txt",
        "",
      ].join("\n");
      return new Response(body, {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
          "Onion-Location": ONION_URL,
        },
      });
    }

    // Stateless BEP-19 WebSeed adapter (/ws/<model|dataset>/<org>/<repo>/<rev>/<torrent>/<path>)
    const wsRes = handleBep19WebSeed(request, pathname);
    if (wsRes) return wsRes;

    // Live README SVG Badge (/badge/<infohash>.svg or /badge/<org>/<repo>.svg)
    const badgeRes = await handleReadmeBadge(pathname, url.origin, url.searchParams, ctx);
    if (badgeRes) return badgeRes;

    if (pathname === "/llms.txt") {
      const stats = await fetchRelayJson<RelayStats>("/stats.json", 120, ctx);
      return new Response(buildLlmsTxt(stats), {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "public, max-age=120, stale-while-revalidate=600",
          "Access-Control-Allow-Origin": "*",
          "Onion-Location": ONION_URL,
        },
      });
    }

    if (pathname === "/sitemap.xml") {
      const stats = await fetchRelayJson<RelayStats>("/stats.json", 300, ctx);
      return new Response(buildSitemapXml(stats), {
        headers: {
          "Content-Type": "application/xml; charset=utf-8",
          "Cache-Control": "public, max-age=300",
        },
      });
    }

    if (pathname === "/feed.xml") {
      const stats = await fetchRelayJson<RelayStats>("/stats.json", 120, ctx);
      return new Response(buildRssFeedXml(stats, url.searchParams), {
        headers: {
          "Content-Type": "application/rss+xml; charset=utf-8",
          "Cache-Control": "public, max-age=120, stale-while-revalidate=600",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    if (pathname === "/api/torznab") {
      const stats = await fetchRelayJson<RelayStats>("/stats.json", 120, ctx);
      return new Response(buildTorznabXml(stats, url.searchParams), {
        headers: {
          "Content-Type": "application/xml; charset=utf-8",
          "Cache-Control": "public, max-age=120, stale-while-revalidate=600",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    if (pathname === "/api/releases" || pathname === "/api/releases.json") {
      const cache = caches.default;
      const cacheKey = new Request(`${url.origin}/api/releases`, { method: "GET" });
      const cached = await cache.match(cacheKey);
      if (cached) return cached;

      const resolveLatestTag = async (repo: string): Promise<string | null> => {
        try {
          const r = await fetch(`https://github.com/${repo}/releases/latest`, {
            method: "HEAD",
            redirect: "manual",
            headers: { "User-Agent": "nostrface-web/1.0" },
          });
          const loc = r.headers.get("location") ?? "";
          const m = loc.match(/\/releases\/tag\/(v[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.]+)?)$/);
          return m ? m[1] : null;
        } catch {
          return null;
        }
      };

      const [rustTag, goTag] = await Promise.all([
        resolveLatestTag("nostrface/nf-rs"),
        resolveLatestTag("nostrface/nf-go"),
      ]);
      const body = JSON.stringify({
        ok: Boolean(rustTag || goTag),
        rust: rustTag,
        go: goTag,
        checkedAt: Math.floor(Date.now() / 1000),
        repos: { rust: "nostrface/nf-rs", go: "nostrface/nf-go" },
      });
      const resp = new Response(body, {
        status: rustTag || goTag ? 200 : 502,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": rustTag || goTag ? "public, max-age=300" : "no-store",
        },
      });
      if (rustTag || goTag) {
        ctx.waitUntil(cache.put(cacheKey, resp.clone()));
      }
      return resp;
    }

    if (pathname === "/api/rates.json" && (request.method === "GET" || request.method === "OPTIONS")) {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, OPTIONS",
          },
        });
      }
      const cache = (caches as unknown as { default: Cache }).default;
      const cacheKey = new Request("https://nostrface.co/api/rates.json", { method: "GET" });
      const cached = await cache.match(cacheKey);
      if (cached) return cached;

      try {
        let btcUsd = 0;
        let xmrUsd = 0;
        let source = "kyc.rip";

        // Primary: first-party anti-KYC price oracle (api.kyc.rip)
        try {
          const [btcRes, xmrRes] = await Promise.all([
            fetch("https://api.kyc.rip/v1/price/btc", {
              headers: { "User-Agent": "nostrface-web/1.0" },
              signal: AbortSignal.timeout(4000),
            }),
            fetch("https://api.kyc.rip/v1/price/xmr", {
              headers: { "User-Agent": "nostrface-web/1.0" },
              signal: AbortSignal.timeout(4000),
            }),
          ]);
          if (btcRes.ok && xmrRes.ok) {
            const [b, x] = (await Promise.all([btcRes.json(), xmrRes.json()])) as [
              { usd?: number },
              { usd?: number },
            ];
            btcUsd = Number(b?.usd);
            xmrUsd = Number(x?.usd);
          }
        } catch {
          /* fall through to Kraken HA fallback */
        }

        // High-availability fallback: Kraken public ticker
        if (!(btcUsd > 1000) || !(xmrUsd > 1)) {
          source = "kraken";
          const res = await fetch(
            "https://api.kraken.com/0/public/Ticker?pair=XBTUSD,XMRUSD",
            {
              headers: { "User-Agent": "nostrface-web/1.0" },
              signal: AbortSignal.timeout(5000),
            },
          );
          if (!res.ok) throw new Error(`kraken ${res.status}`);
          const data = (await res.json()) as {
            result?: {
              XXBTZUSD?: { c?: [string, string] };
              XXMRZUSD?: { c?: [string, string] };
            };
          };
          btcUsd = Number(data?.result?.XXBTZUSD?.c?.[0]);
          xmrUsd = Number(data?.result?.XXMRZUSD?.c?.[0]);
        }

        if (!(btcUsd > 1000) || !(xmrUsd > 1)) throw new Error("invalid rates");
        const payload = JSON.stringify({
          ok: true,
          btcUsd: Math.round(btcUsd * 100) / 100,
          xmrUsd: Math.round(xmrUsd * 100) / 100,
          source,
          updatedAt: new Date().toISOString(),
        });
        const resp = new Response(payload, {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "public, max-age=300",
          },
        });
        ctx.waitUntil(cache.put(cacheKey, resp.clone()));
        return resp;
      } catch {
        return new Response(
          JSON.stringify({ ok: false, error: "rates_unavailable" }),
          {
            status: 503,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Access-Control-Allow-Origin": "*",
              "Cache-Control": "no-store",
            },
          },
        );
      }
    }

    const xrayMatch = pathname.match(/^\/api\/archive\/xray\/([0-9a-f]{40})(?:\.json)?$/i);
    if (xrayMatch && (request.method === "GET" || request.method === "OPTIONS")) {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type",
          },
        });
      }
      const hash = xrayMatch[1].toLowerCase();
      const cache = (caches as unknown as { default: Cache }).default;
      const cacheKey = new Request(`https://nostrface.co/api/archive/xray/${hash}`, { method: "GET" });
      const cached = await cache.match(cacheKey);
      if (cached) return cached;

      try {
        const upstream = await fetch(`https://relay.nostrface.co/archive/xray/${hash}`, {
          headers: { "User-Agent": "nostrface-web/1.0" },
          signal: AbortSignal.timeout(8_000),
        });
        if (upstream.status === 404) {
          const notFound = new Response(JSON.stringify({ ok: false, error: "not_found" }), {
            status: 404,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Access-Control-Allow-Origin": "*",
              "Cache-Control": "public, max-age=120",
            },
          });
          ctx.waitUntil(cache.put(cacheKey, notFound.clone()));
          return notFound;
        }
        if (!upstream.ok) {
          return new Response(JSON.stringify({ ok: false, error: "xray_unavailable" }), {
            status: 503,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Access-Control-Allow-Origin": "*",
              "Cache-Control": "no-store",
            },
          });
        }
        const rawText = await upstream.text();
        let outBody = rawText;
        try {
          const parsed = JSON.parse(rawText) as {
            ok?: boolean;
            xray?: { summary?: { checks?: Record<string, unknown> } };
            summary?: { checks?: Record<string, unknown> };
          };
          if (parsed && parsed.ok === true && parsed.xray?.summary?.checks) {
            outBody = rawText;
          } else if (parsed && parsed.summary?.checks) {
            outBody = JSON.stringify({ ok: true, xray: parsed });
          } else {
            return new Response(JSON.stringify({ ok: false, error: "not_found" }), {
              status: 404,
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Access-Control-Allow-Origin": "*",
                "Cache-Control": "public, max-age=120",
              },
            });
          }
        } catch {
          return new Response(JSON.stringify({ ok: false, error: "xray_invalid" }), {
            status: 502,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Access-Control-Allow-Origin": "*",
              "Cache-Control": "no-store",
            },
          });
        }
        const resp = new Response(outBody, {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400",
          },
        });
        ctx.waitUntil(cache.put(cacheKey, resp.clone()));
        return resp;
      } catch {
        return new Response(JSON.stringify({ ok: false, error: "xray_timeout" }), {
          status: 503,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store",
          },
        });
      }
    }

    if (
      pathname === "/api/archive/queue" ||
      pathname === "/api/archive/health" ||
      pathname === "/api/archive/enqueue" ||
      pathname === "/api/archive/scrape"
    ) {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type",
          },
        });
      }
      const sub = pathname.slice("/api/archive".length);
      const upstreamUrl = `https://relay.nostrface.co/archive${sub}`;
      const fwdHeaders: Record<string, string> = {
        "User-Agent": "nostrface-web/1.0",
      };
      const cfIp = request.headers.get("CF-Connecting-IP");
      if (cfIp) fwdHeaders["CF-Connecting-IP"] = cfIp;
      const ct = request.headers.get("Content-Type");
      if (ct) fwdHeaders["Content-Type"] = ct;

      try {
        const upstream = await fetch(upstreamUrl, {
          method: request.method,
          headers: fwdHeaders,
          body: request.method === "POST" ? await request.text() : undefined,
        });
        const body = await upstream.text();
        return new Response(body, {
          status: upstream.status,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store",
          },
        });
      } catch {
        return new Response(
          JSON.stringify({ ok: false, error: "Archiver worker temporarily unreachable" }),
          {
            status: 502,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Access-Control-Allow-Origin": "*",
              "Cache-Control": "no-store",
            },
          },
        );
      }
    }

    if (pathname === "/api/oap-lineage.json") {
      const upstreamRes = await serveCachedRelayJson(
        `${url.origin}${pathname}`,
        "/oap-lineage.json",
        60,
        300,
        ctx,
      );
      if (upstreamRes.ok) {
        try {
          const parsed = (await upstreamRes.clone().json()) as { status?: string; genesisTxid?: string };
          if (parsed && parsed.status === "active" && typeof parsed.genesisTxid === "string") {
            return upstreamRes;
          }
        } catch {
          /* fall through to pinned mainnet Genesis */
        }
      }
      return new Response(JSON.stringify(PINNED_MAINNET_GENESIS_LINEAGE), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
          "Access-Control-Allow-Origin": "*",
          "X-Relay-Origin": "pinned-genesis",
        },
      });
    }

    const torrentMatch = pathname.match(/^\/api\/torrents\/([0-9a-f]{40}|[0-9a-f]{64})\.torrent$/i);
    if (torrentMatch && (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS")) {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
          },
        });
      }
      const hash = torrentMatch[1].toLowerCase();
      const cache = edgeCache();
      const cacheKey = new Request(`https://nostrface.co/api/torrents/${hash}.torrent`, { method: "GET" });
      if (cache) {
        const hit = await cache.match(cacheKey);
        if (hit && hit.status === 200) {
          if (request.method === "HEAD") {
            return new Response(null, { status: 200, headers: hit.headers });
          }
          return hit;
        }
      }
      try {
        const upstream = await fetch(`https://relay.nostrface.co/archive/torrents/${hash}.torrent`, {
          headers: { "User-Agent": "nostrface-web/1.0" },
          signal: AbortSignal.timeout(25_000),
        });
        if (upstream.status === 404) {
          return new Response(JSON.stringify({ ok: false, error: "torrent_not_found" }), {
            status: 404,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Access-Control-Allow-Origin": "*",
              "Cache-Control": "public, max-age=60",
            },
          });
        }
        if (!upstream.ok) {
          return new Response(JSON.stringify({ ok: false, error: "torrent_unavailable" }), {
            status: 503,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Access-Control-Allow-Origin": "*",
              "Cache-Control": "no-store",
            },
          });
        }
        const rawBytes = new Uint8Array(await upstream.arrayBuffer());
        const verified = await verifyTorrentInfoHash(rawBytes, hash);
        if (!verified.ok || !verified.btih) {
          return new Response(JSON.stringify({ ok: false, error: "torrent_hash_mismatch" }), {
            status: 502,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Access-Control-Allow-Origin": "*",
              "Cache-Control": "no-store",
            },
          });
        }
        const headers: Record<string, string> = {
          "Content-Type": "application/x-bittorrent",
          "Content-Length": String(rawBytes.byteLength),
          "Content-Disposition": `attachment; filename="${verified.btih}.torrent"`,
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "public, max-age=31536000, immutable",
          "X-Torrent-Btih": verified.btih,
          ...(verified.btmh ? { "X-Torrent-Btmh": verified.btmh } : {}),
        };
        const resp = new Response(rawBytes, { status: 200, headers });
        if (cache) {
          ctx.waitUntil(cache.put(cacheKey, resp.clone()));
          if (hash !== verified.btih) {
            const btihKey = new Request(`https://nostrface.co/api/torrents/${verified.btih}.torrent`, {
              method: "GET",
            });
            ctx.waitUntil(cache.put(btihKey, resp.clone()));
          }
        }
        if (request.method === "HEAD") {
          return new Response(null, { status: 200, headers });
        }
        return resp;
      } catch {
        return new Response(JSON.stringify({ ok: false, error: "torrent_timeout" }), {
          status: 503,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store",
          },
        });
      }
    }

    if (pathname === "/api/catalog.jsonl") {
      const stats = await fetchRelayJson<RelayStats>("/stats.json", 120, ctx);
      if (!stats) {
        return new Response("{\"error\":\"upstream_relay_unavailable\"}\n", {
          status: 502,
          headers: {
            "Content-Type": "application/x-ndjson; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
          },
        });
      }
      // If the upstream relay hasn't populated per-file `hasPickle` on /stats.json yet,
      // merge the lightweight ~10 KB file-scanned pickle index from the archiver sidecar.
      let pickleOverlay: Set<string> | null = null;
      const needsPickleOverlay = stats.archives.some((a) => typeof a.hasPickle !== "boolean");
      if (needsPickleOverlay) {
        try {
          const pklCache = edgeCache();
          const pklKey = new Request("https://nostrface.co/api/_internal/pickle-index.json", {
            method: "GET",
          });
          let pklDoc: { pickleBtihs?: string[] } | null = null;
          if (pklCache) {
            const hit = await pklCache.match(pklKey);
            if (hit && hit.status === 200) {
              pklDoc = (await hit.json()) as { pickleBtihs?: string[] };
            }
          }
          if (!pklDoc) {
            const up = await fetch("https://relay.nostrface.co/archive/pickle-index.json", {
              headers: { "User-Agent": "nostrface-web/1.0" },
              signal: AbortSignal.timeout(4000),
            });
            if (up.ok) {
              const txt = await up.text();
              pklDoc = JSON.parse(txt) as { pickleBtihs?: string[] };
              if (pklCache) {
                ctx.waitUntil(
                  pklCache.put(
                    pklKey,
                    new Response(txt, {
                      status: 200,
                      headers: {
                        "Content-Type": "application/json; charset=utf-8",
                        "Cache-Control": "public, max-age=120",
                      },
                    }),
                  ),
                );
              }
            }
          }
          if (Array.isArray(pklDoc?.pickleBtihs)) {
            pickleOverlay = new Set(pklDoc.pickleBtihs.map((h) => String(h).toLowerCase()));
          }
        } catch {
          /* fall back to format-based pickle flag */
        }
      }
      const dedupeMode = parseCatalogDedupeMode(url.searchParams);
      const rows = buildCatalogJsonlRows(stats.archives, dedupeMode, pickleOverlay);
      const ndjson = rows.length > 0 ? rows.map((r) => JSON.stringify(r)).join("\n") + "\n" : "";
      return new Response(ndjson, {
        status: 200,
        headers: {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Cache-Control": "public, max-age=120, stale-while-revalidate=600",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    if (pathname === "/api/mirrors.json" || pathname === "/api/v1/mirrors") {
      const asset = await env.ASSETS.fetch(new Request(new URL("/api/mirrors.json", url.origin)));
      if (asset.ok) {
        return new Response(asset.body, {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "public, max-age=300, stale-while-revalidate=3600",
            "Access-Control-Allow-Origin": "*",
          },
        });
      }
    }

    if (pathname === "/api/patches-index.json") {
      return serveCachedPatchesIndex(`${url.origin}/api/patches-index.json`, ctx);
    }

    if (pathname.startsWith("/api/patch/") && pathname.endsWith(".json")) {
      const patchId = pathname.slice("/api/patch/".length, -".json".length).toLowerCase();
      if (/^[0-9a-f]{64}$/.test(patchId)) {
        return serveCachedSinglePatch(`${url.origin}/api/patch/${patchId}.json`, patchId, ctx);
      }
    }

    if (
      pathname === "/api/stats.json" ||
      pathname === "/api/catalog-index.json" ||
      pathname === "/api/catalog.json" ||
      pathname === "/api/patches.json"
    ) {
      const upstreamPath =
        pathname === "/api/stats.json"
          ? "/stats.json"
          : pathname === "/api/catalog-index.json"
            ? "/catalog-index.json"
            : pathname === "/api/patches.json"
              ? "/patches.json"
              : "/snapshot.json";
      return serveCachedRelayJson(
        `${url.origin}${pathname}`,
        upstreamPath,
        pathname === "/api/patches.json" ? 60 : 120,
        pathname === "/api/patches.json" ? 600 : 600,
        ctx,
      );
    }

    const apiModelKey =
      pathname.startsWith("/api/model/") && pathname.endsWith(".json")
        ? (() => {
            try {
              return decodeURIComponent(pathname.slice("/api/model/".length, -".json".length)).toLowerCase();
            } catch {
              return null;
            }
          })()
        : null;
    if (
      apiModelKey &&
      (/^[0-9a-f]{40,64}$/.test(apiModelKey) || OAP_CONTENT_ID_RE.test(apiModelKey))
    ) {
      const encKey = encodeURIComponent(apiModelKey);
      return serveCachedRelayJson(
        `${url.origin}/api/model/${encKey}.json`,
        `/model/${encKey}.json`,
        300,
        1800,
        ctx,
      );
    }

    // Edge-cached, SSRF-locked text/code preview proxy for Model Card (README.md) & config files.
    // Allowlists Hugging Face /resolve/, OpenFace /ws/, and default IPFS /ipfs/ gateways (capped at 512 KiB),
    // and caches strictly 200 OK responses in caches.default so transient 429/5xx never poison a PoP.
    if (pathname === "/api/file-preview") {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, OPTIONS",
            "Access-Control-Allow-Headers": "Accept",
          },
        });
      }
      const targetRaw = url.searchParams.get("url") ?? "";
      let targetUrl: URL;
      try {
        targetUrl = new URL(targetRaw);
      } catch {
        return new Response(JSON.stringify({ error: "invalid_url" }), {
          status: 400,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
            "X-NostrFace-Preview": "1",
          },
        });
      }

      const host = targetUrl.hostname.toLowerCase();
      const pathSegs = targetUrl.pathname.split("/");
      let hasTraversal = false;
      for (const seg of pathSegs) {
        try {
          const dec = decodeURIComponent(seg);
          if (dec === ".." || dec.includes("/..")) {
            hasTraversal = true;
            break;
          }
        } catch {
          hasTraversal = true;
          break;
        }
      }
      const isHfResolve =
        (host === "huggingface.co" || host === "hf.co") &&
        targetUrl.pathname.includes("/resolve/");
      const isOpenFaceWs = host === "openface.co" && targetUrl.pathname.startsWith("/ws/");
      const isAllowedIpfs =
        (host === "ipfs.orbitor.dev" || host === "ipfs.filebase.io" || host === "dweb.link") &&
        targetUrl.pathname.startsWith("/ipfs/");
      const allowedTarget =
        targetUrl.protocol === "https:" &&
        targetUrl.port === "" &&
        !targetUrl.username &&
        !targetUrl.password &&
        !hasTraversal &&
        (isHfResolve || isOpenFaceWs || isAllowedIpfs);
      if (!allowedTarget) {
        return new Response(JSON.stringify({ error: "host_not_allowed" }), {
          status: 403,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
            "X-NostrFace-Preview": "1",
          },
        });
      }

      const normalizedTarget = targetUrl.toString();
      const cache = edgeCache();
      const cacheKey = new Request(
        `${url.origin}/api/file-preview?url=${encodeURIComponent(normalizedTarget)}`,
        { method: "GET" },
      );
      if (cache) {
        const hit = await cache.match(cacheKey);
        if (hit && hit.status === 200) {
          const hitHeaders = new Headers(hit.headers);
          hitHeaders.set("X-Edge-Cache", "HIT");
          hitHeaders.set("X-NostrFace-Preview", "1");
          return new Response(hit.body, { status: 200, headers: hitHeaders });
        }
      }

      const MAX_PREVIEW_BYTES = 2 * 1024 * 1024; // 2 MiB (accommodates growing JSON benchmark indexes like OpenEvals v0.3)
      try {
        const upstream = await fetch(normalizedTarget, {
          cf: {
            cacheTtlByStatus: {
              "200-299": 3600,
              "404": 60,
              "500-599": 0,
            },
          },
          headers: {
            "User-Agent": "NostrFace-Preview/1.1",
            Accept: "text/plain, application/json, */*;q=0.8",
          },
          redirect: "follow",
          signal: AbortSignal.timeout(12000),
        } as RequestInit);

        if (!upstream.ok) {
          const passThrough = new Set([401, 403, 404, 413, 429, 451]);
          const outStatus = passThrough.has(upstream.status) ? upstream.status : 502;
          return new Response(
            JSON.stringify({ error: `upstream_${upstream.status}`, upstreamStatus: upstream.status }),
            {
              status: outStatus,
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": upstream.status === 404 ? "public, max-age=60" : "no-store",
                "Access-Control-Allow-Origin": "*",
                "X-NostrFace-Preview": "1",
              },
            },
          );
        }

        const cl = Number(upstream.headers.get("content-length") ?? "0");
        if (Number.isFinite(cl) && cl > MAX_PREVIEW_BYTES) {
          try {
            await upstream.body?.cancel();
          } catch {
            /* ignore */
          }
          return new Response(JSON.stringify({ error: "file_too_large", maxBytes: MAX_PREVIEW_BYTES }), {
            status: 413,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Access-Control-Allow-Origin": "*",
              "X-NostrFace-Preview": "1",
            },
          });
        }

        let buf: Uint8Array;
        if (upstream.body) {
          const reader = upstream.body.getReader();
          const chunks: Uint8Array[] = [];
          let total = 0;
          let tooLarge = false;
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (!value || value.byteLength === 0) continue;
              total += value.byteLength;
              if (total > MAX_PREVIEW_BYTES) {
                tooLarge = true;
                await reader.cancel();
                break;
              }
              chunks.push(value);
            }
          } finally {
            try {
              reader.releaseLock();
            } catch {
              /* ignore */
            }
          }
          if (tooLarge) {
            return new Response(JSON.stringify({ error: "file_too_large", maxBytes: MAX_PREVIEW_BYTES }), {
              status: 413,
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Access-Control-Allow-Origin": "*",
                "X-NostrFace-Preview": "1",
              },
            });
          }
          buf = new Uint8Array(total);
          let off = 0;
          for (const c of chunks) {
            buf.set(c, off);
            off += c.byteLength;
          }
        } else {
          const ab = await upstream.arrayBuffer();
          if (ab.byteLength > MAX_PREVIEW_BYTES) {
            return new Response(JSON.stringify({ error: "file_too_large", maxBytes: MAX_PREVIEW_BYTES }), {
              status: 413,
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Access-Control-Allow-Origin": "*",
                "X-NostrFace-Preview": "1",
              },
            });
          }
          buf = new Uint8Array(ab);
        }

        const res = new Response(buf as unknown as BodyInit, {
          status: 200,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "X-Content-Type-Options": "nosniff",
            "X-NostrFace-Preview": "1",
            "X-Edge-Cache": "MISS",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400",
          },
        });
        if (cache) {
          const putPromise = cache.put(cacheKey, res.clone()).catch(() => undefined);
          ctx.waitUntil(putPromise);
        }
        return res;
      } catch {
        return new Response(JSON.stringify({ error: "upstream_fetch_failed" }), {
          status: 502,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "Access-Control-Allow-Origin": "*",
            "X-NostrFace-Preview": "1",
          },
        });
      }
    }

    // Same-origin HTTP-Range byte-slice proxy for client-side Parquet preview (`hyparquet`).
    // Strictly allowlisted to immutable HTTPS mirrors + `.parquet` suffix, capped at 8 MiB per
    // slice, and edge-cached (`200 OK` slices in `caches.default`) so browsing multi-GB datasets
    // streams only the footer + requested row-group pages (~100–300 KB).
    if (url.pathname === "/api/parquet-range" && request.method === "GET") {
      const rawUrl = (url.searchParams.get("url") ?? "").trim();
      const rawStart = url.searchParams.get("start");
      const rawEnd = url.searchParams.get("end");
      const jsonErr = (status: number, body: Record<string, unknown>, cacheControl = "no-store") =>
        new Response(JSON.stringify(body), {
          status,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": cacheControl,
            "Access-Control-Allow-Origin": "*",
            "X-NostrFace-Parquet": "1",
          },
        });

      if (!rawUrl || rawStart === null || rawEnd === null) {
        return jsonErr(400, { error: "missing_params" });
      }
      if (!/^\d+$/.test(rawStart) || !/^\d+$/.test(rawEnd)) {
        return jsonErr(400, { error: "invalid_range" });
      }
      const start = Number(rawStart);
      const end = Number(rawEnd);
      const MAX_PARQUET_RANGE_BYTES = 8 * 1024 * 1024; // 8 MiB hard cap per range slice
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end < start
      ) {
        return jsonErr(400, { error: "invalid_range" });
      }
      const requestedLen = end - start + 1;
      if (requestedLen > MAX_PARQUET_RANGE_BYTES) {
        return jsonErr(413, { error: "range_too_large", maxBytes: MAX_PARQUET_RANGE_BYTES });
      }

      let targetUrl: URL;
      try {
        targetUrl = new URL(rawUrl);
      } catch {
        return jsonErr(400, { error: "invalid_url" });
      }

      const host = targetUrl.hostname.toLowerCase();
      const pathSegs = targetUrl.pathname.split("/");
      let hasTraversal = false;
      for (const seg of pathSegs) {
        try {
          const dec = decodeURIComponent(seg);
          if (dec === ".." || dec.includes("/..")) {
            hasTraversal = true;
            break;
          }
        } catch {
          hasTraversal = true;
          break;
        }
      }
      const isParquetPath = /\.parquet$/i.test(targetUrl.pathname);
      const isHfResolve =
        (host === "huggingface.co" || host === "hf.co") &&
        targetUrl.pathname.includes("/resolve/");
      const isOpenFaceWs = host === "openface.co" && targetUrl.pathname.startsWith("/ws/");
      const isAllowedIpfs =
        (host === "ipfs.orbitor.dev" || host === "ipfs.filebase.io" || host === "dweb.link") &&
        targetUrl.pathname.startsWith("/ipfs/");
      const allowedTarget =
        targetUrl.protocol === "https:" &&
        targetUrl.port === "" &&
        !targetUrl.username &&
        !targetUrl.password &&
        !hasTraversal &&
        isParquetPath &&
        (isHfResolve || isOpenFaceWs || isAllowedIpfs);
      if (!allowedTarget) {
        return jsonErr(403, { error: "target_not_allowed" });
      }

      const normalizedTarget = targetUrl.toString();
      const cache = edgeCache();
      const cacheKey = new Request(
        `${url.origin}/api/parquet-range?url=${encodeURIComponent(normalizedTarget)}&start=${start}&end=${end}`,
        { method: "GET" },
      );
      if (cache) {
        const hit = await cache.match(cacheKey);
        if (hit && hit.status === 200) {
          const hitHeaders = new Headers(hit.headers);
          hitHeaders.set("X-Edge-Cache", "HIT");
          hitHeaders.set("X-NostrFace-Parquet", "1");
          return new Response(hit.body, { status: 200, headers: hitHeaders });
        }
      }

      try {
        const upstream = await fetch(normalizedTarget, {
          headers: {
            "User-Agent": "NostrFace-Parquet/1.0",
            Range: `bytes=${start}-${end}`,
            Accept: "application/octet-stream, */*;q=0.5",
          },
          redirect: "follow",
          signal: AbortSignal.timeout(15000),
        });

        if (upstream.status !== 206 && upstream.status !== 200) {
          const passThrough = new Set([401, 403, 404, 416, 429, 451]);
          const outStatus = passThrough.has(upstream.status) ? upstream.status : 502;
          return jsonErr(
            outStatus,
            { error: `upstream_${upstream.status}`, upstreamStatus: upstream.status },
            upstream.status === 404 ? "public, max-age=60" : "no-store",
          );
        }

        const cl = Number(upstream.headers.get("content-length") ?? "0");
        if (Number.isFinite(cl) && cl > MAX_PARQUET_RANGE_BYTES) {
          try {
            await upstream.body?.cancel();
          } catch {
            /* ignore */
          }
          return jsonErr(
            upstream.status === 200 ? 502 : 413,
            {
              error: upstream.status === 200 ? "upstream_ignored_range" : "range_too_large",
              maxBytes: MAX_PARQUET_RANGE_BYTES,
            },
          );
        }

        let buf: Uint8Array;
        if (upstream.body) {
          const reader = upstream.body.getReader();
          const chunks: Uint8Array[] = [];
          let total = 0;
          let tooLarge = false;
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (!value || value.byteLength === 0) continue;
              total += value.byteLength;
              if (total > MAX_PARQUET_RANGE_BYTES) {
                tooLarge = true;
                await reader.cancel();
                break;
              }
              chunks.push(value);
            }
          } finally {
            try {
              reader.releaseLock();
            } catch {
              /* ignore */
            }
          }
          if (tooLarge) {
            return jsonErr(
              upstream.status === 200 ? 502 : 413,
              {
                error: upstream.status === 200 ? "upstream_ignored_range" : "range_too_large",
                maxBytes: MAX_PARQUET_RANGE_BYTES,
              },
            );
          }
          buf = new Uint8Array(total);
          let off = 0;
          for (const c of chunks) {
            buf.set(c, off);
            off += c.byteLength;
          }
        } else {
          const ab = await upstream.arrayBuffer();
          if (ab.byteLength > MAX_PARQUET_RANGE_BYTES) {
            return jsonErr(413, { error: "range_too_large", maxBytes: MAX_PARQUET_RANGE_BYTES });
          }
          buf = new Uint8Array(ab);
        }

        // If upstream ignored Range on a small (< 8 MiB) shard and returned the full 200 body,
        // slice the exact requested byte range so hyparquet gets the exact length it asked for.
        if (upstream.status === 200) {
          if (start >= buf.byteLength) {
            return jsonErr(416, { error: "range_not_satisfiable" });
          }
          buf = buf.subarray(start, Math.min(buf.byteLength, end + 1));
        }

        const headers = new Headers({
          "Content-Type": "application/octet-stream",
          "X-Content-Type-Options": "nosniff",
          "X-NostrFace-Parquet": "1",
          "X-Edge-Cache": "MISS",
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400",
        });
        const upstreamCr = upstream.headers.get("content-range");
        if (upstreamCr) headers.set("X-Upstream-Content-Range", upstreamCr);

        const res = new Response(buf as unknown as BodyInit, { status: 200, headers });
        if (cache) {
          const putPromise = cache.put(cacheKey, res.clone()).catch(() => undefined);
          ctx.waitUntil(putPromise);
        }
        return res;
      } catch {
        return jsonErr(502, { error: "upstream_fetch_failed" });
      }
    }

    // Dynamic 1200x630 PNG OG image for models/datasets (/og/model/:hash.png)
    const ogModelMatch = pathname.match(/^\/og\/model\/([0-9a-f]{40,64})\.png$/i);
    if (ogModelMatch) {
      const cache = (caches as unknown as { default: Cache }).default;
      const cacheKey = new Request(url.toString(), { method: "GET" });
      const cached = await cache.match(cacheKey);
      if (cached) return cached;

      const stats = await fetchRelayJson<RelayStats>("/stats.json", 120, ctx);
      const hash = ogModelMatch[1].toLowerCase();
      const model = stats?.archives.find(
        (a) =>
          a.infoHashHex.toLowerCase() === hash ||
          a.infoHashV2?.toLowerCase() === hash,
      );
      if (!model) {
        return env.ASSETS.fetch(new Request(`${url.origin}/og-image.png`));
      }
      try {
        const png = await renderSvgToPng(buildModelOgSvg(model), env, url.origin);
        const res = new Response(png as unknown as BodyInit, {
          headers: {
            "Content-Type": "image/png",
            "Cache-Control": "public, max-age=900, stale-while-revalidate=3600",
          },
        });
        await cache.put(cacheKey, res.clone());
        return res;
      } catch {
        return env.ASSETS.fetch(new Request(`${url.origin}/og-image.png`));
      }
    }

    // Dynamic 1200x630 PNG OG image for publisher profiles (/og/p/:id.png)
    const ogProfileMatch = pathname.match(/^\/og\/p\/([^/]+)\.png$/i);
    if (ogProfileMatch) {
      const cache = (caches as unknown as { default: Cache }).default;
      const cacheKey = new Request(url.toString(), { method: "GET" });
      const cached = await cache.match(cacheKey);
      if (cached) return cached;

      const profile = await resolveProfileForOg(ogProfileMatch[1], env, url.origin, ctx);
      if (!profile) {
        return env.ASSETS.fetch(new Request(`${url.origin}/og-image.png`));
      }
      try {
        const png = await renderSvgToPng(buildProfileOgSvg(profile), env, url.origin);
        const res = new Response(png as unknown as BodyInit, {
          headers: {
            "Content-Type": "image/png",
            "Cache-Control": "public, max-age=900, stale-while-revalidate=3600",
          },
        });
        await cache.put(cacheKey, res.clone());
        return res;
      } catch {
        return env.ASSETS.fetch(new Request(`${url.origin}/og-image.png`));
      }
    }

    // Dynamic 1200x630 PNG OG image for menu/key pages (/og/page/:slug.png)
    const ogPageMatch = pathname.match(/^\/og\/page\/([a-z0-9-]+)\.png$/i);
    if (ogPageMatch) {
      const slug = ogPageMatch[1].toLowerCase();
      const cache = (caches as unknown as { default: Cache }).default;
      const cacheKey = new Request(url.toString(), { method: "GET" });
      const cached = await cache.match(cacheKey);
      if (cached) return cached;

      const needsStats = new Set(["models", "datasets", "discover", "discover-3d", "search", "swarm", "swarm-3d", "seed", "persistence", "donate"]).has(slug);
      const stats = needsStats ? await fetchRelayJson<RelayStats>("/stats.json", 120, ctx) : null;
      const spec = buildPageOgSpec(slug, stats);
      if (!spec) {
        return new Response("Not Found", { status: 404 });
      }
      try {
        const png = await renderSvgToPng(buildPageOgSvg(spec), env, url.origin);
        const hasLiveStats = !needsStats || stats !== null;
        const res = new Response(png as unknown as BodyInit, {
          headers: {
            "Content-Type": "image/png",
            "Cache-Control": hasLiveStats
              ? "public, max-age=900, stale-while-revalidate=3600"
              : "public, max-age=30",
          },
        });
        if (hasLiveStats) {
          await cache.put(cacheKey, res.clone());
        }
        return res;
      } catch {
        return env.ASSETS.fetch(new Request(`${url.origin}/og-image.png`));
      }
    }

    // Dynamic 1200x630 PNG OG image for Field Manual guide dossiers (/og/guide/:slug.png)
    const ogGuideMatch = pathname.match(/^\/og\/guide\/([a-z0-9-]+)\.png$/i);
    if (ogGuideMatch) {
      const slug = ogGuideMatch[1].toLowerCase();
      const cache = (caches as unknown as { default: Cache }).default;
      const cacheKey = new Request(url.toString(), { method: "GET" });
      const cached = await cache.match(cacheKey);
      if (cached) return cached;

      const spec = buildGuideOgSpec(slug);
      if (!spec) {
        return new Response("Not Found", { status: 404 });
      }
      try {
        const png = await renderSvgToPng(buildPageOgSvg(spec), env, url.origin);
        const res = new Response(png as unknown as BodyInit, {
          headers: {
            "Content-Type": "image/png",
            "Cache-Control": "public, max-age=900, stale-while-revalidate=3600",
          },
        });
        await cache.put(cacheKey, res.clone());
        return res;
      } catch {
        return env.ASSETS.fetch(new Request(`${url.origin}/og-image.png`));
      }
    }

    if (pathname.startsWith("/api/") || pathname.startsWith("/og/")) {
      return new Response("Not Found", { status: 404 });
    }

    // Serve SPA index.html (200 OK) for known app routes so dynamic /model/* and /p/* work
    // cleanly alongside `not_found_handling: "404-page"` for unknown bot/junk paths.
    const assetRes = await env.ASSETS.fetch(new Request(`${url.origin}/index.html`));
    const contentType = assetRes.headers.get("content-type") ?? "";
    const headers = new Headers(assetRes.headers);
    headers.set("Onion-Location", ONION_URL);
    applyHtmlSecurityHeaders(headers);

    if (!contentType.includes("text/html")) {
      return new Response(assetRes.body, {
        status: assetRes.status,
        statusText: assetRes.statusText,
        headers,
      });
    }

    const stats = await fetchRelayJson<RelayStats>("/stats.json", 120, ctx);
    const ssrOpts = {
      isOnion: false,
      onionHost: ONION_HOST,
      relayUrl: "wss://relay.nostrface.co",
    };

    const cleanPath = pathname.replace(/\/+$/, "") || "/";
    const RESERVED_FIRST_SEGS = new Set([
      "api",
      "badge",
      "og",
      "ws",
      "model",
      "p",
      "discover",
      "trending",
      "spaces",
      "explorer",
      "seed",
      "patches",
      "families",
      "search",
      "swarm",
      "persistence",
      "archive",
      "publish",
      "cli",
      "guides",
      "settings",
      "donate",
      "donation",
      "privacy",
      "terms",
      "assets",
      "releases",
    ]);

    const modelRawKey = pathname.startsWith("/model/")
      ? (() => {
          try {
            return decodeURIComponent(pathname.slice("/model/".length).replace(/\/+$/, "")).toLowerCase();
          } catch {
            return null;
          }
        })()
      : null;
    const modelMatch =
      modelRawKey && (/^[0-9a-f]{40,64}$/.test(modelRawKey) || OAP_CONTENT_ID_RE.test(modelRawKey))
        ? [pathname, modelRawKey]
        : null;
    let matchedModel =
      modelMatch && stats
        ? stats.archives.find(
            (a) =>
              a.infoHashHex.toLowerCase() === modelMatch[1] ||
              a.infoHashV2?.toLowerCase() === modelMatch[1] ||
              a.oapContentId?.toLowerCase() === modelMatch[1],
          )
        : undefined;

    // Support Hugging Face / OpenFace style URLs:
    //   /datasets/<org>/<repo>, /models/<org>/<repo>, and /<org>/<repo>
    let pendingRepo: { repoId: string; type: "model" | "dataset" } | null = null;
    if (!matchedModel) {
      let targetType: "model" | "dataset" | null = null;
      let targetIdRaw: string | null = null;
      const SAFE_HF_SEG = /^[A-Za-z0-9._-]+$/;
      const STATIC_EXT = /\.(?:js|css|png|jpg|jpeg|webp|gif|svg|ico|xml|json|txt|sh|woff2?|map|html)$/i;
      try {
        const typedMatch = cleanPath.match(/^\/(datasets|models)\/([^/]+)\/([^/]+)$/i);
        if (typedMatch) {
          const o = decodeURIComponent(typedMatch[2]);
          const r = decodeURIComponent(typedMatch[3]);
          if (SAFE_HF_SEG.test(o) && SAFE_HF_SEG.test(r) && !STATIC_EXT.test(r)) {
            targetType = typedMatch[1].toLowerCase() === "datasets" ? "dataset" : "model";
            targetIdRaw = `${o}/${r}`;
          }
        } else {
          const directMatch = cleanPath.match(/^\/([^/]+)\/([^/]+)$/);
          if (directMatch && !RESERVED_FIRST_SEGS.has(directMatch[1].toLowerCase())) {
            const o = decodeURIComponent(directMatch[1]);
            const r = decodeURIComponent(directMatch[2]);
            if (SAFE_HF_SEG.test(o) && SAFE_HF_SEG.test(r) && !STATIC_EXT.test(r)) {
              targetIdRaw = `${o}/${r}`;
            }
          }
        }
      } catch {
        targetIdRaw = null;
      }
      if (targetIdRaw) {
        const targetId = targetIdRaw.toLowerCase();
        if (stats) {
          const hits = stats.archives.filter(
            (a) =>
              a.modelId.toLowerCase() === targetId &&
              (!targetType || a.type === targetType),
          );
          if (hits.length > 0) {
            hits.sort((a, b) => (b.seeders || 0) - (a.seeders || 0) || b.createdAt - a.createdAt);
            matchedModel = hits[0];
          }
        }
        if (!matchedModel) {
          pendingRepo = { repoId: targetIdRaw, type: targetType ?? "model" };
        }
      }
    }

    const KNOWN_STATIC_ROUTES = new Set([
      "/",
      "/models",
      "/datasets",
      "/trending",
      "/spaces",
      "/explorer/spaces",
      "/seed",
      "/patches",
      "/families",
      "/discover",
      "/discover/3d",
      "/search",
      "/swarm",
      "/swarm/3d",
      "/persistence",
      "/mirrors",
      "/mirror",
      "/cli-auth",
      "/archive",
      "/publish",
      "/cli",
      "/guides",
      "/settings",
      "/donate",
      "/donation",
      "/privacy",
      "/terms",
    ]);

    const profileMatch = cleanPath.match(/^\/p\/([^/]+)$/i);
    const guideMatch = cleanPath.match(/^\/guides\/([a-z0-9-]+)$/i);
    const matchedGuideSlug = guideMatch ? guideMatch[1].toLowerCase() : null;
    const matchedGuideMeta = matchedGuideSlug ? GUIDE_SSR_META[matchedGuideSlug] ?? null : null;
    const familyMatch = cleanPath.match(/^\/families\/([a-z0-9-]+)$/i);
    const matchedFamilySlug = familyMatch ? familyMatch[1].toLowerCase() : null;
    const matchedFamilyMeta = matchedFamilySlug ? FAMILY_SSR_META[matchedFamilySlug] ?? null : null;

    // If this path isn't a known route, /model/:hash, /p/:id, /guides/:slug, /families/:slug, or a valid HF org/repo path,
    // check env.ASSETS first (in case it's a root static file), else return 404.
    const isKnownSpaRoute =
      KNOWN_STATIC_ROUTES.has(cleanPath) ||
      Boolean(modelMatch) ||
      Boolean(profileMatch) ||
      Boolean(matchedGuideMeta) ||
      Boolean(matchedFamilyMeta) ||
      Boolean(matchedModel) ||
      Boolean(pendingRepo);
    if (!isKnownSpaRoute) {
      const directAsset = await env.ASSETS.fetch(request);
      if (directAsset.status !== 404) return directAsset;
      const notFoundPage = await env.ASSETS.fetch(new Request(`${url.origin}/404.html`));
      const notFoundHeaders = new Headers({
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=60",
      });
      applyHtmlSecurityHeaders(notFoundHeaders);
      return new Response(notFoundPage.body, {
        status: 404,
        headers: notFoundHeaders,
      });
    }

    const query = url.searchParams.get("q") ?? "";
    const matchedProfile = profileMatch
      ? await resolveProfileForOg(profileMatch[1], env, url.origin, ctx)
      : null;

    let pageTitle = stats
      ? `NostrFace — ${stats.totalArchives} Uncensorable Open-Weight AI Archives (${humanSize(stats.totalBytes)})`
      : "NostrFace — Uncensorable Open-Weight AI Archive";
    let pageDesc = stats
      ? `${stats.models} open models & ${stats.datasets} datasets (${humanSize(stats.totalBytes)}, ${stats.seeders} live seeders) indexed on Nostr relays — SHA-256 verified, zero central server, no takedowns.`
      : "Uncensorable open-weight AI model & dataset archive on Nostr (kind:2003) + BitTorrent v1+v2.";
    let pageOgImage = "https://nostrface.co/og-image.png?v=2";
    let pageOgAlt = "NostrFace.co — Open AI weights. No central server.";
    let pageCanonical = `https://nostrface.co${cleanPath === "/" ? "/" : cleanPath}`;
    let fallbackHtml: string;

    if (matchedModel) {
      const cleanPull = `nf pull ${shellQuote(matchedModel.modelId)} --seed`;
      pageTitle = `${matchedModel.title} (${humanSize(matchedModel.totalSize)}) — NostrFace`;
      pageDesc = `Download ${matchedModel.modelId} (${humanSize(matchedModel.totalSize)}, ${matchedModel.seeders} seeders) via BitTorrent v1+v2 & HTTP WebSeeds: ${cleanPull}`;
      pageOgImage = `https://nostrface.co/og/model/${encodeURIComponent(matchedModel.infoHashHex.toLowerCase())}.png`;
      pageOgAlt = `${matchedModel.title} (${matchedModel.modelId}) — ${humanSize(matchedModel.totalSize)}, ${matchedModel.seeders} seeders on NostrFace`;
      fallbackHtml = renderModelSsr({ ...matchedModel, pullCmd: cleanPull }, ssrOpts);
    } else if (matchedProfile) {
      pageTitle = `${matchedProfile.displayName}${matchedProfile.nip05 ? ` (${matchedProfile.nip05})` : ""} — NostrFace Publisher`;
      pageDesc = `${matchedProfile.archivesCount} open-weight archives (${humanSize(matchedProfile.totalBytes)}, ${matchedProfile.totalSeeders} live seeders) published on NostrFace via signed Nostr kind:2003 events.`;
      pageOgImage = `https://nostrface.co/og/p/${encodeURIComponent(profileMatch![1])}.png?v=3`;
      pageOgAlt = `${matchedProfile.displayName} — ${matchedProfile.archivesCount} open-weight AI archives on NostrFace`;
      fallbackHtml = renderHomeSsr(stats, ssrOpts);
    } else if (cleanPath === "/discover/3d") {
      pageTitle = "3D Model Forest — NostrFace";
      pageDesc = stats
        ? `Explore ${stats.totalArchives} open-weight AI archives (${humanSize(stats.totalBytes)}) as a living 3D botanical lineage forest — sunlit meadow by day, bioluminescent Pandora glow by night.`
        : "Interactive 3D botanical lineage forest of uncensorable open-weight AI models on NostrFace.";
      pageOgImage = "https://nostrface.co/og/page/discover-3d.png";
      pageOgAlt = "3D Model Lineage Forest on NostrFace — interactive WebGL botanical trees";
      fallbackHtml = renderDiscoverSsr(stats, ssrOpts, query);
    } else if (cleanPath === "/trending") {
      pageTitle = "Trending Open-Weight AI Models & Datasets — NostrFace";
      pageDesc = stats
        ? `Live leaderboard of trending open-weight AI models, most-liked archives, and hottest P2P BitTorrent swarms across ${stats.totalArchives} SHA-256 verified archives on NostrFace.`
        : "Trending open-weight AI models, most-liked archives, and hottest P2P BitTorrent swarms on NostrFace.";
      pageOgImage = "https://nostrface.co/og/page/models.png";
      pageOgAlt = "Trending Open-Weight AI Models & Datasets on NostrFace";
      fallbackHtml = renderDiscoverSsr(stats, ssrOpts, query);
    } else if (cleanPath === "/seed") {
      pageTitle = "Rescue & Seed Endangered Open Weights — NostrFace";
      pageDesc = stats
        ? `Pledge spare disk space to auto-rescue endangered AI swarms across ${stats.totalArchives} SHA-256 verified archives (${stats.seeders} live seeders) with one nf command.`
        : "Pledge spare disk space to auto-rescue endangered open-weight AI BitTorrent swarms with one command.";
      pageOgImage = "https://nostrface.co/og/page/seed.png";
      pageOgAlt = "Rescue & Seed Endangered Open Weights on NostrFace";
      fallbackHtml = renderSwarmSsr(stats, ssrOpts);
    } else if (cleanPath === "/spaces" || cleanPath === "/explorer/spaces") {
      pageTitle = "Decentralized Static Spaces (NIP-5A kind:35128) — NostrFace";
      pageDesc =
        "Curated static AI leaderboards, eval viewers, and pure-JS tools mirrored onto Blossom + isolated NIP-5A subdomains with zero-wallet lab claim handoff.";
      pageOgImage = "https://nostrface.co/og/page/spaces.png";
      pageOgAlt = "Decentralized Static Spaces (NIP-5A kind:35128) on NostrFace";
      fallbackHtml = renderDiscoverSsr(stats, ssrOpts, query);
    } else if (cleanPath === "/patches") {
      pageTitle = "Weight Patches & QR Micro-Adapters (kind:2006) — NostrFace";
      pageDesc =
        "Signed safetensors micro-adapters, rank-1 Q4 weight patches, and scannable Version-40 QR patches stored directly on Nostr relays — zero hosting, zero takedowns.";
      pageOgImage = "https://nostrface.co/og/page/patches.png";
      pageOgAlt = "Weight Patches & QR Micro-Adapters (kind:2006) on NostrFace";
      fallbackHtml = renderDiscoverSsr(stats, ssrOpts, query);
    } else if (cleanPath === "/families") {
      pageTitle = "Model Families & Independent Labs Atlas — NostrFace";
      pageDesc = stats
        ? `Visual field guide to 8 major open-weight AI model families and independent quantizer labs across ${stats.totalArchives} verified archives (${humanSize(stats.totalBytes)}).`
        : "Visual field guide to open-weight AI model families and independent labs on NostrFace.";
      pageOgImage = "https://nostrface.co/og/page/models.png";
      pageOgAlt = "Model Families & Independent Labs Atlas on NostrFace";
      fallbackHtml = renderDiscoverSsr(stats, ssrOpts, query);
    } else if (matchedFamilyMeta && matchedFamilySlug) {
      pageTitle = `${matchedFamilyMeta.name} Open-Weight Family (${matchedFamilyMeta.badge}) — NostrFace`;
      pageDesc = matchedFamilyMeta.description;
      pageOgImage = "https://nostrface.co/og/page/models.png";
      pageOgAlt = `${matchedFamilyMeta.name} open-weight models and GGUF quantizations on NostrFace`;
      fallbackHtml = renderDiscoverSsr(stats, ssrOpts, matchedFamilySlug);
    } else if (cleanPath === "/datasets") {
      pageTitle = stats
        ? `${stats.datasets} Uncensorable Open AI Datasets — NostrFace`
        : "Uncensorable Open AI Datasets — NostrFace";
      pageDesc = stats
        ? `Browse and pull ${stats.datasets} SHA-256 verified open AI training datasets indexed on Nostr relays — BitTorrent v1+v2 + 8× parallel HTTP WebSeeds.`
        : "Uncensorable open AI datasets indexed on Nostr (kind:2003) + BitTorrent v1+v2.";
      pageOgImage = "https://nostrface.co/og/page/datasets.png";
      pageOgAlt = "Uncensorable Open AI Datasets on NostrFace";
      fallbackHtml = renderDiscoverSsr(stats, ssrOpts, query);
    } else if (cleanPath === "/models" || cleanPath === "/discover" || cleanPath === "/search") {
      const isSearch = cleanPath === "/search";
      const isModels = cleanPath === "/models";
      if (stats) {
        pageTitle = isSearch
          ? `Search ${stats.totalArchives} Open-Weight AI Archives (${humanSize(stats.totalBytes)}) — NostrFace`
          : isModels
            ? `${stats.models} Open-Weight AI Models (${humanSize(stats.totalBytes)}) — NostrFace`
            : `Discover ${stats.totalArchives} Open-Weight AI Archives (${humanSize(stats.totalBytes)}) — NostrFace`;
      }
      pageOgImage = isSearch
        ? "https://nostrface.co/og/page/search.png"
        : isModels
          ? "https://nostrface.co/og/page/models.png"
          : "https://nostrface.co/og/page/discover.png";
      pageOgAlt = isSearch
        ? "Search verified open-weight AI models & datasets on NostrFace"
        : isModels
          ? "Uncensorable open-weight AI models on NostrFace"
          : "Discover uncensorable open-weight AI models & datasets on NostrFace";
      fallbackHtml = renderDiscoverSsr(stats, ssrOpts, query);
    } else if (cleanPath === "/swarm/3d") {
      pageTitle = "3D Swarm Galaxy — NostrFace";
      pageDesc = stats
        ? `Interactive 3D WebGL orbital topology of ${stats.totalArchives} uncensorable AI archives (${humanSize(stats.totalBytes)}, ${stats.seeders} live seeders) on NostrFace.`
        : "Interactive 3D WebGL orbital topology of NostrFace open-weight AI BitTorrent swarms.";
      pageOgImage = "https://nostrface.co/og/page/swarm-3d.png";
      pageOgAlt = "3D Swarm Galaxy on NostrFace — live orbital BitTorrent topology";
      fallbackHtml = renderSwarmSsr(stats, ssrOpts);
    } else if (cleanPath === "/swarm") {
      pageTitle = "Swarm Health & Seeding — NostrFace";
      pageOgImage = "https://nostrface.co/og/page/swarm.png";
      pageOgAlt = "Live BitTorrent Swarm Health & Seeding on NostrFace";
      fallbackHtml = renderSwarmSsr(stats, ssrOpts);
    } else if (pendingRepo) {
      pageTitle = `${pendingRepo.repoId} — Archive on NostrFace`;
      pageDesc = `View live archival progress or archive ${pendingRepo.repoId} on NostrFace — zero-disk SHA-256 verification, BEP-52 hybrid torrent, signed Nostr kind:2003 event.`;
      pageOgImage = "https://nostrface.co/og/page/archive.png";
      pageOgAlt = `Archive ${pendingRepo.repoId} on NostrFace — zero-disk SHA-256 verification`;
      fallbackHtml = renderHomeSsr(stats, ssrOpts);
    } else if (cleanPath === "/persistence") {
      const lineage = await fetchRelayJson<Record<string, unknown>>("/oap-lineage.json", 60, ctx);
      pageTitle = "Bitcoin Catalog Persistence & Baton Lineage — NostrFace";
      pageDesc =
        "Verify the NostrFace Open Archive Protocol (OAP v0.6) Bitcoin Genesis transaction, rolling UTXO Baton Tip, post-quantum checkpoint digests, and offline recovery commands.";
      pageOgImage = `${url.origin}/og/page/persistence.png`;
      pageOgAlt = "NostrFace Bitcoin Catalog Persistence — OAP v0.6 Genesis & Baton Tip Verification";
      fallbackHtml = renderPersistenceSsr(lineage, ssrOpts);
    } else if (cleanPath === "/archive") {
      pageTitle = "Archive a Hugging Face Repository — NostrFace";
      pageDesc =
        "Paste any public Hugging Face model or dataset URL. Workers stream-hash every file in RAM (zero disk), verify upstream SHA-256 digests, and publish signed BEP-52 kind:2003 Nostr events.";
      pageOgImage = "https://nostrface.co/og/page/archive.png";
      pageOgAlt = "Archive any Hugging Face model or dataset on NostrFace with zero local disk";
      fallbackHtml = renderHomeSsr(stats, ssrOpts);
    } else if (cleanPath === "/publish") {
      pageTitle = "Publish & Claim Models on Nostr — NostrFace";
      pageDesc =
        "Sign NIP-35 kind:2003 model releases with your Nostr keypair, claim official AI lab repos via README badge, and receive direct NIP-57 Lightning Zaps.";
      pageOgImage = "https://nostrface.co/og/page/publish.png";
      pageOgAlt = "Publish & Claim Open-Weight AI Models on NostrFace";
      fallbackHtml = renderHomeSsr(stats, ssrOpts);
    } else if (cleanPath === "/cli") {
      pageTitle = "nf CLI & Self-Hosted Relay — NostrFace";
      pageOgImage = "https://nostrface.co/og/page/cli.png";
      pageOgAlt = "nf Rust & Go CLI and Self-Hosted NostrFace Relay";
      fallbackHtml = renderCliSsr(ssrOpts);
    } else if (cleanPath === "/guides") {
      pageTitle = "Visual How-To Guides — NostrFace";
      pageDesc =
        "Step-by-step visual guides for zero-terminal offline laptop AI, nf/nf-go CLI, HF_ENDPOINT for Python & vLLM, Ollama/llama.cpp GGUFs, zero-copy cross-seeding, Nostr verification, and lab claims.";
      pageOgImage = "https://nostrface.co/og/page/guides.png";
      pageOgAlt = "NostrFace Operator Field Manual — 18 Visual Open-Weight AI Guides";
      fallbackHtml = renderCliSsr(ssrOpts);
    } else if (matchedGuideMeta && matchedGuideSlug) {
      pageTitle = matchedGuideMeta.title;
      pageDesc = matchedGuideMeta.description;
      pageOgImage = `https://nostrface.co/og/guide/${encodeURIComponent(matchedGuideSlug)}.png`;
      pageOgAlt = matchedGuideMeta.title;
      fallbackHtml = renderCliSsr(ssrOpts);
    } else if (cleanPath === "/donate" || cleanPath === "/donation") {
      pageTitle = "Donate — NostrFace";
      pageOgImage = "https://nostrface.co/og/page/donate.png";
      pageOgAlt = "Donate to NostrFace — Fund the Uncensorable Open-Weight AI Commons";
      fallbackHtml = renderDonateSsr(ssrOpts);
    } else if (cleanPath === "/settings") {
      pageTitle = "Settings — Relays, Signer & Web of Trust — NostrFace";
      pageDesc =
        "Configure custom Nostr relays, NIP-07/NIP-46 signer, and Web of Trust publisher filtering on NostrFace.";
      pageOgImage = "https://nostrface.co/og/page/settings.png";
      pageOgAlt = "NostrFace Settings — Relays, Signer & Web of Trust";
      fallbackHtml = renderHomeSsr(stats, ssrOpts);
    } else if (cleanPath === "/mirrors" || cleanPath === "/mirror") {
      pageTitle = "Mirrors & Fallback Endpoints — NostrFace";
      pageDesc =
        "Every NostrFace web mirror (.co, .cx, Codeberg Pages, Tor .onion v3, Nsite/Blossom), Nostr relay, code forge, and zero-website escape hatch.";
      pageCanonical = "https://nostrface.co/mirrors";
      fallbackHtml = renderHomeSsr(stats, ssrOpts);
    } else if (cleanPath === "/cli-auth") {
      pageTitle = "Link NostrFace CLI — NostrFace";
      pageDesc = "Link your browser NostrFace key to your local nf CLI via loopback 127.0.0.1.";
      pageCanonical = "https://nostrface.co/cli-auth";
      fallbackHtml = renderHomeSsr(stats, ssrOpts);
    } else if (cleanPath === "/privacy") {
      pageTitle = "Privacy Policy — NostrFace";
      fallbackHtml = renderPrivacySsr(ssrOpts);
    } else if (cleanPath === "/terms") {
      pageTitle = "Terms of Use — NostrFace";
      fallbackHtml = renderTermsSsr(ssrOpts);
    } else {
      fallbackHtml = renderHomeSsr(stats, ssrOpts);
    }

    const stripMetaHtml = (s: string) =>
      s.replace(/<[^>]*>/g, "").replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
    const metaTitle = stripMetaHtml(pageTitle);
    const metaDesc = stripMetaHtml(pageDesc);
    const metaOgAlt = stripMetaHtml(pageOgAlt);

    const rewriter = new HTMLRewriter()
      .on("title", {
        element(el) {
          el.setInnerContent(pageTitle);
        },
      })
      .on('link[rel="canonical"]', {
        element(el) {
          el.setAttribute("href", pageCanonical);
        },
      })
      .on('meta[name="description"]', {
        element(el) {
          el.setAttribute("content", metaDesc);
        },
      })
      .on('meta[property="og:url"]', {
        element(el) {
          el.setAttribute("content", pageCanonical);
        },
      })
      .on('meta[property="og:title"]', {
        element(el) {
          el.setAttribute("content", metaTitle);
        },
      })
      .on('meta[property="og:description"]', {
        element(el) {
          el.setAttribute("content", metaDesc);
        },
      })
      .on('meta[property="og:image"]', {
        element(el) {
          el.setAttribute("content", pageOgImage);
        },
      })
      .on('meta[property="og:image:secure_url"]', {
        element(el) {
          el.setAttribute("content", pageOgImage);
        },
      })
      .on('meta[property="og:image:alt"]', {
        element(el) {
          el.setAttribute("content", metaOgAlt);
        },
      })
      .on('meta[name="twitter:url"]', {
        element(el) {
          el.setAttribute("content", pageCanonical);
        },
      })
      .on('meta[name="twitter:title"]', {
        element(el) {
          el.setAttribute("content", metaTitle);
        },
      })
      .on('meta[name="twitter:description"]', {
        element(el) {
          el.setAttribute("content", metaDesc);
        },
      })
      .on('meta[name="twitter:image"]', {
        element(el) {
          el.setAttribute("content", pageOgImage);
        },
      })
      .on('meta[name="twitter:image:alt"]', {
        element(el) {
          el.setAttribute("content", metaOgAlt);
        },
      })
      .on("div#root", {
        element(el) {
          el.setInnerContent(`<noscript>${fallbackHtml}</noscript>`, { html: true });
        },
      });

    headers.set("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
    return rewriter.transform(
      new Response(assetRes.body, {
        status: assetRes.status,
        statusText: assetRes.statusText,
        headers,
      }),
    );
  },
};
