/**
 * Dynamic 1200x630 OG card SVG builders for NostrFace model/dataset pages
 * and publisher profile pages. Rendered to PNG at the Cloudflare edge via
 * @cf-wasm/resvg using bundled static Space Grotesk + JetBrains Mono TTFs.
 */

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function trunc(s, max) {
  const str = String(s ?? "");
  return str.length <= max ? str : str.slice(0, max - 1) + "\u2026";
}

function humanSize(bytes) {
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

function wrapLines(text, maxChars, maxLines = 2) {
  const words = String(text ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= maxChars) {
      cur = next;
    } else {
      if (cur) lines.push(cur);
      if (lines.length >= maxLines) {
        const last = lines[maxLines - 1];
        lines[maxLines - 1] = last.length >= maxChars ? last.slice(0, maxChars - 1) + "\u2026" : last + "\u2026";
        return lines;
      }
      cur = w.length > maxChars ? w.slice(0, maxChars - 1) + "\u2026" : w;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  return lines;
}

function seederBlocks(seeders) {
  if (seeders <= 0) return 0;
  if (seeders === 1) return 1;
  if (seeders === 2) return 2;
  if (seeders <= 4) return 3;
  if (seeders <= 7) return 4;
  if (seeders <= 9) return 5;
  if (seeders <= 24) return 6;
  if (seeders <= 49) return 7;
  if (seeders <= 99) return 8;
  if (seeders <= 249) return 9;
  return 10;
}

function healthInfo(seeders) {
  if (seeders >= 10) return { label: "IMMORTAL", color: "#39FF88", tint: "rgba(57,255,136,0.14)", border: "rgba(57,255,136,0.42)" };
  if (seeders >= 3) return { label: "VULNERABLE", color: "#FFB000", tint: "rgba(255,176,0,0.14)", border: "rgba(255,176,0,0.42)" };
  if (seeders > 0) return { label: "ENDANGERED", color: "#FF5566", tint: "rgba(255,85,102,0.14)", border: "rgba(255,85,102,0.42)" };
  return { label: "UNSCRAPED", color: "#8EA699", tint: "rgba(142,166,153,0.12)", border: "rgba(142,166,153,0.3)" };
}

function renderGridDefs() {
  return `<defs>
    <pattern id="g" width="36" height="36" patternUnits="userSpaceOnUse">
      <path d="M 36 0 L 0 0 0 36" fill="none" stroke="#39FF88" stroke-opacity="0.055" stroke-width="1"/>
    </pattern>
    <radialGradient id="glow1" cx="18%" cy="18%" r="55%">
      <stop offset="0%" stop-color="#39FF88" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="#070B0E" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="glow2" cx="86%" cy="84%" r="52%">
      <stop offset="0%" stop-color="#39FF88" stop-opacity="0.10"/>
      <stop offset="100%" stop-color="#070B0E" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#090E11"/>
      <stop offset="100%" stop-color="#06090B"/>
    </linearGradient>
    <pattern id="dither" width="6" height="6" patternUnits="userSpaceOnUse">
      <rect x="1" y="1" width="2" height="2" fill="#39FF88" fill-opacity="0.32"/>
    </pattern>
  </defs>`;
}

function renderBrandMark(x, y) {
  return `<g transform="translate(${x},${y})">
    <rect x="0" y="0" width="38" height="38" rx="7" fill="#0B1115" stroke="#39FF88" stroke-width="2.5"/>
    <rect x="7" y="12" width="10" height="6.5" rx="1" fill="#39FF88"/>
    <rect x="21" y="12" width="10" height="6.5" rx="1" fill="#39FF88"/>
    <rect x="17" y="13.5" width="4" height="2.8" fill="#39FF88"/>
    <rect x="13" y="25" width="12" height="3" rx="1" fill="#39FF88"/>
  </g>
  <text x="${x + 52}" y="${y + 28}" font-family="Space Grotesk" font-weight="700" font-size="29" fill="#F2F7F4">NostrFace</text>
  <rect x="${x + 206}" y="${y + 6}" width="46" height="26" rx="4" fill="rgba(57,255,136,0.10)" stroke="rgba(57,255,136,0.38)" stroke-width="1"/>
  <text x="${x + 229}" y="${y + 24}" text-anchor="middle" font-family="JetBrains Mono" font-weight="700" font-size="14" fill="#39FF88">.co</text>`;
}

function renderPill(x, y, text, { color = "#C4D6CB", bg = "#0E1519", border = "#24372E", fontSize = 14 } = {}) {
  const charW = fontSize * 0.62;
  const w = Math.round(text.length * charW + 24);
  const h = 32;
  return {
    w,
    svg: `<g transform="translate(${x},${y})">
      <rect x="0" y="0" width="${w}" height="${h}" rx="4" fill="${bg}" stroke="${border}" stroke-width="1"/>
      <text x="${w / 2}" y="21" text-anchor="middle" font-family="JetBrains Mono" font-weight="700" font-size="${fontSize}" fill="${color}">${esc(text)}</text>
    </g>`,
  };
}

function renderPixelBarSvg(x, y, seeders, color) {
  const filled = seederBlocks(seeders);
  const parts = [];
  parts.push(`<text x="${x}" y="${y + 21}" font-family="JetBrains Mono" font-weight="700" font-size="24" fill="${color}">[</text>`);
  const startX = x + 18;
  for (let i = 0; i < 10; i++) {
    const bx = startX + i * 24;
    if (i < filled) {
      parts.push(`<rect x="${bx}" y="${y + 2}" width="19" height="22" rx="1.5" fill="${color}"/>`);
    } else {
      parts.push(`<rect x="${bx}" y="${y + 2}" width="19" height="22" rx="1.5" fill="url(#dither)" stroke="${color}" stroke-opacity="0.22" stroke-width="1"/>`);
    }
  }
  const endX = startX + 10 * 24 + 2;
  parts.push(`<text x="${endX}" y="${y + 21}" font-family="JetBrains Mono" font-weight="700" font-size="24" fill="${color}">]</text>`);
  return { endX: endX + 18, svg: parts.join("") };
}

/** Build 1200x630 SVG for a specific model or dataset archive. */
export function buildModelOgSvg(a) {
  const title = trunc(a.title || a.modelId, 34);
  const titleSize = title.length <= 20 ? 58 : title.length <= 28 ? 48 : 40;
  const modelId = trunc(a.modelId, 56);
  const health = healthInfo(a.seeders ?? 0);
  const typeLabel = (a.type === "dataset" ? "DATASET" : "MODEL");

  // Top-right badges (positioned right-to-left)
  const bKind = renderPill(0, 0, "NOSTR KIND:2003", { color: "#8EA699", bg: "#0C1216", border: "#22342B", fontSize: 13 });
  const bType = renderPill(0, 0, typeLabel, typeLabel === "DATASET"
    ? { color: "#4DD8FF", bg: "rgba(77,216,255,0.12)", border: "rgba(77,216,255,0.4)", fontSize: 13 }
    : { color: "#D6E5DC", bg: "#0E1519", border: "#2B4036", fontSize: 13 });
  const bSha = renderPill(0, 0, "SHA-256 VERIFIED", { color: "#39FF88", bg: "rgba(57,255,136,0.12)", border: "rgba(57,255,136,0.42)", fontSize: 13 });

  const xKind = 1136 - bKind.w;
  const xType = xKind - 10 - bType.w;
  const xSha = xType - 10 - bSha.w;

  // Metadata chips row
  const chipSpecs = [];
  if (a.quantization) {
    chipSpecs.push({ text: a.quantization.toUpperCase(), color: "#39FF88", bg: "rgba(57,255,136,0.11)", border: "rgba(57,255,136,0.38)" });
  }
  for (const fmt of (a.formats ?? []).slice(0, 2)) {
    chipSpecs.push({ text: String(fmt).toUpperCase(), color: "#E6EDE8", bg: "#10181D", border: "#2B4036" });
  }
  if (a.totalSize > 0) {
    chipSpecs.push({ text: humanSize(a.totalSize).toUpperCase(), color: "#E6EDE8", bg: "#10181D", border: "#2B4036" });
  }
  if (a.license) {
    chipSpecs.push({ text: trunc(a.license, 18).toUpperCase(), color: "#A9BEB2", bg: "#0C1216", border: "#22342B" });
  }
  if (a.params) {
    chipSpecs.push({ text: String(a.params).toUpperCase(), color: "#4DD8FF", bg: "rgba(77,216,255,0.10)", border: "rgba(77,216,255,0.35)" });
  }
  if (a.filesCount > 0) {
    chipSpecs.push({ text: `${a.filesCount} FILE${a.filesCount === 1 ? "" : "S"}`, color: "#8EA699", bg: "#0C1216", border: "#1E2E26" });
  }

  let chipX = 64;
  const chipSvgs = [];
  for (const c of chipSpecs) {
    const p = renderPill(chipX, 282, c.text, { ...c, fontSize: 14 });
    if (chipX + p.w > 1136) break;
    chipSvgs.push(p.svg);
    chipX += p.w + 10;
  }

  // Pixelated health bar
  const bar = renderPixelBarSvg(92, 378, a.seeders ?? 0, health.color);
  const pullCmd = trunc(`nf pull ${a.modelId} --seed`, 66);
  const shortBtih = a.infoHashHex ? `btih:${a.infoHashHex.slice(0, 12)}...${a.infoHashHex.slice(-8)}` : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  ${renderGridDefs()}
  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect width="1200" height="630" fill="url(#g)"/>
  <rect width="1200" height="630" fill="url(#glow1)"/>
  <rect width="1200" height="630" fill="url(#glow2)"/>

  <!-- Subtle outer frame -->
  <rect x="24" y="24" width="1152" height="582" rx="10" fill="none" stroke="#1E3128" stroke-width="1.5"/>

  <!-- Top bar -->
  ${renderBrandMark(64, 56)}
  <g transform="translate(${xSha}, 59)">${bSha.svg}</g>
  <g transform="translate(${xType}, 59)">${bType.svg}</g>
  <g transform="translate(${xKind}, 59)">${bKind.svg}</g>

  <line x1="64" y1="120" x2="1136" y2="120" stroke="#1A2A23" stroke-width="1"/>

  <!-- Hero title + modelId -->
  <text x="64" y="204" font-family="Space Grotesk" font-weight="700" font-size="${titleSize}" fill="#F4F9F6">${esc(title)}</text>
  <text x="64" y="248" font-family="JetBrains Mono" font-weight="400" font-size="22" fill="#8DA898">${esc(modelId)}</text>

  <!-- Metadata chips -->
  ${chipSvgs.join("")}

  <!-- Swarm health + CLI pull card -->
  <rect x="64" y="346" width="1072" height="170" rx="8" fill="#0B1014" stroke="#22362C" stroke-width="1.5"/>
  ${bar.svg}
  <text x="${bar.endX + 10}" y="400" font-family="JetBrains Mono" font-weight="700" font-size="20" fill="${health.color}">${health.label}</text>
  <text x="1108" y="400" text-anchor="end" font-family="JetBrains Mono" font-weight="700" font-size="19" fill="#D9EAE0">${a.seeders ?? 0} seeders <tspan fill="#6E8277">/</tspan> <tspan fill="#FFB000">${a.leechers ?? 0} leechers</tspan></text>

  <line x1="92" y1="428" x2="1108" y2="428" stroke="#1A2A23" stroke-width="1"/>

  <!-- CLI command row -->
  <rect x="92" y="446" width="1016" height="48" rx="5" fill="#06090B" stroke="#1E3027" stroke-width="1"/>
  <text x="112" y="477" font-family="JetBrains Mono" font-weight="700" font-size="18" fill="#39FF88">$</text>
  <text x="136" y="477" font-family="JetBrains Mono" font-weight="400" font-size="18" fill="#E6EDE8">${esc(pullCmd)}</text>

  <!-- Footer -->
  <text x="64" y="568" font-family="JetBrains Mono" font-weight="400" font-size="16" fill="#7D9487">${esc(shortBtih)}${a.infoHashV2 ? "   ·   BEP-52 HYBRID V1+V2" : "   ·   BITTORRENT + WEBSEEDS"}</text>
  <text x="1136" y="568" text-anchor="end" font-family="JetBrains Mono" font-weight="700" font-size="16" fill="#39FF88">nostrface.co <tspan fill="#5E7368" font-weight="400">· NO CENTRAL SERVER · TOR .ONION</tspan></text>
</svg>`;
}

/** Build 1200x630 SVG for a NostrFace publisher profile (/p/:id). */
export function buildProfileOgSvg(p) {
  const displayName = trunc(p.displayName || p.shortNpub || "Nostr Publisher", 30);
  const nameSize = displayName.length <= 20 ? 54 : 44;
  const hasRealName = Boolean(p.displayName && p.displayName !== p.shortNpub);
  const handleLine = p.nip05 || p.website || (hasRealName ? p.shortNpub : "Decentralized Nostr Publisher");
  const showThirdLine = Boolean((p.nip05 || p.website) && p.shortNpub && p.shortNpub !== displayName);

  const badge = p.verified
    ? renderPill(0, 0, "VERIFIED NIP-05 PUBLISHER", { color: "#39FF88", bg: "rgba(57,255,136,0.12)", border: "rgba(57,255,136,0.45)", fontSize: 13 })
    : renderPill(0, 0, "NOSTR KIND:2003 PUBLISHER", { color: "#4DD8FF", bg: "rgba(77,216,255,0.12)", border: "rgba(77,216,255,0.4)", fontSize: 13 });
  const xBadge = 1136 - badge.w;

  const kpis = [
    { label: "ARCHIVES PUBLISHED", val: String(p.archivesCount ?? 0), sub: `${p.modelsCount ?? 0} models · ${p.datasetsCount ?? 0} datasets`, color: "#F4F9F6" },
    { label: "TOTAL PAYLOAD", val: humanSize(p.totalBytes ?? 0), sub: "SHA-256 verified manifests", color: "#F4F9F6" },
    { label: "ACTIVE SEEDERS", val: String(p.totalSeeders ?? 0), sub: "Live swarm peers", color: "#39FF88" },
  ];

  const kpiCards = kpis
    .map((k, i) => {
      const kx = 64 + i * 364;
      return `<g transform="translate(${kx}, 318)">
        <rect x="0" y="0" width="344" height="148" rx="8" fill="#0B1014" stroke="#22362C" stroke-width="1.5"/>
        <text x="24" y="38" font-family="JetBrains Mono" font-weight="700" font-size="13" fill="#7D9487">${esc(k.label)}</text>
        <text x="24" y="96" font-family="Space Grotesk" font-weight="700" font-size="44" fill="${k.color}">${esc(k.val)}</text>
        <text x="24" y="128" font-family="JetBrains Mono" font-weight="400" font-size="14" fill="#8DA898">${esc(k.sub)}</text>
      </g>`;
    })
    .join("");

  const topLine = (p.topTitles ?? []).length > 0
    ? `Top swarms: ${trunc(p.topTitles.join("  ·  "), 72)}`
    : "Decentralized Schnorr-signed open-weight model & dataset publisher";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  ${renderGridDefs()}
  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect width="1200" height="630" fill="url(#g)"/>
  <rect width="1200" height="630" fill="url(#glow1)"/>
  <rect width="1200" height="630" fill="url(#glow2)"/>
  <rect x="24" y="24" width="1152" height="582" rx="10" fill="none" stroke="#1E3128" stroke-width="1.5"/>

  ${renderBrandMark(64, 56)}
  <g transform="translate(${xBadge}, 59)">${badge.svg}</g>
  <line x1="64" y1="120" x2="1136" y2="120" stroke="#1A2A23" stroke-width="1"/>

  <!-- Publisher identity header -->
  <rect x="64" y="156" width="104" height="104" rx="16" fill="#0B1115" stroke="#39FF88" stroke-width="2.5"/>
  <rect x="84" y="188" width="24" height="16" rx="2" fill="#39FF88"/>
  <rect x="124" y="188" width="24" height="16" rx="2" fill="#39FF88"/>
  <rect x="108" y="192" width="16" height="7" fill="#39FF88"/>
  <rect x="98" y="224" width="36" height="8" rx="2" fill="#39FF88"/>

  <text x="196" y="206" font-family="Space Grotesk" font-weight="700" font-size="${nameSize}" fill="#F4F9F6">${esc(displayName)}</text>
  ${p.verified && p.nip05 ? `<g transform="translate(196, 226)"><circle cx="10" cy="11" r="10" fill="rgba(57,255,136,0.16)" stroke="#39FF88" stroke-width="1.6"/><path d="M5.5 11.2 L8.6 14.3 L14.8 7.8" fill="none" stroke="#39FF88" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></g><text x="226" y="245" font-family="JetBrains Mono" font-weight="700" font-size="22" fill="#39FF88">${esc(handleLine)}</text>` : `<text x="196" y="245" font-family="JetBrains Mono" font-weight="${p.website || p.nip05 ? "700" : "400"}" font-size="22" fill="${p.website || p.nip05 ? "#39FF88" : "#8DA898"}">${esc(handleLine)}</text>`}
  ${showThirdLine ? `<text x="196" y="276" font-family="JetBrains Mono" font-weight="400" font-size="16" fill="#7D9487">${esc(p.shortNpub)}</text>` : ""}

  <!-- 3 KPI cards -->
  ${kpiCards}

  <!-- Top published models -->
  <text x="64" y="514" font-family="JetBrains Mono" font-weight="400" font-size="16" fill="#9BB0A4">${esc(topLine)}</text>

  <!-- Footer -->
  <text x="64" y="568" font-family="JetBrains Mono" font-weight="400" font-size="16" fill="#7D9487">nostrface.co/p/${esc(trunc(p.slug || p.shortNpub || "", 36))}</text>
  <text x="1136" y="568" text-anchor="end" font-family="JetBrains Mono" font-weight="700" font-size="16" fill="#39FF88">SCHNORR SIGNED <tspan fill="#5E7368" font-weight="400">· KIND:2003 · MIT</tspan></text>
</svg>`;
}

/**
 * Build 1200x630 SVG for any NostrFace menu page (/og/page/:slug.png)
 * or Field Manual guide (/og/guide/:slug.png).
 */
export function buildPageOgSvg(spec) {
  const accent = spec.accent || "#39FF88";
  const accentTint =
    accent === "#4DD8FF"
      ? "rgba(77,216,255,0.12)"
      : accent === "#FFB000"
        ? "rgba(255,176,0,0.12)"
        : "rgba(57,255,136,0.12)";
  const accentBorder =
    accent === "#4DD8FF"
      ? "rgba(77,216,255,0.42)"
      : accent === "#FFB000"
        ? "rgba(255,176,0,0.42)"
        : "rgba(57,255,136,0.42)";

  const topTag = spec.kicker || "NOSTRFACE";
  const badge = renderPill(0, 0, topTag.toUpperCase(), {
    color: accent,
    bg: accentTint,
    border: accentBorder,
    fontSize: 13,
  });
  const xBadge = 1136 - badge.w;

  const titleLines = wrapLines(spec.title || "NostrFace", 32, 2);
  const titleSize = titleLines.length > 1 ? 46 : (titleLines[0]?.length ?? 0) > 26 ? 48 : 56;
  const titleStartY = titleLines.length > 1 ? 186 : 204;
  const titleSvg = titleLines
    .map(
      (line, idx) =>
        `<text x="64" y="${titleStartY + idx * 56}" font-family="Space Grotesk" font-weight="700" font-size="${titleSize}" fill="#F4F9F6">${esc(line)}</text>`,
    )
    .join("");

  const subStartY = titleLines.length > 1 ? 286 : 252;
  const subLines = wrapLines(spec.subtitle || "", 90, 2);
  const subSvg = subLines
    .map(
      (line, idx) =>
        `<text x="64" y="${subStartY + idx * 28}" font-family="JetBrains Mono" font-weight="400" font-size="18" fill="#8DA898">${esc(line)}</text>`,
    )
    .join("");

  // Optional 3-card metrics / highlights strip
  const cards = (spec.cards || []).slice(0, 3);
  const cardsY = 342;
  const cardsSvg =
    cards.length > 0
      ? cards
          .map((c, i) => {
            const cardW = cards.length === 3 ? 344 : cards.length === 2 ? 524 : 1072;
            const gap = 20;
            const cx = 64 + i * (cardW + gap);
            const valColor = c.accent || (i === 0 ? accent : "#F4F9F6");
            const valSize = String(c.value || "").length > 18 ? 22 : String(c.value || "").length > 12 ? 28 : 36;
            return `<g transform="translate(${cx}, ${cardsY})">
              <rect x="0" y="0" width="${cardW}" height="128" rx="8" fill="#0B1014" stroke="#22362C" stroke-width="1.5"/>
              <text x="22" y="34" font-family="JetBrains Mono" font-weight="700" font-size="12" fill="#7D9487">${esc(trunc(c.label || "", 28))}</text>
              <text x="22" y="82" font-family="Space Grotesk" font-weight="700" font-size="${valSize}" fill="${valColor}">${esc(trunc(c.value || "", 26))}</text>
              <text x="22" y="110" font-family="JetBrains Mono" font-weight="400" font-size="13" fill="#8DA898">${esc(trunc(c.sub || "", 34))}</text>
            </g>`;
          })
          .join("")
      : "";

  // Bottom pills or command strip
  let stripSvg = "";
  if (spec.command) {
    stripSvg = `<rect x="64" y="486" width="1072" height="44" rx="6" fill="#06090B" stroke="#1E3027" stroke-width="1"/>
      <text x="84" y="514" font-family="JetBrains Mono" font-weight="700" font-size="16" fill="${accent}">$</text>
      <text x="108" y="514" font-family="JetBrains Mono" font-weight="400" font-size="16" fill="#E6EDE8">${esc(trunc(spec.command, 78))}</text>`;
  } else if (Array.isArray(spec.pills) && spec.pills.length > 0) {
    let px = 64;
    const parts = [];
    for (let i = 0; i < spec.pills.length; i++) {
      const p = renderPill(px, 492, String(spec.pills[i]).toUpperCase(), {
        color: i === 0 ? accent : "#C4D6CB",
        bg: i === 0 ? accentTint : "#0E1519",
        border: i === 0 ? accentBorder : "#24372E",
        fontSize: 13,
      });
      if (px + p.w > 1136) break;
      parts.push(p.svg);
      px += p.w + 10;
    }
    stripSvg = parts.join("");
  }

  const routeLabel = spec.routePath ? `nostrface.co${spec.routePath}` : "nostrface.co";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  ${renderGridDefs()}
  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect width="1200" height="630" fill="url(#g)"/>
  <rect width="1200" height="630" fill="url(#glow1)"/>
  <rect width="1200" height="630" fill="url(#glow2)"/>
  <rect x="24" y="24" width="1152" height="582" rx="10" fill="none" stroke="#1E3128" stroke-width="1.5"/>

  ${renderBrandMark(64, 56)}
  <g transform="translate(${xBadge}, 59)">${badge.svg}</g>
  <line x1="64" y1="120" x2="1136" y2="120" stroke="#1A2A23" stroke-width="1"/>

  ${titleSvg}
  ${subSvg}
  ${cardsSvg}
  ${stripSvg}

  <!-- Footer -->
  <text x="64" y="574" font-family="JetBrains Mono" font-weight="400" font-size="16" fill="#7D9487">${esc(trunc(routeLabel, 48))}</text>
  <text x="1136" y="574" text-anchor="end" font-family="JetBrains Mono" font-weight="700" font-size="16" fill="#39FF88">NOSTR · TOR .ONION · NSITE <tspan fill="#5E7368" font-weight="400">· MIT</tspan></text>
</svg>`;
}
