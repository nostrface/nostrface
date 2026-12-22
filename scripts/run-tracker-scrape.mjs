#!/usr/bin/env node
/**
 * Standalone off-relay BitTorrent tracker scraper (kind:2005).
 *
 * Runs on Contabo (3 vCPU / 7.8 GB RAM) via systemd timer every 15 minutes so
 * Relay 1 (1 vCPU) stays dedicated to sub-10ms WebSocket & HTTP catalog traffic.
 *
 * Usage:
 *   NF_SCRAPE_NSEC=nsec1... node scripts/run-tracker-scrape.mjs \
 *     --relay=wss://relay.nostrface.co \
 *     [--snapshot=https://relay.nostrface.co/snapshot.json] \
 *     [--timeout=8s]
 */
import { createRequire } from "node:module";
import {
  DEFAULT_TRACKERS,
  RelayPool,
  parseModelEvent,
} from "../packages/core/dist/node.js";
import {
  healthEventsFromReports,
  latestPerModel,
  parseDuration,
  scrapeModels,
} from "../server/relay/dist/scrape.js";

const coreRequire = createRequire(new URL("../packages/core/package.json", import.meta.url));
const { nip19 } = coreRequire("nostr-tools");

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
const SNAPSHOT_URL = argValue(
  "snapshot",
  RELAY_URL.replace(/^wss:\/\//, "https://").replace(/^ws:\/\//, "http://").replace(/\/+$/, "") +
    "/snapshot.json",
);
const TIMEOUT_MS = parseDuration(argValue("timeout", "8s"));
const DRY_RUN = process.argv.includes("--dry-run");

async function main() {
  const nsec = process.env.NF_SCRAPE_NSEC || process.env.OW_SCRAPE_NSEC || "";
  if (!DRY_RUN && !nsec) {
    throw new Error("NF_SCRAPE_NSEC environment variable is required");
  }

  const startedAt = Date.now();
  const res = await fetch(SNAPSHOT_URL, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${SNAPSHOT_URL}`);
  const snap = await res.json();
  const rawModels = Array.isArray(snap?.models) ? snap.models : [];

  const parsed = rawModels
    .map((ev) => parseModelEvent(ev, { skipSignatureVerification: true }))
    .filter(Boolean);
  const models = latestPerModel(parsed);

  const reports = await scrapeModels(models, {
    fallbackTrackers: DEFAULT_TRACKERS,
    timeoutMs: TIMEOUT_MS,
    allowlistOnly: true,
    allowLoopback: false,
  });

  if (DRY_RUN) {
    const responded = reports.filter((r) => r.respondedTrackers.length > 0).length;
    console.log(
      `[tracker-scrape] dry-run: models=${models.length} reports=${reports.length} responded=${responded} elapsed=${Math.round((Date.now() - startedAt) / 1000)}s`,
    );
    return;
  }

  const secretKey = decodeSecretKey(nsec);
  const healthEvents = healthEventsFromReports(reports, secretKey);
  if (healthEvents.length === 0) {
    console.log(`[tracker-scrape] done: models=${models.length} published=0`);
    return;
  }

  const pool = new RelayPool([RELAY_URL], { timeoutMs: 15_000 });
  await pool.connect();
  let published = 0;
  let failed = 0;
  try {
    // Publish in small concurrent batches so 2,900+ health events land in ~2-3s without overloading socket buffers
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
