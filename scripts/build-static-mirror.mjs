#!/usr/bin/env node
/**
 * Build a zero-backend static NostrFace mirror ready for IPFS, GitHub Pages,
 * Cloudflare Pages, Nginx, or a Tor v3 hidden service.
 *
 * Usage:
 *   node scripts/build-static-mirror.mjs \
 *     --out ./dist-mirror \
 *     --dist ./apps/web/dist \
 *     --stats ./stats.json             # or --relay-http <url>
 *     [--onion <hostname>.onion]
 *     [--limit 500]
 */

import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dir = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dir, "..");

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(`Usage: node scripts/build-static-mirror.mjs [options]

Options:
  --out <dir>          Output directory (default: ./dist-mirror)
  --dist <dir>         Built SPA directory (default: ./apps/web/dist)
  --stats <file>       Local stats.json file (skips network fetch)
  --relay-http <url>   Relay HTTP base URL to fetch /stats.json from
  --onion <host>       Optional .onion hostname for Tor Safest links
  --limit <n>          Max model/dataset detail pages to prerender (default: 500)
`);
  process.exit(0);
}

function arg(name, fallback) {
  const idx = process.argv.indexOf(name);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const OUT_DIR = path.resolve(arg("--out", path.join(REPO_ROOT, "dist-mirror")));
const DIST_DIR = path.resolve(arg("--dist", path.join(REPO_ROOT, "apps/web/dist")));
const STATS_FILE = arg("--stats", "");
const RELAY_HTTP = arg("--relay-http", process.env.NF_RELAY_HTTP || "").replace(/\/+$/, "");
const ONION_HOST = arg("--onion", "");
const PAGE_LIMIT = Math.max(0, Number(arg("--limit", "500")) || 500);

const ssrModPath = existsSync(path.join(__dir, "ssr-html.mjs"))
  ? "./ssr-html.mjs"
  : "../apps/web/ssr-html.mjs";

const {
  escapeHtml,
  humanSize,
  renderCliSsr,
  renderDiscoverSsr,
  renderDonateSsr,
  renderHomeSsr,
  renderModelSsr,
  renderPersistenceSsr,
  renderPrivacySsr,
  renderSwarmSsr,
  renderTermsSsr,
} = await import(ssrModPath);

function injectIntoTemplate(tpl, { title, desc, innerHtml }) {
  let html = tpl;
  if (ONION_HOST) {
    html = html.replace(
      /<meta\s+name="color-scheme"\s+content="[^"]*"\s*\/?>/i,
      '<meta name="color-scheme" content="dark" />',
    );
  }
  if (title) {
    html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(title)}</title>`);
  }
  if (desc) {
    html = html.replace(
      /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="description" content="${escapeHtml(desc)}" />`,
    );
  }
  const reRoot = /<div id="root">[\s\S]*?<\/div>(\s*<\/body>)/i;
  if (!reRoot.test(html)) {
    throw new Error('Could not locate <div id="root">...</div> before </body> in index.html');
  }
  return html.replace(reRoot, `<div id="root"><noscript>${innerHtml}</noscript></div>$1`);
}

async function writePage(relPath, html) {
  const full = path.join(OUT_DIR, relPath);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, html, "utf8");
}

async function loadStats() {
  if (STATS_FILE) {
    return JSON.parse(await readFile(path.resolve(STATS_FILE), "utf8"));
  }
  if (!RELAY_HTTP) {
    throw new Error("Pass either --stats <file> or --relay-http <url> to build a static mirror.");
  }
  const res = await fetch(`${RELAY_HTTP}/stats.json`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Failed to fetch ${RELAY_HTTP}/stats.json (HTTP ${res.status})`);
  return res.json();
}

async function main() {
  if (!existsSync(path.join(DIST_DIR, "index.html"))) {
    throw new Error(`Missing built SPA at ${DIST_DIR}/index.html — run pnpm --filter @nostrface/web build first.`);
  }

  const stats = await loadStats();
  await mkdir(OUT_DIR, { recursive: true });
  await cp(DIST_DIR, OUT_DIR, { recursive: true, force: true });

  // Ship static stats snapshot for zero-backend / offline / IPFS / GitHub Pages hosting
  const statsJson = JSON.stringify(stats);
  await mkdir(path.join(OUT_DIR, "api"), { recursive: true });
  await writeFile(path.join(OUT_DIR, "stats.json"), statsJson, "utf8");
  await writeFile(path.join(OUT_DIR, "api/stats.json"), statsJson, "utf8");

  const rawIndex = await readFile(path.join(OUT_DIR, "index.html"), "utf8");
  const template = rawIndex.replace(
    /<div id="root">[\s\S]*?<\/div>(\s*<\/body>)/i,
    '<div id="root"></div>$1',
  );
  // SPA fallback for GitHub Pages / Cloudflare Pages / static hosts
  await writeFile(path.join(OUT_DIR, "404.html"), template, "utf8");

  const opts = ONION_HOST
    ? { isOnion: true, onionHost: ONION_HOST, relayUrl: `ws://${ONION_HOST}/relay` }
    : { isOnion: false };

  const archives = Array.isArray(stats?.archives) ? stats.archives : [];
  const totalBytes = archives.reduce((acc, a) => acc + (Number(a.totalSize) || 0), 0);
  const homeDesc = `NostrFace static mirror — ${archives.length} verified open-weight archives (${humanSize(totalBytes)}).`;

  const staticRoutes = [
    ["index.html", "NostrFace — Decentralized Open-Weights Archive", homeDesc, renderHomeSsr(stats, opts)],
    ["discover/index.html", "Discover — NostrFace", homeDesc, renderDiscoverSsr(stats, opts)],
    ["swarm/index.html", "Swarm — NostrFace", homeDesc, renderSwarmSsr(stats, opts)],
    ["cli/index.html", "CLI — NostrFace", "NostrFace CLI documentation", renderCliSsr(opts)],
    ["persistence/index.html", "Persistence — NostrFace", "NostrFace persistence & verification", renderPersistenceSsr(stats, opts)],
    ["donate/index.html", "Donate — NostrFace", "Support NostrFace", renderDonateSsr(opts)],
    ["privacy/index.html", "Privacy — NostrFace", "NostrFace privacy", renderPrivacySsr(opts)],
    ["terms/index.html", "Terms — NostrFace", "NostrFace terms", renderTermsSsr(opts)],
  ];

  let pagesWritten = 0;
  for (const [rel, title, desc, innerHtml] of staticRoutes) {
    await writePage(rel, injectIntoTemplate(template, { title, desc, innerHtml }));
    pagesWritten += 1;
  }

  for (const a of archives.slice(0, PAGE_LIMIT)) {
    const hash = String(a.infoHashHex || "").toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(hash)) continue;
    const innerHtml = renderModelSsr(a, stats, opts);
    const title = `${a.modelId || a.title || hash.slice(0, 12)} — NostrFace`;
    const desc = `${a.type || "model"} · ${humanSize(a.totalSize || 0)} · btih:${hash}`;
    const pageHtml = injectIntoTemplate(template, { title, desc, innerHtml });
    await writePage(`m/${hash}/index.html`, pageHtml);
    pagesWritten += 1;
    if (a.modelId && /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(a.modelId)) {
      const slugPath = a.type === "dataset" ? `datasets/${a.modelId}/index.html` : `${a.modelId}/index.html`;
      await writePage(slugPath, pageHtml);
      pagesWritten += 1;
    }
  }

  console.log(
    JSON.stringify({
      ok: true,
      outDir: OUT_DIR,
      archivesIndexed: archives.length,
      pagesWritten,
      onionMode: Boolean(ONION_HOST),
    }),
  );
}

main().catch((err) => {
  console.error("[build-static-mirror] ERROR:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
