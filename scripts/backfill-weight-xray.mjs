#!/usr/bin/env node
/**
 * Low-priority Weight X-Ray forensic backfill for top-seeded & trending models.
 *
 * Uses `weight-xray health <hfRepoId> --mode quick --max-gb 0.5` (HTTP Range
 * requests only — zero full model downloads, ~50–150 MB sampled per model) and
 * writes compact sidecar JSON reports to `/var/lib/nostrface/weight-xray/<hash>.json`
 * matching the exact schema read by `hf-archiver.mjs` and `ModelDetail.tsx`.
 *
 * Usage:
 *   node scripts/backfill-weight-xray.mjs [--limit 100] [--dry-run]
 *     [--snapshot https://relay.nostrface.co/snapshot.json]
 *     [--dir /var/lib/nostrface/weight-xray]
 *     [--bin /opt/weight-xray-venv/bin/weight-xray]
 *     [--max-gb 0.5] [--delay-ms 1500]
 */

import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dir = path.dirname(fileURLToPath(import.meta.url));
const GGUF_XRAY_SCRIPT = path.join(__dir, "gguf-xray.py");
const PYTHON_BIN = (process.env.ARCHIVER_PYTHON_BIN || "python3").trim();

function argVal(prefix, fallback = "") {
  const hit = process.argv.find((a) => a.startsWith(prefix + "="));
  if (hit) return hit.slice(prefix.length + 1);
  const idx = process.argv.indexOf(prefix);
  if (idx >= 0 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith("--")) {
    return process.argv[idx + 1];
  }
  return fallback;
}

const SNAPSHOT_URL = argVal(
  "--snapshot",
  process.env.XRAY_BACKFILL_SNAPSHOT || "https://relay.nostrface.co/snapshot.json",
);
const XRAY_DIR = argVal("--dir", process.env.ARCHIVER_XRAY_DIR || "/var/lib/nostrface/weight-xray");
const SKIPPED_MEMO_PATH = argVal(
  "--skipped-file",
  path.join(path.dirname(XRAY_DIR), "weight-xray-skipped.json"),
);
const XRAY_BIN = argVal("--bin", process.env.ARCHIVER_XRAY_BIN || "/opt/weight-xray-venv/bin/weight-xray");
const XRAY_MAX_GB = argVal("--max-gb", process.env.ARCHIVER_XRAY_MAX_GB || "0.35");
const LIMIT = Math.max(1, Number(argVal("--limit", "100")) || 100);
const DELAY_MS = Math.max(0, Number(argVal("--delay-ms", "1500")) || 1500);
const TIMEOUT_MS = Math.max(30_000, Number(argVal("--timeout-ms", "180000")) || 180_000);
const DRY_RUN = process.argv.includes("--dry-run");
const RETRY_SKIPPED = process.argv.includes("--retry-skipped");
const GGUF_ONLY = process.argv.includes("--gguf-only");

function firstTag(ev, name) {
  const found = (ev?.tags || []).find((t) => Array.isArray(t) && t[0] === name && typeof t[1] === "string");
  return found ? found[1].trim() : "";
}

function allTags(ev, name) {
  return (ev?.tags || [])
    .filter((t) => Array.isArray(t) && t[0] === name && typeof t[1] === "string")
    .map((t) => t[1].trim().toLowerCase())
    .filter(Boolean);
}

function loadSkippedMemo() {
  if (RETRY_SKIPPED || !existsSync(SKIPPED_MEMO_PATH)) return {};
  try {
    const parsed = JSON.parse(readFileSync(SKIPPED_MEMO_PATH, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveSkippedMemo(memo) {
  try {
    mkdirSync(path.dirname(SKIPPED_MEMO_PATH), { recursive: true });
    const tmp = `${SKIPPED_MEMO_PATH}.tmp.${process.pid}`;
    writeFileSync(tmp, JSON.stringify(memo, null, 2));
    renameSync(tmp, SKIPPED_MEMO_PATH);
  } catch {
    /* non-fatal */
  }
}

function xrayExitStatus(code, summary = null) {
  const overall = String(summary?.overall_status || "").trim().toUpperCase();
  if (overall === "PASS" || overall === "OK" || overall === "HEALTHY") return "healthy";
  if (overall === "WARN" || overall === "WARNING") return "warning";
  if (overall === "FAIL" || overall === "CRITICAL") return "critical";
  if (code === 0) return "healthy";
  if (code === 1) return "warning";
  if (code === 2) return "critical";
  return "error";
}

function extractHfRepoId(ev) {
  const upstream = firstTag(ev, "upstream");
  const m = upstream.match(/^https?:\/\/huggingface\.co\/([^/\s]+\/[^/\s?#]+)(?:\/|$)/i);
  if (m) {
    const id = m[1];
    if (!/^datasets$|^spaces$/i.test(id.split("/")[0])) return id;
  }
  const d = firstTag(ev, "d");
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(d)) return d;
  return null;
}

async function runChild(bin, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"], env: process.env });
    let errBuf = "";
    child.stderr?.on("data", (d) => {
      if (errBuf.length < 2048) errBuf += String(d);
    });
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? 3, stderr: errBuf });
    });
  });
}

async function runGgufXray(item, tmpDir) {
  if (!existsSync(GGUF_XRAY_SCRIPT)) return null;
  const ggufOut = path.join(tmpDir, "gguf");
  mkdirSync(ggufOut, { recursive: true });
  const args = [GGUF_XRAY_SCRIPT, item.hfRepoId, "--out", ggufOut, "--max-files", "2"];
  if (item.commitSha && /^[0-9a-f]{7,40}$/i.test(item.commitSha)) {
    args.push("--revision", item.commitSha);
  }
  const { exitCode, stderr } = await runChild(PYTHON_BIN, args, Math.min(TIMEOUT_MS, 90_000));
  const summaryPath = path.join(ggufOut, "health_summary.json");
  if ((exitCode === 0 || exitCode === 1 || exitCode === 2) && existsSync(summaryPath)) {
    const summary = JSON.parse(readFileSync(summaryPath, "utf8"));
    if (summary && typeof summary === "object" && summary.checks) {
      return { exitCode, summary, stderr };
    }
  }
  return { exitCode, summary: null, stderr };
}

function mergeXraySummaries(weightRes, ggufRes) {
  const wSum = weightRes.summary;
  const gSum = ggufRes.summary;
  const mergedChecks = { ...(wSum.checks || {}), ...(gSum.checks || {}) };
  const mergedFlags = [...(Array.isArray(wSum.flags) ? wSum.flags : []), ...(Array.isArray(gSum.flags) ? gSum.flags : [])];
  const exitCode = Math.max(weightRes.exitCode, ggufRes.exitCode);
  const overall = exitCode === 2 ? "FAIL" : exitCode === 1 ? "WARN" : "PASS";
  return {
    tool: "weight-xray+gguf-scan",
    exitCode,
    summary: {
      ...wSum,
      overall_status: overall,
      format: `${wSum.format || "safetensors"}+gguf`,
      network_mb_downloaded: Number(
        ((Number(wSum.network_mb_downloaded) || 0) + (Number(gSum.network_mb_downloaded) || 0)).toFixed(2),
      ),
      ...(gSum.template_sha256 ? { template_sha256: gSum.template_sha256 } : {}),
      ...(gSum.vocab_sha256 ? { vocab_sha256: gSum.vocab_sha256 } : {}),
      ...(gSum.files_scanned ? { files_scanned: gSum.files_scanned } : {}),
      checks: mergedChecks,
      flags: mergedFlags,
    },
  };
}

async function scanOne(item) {
  const tmpOut = path.join(os.tmpdir(), `nf-xray-bf-${item.infoHash.slice(0, 12)}-${randomBytes(4).toString("hex")}`);
  mkdirSync(tmpOut, { recursive: true });
  const t0 = Date.now();
  try {
    const hasGguf = item.formats?.includes("gguf") || item.format === "gguf";
    const hasSafetensors = item.formats?.includes("safetensors") || item.format === "safetensors";

    let tool = "weight-xray";
    let exitCode = 3;
    let summary = null;
    let lastStderr = "";

    // Fast path: GGUF-only repos go straight to zero-disk gguf-xray.py
    if (hasGguf && !hasSafetensors) {
      const g = await runGgufXray(item, tmpOut);
      if (g?.summary) {
        tool = "gguf-scan";
        exitCode = g.exitCode;
        summary = g.summary;
      } else {
        lastStderr = g?.stderr || "no gguf found";
      }
    } else {
      const args = [
        "health",
        item.hfRepoId,
        "--out",
        tmpOut,
        "--mode",
        "quick",
        "--max-gb",
        XRAY_MAX_GB,
        "--workers",
        "1",
        "--quiet",
      ];
      if (item.commitSha && /^[0-9a-f]{7,40}$/i.test(item.commitSha)) {
        args.push("--revision", item.commitSha);
      }
      const w = await runChild(XRAY_BIN, args, TIMEOUT_MS);
      lastStderr = w.stderr;
      const summaryPath = path.join(tmpOut, "health_summary.json");
      const wSummary =
        (w.exitCode === 0 || w.exitCode === 1 || w.exitCode === 2) && existsSync(summaryPath)
          ? JSON.parse(readFileSync(summaryPath, "utf8"))
          : null;

      if (wSummary && typeof wSummary === "object" && wSummary.checks) {
        tool = "weight-xray";
        exitCode = w.exitCode;
        summary = wSummary;
        // Dual-format repo: pipe GGUF backdoor triage into the same X-Ray report
        if (hasGguf) {
          const g = await runGgufXray(item, tmpOut).catch(() => null);
          if (g?.summary) {
            const merged = mergeXraySummaries({ exitCode, summary }, g);
            tool = merged.tool;
            exitCode = merged.exitCode;
            summary = merged.summary;
          }
        }
      } else if (hasGguf) {
        // Fallback when weight-xray finds no safetensors
        const g = await runGgufXray(item, tmpOut);
        if (g?.summary) {
          tool = "gguf-scan";
          exitCode = g.exitCode;
          summary = g.summary;
        }
      }
    }

    if (!summary || typeof summary !== "object" || !summary.checks) {
      return {
        status: "skipped",
        elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
        reason: `no health_summary.json (exit=${exitCode}) ${lastStderr.trim().slice(0, 120)}`,
      };
    }

    const sidecar = {
      version: 1,
      tool,
      repoId: item.repoId,
      hfRepoId: item.hfRepoId,
      commitSha: item.commitSha || null,
      infoHash: item.infoHash,
      exitCode,
      status: xrayExitStatus(exitCode, summary),
      checkedAt: new Date().toISOString(),
      summary,
    };
    mkdirSync(XRAY_DIR, { recursive: true });
    const dest = path.join(XRAY_DIR, `${item.infoHash}.json`);
    const tmpDest = `${dest}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
    writeFileSync(tmpDest, JSON.stringify(sidecar, null, 2));
    renameSync(tmpDest, dest);

    return {
      status: sidecar.status,
      tool,
      elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
      mb: summary.network_mb_downloaded ?? null,
    };
  } finally {
    rmSync(tmpOut, { recursive: true, force: true });
  }
}

async function main() {
  console.log(`[xray-backfill] fetching ${SNAPSHOT_URL} ...`);
  const res = await fetch(SNAPSHOT_URL, {
    headers: { "User-Agent": "nostrface-xray-backfill/1.0" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`snapshot HTTP ${res.status}`);
  const snap = await res.json();

  // Map latest seeder counts by infoHash from kind:2005 health events
  const seedersByHash = new Map();
  for (const h of snap.health || []) {
    const x = firstTag(h, "x").toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(x)) continue;
    const s = Number(firstTag(h, "seeders") || "0");
    if (Number.isFinite(s) && s > (seedersByHash.get(x) || 0)) {
      seedersByHash.set(x, s);
    }
  }

  // Deduplicate models by infoHash (newest event wins)
  const byHash = new Map();
  for (const ev of snap.models || []) {
    if (ev.kind !== 2003) continue;
    const type = firstTag(ev, "type").toLowerCase();
    if (type === "dataset") continue;
    const infoHash = firstTag(ev, "x").toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(infoHash)) continue;
    const hfRepoId = extractHfRepoId(ev);
    if (!hfRepoId) continue;
    const formats = allTags(ev, "format");
    if (formats.length > 0 && !formats.some((f) => f === "safetensors" || f === "gguf")) continue;
    if (GGUF_ONLY && !formats.includes("gguf")) continue;
    const format = formats.find((f) => f === "safetensors" || f === "gguf") || "";

    const prev = byHash.get(infoHash);
    if (prev && prev.createdAt >= ev.created_at) continue;
    const repoId = firstTag(ev, "d") || firstTag(ev, "title") || hfRepoId;
    const commitSha = firstTag(ev, "revision");
    const hfLikes = Number(firstTag(ev, "hf_likes") || "0") || 0;
    byHash.set(infoHash, {
      infoHash,
      repoId,
      hfRepoId,
      commitSha,
      format: format || "unknown",
      formats,
      seeders: seedersByHash.get(infoHash) || 0,
      hfLikes,
      createdAt: ev.created_at || 0,
    });
  }

  // Keep only unscanned & non-memoized-skipped models, ranked by seeders DESC, hfLikes DESC, createdAt DESC
  // Deduplicate by hfRepoId@revision so we don't scan duplicate snapshots of the exact same repo twice in one batch
  const skippedMemo = loadSkippedMemo();
  const allCandidates = Array.from(byHash.values())
    .sort((a, b) => b.seeders - a.seeders || b.hfLikes - a.hfLikes || b.createdAt - a.createdAt);

  const targets = [];
  const seenRepos = new Set();
  for (const c of allCandidates) {
    if (existsSync(path.join(XRAY_DIR, `${c.infoHash}.json`))) continue;
    const memoEntry = skippedMemo[c.infoHash];
    const retryOldGgufSkip =
      memoEntry &&
      c.formats?.includes("gguf") &&
      !String(memoEntry.reason || "").includes("gguf");
    if (!RETRY_SKIPPED && memoEntry && !retryOldGgufSkip) continue;
    const key = `${c.hfRepoId.toLowerCase()}@${(c.commitSha || "").slice(0, 12)}`;
    if (seenRepos.has(key)) continue;
    seenRepos.add(key);
    targets.push(c);
    if (targets.length >= LIMIT) break;
  }

  console.log(
    `[xray-backfill] candidates=${allCandidates.length}, memoSkipped=${Object.keys(skippedMemo).length}, selected=${targets.length} (limit=${LIMIT}, dir=${XRAY_DIR})`,
  );

  if (DRY_RUN) {
    for (const [i, t] of targets.slice(0, 25).entries()) {
      console.log(
        `  #${String(i + 1).padStart(2, "0")} seeders=${String(t.seeders).padStart(3)} likes=${String(t.hfLikes).padStart(5)} ${t.hfRepoId} (${t.infoHash.slice(0, 10)})`,
      );
    }
    return;
  }

  let done = 0;
  let skipped = 0;
  let failed = 0;
  const counts = {};

  for (let i = 0; i < targets.length; i++) {
    const item = targets[i];
    try {
      const r = await scanOne(item);
      if (r.status === "skipped") {
        skipped++;
        skippedMemo[item.infoHash] = {
          hfRepoId: item.hfRepoId,
          reason: String(r.reason || "").slice(0, 160),
          skippedAt: new Date().toISOString(),
        };
        saveSkippedMemo(skippedMemo);
        console.log(
          `[xray-backfill] [${i + 1}/${targets.length}] SKIP ${item.hfRepoId} (${r.elapsedSec}s): ${r.reason}`,
        );
      } else {
        done++;
        counts[r.status] = (counts[r.status] || 0) + 1;
        console.log(
          `[xray-backfill] [${i + 1}/${targets.length}] ${r.status.toUpperCase()} ${item.hfRepoId} (${item.seeders} seeders, ${r.mb ?? "?"} MB in ${r.elapsedSec}s)`,
        );
      }
    } catch (err) {
      failed++;
      console.error(
        `[xray-backfill] [${i + 1}/${targets.length}] ERR ${item.hfRepoId}: ${err?.message || err}`,
      );
    }
    if (DELAY_MS > 0 && i + 1 < targets.length) {
      await new Promise((r) => setTimeout(r, DELAY_MS));
    }
  }

  console.log(
    `[xray-backfill] COMPLETE done=${done} skipped=${skipped} failed=${failed} counts=${JSON.stringify(counts)}`,
  );
}

await main();
