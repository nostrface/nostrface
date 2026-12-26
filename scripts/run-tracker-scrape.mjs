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
 * Zero-drop protection:
 *   - Retries any swarm that dropped from `prev.seeders > 0` to `0` once.
 *   - Never downgrades a live swarm (`prev.seeders > 0`) to `0` if any primary
 *     tracker (NostrFace, OpenFace, PirateFace) failed to answer.
 *   - Requires 2 consecutive all-primary-OK zero scrapes (persisted in state JSON)
 *     before downgrading a previously seeded swarm to `0`.
 *
 * Usage:
 *   NF_SCRAPE_NSEC=nsec1... node scripts/run-tracker-scrape.mjs \
 *     --relay=wss://relay.nostrface.co \
 *     [--index=https://relay.nostrface.co/catalog-index.json] \
 *     [--state=/var/lib/nostrface/scraper-state.json] \
 *     [--timeout=8s]
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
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

/** Primary trackers that host the vast majority of live AI weight seeders.
 * If any of these fail to answer, never overwrite a live (>0) swarm with 0. */
const PRIMARY_TRACKERS = new Set([
  "udp://tracker.nostrface.co:6969/announce",
  "udp://tracker.openface.co:6969/announce",
  "udp://tracker.pirateface.co:6969/announce",
]);

const ZERO_STRIKE_THRESHOLD = 2;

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

function loadZeroStrikes(statePath) {
  if (!statePath || !existsSync(statePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(statePath, "utf8"));
    return parsed && typeof parsed.zeroStrikes === "object" && parsed.zeroStrikes
      ? parsed.zeroStrikes
      : {};
  } catch {
    return {};
  }
}

function saveZeroStrikes(statePath, zeroStrikes) {
  if (!statePath) return;
  try {
    mkdirSync(path.dirname(statePath), { recursive: true });
    const tmp = `${statePath}.tmp`;
    writeFileSync(tmp, JSON.stringify({ updatedAt: Math.floor(Date.now() / 1000), zeroStrikes }));
    renameSync(tmp, statePath);
  } catch {
    /* best-effort persistence */
  }
}

const DEFAULT_DATA_DIR =
  process.platform === "win32"
    ? path.join(
        process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
        "nostrface",
      )
    : "/var/lib/nostrface";

const RELAY_URL = argValue("relay", "wss://relay.nostrface.co");
const INDEX_URL = argValue(
  "index",
  RELAY_URL.replace(/^wss:\/\//, "https://").replace(/^ws:\/\//, "http://").replace(/\/+$/, "") +
    "/catalog-index.json",
);
const STATE_PATH = argValue("state", path.join(DEFAULT_DATA_DIR, "scraper-state.json"));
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

  // Summarize tracker health for observability
  const trackerStats = new Map();
  for (const rep of reports) {
    for (const pt of rep.perTracker || []) {
      const cur = trackerStats.get(pt.tracker) || { ok: 0, fail: 0, error: "" };
      if (pt.ok) cur.ok++;
      else {
        cur.fail++;
        if (!cur.error && pt.error) cur.error = pt.error;
      }
      trackerStats.set(pt.tracker, cur);
    }
  }

  // Retry any live swarm that suddenly dropped from prev.seeders > 0 to 0 once
  const reportByHash = new Map(reports.map((r) => [String(r.infoHash || "").toLowerCase(), r]));
  const dropCandidates = [];
  for (const rep of reports) {
    const hash = String(rep.infoHash || "").toLowerCase();
    const prev = prevByHash.get(hash);
    if (prev && prev.seeders > 0 && rep.seeders === 0) {
      const m = byHash.get(hash);
      if (m) dropCandidates.push(m);
    }
  }
  let recoveredOnRetry = 0;
  if (dropCandidates.length > 0) {
    const retryReports = await scrapeModels(dropCandidates, {
      extraTrackers: EXTRA_PUBLIC_TRACKERS,
      fallbackTrackers: DEFAULT_TRACKERS,
      timeoutMs: Math.max(TIMEOUT_MS, 10_000),
      allowlistOnly: true,
      allowLoopback: false,
    });
    for (const rr of retryReports) {
      const hash = String(rr.infoHash || "").toLowerCase();
      const orig = reportByHash.get(hash);
      if (!orig) continue;
      if (rr.seeders > orig.seeders || rr.respondedTrackers.length > orig.respondedTrackers.length) {
        reportByHash.set(hash, rr);
        if (rr.seeders > 0) recoveredOnRetry++;
      }
    }
  }

  // Zero-drop hysteresis: protect live swarms from transient tracker outages
  const prevStrikes = loadZeroStrikes(STATE_PATH);
  const nextStrikes = {};
  const nowSec = Math.floor(Date.now() / 1000);
  const REFRESH_TTL_SEC = 6 * 3600;
  const changedReports = [];
  let guardedZeroDrops = 0;

  for (const rep of reportByHash.values()) {
    const hash = String(rep.infoHash || "").toLowerCase();
    const prev = prevByHash.get(hash);

    if (rep.seeders > 0) {
      // Live swarm — clear any strike and publish immediately when changed or stale
      if (
        !prev ||
        prev.scrapedAt === 0 ||
        nowSec - prev.scrapedAt >= REFRESH_TTL_SEC ||
        rep.seeders !== prev.seeders ||
        rep.leechers !== prev.leechers
      ) {
        changedReports.push(rep);
      }
      continue;
    }

    // rep.seeders === 0
    if (prev && prev.seeders > 0) {
      const primaryFailed = (rep.perTracker || []).some(
        (pt) => PRIMARY_TRACKERS.has(pt.tracker) && !pt.ok,
      );
      if (primaryFailed) {
        // Primary tracker timed out/errored — never downgrade a live swarm to 0
        guardedZeroDrops++;
        continue;
      }
      const strikes = (Number(prevStrikes[hash]) || 0) + 1;
      if (strikes < ZERO_STRIKE_THRESHOLD) {
        nextStrikes[hash] = strikes;
        guardedZeroDrops++;
        continue;
      }
      // Confirmed across >= 2 consecutive full scrapes: allow downgrade to 0
      changedReports.push(rep);
      continue;
    }

    // Previously 0 or unseen: publish on first scrape, leecher delta, or 6h TTL refresh
    if (
      !prev ||
      prev.scrapedAt === 0 ||
      nowSec - prev.scrapedAt >= REFRESH_TTL_SEC ||
      rep.seeders !== prev.seeders ||
      rep.leechers !== prev.leechers
    ) {
      changedReports.push(rep);
    }
  }

  const trackerSummary = [...trackerStats.entries()]
    .map(([tr, st]) => {
      const host = (() => {
        try {
          return new URL(tr).hostname;
        } catch {
          return tr;
        }
      })();
      return st.fail === 0 ? `${host}:ok` : `${host}:fail(${st.fail}${st.error ? ":" + st.error : ""})`;
    })
    .join(" ");

  if (DRY_RUN) {
    const responded = [...reportByHash.values()].filter((r) => r.respondedTrackers.length > 0).length;
    const totalSeeders = [...reportByHash.values()].reduce((a, r) => a + r.seeders, 0);
    const totalP2p = [...reportByHash.values()].filter((r) => r.seeders > 0).length;
    console.log(
      `[tracker-scrape] dry-run: models=${models.length} reports=${reportByHash.size} changed=${changedReports.length} responded=${responded} seeders=${totalSeeders} p2p=${totalP2p} retryRecovered=${recoveredOnRetry} guardedZero=${guardedZeroDrops} elapsed=${Math.round((Date.now() - startedAt) / 1000)}s trackers=[${trackerSummary}]`,
    );
    return;
  }

  saveZeroStrikes(STATE_PATH, nextStrikes);

  const secretKey = decodeSecretKey(nsec);
  const healthEvents = healthEventsFromReports(changedReports, secretKey);
  if (healthEvents.length === 0) {
    console.log(
      `[tracker-scrape] done: models=${models.length} changed=0 published=0 retryRecovered=${recoveredOnRetry} guardedZero=${guardedZeroDrops} elapsed=${Math.round((Date.now() - startedAt) / 1000)}s trackers=[${trackerSummary}]`,
    );
    return;
  }

  const pool = new RelayPool([RELAY_URL], { timeoutMs: 15_000 });
  await pool.connect();
  let published = 0;
  let failed = 0;
  try {
    // Publish in small concurrent batches (WAL + O(1) index on Relay 1 ingests smoothly)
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
    `[tracker-scrape] done: models=${models.length} published=${published} failed=${failed} retryRecovered=${recoveredOnRetry} guardedZero=${guardedZeroDrops} elapsed=${Math.round((Date.now() - startedAt) / 1000)}s trackers=[${trackerSummary}]`,
  );
}

main().catch((err) => {
  console.error(`[tracker-scrape] failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
