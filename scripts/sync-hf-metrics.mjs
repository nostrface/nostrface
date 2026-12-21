#!/usr/bin/env node
/**
 * Sync upstream Hugging Face popularity metrics (likes + downloads) into a
 * lightweight relay sidecar JSON (`hf-metrics.json`) without modifying or
 * re-signing any kind-2003 Nostr events.
 *
 * Strategy (polite, zero-429):
 *   1. Read the current catalog from `--relay-http` (`/catalog-index.json` or `/stats.json`).
 *   2. Seed fast via bulk HF listing pages (top models & datasets by likes/downloads/trending)
 *      to resolve the hottest repos in just a handful of requests.
 *   3. Fetch remaining uncached or stale (`--max-age-hours`, default 24h) HF repos via
 *      `GET https://huggingface.co/api/{models|datasets}/{id}` with polite concurrency
 *      and exponential backoff on HTTP 429.
 *   4. Preserve previously recorded `likes` if HF returns 404/401/403 (e.g. takedowns or gated
 *      repos) so rescued archives never lose their historical HF popularity signal.
 *   5. Atomically write `hf-metrics.json`; the relay hot-reloads it on mtime change.
 *
 * Usage:
 *   node scripts/sync-hf-metrics.mjs \
 *     --relay-http=http://127.0.0.1:7777 \
 *     --out=/var/lib/nostrface/hf-metrics.json \
 *     [--concurrency=4] [--max-age-hours=24] [--limit=0]
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

function argValue(name, fallback = "") {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

const RELAY_HTTP = argValue("relay-http", "http://127.0.0.1:7777").replace(/\/+$/, "");
const OUT_PATH = argValue("out", "/var/lib/nostrface/hf-metrics.json");
const CONCURRENCY = Math.max(1, Math.min(8, Number(argValue("concurrency", "4")) || 4));
const MAX_AGE_SEC = Math.max(60, Math.round((Number(argValue("max-age-hours", "24")) || 24) * 3600));
const MAX_INDIVIDUAL = Math.max(0, Number(argValue("limit", "0")) || 0);
const HF_TOKEN = (process.env.HF_TOKEN || "").trim();

function hfHeaders() {
  const h = {
    Accept: "application/json",
    "User-Agent": "nostrface-metrics/0.5 (+https://nostrface.co)",
  };
  if (HF_TOKEN) h.Authorization = `Bearer ${HF_TOKEN}`;
  return h;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isHfRepoId(modelId, upstream) {
  if (!modelId || modelId.startsWith("magnet/") || modelId.includes("..")) return false;
  if (upstream && !/^https:\/\/(?:huggingface\.co|hf\.co)\//i.test(upstream)) return false;
  // HF repo IDs are `org/repo` (or subfolder `org/repo--sub` -> strip `--sub` to resolve parent repo)
  const base = modelId.split("--")[0];
  return /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(base);
}

function hfApiRepoId(modelId) {
  return modelId.split("--")[0];
}

async function loadCatalogTargets() {
  const targets = new Map(); // key `${type}:${modelId.toLowerCase()}` -> { key, type, modelId, hfRepoId }
  for (const p of ["/catalog-index.json", "/stats.json"]) {
    try {
      const res = await fetch(`${RELAY_HTTP}${p}`, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) continue;
      const doc = await res.json();
      if (doc?.v === 2 && Array.isArray(doc.rows)) {
        for (const r of doc.rows) {
          if (!Array.isArray(r) || r.length < 15) continue;
          const modelId = typeof r[0] === "string" ? r[0] : "";
          const type = r[2] === 1 ? "dataset" : "model";
          const up =
            r[14] === 0
              ? type === "dataset"
                ? `https://huggingface.co/datasets/${modelId}`
                : `https://huggingface.co/${modelId}`
              : typeof r[14] === "string"
                ? r[14]
                : null;
          if (!isHfRepoId(modelId, up)) continue;
          const key = `${type}:${modelId.toLowerCase()}`;
          targets.set(key, { key, type, modelId, hfRepoId: hfApiRepoId(modelId) });
        }
        return Array.from(targets.values());
      }
      if (Array.isArray(doc?.archives)) {
        for (const a of doc.archives) {
          const modelId = typeof a?.modelId === "string" ? a.modelId : "";
          const type = a?.type === "dataset" ? "dataset" : "model";
          const up = typeof a?.upstream === "string" ? a.upstream : null;
          if (!isHfRepoId(modelId, up)) continue;
          const key = `${type}:${modelId.toLowerCase()}`;
          targets.set(key, { key, type, modelId, hfRepoId: hfApiRepoId(modelId) });
        }
        return Array.from(targets.values());
      }
    } catch {
      /* try fallback */
    }
  }
  throw new Error(`could not load catalog from ${RELAY_HTTP}`);
}

function loadExisting() {
  const existing = new Map(); // key -> { likes, downloads?, checkedAt? }
  if (!existsSync(OUT_PATH)) return existing;
  try {
    const doc = JSON.parse(readFileSync(OUT_PATH, "utf8"));
    if (doc?.metrics && typeof doc.metrics === "object") {
      for (const [k, v] of Object.entries(doc.metrics)) {
        const key = k.trim().toLowerCase();
        if (!key) continue;
        if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
          existing.set(key, { likes: Math.floor(v), checkedAt: 0 });
        } else if (v && typeof v === "object") {
          const likes = typeof v.likes === "number" && Number.isFinite(v.likes) ? Math.max(0, Math.floor(v.likes)) : 0;
          const downloads =
            typeof v.downloads === "number" && Number.isFinite(v.downloads)
              ? Math.max(0, Math.floor(v.downloads))
              : undefined;
          const trendingScore =
            typeof v.trendingScore === "number" && Number.isFinite(v.trendingScore) && v.trendingScore > 0
              ? Math.round(v.trendingScore * 10) / 10
              : undefined;
          const checkedAt = typeof v.checkedAt === "number" ? v.checkedAt : 0;
          existing.set(key, {
            likes,
            ...(downloads !== undefined ? { downloads } : {}),
            ...(trendingScore !== undefined ? { trendingScore } : {}),
            checkedAt,
          });
        }
      }
    }
  } catch {
    /* start fresh on corrupt file */
  }
  return existing;
}

function saveAtomic(metricsMap) {
  const metrics = {};
  for (const [k, v] of metricsMap) {
    metrics[k] = {
      likes: v.likes,
      ...(v.downloads !== undefined ? { downloads: v.downloads } : {}),
      ...(v.trendingScore !== undefined && v.trendingScore > 0 ? { trendingScore: v.trendingScore } : {}),
      ...(v.checkedAt ? { checkedAt: v.checkedAt } : {}),
    };
  }
  const payload = JSON.stringify({
    updatedAt: Math.floor(Date.now() / 1000),
    count: Object.keys(metrics).length,
    metrics,
  });
  mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  const tmp = `${OUT_PATH}.tmp`;
  writeFileSync(tmp, payload, "utf8");
  renameSync(tmp, OUT_PATH);
}

async function seedFromBulkLists(targets, metricsMap, nowSec) {
  const byRepoKey = new Map(); // `${type}:${hfRepoId.toLowerCase()}` -> target[]
  for (const t of targets) {
    const rk = `${t.type}:${t.hfRepoId.toLowerCase()}`;
    const arr = byRepoKey.get(rk);
    if (arr) arr.push(t);
    else byRepoKey.set(rk, [t]);
  }

  const bulkUrls = [
    ["model", "https://huggingface.co/api/models?sort=likes&direction=-1&limit=1000", false],
    ["model", "https://huggingface.co/api/models?sort=downloads&direction=-1&limit=1000", false],
    ["model", "https://huggingface.co/api/models?sort=trendingScore&direction=-1&limit=500", true],
    ["dataset", "https://huggingface.co/api/datasets?sort=likes&direction=-1&limit=1000", false],
    ["dataset", "https://huggingface.co/api/datasets?sort=downloads&direction=-1&limit=1000", false],
    ["dataset", "https://huggingface.co/api/datasets?sort=trendingScore&direction=-1&limit=500", true],
  ];

  let hits = 0;
  for (const [type, url, isTrendingList] of bulkUrls) {
    try {
      const res = await fetch(url, { headers: hfHeaders(), signal: AbortSignal.timeout(20_000) });
      if (!res.ok) continue;
      const list = await res.json();
      if (!Array.isArray(list)) continue;
      if (isTrendingList) {
        // Clear stale trendingScore for this type before applying the fresh live leaderboard
        const prefix = `${type}:`;
        for (const [k, v] of metricsMap) {
          if (k.startsWith(prefix) && v.trendingScore) {
            const copy = { ...v };
            delete copy.trendingScore;
            metricsMap.set(k, copy);
          }
        }
      }
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        const id = typeof item?.id === "string" ? item.id : "";
        if (!id) continue;
        const matched = byRepoKey.get(`${type}:${id.toLowerCase()}`);
        if (!matched) continue;
        const likes = typeof item.likes === "number" && Number.isFinite(item.likes) ? Math.max(0, Math.floor(item.likes)) : 0;
        const downloads =
          typeof item.downloads === "number" && Number.isFinite(item.downloads)
            ? Math.max(0, Math.floor(item.downloads))
            : undefined;
        const rawTrending =
          typeof item.trendingScore === "number" && Number.isFinite(item.trendingScore) && item.trendingScore > 0
            ? Math.round(item.trendingScore * 10) / 10
            : isTrendingList
              ? Math.max(1, list.length - i)
              : undefined;
        for (const t of matched) {
          const prev = metricsMap.get(t.key);
          const trendingScore = rawTrending ?? prev?.trendingScore;
          metricsMap.set(t.key, {
            likes,
            ...(downloads !== undefined ? { downloads } : {}),
            ...(trendingScore !== undefined && trendingScore > 0 ? { trendingScore } : {}),
            checkedAt: nowSec,
          });
          hits += 1;
        }
      }
    } catch {
      /* non-fatal */
    }
    await sleep(250);
  }
  return hits;
}

async function fetchOneRepo(type, hfRepoId) {
  const kindPath = type === "dataset" ? "datasets" : "models";
  const url = `https://huggingface.co/api/${kindPath}/${hfRepoId}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { headers: hfHeaders(), signal: AbortSignal.timeout(15_000) });
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get("retry-after")) || (attempt + 1) * 4;
        await sleep(Math.min(30_000, retryAfter * 1000));
        continue;
      }
      if (res.status === 404 || res.status === 401 || res.status === 403) {
        return { status: "missing" };
      }
      if (!res.ok) return { status: "error" };
      const data = await res.json();
      const likes = typeof data?.likes === "number" && Number.isFinite(data.likes) ? Math.max(0, Math.floor(data.likes)) : 0;
      const downloads =
        typeof data?.downloads === "number" && Number.isFinite(data.downloads)
          ? Math.max(0, Math.floor(data.downloads))
          : undefined;
      const trendingScore =
        typeof data?.trendingScore === "number" && Number.isFinite(data.trendingScore) && data.trendingScore > 0
          ? Math.round(data.trendingScore * 10) / 10
          : undefined;
      return { status: "ok", likes, downloads, trendingScore };
    } catch {
      await sleep(1000 * (attempt + 1));
    }
  }
  return { status: "error" };
}

async function main() {
  const nowSec = Math.floor(Date.now() / 1000);
  const targets = await loadCatalogTargets();
  const metricsMap = loadExisting();

  const bulkHits = await seedFromBulkLists(targets, metricsMap, nowSec);
  if (bulkHits > 0) saveAtomic(metricsMap);

  // Deduplicate individual fetches by (type, hfRepoId)
  const pendingByRepo = new Map();
  for (const t of targets) {
    const prev = metricsMap.get(t.key);
    if (prev && prev.checkedAt && nowSec - prev.checkedAt < MAX_AGE_SEC) continue;
    const rk = `${t.type}:${t.hfRepoId.toLowerCase()}`;
    const bucket = pendingByRepo.get(rk);
    if (bucket) bucket.targets.push(t);
    else pendingByRepo.set(rk, { type: t.type, hfRepoId: t.hfRepoId, targets: [t] });
  }

  let queue = Array.from(pendingByRepo.values());
  if (MAX_INDIVIDUAL > 0 && queue.length > MAX_INDIVIDUAL) {
    queue = queue.slice(0, MAX_INDIVIDUAL);
  }

  let idx = 0;
  let fetched = 0;
  let missing = 0;
  let errors = 0;
  let dirtySinceSave = 0;

  async function worker() {
    while (idx < queue.length) {
      const job = queue[idx++];
      const res = await fetchOneRepo(job.type, job.hfRepoId);
      if (res.status === "ok") {
        fetched += 1;
        for (const t of job.targets) {
          const prev = metricsMap.get(t.key);
          const trendingScore = res.trendingScore ?? prev?.trendingScore;
          metricsMap.set(t.key, {
            likes: res.likes,
            ...(res.downloads !== undefined ? { downloads: res.downloads } : {}),
            ...(trendingScore !== undefined && trendingScore > 0 ? { trendingScore } : {}),
            checkedAt: nowSec,
          });
        }
        dirtySinceSave += 1;
      } else if (res.status === "missing") {
        missing += 1;
        // Preserve any historical HF likes for deleted/gated repos; only bump checkedAt
        for (const t of job.targets) {
          const prev = metricsMap.get(t.key);
          if (prev) {
            metricsMap.set(t.key, { ...prev, checkedAt: nowSec });
          } else {
            metricsMap.set(t.key, { likes: 0, checkedAt: nowSec });
          }
        }
        dirtySinceSave += 1;
      } else {
        errors += 1;
      }
      if (dirtySinceSave >= 100) {
        dirtySinceSave = 0;
        saveAtomic(metricsMap);
      }
      await sleep(120);
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  saveAtomic(metricsMap);

  let nonZero = 0;
  for (const v of metricsMap.values()) if (v.likes > 0) nonZero += 1;
  console.log(
    `[sync-hf-metrics] done: targets=${targets.length} bulkHits=${bulkHits} fetched=${fetched} missing=${missing} errors=${errors} totalCached=${metricsMap.size} nonZeroLikes=${nonZero}`,
  );
}

main().catch((err) => {
  console.error("[sync-hf-metrics] failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
