#!/usr/bin/env node
/**
 * Pre-render zero-JS Tor Browser "Safest" mode static HTML pages for the
 * NostrFace .onion mirror directly from the local relay's /stats.json.
 *
 * Usage:
 *   node scripts/prerender-onion.mjs \
 *     --root /var/www/nostrface \
 *     --relay-http http://127.0.0.1:7777 \
 *     --onion <hostname>.onion
 *
 * Idempotent: preserves a clean SPA template in <root>/_spa.html and injects
 * pre-rendered `.nf-ssr` markup into `<div id="root">...</div>` so:
 *   - Tor Browser Safest (JS OFF): renders styled, fully browsable dark UI + Magnet links
 *   - Tor Browser Standard/Safer (JS ON): React hydrates seamlessly over `<div id="root">`
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dir = path.dirname(fileURLToPath(import.meta.url));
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

function arg(name, fallback) {
  const idx = process.argv.indexOf(name);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const DEFAULT_ONION_ROOT =
  process.platform === "win32"
    ? path.join(
        process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
        "nostrface",
        "www",
      )
    : "/var/www/nostrface";

const ROOT = path.resolve(arg("--root", DEFAULT_ONION_ROOT));
const RELAY_HTTP = arg("--relay-http", "http://127.0.0.1:7777").replace(/\/+$/, "");
const ONION_HOST = arg(
  "--onion",
  "nostrfacer765mwwdv5rktad4zxdbs33x3d2bbnxpkd4juk4f6v5ityd.onion",
);

const opts = {
  isOnion: true,
  onionHost: ONION_HOST,
  relayUrl: `ws://${ONION_HOST}/relay`,
};

function injectIntoTemplate(tpl, { title, desc, innerHtml }) {
  let html = tpl;
  // Tor Browser ResistFingerprinting spoofs prefers-color-scheme: light; default .onion to dark
  html = html.replace(
    /<meta\s+name="color-scheme"\s+content="[^"]*"\s*\/?>/i,
    '<meta name="color-scheme" content="dark" />',
  );
  if (title) {
    html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(title)}</title>`);
  }
  if (desc) {
    html = html.replace(
      /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="description" content="${escapeHtml(desc)}" />`,
    );
  }
  // Strip any existing content inside <div id="root">...</div> before </body>
  const reRoot = /<div id="root">[\s\S]*?<\/div>(\s*<\/body>)/i;
  if (!reRoot.test(html)) {
    throw new Error("Could not locate <div id=\"root\">...</div> before </body> in SPA template");
  }
  return html.replace(reRoot, `<div id="root"><noscript>${innerHtml}</noscript></div>$1`);
}

async function writePage(relPath, html) {
  const full = path.join(ROOT, relPath);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, html, "utf8");
}

async function main() {
  const spaTemplatePath = path.join(ROOT, "_spa.html");
  const indexPath = path.join(ROOT, "index.html");

  // Capture clean SPA template on first run after deploy (or if _spa.html is missing)
  let rawIndex = await readFile(indexPath, "utf8");
  let template;
  if (!existsSync(spaTemplatePath) || !rawIndex.includes("nf-ssr")) {
    // Strip any old SSR content just in case
    template = rawIndex.replace(
      /<div id="root">[\s\S]*?<\/div>(\s*<\/body>)/i,
      '<div id="root"></div>$1',
    );
    await writeFile(spaTemplatePath, template, "utf8");
  } else {
    template = await readFile(spaTemplatePath, "utf8");
  }

  let stats = null;
  try {
    const res = await fetch(`${RELAY_HTTP}/stats.json`, {
      headers: { Accept: "application/json" },
    });
    if (res.ok) stats = await res.json();
  } catch (err) {
    console.error("warning: failed to fetch local relay /stats.json:", err.message);
  }

  let lineage = null;
  try {
    const res = await fetch(`${RELAY_HTTP}/oap-lineage.json`, {
      headers: { Accept: "application/json" },
    });
    if (res.ok) lineage = await res.json();
  } catch {
    /* optional pre-genesis */
  }

  const baseTitle = stats
    ? `NostrFace (.onion) — ${stats.totalArchives} Open-Weight AI Archives (${humanSize(stats.totalBytes)})`
    : "NostrFace (.onion) — Uncensorable Open-Weight AI Archive";
  const baseDesc = stats
    ? `${stats.models} models & ${stats.datasets} datasets (${humanSize(stats.totalBytes)}, ${stats.seeders} seeders) on Nostr kind:2003 + BitTorrent v1+v2.`
    : "Uncensorable open-weight AI model & dataset archive over Tor.";

  // Static pages
  await writePage(
    "index.html",
    injectIntoTemplate(template, {
      title: baseTitle,
      desc: baseDesc,
      innerHtml: renderHomeSsr(stats, opts),
    }),
  );
  await writePage(
    "discover/index.html",
    injectIntoTemplate(template, {
      title: `Discover Archives — NostrFace (.onion)`,
      desc: baseDesc,
      innerHtml: renderDiscoverSsr(stats, opts),
    }),
  );
  await writePage(
    "search/index.html",
    injectIntoTemplate(template, {
      title: `Search Archives — NostrFace (.onion)`,
      desc: baseDesc,
      innerHtml: renderDiscoverSsr(stats, opts),
    }),
  );
  await writePage(
    "swarm/index.html",
    injectIntoTemplate(template, {
      title: "Swarm Health — NostrFace (.onion)",
      desc: baseDesc,
      innerHtml: renderSwarmSsr(stats, opts),
    }),
  );
  await writePage(
    "cli/index.html",
    injectIntoTemplate(template, {
      title: "CLI & Node — NostrFace (.onion)",
      desc: "nf CLI toolkit and self-hosted Nostr relay.",
      innerHtml: renderCliSsr(opts),
    }),
  );
  await writePage(
    "persistence/index.html",
    injectIntoTemplate(template, {
      title: "Bitcoin Persistence — NostrFace (.onion)",
      desc: "OAP v0.6 Bitcoin Genesis transaction and UTXO Baton Tip verification.",
      innerHtml: renderPersistenceSsr(lineage, opts),
    }),
  );
  if (lineage) {
    await writePage("api/oap-lineage.json", JSON.stringify(lineage));
  }
  await writePage(
    "donate/index.html",
    injectIntoTemplate(template, {
      title: "Donate — NostrFace (.onion)",
      desc: "Support independent open-weight AI infrastructure.",
      innerHtml: renderDonateSsr(opts),
    }),
  );
  await writePage(
    "donation/index.html",
    injectIntoTemplate(template, {
      title: "Donate — NostrFace (.onion)",
      desc: "Support independent open-weight AI infrastructure.",
      innerHtml: renderDonateSsr(opts),
    }),
  );
  await writePage(
    "privacy/index.html",
    injectIntoTemplate(template, {
      title: "Privacy — NostrFace (.onion)",
      desc: "Zero accounts, zero cookies, zero logs.",
      innerHtml: renderPrivacySsr(opts),
    }),
  );
  await writePage(
    "terms/index.html",
    injectIntoTemplate(template, {
      title: "Terms — NostrFace (.onion)",
      desc: "Open protocol disclaimer.",
      innerHtml: renderTermsSsr(opts),
    }),
  );

  // Per-model detail pages + machine-readable files
  let modelPages = 0;
  if (stats?.archives) {
    for (const a of stats.archives) {
      if (!/^[0-9a-f]{40,64}$/i.test(a.infoHashHex || "")) continue;
      const html = injectIntoTemplate(template, {
        title: `${a.title} (${humanSize(a.totalSize)}) — NostrFace (.onion)`,
        desc: `${a.modelId} — ${humanSize(a.totalSize)}, ${a.seeders} seeders`,
        innerHtml: renderModelSsr(a, opts),
      });
      await writePage(`model/${a.infoHashHex}/index.html`, html);
      modelPages++;
    }
    await writePage("api/stats.json", JSON.stringify(stats));

    const llmsLines = [
      `# NostrFace Tor Mirror (http://${ONION_HOST})`,
      "",
      `- Relay (WebSocket over Tor): ws://${ONION_HOST}/relay`,
      `- Total Archives: ${stats.totalArchives} (${stats.models} models, ${stats.datasets} datasets, ${humanSize(stats.totalBytes)})`,
      `- Live Seeders: ${stats.seeders} · Endangered (<3): ${stats.endangered}`,
      "",
      "## Top Active Archives",
      ...stats.topArchives
        .slice(0, 25)
        .map(
          (a) =>
            `- ${a.title} (${a.modelId}) — ${humanSize(a.totalSize)} · ${a.seeders} seeders · \`${a.pullCmd}\``,
        ),
      "",
    ];
    await writePage("llms.txt", llmsLines.join("\n"));
  }

  console.log(
    JSON.stringify({
      ok: true,
      root: ROOT,
      onion: ONION_HOST,
      modelPages,
      totalArchives: stats?.totalArchives ?? 0,
    }),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
