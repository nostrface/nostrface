#!/usr/bin/env node
/**
 * Standalone off-relay BitTorrent tracker scraper (kind:2005).
 *
 * Runs on Contabo (3 vCPU / 7.8 GB RAM) via systemd timer every 15 minutes so
 * Relay 1 (1 vCPU) stays dedicated to sub-10ms WebSocket & HTTP catalog traffic.
 *
 * Reads the compact gzipped `/catalog-index.json` (~500 KB, <300ms, <30 MB RAM)
 * instead of the monolithic `/snapshot.json`, scrapes allowlisted trackers for
 * every indexed infohash, and publishes signed kind:2005 health events to Relay 1.
 *
 * Usage:
 *   NF_SCRAPE_NSEC=nsec1... node scripts/run-tracker-scrape.mjs \
 *     --relay=wss://relay.nostrface.co \
 *     [--index=https://relay.nostrface.co/catalog-index.json] \
 *     [--timeout=8s]
 */
import { createRequire } from "node:module";
import {
  DEFAULT_TRACKERS,
  RelayPool,
} from "../packages/core/dist/node.js";
import {
  healthEventsFromReports,
  parseDuration,
  scrapeModels,
} from "../server/relay/dist/scrape.js";

const coreRequire = createRequire(new URL("../packages/core/package.json", import.meta.url));
const { nip19 } = coreRequire("nostr-tools");

const EXTRA_PUBLIC_TRACKERS = [
  "udp://tracker.openface.co:6969/announce",
  "udp://tracker.pirateface.co:6969/announce",
];

function argValue(name, fallback = "") {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

function decodeSecretKey(raw) {
  const s = String(raw || "").trim();
  if (/^[0-9a-f]{64}$/i.test(s)) return Uint8Array.from(Buffer.from(s, "hex"));
  const decoded = nip19.decode(s);
  if (decoded.type !== "nsec" || !(decoded.data instanceof Uint8Array)) {
    throw new Error("NF_SCRAPE_NSEC must be nsec1... or 64-char hex");
  }
  return decoded.data;
}

const RELAY_URL = argValue("relay", "wss://relay.nostrface.co");
const INDEX_URL = argValue(
  "index",
  RELAY_URL.replace(/^wss:\/\//, "https://").replace(/^ws:\/\//, "http://").replace(/\/+$/, "") +
    "/catalog-index.json",
);
const TIMEOUT_MS = parseDuration(argValue("timeout", "8s"));
const DRY_RUN = process.argv.includes("--dry-run");

async function main() {
  const nsec = process.env.NF_SCRAPE_NSEC || process.env.OW_SCRAPE_NSEC || "";
  if (!DRY_RUN && !nsec) {
    throw new Error("NF_SCRAPE_NSEC environment variable is required");
  }

  const startedAt = Date.now();
  const res = await fetch(INDEX_URL, {
    headers: { accept: "application/json", "accept-encoding": "gzip" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${INDEX_URL}`);
  const idx = await res.json();
  const rows = Array.isArray(idx?.rows) ? idx.rows : [];

  // Deduplicate by v1 infohash (row[3]) and track previous scrape state for delta-only publishing
  const byHash = new Map();
  const prevByHash = new Map();
  for (const r of rows) {
    if (!Array.isArray(r)) continue;
    const modelId = typeof r[0] === "string" ? r[0] : "";
    const infoHashHex = typeof r[3] === "string" ? r[3].toLowerCase() : "";
    const infoHashV2 = typeof r[4] === "string" ? r[4].toLowerCase() : undefined;
    if (!modelId || !/^[0-9a-f]{40}$/.test(infoHashHex)) continue;
    if (!byHash.has(infoHashHex)) {
      byHash.set(infoHashHex, {
        modelId,
        infoHashHex,
        infoHashV2,
        trackers: [...DEFAULT_TRACKERS, ...EXTRA_PUBLIC_TRACKERS],
      });
      prevByHash.set(infoHashHex, {
        seeders: typeof r[19] === "number" ? r[19] : -1,
        leechers: typeof r[20] === "number" ? r[20] : -1,
        scrapedAt: typeof r[22] === "number" ? r[22] : 0,
      });
    }
  }
  const models = [...byHash.values()];

  const reports = await scrapeModels(models, {
    extraTrackers: EXTRA_PUBLIC_TRACKERS,
    fallbackTrackers: DEFAULT_TRACKERS,
    timeoutMs: TIMEOUT_MS,
    allowlistOnly: true,
    allowLoopback: false,
  });

  // Only publish kind:2005 when counts changed or last scrape is > 6 hours old
  const nowSec = Math.floor(Date.now() / 1000);
  const REFRESH_TTL_SEC = 6 * 3600;
  const changedReports = reports.filter((rep) => {
    const hash = String(rep.infoHash || "").toLowerCase();
    const prev = prevByHash.get(hash);
    if (!prev || prev.scrapedAt === 0) return true;
    if (nowSec - prev.scrapedAt >= REFRESH_TTL_SEC) return true;
    return rep.seeders !== prev.seeders || rep.leechers !== prev.leechers;
  });

  if (DRY_RUN) {
    const responded = reports.filter((r) => r.respondedTrackers.length > 0).length;
    console.log(
      `[tracker-scrape] dry-run: models=${models.length} reports=${reports.length} changed=${changedReports.length} responded=${responded} elapsed=${Math.round((Date.now() - startedAt) / 1000)}s`,
    );
    return;
  }

  const secretKey = decodeSecretKey(nsec);
  const healthEvents = healthEventsFromReports(changedReports, secretKey);
  if (healthEvents.length === 0) {
    console.log(`[tracker-scrape] done: models=${models.length} changed=0 published=0 elapsed=${Math.round((Date.now() - startedAt) / 1000)}s`);
    return;
  }

  const pool = new RelayPool([RELAY_URL], { timeoutMs: 15_000 });
  await pool.connect();
  let published = 0;
  let failed = 0;
  try {
    // Publish in small concurrent batches (WAL on Relay 1 ingests ~200-500/sec smoothly)
    const CONCURRENCY = 20;
    for (let i = 0; i < healthEvents.length; i += CONCURRENCY) {
      const slice = healthEvents.slice(i, i + CONCURRENCY);
      const results = await Promise.allSettled(slice.map((ev) => pool.publish(ev)));
      for (const r of results) {
        if (r.status === "fulfilled" && r.value.accepted) published++;
        else failed++;
      }
    }
  } finally {
    pool.close();
  }

  console.log(
    `[tracker-scrape] done: models=${models.length} published=${published} failed=${failed} elapsed=${Math.round((Date.now() - startedAt) / 1000)}s`,
  );
}

main().catch((err) => {
  console.error(`[tracker-scrape] failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
