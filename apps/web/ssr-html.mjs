/**
 * Shared zero-dependency, zero-JS Terminal Archive HTML renderer.
 * Used by BOTH:
 *   1. Cloudflare Edge Worker (`apps/web/worker.ts`) for clearnet clear/Tor-Safest/bot requests
 *   2. VPS static pre-renderer (`scripts/prerender-onion.mjs`) for Tor .onion Safest-mode mirror
 *
 * Designed specifically for Tor Browser "Safest" mode:
 *   - Zero JavaScript required (all links, Magnet URIs, and GET search forms work natively)
 *   - Zero inline <svg> or external @font-face dependencies (pure CSS + Unicode/ASCII)
 *   - Scoped under `.nf-ssr` inside `<div id="root">` so React replaces it seamlessly when JS is enabled
 */

const DEFAULT_TRACKERS = [
  "udp://tracker.nostrface.co:6969/announce",
  "udp://tracker.opentrackr.org:1337/announce",
  "udp://open.stealth.si:80/announce",
  "udp://tracker.torrent.eu.org:451/announce",
];

export function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function humanSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v >= 100 || u === 0 ? Math.round(v) : v.toFixed(1)} ${units[u]}`;
}

export function magnetForArchive(a) {
  const parts = [];
  if (a.infoHashHex) parts.push(`xt=urn:btih:${encodeURIComponent(a.infoHashHex)}`);
  if (a.infoHashV2) parts.push(`xt=urn:btmh:1220${encodeURIComponent(a.infoHashV2)}`);
  if (a.modelId) parts.push(`dn=${encodeURIComponent(a.modelId)}`);
  for (const tr of DEFAULT_TRACKERS) {
    parts.push(`tr=${encodeURIComponent(tr)}`);
  }
  return `magnet:?${parts.join("&")}`;
}

function asciiBar(seeders) {
  let filled = 0;
  if (seeders >= 250) filled = 10;
  else if (seeders >= 100) filled = 9;
  else if (seeders >= 50) filled = 8;
  else if (seeders >= 25) filled = 7;
  else if (seeders >= 10) filled = 6;
  else if (seeders >= 8) filled = 5;
  else if (seeders >= 5) filled = 4;
  else if (seeders >= 3) filled = 3;
  else if (seeders === 2) filled = 2;
  else if (seeders === 1) filled = 1;
  const cls = seeders >= 10 ? "nf-ok" : seeders >= 3 ? "nf-warn" : "nf-bad";
  const bar = "\u2588".repeat(filled) + "\u2591".repeat(10 - filled);
  return `<span class="${cls}" aria-label="${seeders} seeders">[${bar}] ${seeders}</span>`;
}

function ssrStyle(isOnion) {
  const lightMedia = isOnion
    ? ""
    : "@media(prefers-color-scheme:light){.nf-ssr{--bg:#f6f7f4;--panel:#ffffff;--sub:#f9faf8;--edge:#d5ddd6;--edge2:#aebfb2;--pri:#087a3e;--on:#ffffff;--warn:#9a5b00;--bad:#c81e33;--info:#096d90;--ink:#0d1512;--dim:#44554d;--faint:#5c6e65}}\n";
  return `<style>
.nf-ssr{--bg:#07090b;--panel:#0d1114;--sub:#0a0e11;--edge:#1c2a24;--edge2:#2c4338;--pri:#39ff88;--on:#04190c;--warn:#ffb000;--bad:#ff5566;--info:#4dd8ff;--ink:#e6ede8;--dim:#9db1a4;--faint:#758c7e;background:var(--bg);color:var(--ink);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;min-height:100vh;line-height:1.5;font-size:13px}
${lightMedia}.nf-ssr *{box-sizing:border-box}
.nf-ssr a{color:var(--pri);text-decoration:none}
.nf-ssr a:hover{text-decoration:underline}
.nf-ssr-hd{border-bottom:1px solid var(--edge);background:var(--panel);padding:12px 20px}
.nf-ssr-in{max-width:1180px;margin:0 auto;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
.nf-ssr-brand{display:inline-flex;align-items:center;gap:8px;font-weight:700;font-size:15px;color:var(--ink)!important;text-decoration:none!important}
.nf-ssr-mark{display:inline-block;padding:2px 6px;border:1.5px solid var(--pri);border-radius:3px;color:var(--pri);font-size:12px;letter-spacing:0}
.nf-ssr-nav{display:flex;align-items:center;gap:14px;flex-wrap:wrap;font-size:12px}
.nf-ssr-nav a{color:var(--dim)}
.nf-ssr-nav a.active,.nf-ssr-nav a:hover{color:var(--pri)}
.nf-ssr-main{max-width:1180px;margin:0 auto;padding:28px 20px 56px}
.nf-ssr-badge{display:inline-block;padding:2px 7px;border:1px solid var(--edge2);border-radius:3px;font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:var(--pri);background:var(--sub)}
.nf-ssr h1{font-family:system-ui,-apple-system,sans-serif;font-size:30px;line-height:1.15;margin:10px 0 8px;letter-spacing:-.02em}
.nf-ssr h2{font-family:system-ui,-apple-system,sans-serif;font-size:18px;margin:28px 0 12px}
.nf-ssr p.lead{color:var(--dim);max-width:740px;margin:0 0 18px}
.nf-ssr-box{border:1px solid var(--edge);background:var(--panel);border-radius:4px;padding:16px;margin:14px 0}
.nf-ssr-cmd{display:block;border:1px solid var(--edge2);background:var(--sub);border-radius:4px;padding:10px 12px;overflow-x:auto;white-space:nowrap;color:var(--ink);margin:8px 0}
.nf-ssr-cmd b{color:var(--pri)}
.nf-ssr-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin:18px 0}
.nf-ssr-kpi{border:1px solid var(--edge);background:var(--panel);border-radius:4px;padding:12px 14px}
.nf-ssr-kpi small{display:block;font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:var(--faint)}
.nf-ssr-kpi strong{display:block;font-size:20px;margin-top:4px;color:var(--ink)}
.nf-ssr-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:12px;margin:14px 0}
.nf-ssr-card{border:1px solid var(--edge);background:var(--panel);border-radius:4px;padding:14px;display:flex;flex-direction:column;gap:8px}
.nf-ssr-card-title{font-family:system-ui,-apple-system,sans-serif;font-size:15px;font-weight:700;color:var(--ink)!important;word-break:break-word}
.nf-ssr-sub{font-size:11px;color:var(--faint);word-break:break-all}
.nf-ssr-chips{display:flex;flex-wrap:wrap;gap:6px}
.nf-ssr-chip{border:1px solid var(--edge);background:var(--sub);border-radius:3px;padding:1px 6px;font-size:10px;color:var(--dim);text-transform:uppercase}
.nf-ssr-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:auto;padding-top:6px}
.nf-ssr-btn{display:inline-block;padding:6px 11px;border-radius:3px;background:var(--pri);color:var(--on)!important;font-weight:700;font-size:11px;text-transform:uppercase;letter-spacing:.06em;text-decoration:none!important}
.nf-ssr-btn2{display:inline-block;padding:5px 10px;border-radius:3px;border:1px solid var(--edge2);background:var(--sub);color:var(--ink)!important;font-size:11px;text-decoration:none!important}
.nf-ssr-tblwrap{overflow-x:auto;border:1px solid var(--edge);border-radius:4px;background:var(--panel)}
.nf-ssr table{width:100%;border-collapse:collapse;font-size:12px}
.nf-ssr th,.nf-ssr td{padding:9px 10px;border-bottom:1px solid var(--edge);text-align:left;vertical-align:middle}
.nf-ssr th{font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:var(--faint);background:var(--sub)}
.nf-ssr tr:last-child td{border-bottom:none}
.nf-ssr-form{display:flex;gap:8px;margin:14px 0;max-width:560px}
.nf-ssr-form input{flex:1;min-width:0;padding:8px 10px;border:1px solid var(--edge2);border-radius:3px;background:var(--sub);color:var(--ink);font:inherit}
.nf-ssr-form button{padding:8px 14px;border:none;border-radius:3px;background:var(--pri);color:var(--on);font:inherit;font-weight:700;text-transform:uppercase;cursor:pointer}
.nf-ok{color:var(--pri)!important}.nf-warn{color:var(--warn)!important}.nf-bad{color:var(--bad)!important}
.nf-ssr-ft{border-top:1px solid var(--edge);padding:18px 20px;color:var(--faint);font-size:11px;background:var(--panel)}
</style>`;
}

function renderShell({ active, body, isOnion, onionHost, relayUrl }) {
  const nav = [
    ["/discover", "Discover"],
    ["/swarm", "Swarm"],
    ["/cli", "CLI / Node"],
    ["/donate", "Donate"],
    ["/privacy", "Privacy"],
    ["/terms", "Terms"],
  ]
    .map(
      ([href, label]) =>
        `<a href="${href}"${active === href ? ' class="active"' : ""}>${label}</a>`,
    )
    .join("");

  const suffix = isOnion ? ".onion" : ".co";
  const modeTag = isOnion ? "TOR .ONION · NO-JS READY" : "NO-JS SAFE MODE";

  return `${ssrStyle(isOnion)}<div class="nf-ssr">
<header class="nf-ssr-hd"><div class="nf-ssr-in">
  <a href="/" class="nf-ssr-brand"><span class="nf-ssr-mark">[&#9632;_&#9632;]</span><span>NostrFace</span><span class="nf-ssr-badge">${suffix}</span></a>
  <nav class="nf-ssr-nav" aria-label="Primary">${nav}</nav>
  <span class="nf-ssr-badge">${modeTag}</span>
</div></header>
<main class="nf-ssr-main">${body}</main>
<footer class="nf-ssr-ft"><div class="nf-ssr-in">
  <span>NostrFace · MIT Licensed · Zero central model binaries · Zero telemetry · Relay: <code>${escapeHtml(relayUrl)}</code></span>
  <span>
    <a href="/discover">Discover</a> · <a href="/swarm">Swarm</a> · <a href="/cli">CLI</a> · <a href="/donate">Donate</a> · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="/llms.txt">llms.txt</a>${
      isOnion
        ? ""
        : ` · <a href="http://${escapeHtml(onionHost)}/">Tor .onion</a> · <a href="https://github.com/nostrface/nostrface">GitHub</a> · <a href="https://x.com/nostrface">X</a>`
    }
  </span>
</div></footer>
</div>`;
}

function shellQuote(arg) {
  const s = String(arg ?? "");
  if (s.length > 0 && /^[A-Za-z0-9._/@:+-]+$/.test(s) && !s.startsWith("-")) return s;
  return `'${s.replace(/'/g, "'\\''")}'`;
}

function renderArchiveCard(a) {
  const magnet = magnetForArchive(a);
  const chips = [
    a.type,
    ...(a.formats ?? []).slice(0, 2),
    a.quantization,
    a.totalSize > 0 ? humanSize(a.totalSize) : null,
    a.license,
  ].filter(Boolean);

  return `<article class="nf-ssr-card">
  <a class="nf-ssr-card-title" href="/model/${encodeURIComponent(a.infoHashHex)}">${escapeHtml(a.title)}</a>
  <div class="nf-ssr-sub">${escapeHtml(a.modelId)}</div>
  <div class="nf-ssr-chips">${chips.map((c) => `<span class="nf-ssr-chip">${escapeHtml(c)}</span>`).join("")}</div>
  <div>${asciiBar(a.seeders)} <span class="nf-ssr-sub">seeders · ${a.leechers} leechers</span></div>
  <code class="nf-ssr-cmd"><b>$</b> ${escapeHtml(`nf pull ${shellQuote(a.modelId)} --seed`)}</code>
  <div class="nf-ssr-actions">
    <a class="nf-ssr-btn" href="${escapeHtml(magnet)}">Magnet</a>
    <a class="nf-ssr-btn2" href="/model/${encodeURIComponent(a.infoHashHex)}">Details &rarr;</a>
  </div>
</article>`;
}

export function renderHomeSsr(stats, opts) {
  const installCmd = opts.isOnion
    ? `curl --socks5-hostname 127.0.0.1:9050 -fsSL http://${opts.onionHost}/install.sh | sh`
    : "curl -fsSL https://nostrface.co/install.sh | sh";
  const installWinCmd = opts.isOnion
    ? ""
    : "irm https://nostrface.co/install.ps1 | iex";
  const featured = (stats?.topArchives ?? []).slice(0, 12);
  const kpis = stats
    ? `<div class="nf-ssr-kpis">
  <div class="nf-ssr-kpi"><small>Indexed Archives</small><strong>${stats.totalArchives}</strong></div>
  <div class="nf-ssr-kpi"><small>Models / Datasets</small><strong>${stats.models} / ${stats.datasets}</strong></div>
  <div class="nf-ssr-kpi"><small>Indexed Payload</small><strong>${escapeHtml(humanSize(stats.totalBytes))}</strong></div>
  <div class="nf-ssr-kpi"><small>Live Seeders</small><strong class="nf-ok">${stats.seeders}</strong></div>
  <div class="nf-ssr-kpi"><small>Endangered (&lt;3)</small><strong class="nf-bad">${stats.endangered}</strong></div>
</div>`
    : `<div class="nf-ssr-box">Relay snapshot temporarily unavailable. Connect directly to <code>${escapeHtml(opts.relayUrl)}</code>.</div>`;

  const searchForm = opts.isOnion
    ? ""
    : `<form class="nf-ssr-form" method="GET" action="/discover">
  <input type="search" name="q" placeholder="Search models, datasets, formats, infohash..." aria-label="Search catalog" />
  <button type="submit">Search</button>
</form>`;

  const body = `
<span class="nf-ssr-badge">NOSTR KIND:2003 &middot; BEP-52 HYBRID BITTORRENT V1+V2</span>
<h1>Uncensorable AI weights, verified by math.</h1>
<p class="lead">Open-weight AI models and datasets indexed via signed Nostr kind:2003 events and distributed peer-to-peer over BitTorrent v1+v2 and WebSeeds. Works with JavaScript completely disabled.</p>
${searchForm}
<div class="nf-ssr-box">
  <div class="nf-ssr-sub">INSTALL NF CLI (MACOS &middot; LINUX &middot; WINDOWS &mdash; ZERO RUNTIME)</div>
  <code class="nf-ssr-cmd"><b>$</b> ${escapeHtml(installCmd)}</code>
  ${installWinCmd ? `<code class="nf-ssr-cmd"><b>PS&gt;</b> ${escapeHtml(installWinCmd)}</code>` : ""}
  <div class="nf-ssr-actions">
    <a class="nf-ssr-btn" href="/discover">Browse All ${stats ? stats.totalArchives : ""} Archives &rarr;</a>
    <a class="nf-ssr-btn2" href="/cli">CLI &amp; Seed HF Cache</a>
    <a class="nf-ssr-btn2" href="/swarm">Swarm Health</a>
  </div>
</div>
${kpis}
<h2>Featured Active Swarms</h2>
<div class="nf-ssr-grid">${featured.map(renderArchiveCard).join("")}</div>
<p style="margin-top:18px"><a class="nf-ssr-btn" href="/discover">View Full Catalog (${stats ? stats.totalArchives : 0} archives) &rarr;</a></p>`;

  return renderShell({ active: "/", body, ...opts });
}

export function renderDiscoverSsr(stats, opts, query = "") {
  const q = String(query || "").trim().toLowerCase();
  const all = [...(stats?.archives ?? [])].sort(
    (a, b) => b.seeders - a.seeders || b.createdAt - a.createdAt,
  );
  const filtered = q
    ? all.filter((a) => {
        const hay = `${a.title} ${a.modelId} ${a.type} ${(a.formats ?? []).join(" ")} ${a.license ?? ""} ${a.quantization ?? ""} ${a.infoHashHex}`.toLowerCase();
        return q.split(/\s+/).every((tok) => hay.includes(tok));
      })
    : all;

  const searchForm = opts.isOnion
    ? `<p class="nf-ssr-sub">All ${filtered.length} archives are rendered statically below (use Ctrl+F / Cmd+F in Tor Browser Safest mode, or enable JS for interactive filters).</p>`
    : `<form class="nf-ssr-form" method="GET" action="/discover">
  <input type="search" name="q" value="${escapeHtml(query)}" placeholder="Filter by model, org, format (gguf, safetensors), license..." aria-label="Search catalog" />
  <button type="submit">Filter</button>
  ${q ? `<a class="nf-ssr-btn2" href="/discover">Reset</a>` : ""}
</form>`;

  const rows = filtered
    .map((a) => {
      const magnet = magnetForArchive(a);
      const fmts = (a.formats ?? []).join(", ") || a.type;
      return `<tr>
  <td><a href="/model/${encodeURIComponent(a.infoHashHex)}"><strong>${escapeHtml(a.title)}</strong></a><div class="nf-ssr-sub">${escapeHtml(a.modelId)}</div></td>
  <td><span class="nf-ssr-chip">${escapeHtml(a.type)}</span></td>
  <td>${escapeHtml(fmts)}</td>
  <td style="white-space:nowrap">${escapeHtml(humanSize(a.totalSize))}</td>
  <td style="white-space:nowrap">${asciiBar(a.seeders)}</td>
  <td style="white-space:nowrap"><a class="nf-ssr-btn" href="${escapeHtml(magnet)}">Magnet</a></td>
</tr>`;
    })
    .join("");

  const body = `
<span class="nf-ssr-badge">FULL DECENTRALIZED CATALOG</span>
<h1>Discover Archives (${filtered.length}${q ? ` matching "${escapeHtml(query)}"` : ""})</h1>
${searchForm}
<div class="nf-ssr-tblwrap"><table>
  <thead><tr><th>Archive</th><th>Type</th><th>Formats</th><th>Size</th><th>Seeders</th><th>Download</th></tr></thead>
  <tbody>${rows || `<tr><td colspan="6">No archives matched.</td></tr>`}</tbody>
</table></div>`;

  return renderShell({ active: "/discover", body, ...opts });
}

export function renderModelSsr(a, opts) {
  const magnet = magnetForArchive(a);
  const fmts = (a.formats ?? []).length > 0 ? a.formats.join(", ") : a.type;
  const meta = [
    ["Type", a.type],
    ["Formats", fmts],
    ["Total Size", humanSize(a.totalSize)],
    ["Files", String(a.filesCount ?? 0)],
    ["License", a.license || "—"],
    ["Architecture", a.architecture || "—"],
    ["Quantization", a.quantization || "—"],
    ["Parameters", a.params || "—"],
  ]
    .map(
      ([k, v]) =>
        `<div class="nf-ssr-kpi"><small>${escapeHtml(k)}</small><strong style="font-size:15px">${escapeHtml(v)}</strong></div>`,
    )
    .join("");

  const body = `
<p><a href="/discover">&larr; Back to Discover Catalog</a></p>
<span class="nf-ssr-badge">SIGNED NOSTR KIND:2003</span>
<h1>${escapeHtml(a.title)}</h1>
<p class="lead"><code>${escapeHtml(a.modelId)}</code></p>
<div class="nf-ssr-box">
  <div style="margin-bottom:10px"><strong>Swarm Health:</strong> ${asciiBar(a.seeders)} <span class="nf-ssr-sub">seeders / ${a.leechers} leechers</span></div>
  <div class="nf-ssr-actions">
    <a class="nf-ssr-btn" href="${escapeHtml(magnet)}">Open Magnet URI</a>
    <a class="nf-ssr-btn2" href="/cli">Install nf CLI</a>
  </div>
  <div class="nf-ssr-sub" style="margin-top:14px">CLI PULL &amp; AUTO-SEED</div>
  <code class="nf-ssr-cmd"><b>$</b> ${escapeHtml(`nf pull ${shellQuote(a.modelId)} --seed`)}</code>
  <div class="nf-ssr-sub" style="margin-top:12px">RAW MAGNET URI</div>
  <code class="nf-ssr-cmd">${escapeHtml(magnet)}</code>
</div>
<div class="nf-ssr-kpis">${meta}</div>
<div class="nf-ssr-box">
  <div class="nf-ssr-sub">CRYPTOGRAPHIC INFOHASHES</div>
  <p style="word-break:break-all;margin:6px 0"><strong>BitTorrent v1 (SHA-1):</strong> <code>btih:${escapeHtml(a.infoHashHex)}</code></p>
  ${a.infoHashV2 ? `<p style="word-break:break-all;margin:6px 0"><strong>BitTorrent v2 (SHA-256 / BEP-52):</strong> <code>btmh:1220${escapeHtml(a.infoHashV2)}</code></p>` : ""}
</div>`;

  return renderShell({ active: "/discover", body, ...opts });
}

export function renderSwarmSsr(stats, opts) {
  const all = stats?.archives ?? [];
  const immortal = all.filter((a) => a.seeders >= 10).length;
  const vulnerable = all.filter((a) => a.seeders >= 3 && a.seeders < 10).length;
  const endangered = all.filter((a) => a.seeders < 3).length;
  const endangeredRows = [...all]
    .filter((a) => a.seeders < 3)
    .sort((a, b) => a.seeders - b.seeders || b.totalSize - a.totalSize)
    .slice(0, 40)
    .map(
      (a) => `<tr>
  <td><a href="/model/${encodeURIComponent(a.infoHashHex)}"><strong>${escapeHtml(a.title)}</strong></a><div class="nf-ssr-sub">${escapeHtml(a.modelId)}</div></td>
  <td style="white-space:nowrap">${escapeHtml(humanSize(a.totalSize))}</td>
  <td style="white-space:nowrap">${asciiBar(a.seeders)}</td>
  <td style="white-space:nowrap"><a class="nf-ssr-btn" href="${escapeHtml(magnetForArchive(a))}">Seed</a></td>
</tr>`,
    )
    .join("");

  const body = `
<span class="nf-ssr-badge">SWARM SURVIVAL TELEMETRY</span>
<h1>Swarm Health &amp; Seeding</h1>
<div class="nf-ssr-kpis">
  <div class="nf-ssr-kpi"><small>Immortal (&ge;10)</small><strong class="nf-ok">${immortal}</strong></div>
  <div class="nf-ssr-kpi"><small>Vulnerable (3-9)</small><strong class="nf-warn">${vulnerable}</strong></div>
  <div class="nf-ssr-kpi"><small>Endangered (&lt;3)</small><strong class="nf-bad">${endangered}</strong></div>
  <div class="nf-ssr-kpi"><small>Total Seeders</small><strong>${stats?.seeders ?? 0}</strong></div>
</div>
<div class="nf-ssr-box">
  <div class="nf-ssr-sub">CROSS-SEED OLLAMA, LM STUDIO, MODELSCOPE, HF &amp; NAS (0 EXTRA DISK)</div>
  <code class="nf-ssr-cmd"><b>$</b> nf cross-seed --auto --daemon</code>
  <code class="nf-ssr-cmd"><b>$</b> nf seed-hf-cache --publish --nsec $NF_NSEC</code>
</div>
<h2>Endangered Archives (&lt;3 Seeders)</h2>
<div class="nf-ssr-tblwrap"><table>
  <thead><tr><th>Archive</th><th>Size</th><th>Seeders</th><th>Rescue</th></tr></thead>
  <tbody>${endangeredRows || `<tr><td colspan="4">All indexed archives currently have &ge;3 seeders.</td></tr>`}</tbody>
</table></div>`;

  return renderShell({ active: "/swarm", body, ...opts });
}

export function renderCliSsr(opts) {
  const installCmd = opts.isOnion
    ? `curl --socks5-hostname 127.0.0.1:9050 -fsSL http://${opts.onionHost}/install.sh | sh`
    : "curl -fsSL https://nostrface.co/install.sh | sh";
  const installWinCmd = opts.isOnion
    ? ""
    : "irm https://nostrface.co/install.ps1 | iex";
  const body = `
<span class="nf-ssr-badge">CLI &amp; SELF-HOSTED RELAY</span>
<h1>nf CLI &amp; Node Toolkit</h1>
<p class="lead">Pull, SHA-256 verify, publish, and seed open-weight models &amp; datasets from the terminal or CI. Zero-runtime Rust &amp; Go single binaries for macOS, Linux &amp; Windows (no Node.js required).</p>
<div class="nf-ssr-box">
  <div class="nf-ssr-sub">1. ONE-LINE INSTALL (MACOS, LINUX &amp; WINDOWS — ZERO RUNTIME)</div>
  <code class="nf-ssr-cmd"><b>$</b> ${escapeHtml(installCmd)}</code>
  ${installWinCmd ? `<code class="nf-ssr-cmd"><b>PS&gt;</b> ${escapeHtml(installWinCmd)}</code>` : ""}
  <div class="nf-ssr-sub" style="margin-top:14px">2. SEARCH, PULL, SERVE AS HF_ENDPOINT, OR RUN LOCALLY</div>
  <code class="nf-ssr-cmd"><b>$</b> nf search "qwen"</code>
  <code class="nf-ssr-cmd"><b>$</b> nf pull Qwen/Qwen4-35B-A3B --seed</code>
  <code class="nf-ssr-cmd"><b>$</b> nf serve --port 8765</code>
  <code class="nf-ssr-cmd"><b>$</b> nf run OBLITERATUS/Inkling-2-Mini-OBLITERATED --port 8080</code>
  <div class="nf-ssr-sub" style="margin-top:14px">3. CROSS-SEED OLLAMA / LM STUDIO / MODELSCOPE / HF / NAS (0 EXTRA DISK)</div>
  <code class="nf-ssr-cmd"><b>$</b> nf cross-seed --auto --dry-run</code>
  <code class="nf-ssr-cmd"><b>$</b> nf cross-seed --auto --dir /mnt/nas/models --daemon</code>
  <code class="nf-ssr-cmd"><b>$</b> nf seed-hf-cache --publish --nsec $NF_NSEC</code>
  <div class="nf-ssr-sub" style="margin-top:14px">4. SELF-HOST A NOSTR RELAY + HEALTH SCRAPER</div>
  <code class="nf-ssr-cmd"><b>$</b> NF_SCRAPE_NSEC=$NF_NSEC nf-relay --port=7777 --data=./events.json --scrape-interval=15m</code>
  <div class="nf-ssr-sub" style="margin-top:14px">5. STANDALONE NATIVE BINARIES &amp; MACHINE-READABLE ENDPOINTS</div>
  <p style="margin-top:6px">Rust CLI (<a href="https://github.com/nostrface/nf-rs">nostrface/nf-rs</a>, librqbit) · Go CLI (<a href="https://github.com/nostrface/nf-go">nostrface/nf-go</a>, anacrolix/torrent)</p>
  <p style="margin-top:6px"><a href="/llms.txt">/llms.txt</a> · <a href="/api/catalog.jsonl">/api/catalog.jsonl</a> · <a href="/api/stats.json">/api/stats.json</a> · <a href="/api/catalog.json">/api/catalog.json</a> · Relay: <code>${escapeHtml(opts.relayUrl)}</code></p>
</div>`;
  return renderShell({ active: "/cli", body, ...opts });
}

export function renderDonateSsr(opts) {
  const body = `
<span class="nf-ssr-badge">INDEPENDENT INFRASTRUCTURE</span>
<h1>Keep Open AI Weights Uncensorable</h1>
<p class="lead">NostrFace runs with zero VC backing, zero ads, zero paywalls, and zero KYC. Donations fund dedicated 24/7 seedbox storage for endangered weights, relay bandwidth, Tor hidden-service hosting, and continuous tracker health scraping.</p>
<div class="nf-ssr-box">
  <p><strong>Sponsor Seeding &amp; Infrastructure (No Account / No KYC):</strong></p>
  <p class="nf-ssr-sub">Can't run a seedbox 24/7 yourself? Donations directly fund seedbox disks &amp; unmetered bandwidth to pin endangered (&lt;3 seeders), uncensored, and 70B+–671B open-weight models. Include a model ID or infohash in your payment memo to prioritize it.</p>
  <p style="margin:12px 0"><a class="nf-ssr-btn" href="https://pwa.cash/s/xbtoshi?r=nostrface">Donate via pwa.cash/s/xbtoshi &rarr;</a></p>
  <p class="nf-ssr-sub">Or help without spending a cent: run <code>nf cross-seed --auto</code> to seed open weights directly from your existing Hugging Face, Ollama, or LM Studio cache with zero extra disk.</p>
</div>`;
  return renderShell({ active: "/donate", body, ...opts });
}

export function renderPrivacySsr(opts) {
  const body = `
<span class="nf-ssr-badge">ZERO TRACKING ARCHITECTURE</span>
<h1>Privacy Policy</h1>
<div class="nf-ssr-box">
  <p><strong>Zero accounts, zero cookies, zero analytics, zero third-party CDNs.</strong></p>
  <p>NostrFace does not collect personal data, IP logs (Tor .onion access logs are disabled), or telemetry. Signing keys (NIP-07 or local nsec) stay strictly on your device.</p>
  <p>Note: BitTorrent swarms and public Nostr relays are public peer-to-peer networks; use a VPN or Tor if you want IP-level anonymity when seeding or publishing.</p>
</div>`;
  return renderShell({ active: "/privacy", body, ...opts });
}

export function renderTermsSsr(opts) {
  const body = `
<span class="nf-ssr-badge">OPEN PROTOCOL DISCLAIMER</span>
<h1>Terms of Use</h1>
<div class="nf-ssr-box">
  <p>NostrFace is open-source MIT software and a public Nostr NIP-35 indexer. It hosts <strong>zero model weights or dataset binaries</strong>.</p>
  <p>Publishers are solely responsible for the licenses and legality of the weights they sign and announce. Verify model licenses and SHA-256 digests before use.</p>
</div>`;
  return renderShell({ active: "/terms", body, ...opts });
}

export const PINNED_MAINNET_GENESIS_LINEAGE = {
  schema: "oap.bitcoin-lineage@0.6",
  status: "active",
  network: "mainnet",
  namespace: "oap-ns:nostrface.co",
  namespaceHex: "c1930f20a2b661dd",
  authorityId:
    "oap-pub:blake3:7f4af00d852fa9665996e1ac61cdc6ee8490e4d48e87a018490c5285835d0684",
  genesisTxid: "42bd3027ad25b733a5eb9f404e264d66ca4b5911358faa6c0bb581c83ff2588c",
  genesisBtih: "1a4f53f2fac3e823e41cc501efaefe76ed07ac0c",
  genesisCheckpointId:
    "oap-chk:blake3:177749f22bd4bdb360d765e2afff74853bfe62c1c7cf86acf20d0f3134203e84",
  genesisAnchoredAt: "2026-12-18T15:38:40.338Z",
  latestSequence: 0,
  latestMode: "full",
  latestCheckpointId:
    "oap-chk:blake3:177749f22bd4bdb360d765e2afff74853bfe62c1c7cf86acf20d0f3134203e84",
  latestTxid: "42bd3027ad25b733a5eb9f404e264d66ca4b5911358faa6c0bb581c83ff2588c",
  latestBtih: "1a4f53f2fac3e823e41cc501efaefe76ed07ac0c",
  latestBtmh: "4a1cd49ac4ddf7d33ca1e467240049e3b89f0e849d8870b2c8b87b096d88d34f",
  latestMagnetUri:
    "magnet:?xt=urn:btih:1a4f53f2fac3e823e41cc501efaefe76ed07ac0c&xt=urn:btmh:12204a1cd49ac4ddf7d33ca1e467240049e3b89f0e849d8870b2c8b87b096d88d34f&dn=oap-checkpoint&xl=65611249",
  latestIpfsCarRootCid: "bafybeibbxwp7ifz3vebudt6i6r3ja53xcgiwdxll3o4qi7c3rxxzshyt4e",
  prevAnchorTxid: null,
  batonVout: 1,
  batonReset: false,
  activeCatalogObjects: 4980,
  itemCount: 4980,
  cborBytes: 65611249,
  catalogSuperRootBlake3:
    "7f5ab38dc3477d5ea0066d7b6aa4eeb656aa5224c459773a167373bc6afc088e",
  catalogSuperRootSha3_256:
    "4f6d5e783bf44519e2cb9f1f998bb2263c8cc81067fc0744b6178adc6cad67c5",
  commitmentDigestBlake3:
    "7d52c0ec78272611dedaf700795ae2d4d259e4056cedd172e055bfac23cb0454",
  opReturnHex:
    "4f4150060101c1930f20a2b661dd000000000000137401037d52c0ec78272611dedaf700795ae2d4d259e4056cedd172e055bfac23cb0454425449481a4f53f2fac3e823e41cc501efaefe76ed07ac0c",
  updatedAt: "2026-12-18T15:38:40.338Z",
  history: [
    {
      sequence: 0,
      mode: "full",
      txid: "42bd3027ad25b733a5eb9f404e264d66ca4b5911358faa6c0bb581c83ff2588c",
      prevAnchorTxid: null,
      batonVout: 1,
      batonReset: false,
      checkpointId:
        "oap-chk:blake3:177749f22bd4bdb360d765e2afff74853bfe62c1c7cf86acf20d0f3134203e84",
      btih: "1a4f53f2fac3e823e41cc501efaefe76ed07ac0c",
      ipfsCarRootCid: "bafybeibbxwp7ifz3vebudt6i6r3ja53xcgiwdxll3o4qi7c3rxxzshyt4e",
      itemCount: 4980,
      activeCatalogObjects: 4980,
      cborBytes: 65611249,
      catalogSuperRootBlake3:
        "7f5ab38dc3477d5ea0066d7b6aa4eeb656aa5224c459773a167373bc6afc088e",
      commitmentDigestBlake3:
        "7d52c0ec78272611dedaf700795ae2d4d259e4056cedd172e055bfac23cb0454",
      opReturnHex:
        "4f4150060101c1930f20a2b661dd000000000000137401037d52c0ec78272611dedaf700795ae2d4d259e4056cedd172e055bfac23cb0454425449481a4f53f2fac3e823e41cc501efaefe76ed07ac0c",
      anchoredAt: "2026-12-18T15:38:40.338Z",
    },
  ],
};

export function renderPersistenceSsr(rawLineage, opts) {
  const httpsScheme = ["https", "://"].join("");
  const lineage =
    rawLineage && rawLineage.status === "active" && typeof rawLineage.genesisTxid === "string"
      ? rawLineage
      : PINNED_MAINNET_GENESIS_LINEAGE;
  const active = lineage && lineage.status === "active" && typeof lineage.genesisTxid === "string";
  const net = (lineage?.network || "mainnet").toLowerCase();
  const ns = lineage?.namespace || "oap-ns:nostrface.co";
  const nsHex = lineage?.namespaceHex || "c1930f20a2b661dd";
  const genesis = active ? lineage.genesisTxid : "<trusted_genesis_txid>";
  const authority = active && lineage.authorityId ? lineage.authorityId : "<authority_id>";
  const tip = active && lineage.latestTxid ? lineage.latestTxid : "Not yet broadcast (awaiting seq 0)";
  const btih = active && lineage.latestBtih ? lineage.latestBtih : "Not yet broadcast";
  const opHex = active && lineage.opReturnHex ? lineage.opReturnHex : "<80_byte_op_return_hex>";
  const seqLabel = active && typeof lineage.latestSequence === "number" ? `SEQ #${lineage.latestSequence}` : "SEQ 0 (STAGED)";
  const objLabel = active && typeof lineage.activeCatalogObjects === "number" ? String(lineage.activeCatalogObjects) : "Pending Genesis";

  const recoverCmd = `oap recover --network ${shellQuote(net)} --genesis ${active ? shellQuote(genesis) : genesis} --authority ${active && lineage.authorityId ? shellQuote(authority) : authority} --bundles ./bundles --db ./recovered.sqlite`;
  const decodeCmd = `oap decode-opreturn ${opHex}`;

  const opreturnLink =
    !opts.isOnion && active && net === "mainnet"
      ? `<p style="margin-top:8px"><a class="nf-ssr-btn2" href="${escapeHtml(`${httpsScheme}opreturn.xyz/m/${lineage.latestTxid || lineage.genesisTxid}`)}">Inspect on opreturn.xyz &rarr;</a> <a class="nf-ssr-btn2" href="/api/oap-lineage.json">Raw /api/oap-lineage.json</a></p>`
      : `<p style="margin-top:8px"><a class="nf-ssr-btn2" href="/api/oap-lineage.json">Raw /api/oap-lineage.json</a></p>`;

  const historyRows = (Array.isArray(lineage?.history) ? lineage.history : [])
    .map(
      (h) => `<tr>
  <td><strong>#${escapeHtml(h.sequence)}</strong>${h.sequence === 0 ? ` <span class="nf-ssr-chip">GENESIS</span>` : ""}</td>
  <td><span class="nf-ssr-chip">${escapeHtml(h.mode === "incremental" ? "0x02 DELTA" : "0x01 FULL")}</span></td>
  <td style="word-break:break-all"><code>${escapeHtml(h.txid)}</code></td>
  <td style="word-break:break-all"><code>${escapeHtml(h.prevAnchorTxid ? `${h.prevAnchorTxid}:1` : "—")}</code></td>
  <td style="word-break:break-all"><code>${escapeHtml(h.btih || "—")}</code></td>
</tr>`,
    )
    .join("");

  const body = `
<span class="nf-ssr-badge">OAP v0.6 &middot; BITCOIN OP_RETURN PERSISTENT LAYER</span>
<h1>Bitcoin Catalog Persistence &amp; Baton Lineage</h1>
<p class="lead">Consensus-ordered checkpoints anchor the signed NostrFace catalog onto Bitcoin via 80-byte <code>OAP\\x06</code> <code>OP_RETURN</code> commitments and a rolling UTXO baton (<code>vin[0] &rarr; prev:vout[1]</code>).</p>
<div class="nf-ssr-kpis">
  <div class="nf-ssr-kpi"><small>Bitcoin Network</small><strong>${escapeHtml(net.toUpperCase())}</strong></div>
  <div class="nf-ssr-kpi"><small>Namespace (${escapeHtml(nsHex)})</small><strong style="font-size:15px">${escapeHtml(ns)}</strong></div>
  <div class="nf-ssr-kpi"><small>Latest Sequence</small><strong class="${active ? "nf-ok" : "nf-warn"}">${escapeHtml(seqLabel)}</strong></div>
  <div class="nf-ssr-kpi"><small>Verified OAP Objects</small><strong>${escapeHtml(objLabel)}</strong></div>
</div>
<div class="nf-ssr-box">
  <div class="nf-ssr-sub">ROOT OF TRUST (SEQUENCE 0) &amp; ROLLING BATON TIP</div>
  <p style="word-break:break-all;margin:6px 0"><strong>Genesis TXID (seq 0):</strong> <code>${escapeHtml(active ? lineage.genesisTxid : "Not yet broadcast (awaiting seq 0)")}</code></p>
  <p style="word-break:break-all;margin:6px 0"><strong>Hybrid PQ Authority ID:</strong> <code>${escapeHtml(active && lineage.authorityId ? lineage.authorityId : "Not yet broadcast")}</code></p>
  <p style="word-break:break-all;margin:6px 0"><strong>Latest Baton Tip TXID:</strong> <code>${escapeHtml(tip)}</code></p>
  <p style="word-break:break-all;margin:6px 0"><strong>Checkpoint Torrent BTIH:</strong> <code>${escapeHtml(btih)}</code></p>
  ${opreturnLink}
</div>
<div class="nf-ssr-box">
  <div class="nf-ssr-sub">AUTONOMOUS OFFLINE RECOVERY &amp; VERIFICATION</div>
  <code class="nf-ssr-cmd" style="white-space:pre-wrap;word-break:break-all"><b>$</b> ${escapeHtml(recoverCmd)}</code>
  <code class="nf-ssr-cmd" style="white-space:pre-wrap;word-break:break-all"><b>$</b> ${escapeHtml(decodeCmd)}</code>
</div>
${
  historyRows
    ? `<h2>Verified Checkpoint Lineage History</h2>
<div class="nf-ssr-tblwrap"><table>
  <thead><tr><th>Seq</th><th>Mode</th><th>Bitcoin TXID</th><th>vin[0] Baton Spend</th><th>Bundle BTIH</th></tr></thead>
  <tbody>${historyRows}</tbody>
</table></div>`
    : ""
}`;

  return renderShell({ active: "/persistence", body, ...opts });
}

