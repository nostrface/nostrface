#!/usr/bin/env node
/**
 * NostrFace Decentralized Static Spaces Mirror (NIP-5A kind:35128 + Blossom).
 *
 * Mirrors curated `sdk === "static"` Hugging Face Spaces AND explicitly allowlisted
 * `docker-snapshot` Spaces (Docker shell + static HTML frontend + read-only JSON APIs)
 * onto NIP-5A Named Nsites (`kind:35128`) with mirror-first / claim-later handoff.
 * Strictly skips unconfigured Gradio, Streamlit, Docker, and GPU Spaces.
 *
 * Usage:
 *   node scripts/sync-hf-spaces.mjs [--dry-run] [--force] [--space OpenEvals/local-llm-leaderboard]
 *                                   [--state /var/lib/nostrface/hf-spaces-state.json]
 *                                   [--blossom https://blossom.primal.net]
 *                                   [--relays wss://relay.nostrface.co,wss://relay2.nostrface.co]
 */

import { createHash } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const CORE_DIR = process.env.CORE_DIR || path.join(REPO_ROOT, "packages/core/dist");

const coreRequire = createRequire(path.join(REPO_ROOT, "packages/core/package.json"));
const { finalizeEvent, getPublicKey, nip19 } = coreRequire("nostr-tools");

export const NAMED_NSITE_KIND = 35128;
export const BLOSSOM_AUTH_KIND = 24242;
export const DEFAULT_BLOSSOM_SERVER = process.env.SPACES_BLOSSOM_URL || "https://blossom.primal.net";
export const FALLBACK_BLOSSOM_SERVERS = (
  process.env.SPACES_BLOSSOM_FALLBACKS ||
  "https://cdn.hzrd149.com,https://blossom.band"
)
  .split(",")
  .map((s) => s.trim().replace(/\/+$/, ""))
  .filter(Boolean);
export const DEFAULT_HF_ORIGIN = (process.env.HF_ENDPOINT || "https://" + "huggingface.co").replace(/\/+$/, "");
export const DEFAULT_RELAYS = (
  process.env.SPACES_RELAYS ||
  process.env.ARCHIVER_RELAYS ||
  "wss://relay.nostrface.co,wss://relay2.nostrface.co,wss://relay3.nostrface.co,wss://relay.primal.net,wss://nos.lol,wss://purplepag.es"
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

export const PUBLIC_SPACE_MAX_FILES = 350;
export const PUBLIC_SPACE_MAX_BYTES = 100 * 1024 * 1024; // 100 MiB
const DOCKER_CRAWL_MAX_HTML_PAGES = 20;
const DOCKER_CRAWL_CONCURRENCY = 6;
const DOCKER_CRAWL_MAX_SINGLE_FILE_BYTES = 20 * 1024 * 1024; // 20 MiB per crawled asset (skips huge PDF books)

const USER_AGENT = "nostrface-spaces-mirror/1.1";
const HF_SPACE_HOST_RE = /^https:\/\/[a-z0-9][a-z0-9-]{0,120}\.hf\.space$/i;

/**
 * Known malicious Hugging Face accounts & repo IOCs blocked from ingestion
 * (e.g. Dec 2026 fal.ai supply-chain campaign: pickle/SSRF/malformed safetensors).
 */
export const BLOCKED_HF_ORGS = new Set(
  [
    "introvoyz041",
    "reyaelora7976",
    ...(process.env.ARCHIVER_BLOCKED_ORGS || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  ],
);

export const BLOCKED_HF_REPO_NAMES = new Set(
  [
    "brandkit-site",
    ...(process.env.ARCHIVER_BLOCKED_REPOS || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  ],
);

/** Throw if an `<org>/<repo>` matches any blocked malicious IOC account or repo name. */
export function assertAllowedHfRepo(repoId) {
  const clean = String(repoId || "").trim().toLowerCase();
  if (!clean) return;
  const parts = clean.split("/");
  const org = parts[0] || "";
  const name = parts[1] || "";
  if (BLOCKED_HF_ORGS.has(org) || BLOCKED_HF_REPO_NAMES.has(name) || BLOCKED_HF_REPO_NAMES.has(clean)) {
    throw new Error(`Repository "${repoId}" is blocked by NostrFace security IOC denylist`);
  }
}

/** Return true if an IPv4 or IPv6 literal is loopback, private, link-local, metadata, or reserved. */
export function isPrivateOrReservedIp(rawIp) {
  const ip = String(rawIp || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!ip) return true;
  // IPv4-mapped IPv6 (e.g. ::ffff:169.254.169.254 or ::ffff:a9fe:a9fe)
  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice(7);
    if (net.isIPv4(mapped)) return isPrivateOrReservedIp(mapped);
    const hexParts = mapped.split(":");
    if (hexParts.length === 2 && /^[0-9a-f]{1,4}$/.test(hexParts[0]) && /^[0-9a-f]{1,4}$/.test(hexParts[1])) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      return isPrivateOrReservedIp(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
    }
    return true;
  }
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map((n) => Number(n));
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // AWS/GCP/Azure IMDS + link-local
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT RFC 6598
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    if (ip === "::" || ip === "::1") return true;
    if (ip.startsWith("fc") || ip.startsWith("fd")) return true; // ULA fc00::/7
    if (/^fe[89ab]/.test(ip)) return true; // link-local fe80::/10
    if (ip.startsWith("ff")) return true; // multicast
    return false;
  }
  return true;
}

/**
 * Validate an outbound URL against HTTPS-only, optional host allowlist, and
 * private/loopback/metadata IP blocklists (optionally verifying resolved DNS A/AAAA).
 */
export async function assertPublicUrl(
  rawUrl,
  { allowedHostRe = null, checkDns = false, lookupImpl = dnsLookup } = {},
) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (u.protocol !== "https:") {
    throw new Error(`Disallowed protocol "${u.protocol}" for ${u.origin} (HTTPS required)`);
  }
  if (u.username || u.password) {
    throw new Error(`Credentials in URL are not allowed (${u.origin})`);
  }
  const host = u.hostname.toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error(`Blocked internal hostname "${host}"`);
  }
  if (net.isIP(host) && isPrivateOrReservedIp(host)) {
    throw new Error(`Blocked private/reserved IP "${host}"`);
  }
  if (allowedHostRe && !allowedHostRe.test(u.origin)) {
    throw new Error(`Disallowed origin "${u.origin}"`);
  }
  if (checkDns && !net.isIP(host)) {
    const addrs = await lookupImpl(host, { all: true, verbatim: true });
    if (!Array.isArray(addrs) || addrs.length === 0) {
      throw new Error(`DNS lookup returned no addresses for "${host}"`);
    }
    for (const rec of addrs) {
      if (isPrivateOrReservedIp(rec.address)) {
        throw new Error(`Blocked SSRF target "${host}" resolving to private/reserved IP ${rec.address}`);
      }
    }
  }
  return u;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * SSRF-safe fetch using `redirect: "manual"`: validates the initial URL and EVERY
 * `Location` redirect hop against `assertPublicUrl` BEFORE following it.
 */
export async function safeFetchManualRedirects(
  rawUrl,
  init = {},
  { allowedHostRe = null, maxRedirects = 4, fetchImpl = fetch, checkDns = false, lookupImpl = dnsLookup } = {},
) {
  let current = String(rawUrl);
  for (let hop = 0; hop <= maxRedirects; hop++) {
    await assertPublicUrl(current, { allowedHostRe, checkDns, lookupImpl });
    const res = await fetchImpl(current, { ...init, redirect: "manual" });
    if (!REDIRECT_STATUSES.has(res.status)) {
      return res;
    }
    const loc = res.headers?.get?.("location");
    if (!loc) return res;
    if (hop === maxRedirects) {
      throw new Error(`Too many redirects (${maxRedirects}) fetching ${rawUrl}`);
    }
    const nextUrl = new URL(loc, current).toString();
    // Strip Authorization header when redirecting across origins
    const curOrigin = new URL(current).origin;
    const nextOrigin = new URL(nextUrl).origin;
    if (curOrigin !== nextOrigin && init?.headers) {
      const h = new Headers(init.headers);
      h.delete("authorization");
      init = { ...init, headers: Object.fromEntries(h.entries()) };
    }
    current = nextUrl;
  }
  throw new Error(`Redirect loop fetching ${rawUrl}`);
}

/**
 * Curated allowlist of Hugging Face Spaces.
 * - `mode: "static"` (default): requires `sdk === "static"`.
 * - `mode: "docker-snapshot"`: declarative recipe for Docker-wrapped static frontends
 *   backed by read-only JSON APIs (`repoAssets`, `apiSnapshots`, `readonlyShim`).
 * Every `d` tag MUST match `^[a-z0-9-]{1,13}$` and NOT end with `-` (NIP-5A DNS label limit).
 */
export const STATIC_SPACE_ALLOWLIST = [
  {
    repoId: "OpenEvals/local-llm-leaderboard",
    dTag: "local-llm-lb",
    mode: "static",
    title: "Local LLM Leaderboard",
    description:
      "OpenEvals local coding & agentic LLM benchmark (Index v0.3: DeepSWE + Terminal-Bench 2.1 + AutomationBench) filtered by GPU/Unified Memory.",
    allowFiles: null,
  },
  {
    repoId: "AxiomicLabs/Open_SLM_Leaderboard",
    dTag: "open-slm-lb",
    mode: "static",
    title: "Open SLM Leaderboard",
    description:
      "Open Small Language Model Leaderboard tracking compact local-first models across reasoning, coding, and efficiency.",
    allowFiles: null,
  },
  {
    repoId: "agent-memory-leaderboard/leaderboard",
    dTag: "agent-mem-lb",
    mode: "static",
    title: "Agent Memory Leaderboard",
    description:
      "Benchmark leaderboard evaluating long-horizon AI agent memory across three memory tracks.",
    allowFiles: null,
  },
  {
    repoId: "webgpu-kernels/diffusers.js",
    dTag: "diffusers-js",
    mode: "static",
    title: "Diffusers.js (WebGPU)",
    description:
      "Pure in-browser image, video, and music generation running locally on WebGPU with zero backend.",
    allowFiles: null,
  },
  {
    repoId: "multimodalart/jev-decision-index",
    dTag: "jev-index",
    mode: "static",
    title: "Jev Decision Index",
    description:
      "Interactive benchmark tracker and news index comparing open reproductions of Jev.",
    allowFiles: null,
  },
  {
    repoId: "Heronetic/ObviousQA-leaderboard",
    dTag: "obviousqa-lb",
    mode: "static",
    title: "ObviousQA Leaderboard",
    description:
      "Leaderboard, interactive quiz, and explorer for the ObviousQA commonsense benchmark.",
    allowFiles: null,
  },
  {
    repoId: "harness-hub/harness-leaderboard",
    dTag: "harness-lb",
    mode: "docker-snapshot",
    title: "Harness Leaderboard",
    description:
      "Read-only static snapshot of the Harness Hub coding-agent leaderboard (board.html + logos + latest JSON snapshot; OAuth voting/community disabled).",
    spaceHost: "https://" + "harness-hub-harness-leaderboard.hf.space",
    repoAssets: [
      { from: "space/static/board.html", to: "/index.html" },
      { from: "space/static/logos", to: "/logos" },
    ],
    apiSnapshots: [
      { path: "/api/latest", followPointers: ["rest"], freshnessField: "generated_at" },
      { path: "/api/index", optional: true },
    ],
    readonlyShim: {
      stubEndpoints: ["/api/visit"],
      disableSelectors: [
        "a[href*='/community']",
        "[data-route='/community']",
        "button[data-action='arena-vote']",
        "#arena-vote",
        ".arena-vote",
      ],
      upstreamCta: "Vote or submit on Hugging Face",
    },
  },
];

export const SPACE_RECIPES = STATIC_SPACE_ALLOWLIST;

export function findSpaceRecipe(repoId) {
  const clean = String(repoId || "").trim().toLowerCase();
  if (!clean) return null;
  return SPACE_RECIPES.find((s) => s.repoId.toLowerCase() === clean) || null;
}

const EXCLUDE_RE = /(^|\/)(\.|__pycache__\/|id_rsa)|\.(pem|key|tmp|lock|part)$/;
const D_TAG_RE = /^[a-z0-9-]{1,13}$/;
const HTML_FILE_RE = /\.html?$/i;
const JS_FILE_RE = /\.(?:m|c)?js$/i;

/**
 * Minifiers (esbuild/Vite) sometimes emit literal ASCII control bytes like 0x01 or
 * 0x03..0x06 inside JS string literals (e.g. Mermaid dagre `"\x01"`, JSZip `"PK\x03\x04"`).
 * Strict Blossom MIME sniffers (like Primal) classify any payload containing raw
 * control bytes as `application/octet-stream` and reject with HTTP 415.
 * Escaping those bytes to `\xNN` preserves exact JS runtime semantics while keeping
 * the bundle 100% printable UTF-8.
 */
export function escapeJsControlBytes(bytes) {
  const text = Buffer.isBuffer(bytes) ? bytes.toString("utf8") : String(bytes || "");
  const escaped = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, (ch) =>
    "\\x" + ch.charCodeAt(0).toString(16).padStart(2, "0"),
  );
  if (escaped === text) return Buffer.isBuffer(bytes) ? bytes : Buffer.from(text, "utf8");
  return Buffer.from(escaped, "utf8");
}

function escapeHtmlAttr(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Derive a deterministic, valid NIP-5A `d` tag (`^[a-z0-9-]{1,13}$`, no trailing `-`)
 * from an arbitrary `<org>/<space>` identifier.
 */
export function suggestSpaceDTag(repoId) {
  const recipe = findSpaceRecipe(repoId);
  if (recipe && isValidNsiteDTag(recipe.dTag)) return recipe.dTag;
  const raw = String(repoId || "").trim();
  const spacePart = raw.includes("/") ? raw.split("/").slice(1).join("-") : raw;
  const slug = spacePart
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug && slug.length <= 13 && isValidNsiteDTag(slug)) return slug;
  const hash4 = createHash("sha256").update(raw.toLowerCase()).digest("hex").slice(0, 4);
  const prefix = (slug || "space").slice(0, 8).replace(/-+$/g, "") || "sp";
  const candidate = `${prefix}-${hash4}`.slice(0, 13).replace(/-+$/g, "");
  return isValidNsiteDTag(candidate) ? candidate : `sp-${hash4}`;
}

/**
 * Compute and validate the default Hugging Face Space runtime host (`https://<org>-<space>.hf.space`).
 */
export function resolveSpaceHost(entry) {
  const explicit = String(entry?.spaceHost || "").trim().replace(/\/+$/, "");
  let host = explicit;
  if (!host) {
    const slug = String(entry?.repoId || "")
      .trim()
      .toLowerCase()
      .replace(/\//g, "-")
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "");
    host = `https://${slug}.hf.space`;
  }
  if (!HF_SPACE_HOST_RE.test(host)) {
    throw new Error(`Disallowed Space runtime host "${host}" (must be https://<slug>.hf.space)`);
  }
  return host;
}

/**
 * Inject a compact, self-contained NostrFace mirror ribbon (inline SVG logo +
 * backlinks to nostrface.co) into mirrored static Space HTML pages.
 * Idempotent: skips if already injected. Never applied to non-HTML files.
 */
export function injectNostrFaceMirrorBar(html, { repoId = "", generatedAt = "", snapshotMode = "" } = {}) {
  if (typeof html !== "string" || !html || html.includes('id="nf-mirror-bar"')) {
    return html;
  }
  const safeRepo = escapeHtmlAttr(repoId);
  const safeSnap =
    snapshotMode === "docker-readonly"
      ? `<span style="color:#fbbf24;font-size:10px;border:1px solid rgba(251,191,36,0.35);background:rgba(251,191,36,0.1);padding:1px 6px;border-radius:3px;">Read-Only Snapshot${generatedAt ? ` · ${escapeHtmlAttr(generatedAt.slice(0, 10))}` : ""}</span>`
      : "";
  const ribbon =
    `<div id="nf-mirror-bar" style="position:relative;z-index:2147483647;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:7px 14px;background:#07090b;color:#e5e7eb;border-bottom:1px solid rgba(57,255,136,0.32);font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:12px;line-height:1.3;">` +
    `<div style="display:flex;align-items:center;gap:9px;min-width:0;flex-wrap:wrap;">` +
    `<a href="https://nostrface.co" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;gap:7px;color:#ffffff;text-decoration:none;font-weight:700;letter-spacing:-0.01em;">` +
    `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="display:block;flex-shrink:0;">` +
    `<rect x="1.5" y="1.5" width="21" height="21" rx="4" fill="#39ff88"/>` +
    `<rect x="4" y="4" width="16" height="16" rx="2" fill="#07090b"/>` +
    `<rect x="7" y="8.5" width="3" height="3" rx="0.5" fill="#39ff88"/>` +
    `<rect x="14" y="8.5" width="3" height="3" rx="0.5" fill="#39ff88"/>` +
    `<rect x="8.5" y="15" width="7" height="1.8" rx="0.4" fill="#39ff88"/>` +
    `</svg>` +
    `<span>Published by NostrFace</span>` +
    `</a>` +
    `<span style="display:inline-flex;align-items:center;padding:1px 6px;border-radius:3px;border:1px solid rgba(57,255,136,0.4);background:rgba(57,255,136,0.1);color:#39ff88;font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;">NIP-5A</span>` +
    safeSnap +
    (safeRepo ? `<span style="color:#9ca3af;font-size:11px;">hf:${safeRepo}</span>` : "") +
    `</div>` +
    `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">` +
    `<a href="https://nostrface.co/trending" target="_blank" rel="noopener noreferrer" style="color:#39ff88;text-decoration:none;font-weight:600;font-size:11px;">Download Weights &#8594;</a>` +
    `<a href="https://nostrface.co/spaces" target="_blank" rel="noopener noreferrer" style="color:#cbd5e1;text-decoration:none;font-size:11px;">All Spaces</a>` +
    `<button type="button" aria-label="Dismiss NostrFace bar" onclick="var el=document.getElementById('nf-mirror-bar');if(el)el.remove();" style="background:transparent;border:1px solid rgba(255,255,255,0.18);color:#9ca3af;border-radius:3px;padding:0 6px;height:20px;line-height:18px;cursor:pointer;font-family:inherit;font-size:12px;">&#215;</button>` +
    `</div>` +
    `</div>`;

  const bodyMatch = html.match(/<body\b[^>]*>/i);
  if (bodyMatch && bodyMatch.index !== undefined) {
    const insertAt = bodyMatch.index + bodyMatch[0].length;
    return html.slice(0, insertAt) + "\n" + ribbon + "\n" + html.slice(insertAt);
  }
  return ribbon + "\n" + html;
}

/**
 * Inject a lightweight read-only shim for `docker-snapshot` Spaces:
 * - Stubs configured telemetry/write endpoints (`stubEndpoints`) so `fetch` returns 200 `{}` cleanly
 * - Disables OAuth/voting controls via CSS selectors (`disableSelectors`)
 */
export function injectReadonlySnapshotShim(html, shim = null) {
  if (typeof html !== "string" || !html || !shim || html.includes('id="nf-readonly-shim"')) {
    return html;
  }
  const stubs = Array.isArray(shim.stubEndpoints)
    ? shim.stubEndpoints.map((s) => String(s || "").trim()).filter(Boolean)
    : [];
  const selectors = Array.isArray(shim.disableSelectors)
    ? shim.disableSelectors.map((s) => String(s || "").trim()).filter(Boolean)
    : [];
  if (stubs.length === 0 && selectors.length === 0) return html;

  const parts = [];
  if (selectors.length > 0) {
    const safeCss = selectors.join(", ") + " { opacity: 0.42 !important; pointer-events: none !important; cursor: not-allowed !important; }";
    parts.push(`<style id="nf-readonly-style">${safeCss}</style>`);
  }
  if (stubs.length > 0) {
    const stubsJson = JSON.stringify(stubs).replace(/</g, "\\u003c");
    parts.push(
      `<script id="nf-readonly-shim">(function(){var stubs=${stubsJson};var orig=window.fetch;if(typeof orig!=="function")return;window.fetch=function(input,init){try{var raw=typeof input==="string"?input:(input&&input.url)||"";var u=new URL(raw,location.href);if(u.origin===location.origin&&stubs.some(function(p){return u.pathname===p||u.pathname.indexOf(p+"/")===0;})){return Promise.resolve(new Response("{}",{status:200,headers:{"Content-Type":"application/json"}}));}}catch(e){}return orig.apply(this,arguments);};})();</script>`,
    );
  }
  const snippet = parts.join("\n");
  const headClose = html.match(/<\/head>/i);
  if (headClose && headClose.index !== undefined) {
    return html.slice(0, headClose.index) + "\n" + snippet + "\n" + html.slice(headClose.index);
  }
  return snippet + "\n" + html;
}

export function isValidNsiteDTag(dTag) {
  return typeof dTag === "string" && D_TAG_RE.test(dTag) && !dTag.endsWith("-");
}

export function shouldIncludeSpaceFile(relPath, allowFiles = null) {
  const clean = String(relPath || "").replace(/^\/+/, "");
  if (!clean || EXCLUDE_RE.test(clean)) return false;
  if (clean === "README.md" || clean === ".gitattributes") return false;
  if (Array.isArray(allowFiles) && allowFiles.length > 0) {
    return allowFiles.includes(clean);
  }
  return true;
}

export function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

/**
 * Convert a 64-char hex Nostr pubkey to NIP-5A 50-char zero-padded lowercase base36.
 */
export function pubkeyHexToBase36(pubkeyHex) {
  const clean = String(pubkeyHex || "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) {
    throw new Error(`Invalid 64-char hex pubkey: ${pubkeyHex}`);
  }
  return BigInt("0x" + clean).toString(36).padStart(50, "0");
}

export function namedNsiteUrl(pubkeyHex, dTag, host = "nsite.lol") {
  if (!isValidNsiteDTag(dTag)) {
    throw new Error(`Invalid NIP-5A d tag "${dTag}" (must match ^[a-z0-9-]{1,13}$ and not end with "-")`);
  }
  return `https://${pubkeyHexToBase36(pubkeyHex)}${dTag}.${host}/`;
}

export function loadSigningKey() {
  const raw = (
    process.env.SPACES_NSEC ||
    process.env.NOSTR_NSEC ||
    process.env.ARCHIVER_NSEC ||
    process.env.NF_NSEC ||
    process.env.OW_NSEC ||
    ""
  ).trim();
  if (!raw) return null;
  if (raw.startsWith("nsec1")) {
    const decoded = nip19.decode(raw);
    if (decoded.type === "nsec") return decoded.data;
  }
  if (/^[0-9a-f]{64}$/i.test(raw)) {
    return Buffer.from(raw, "hex");
  }
  return null;
}

function hfHeaders() {
  const h = { "User-Agent": USER_AGENT };
  const tok = process.env.HF_TOKEN || process.env.HUGGING_FACE_HUB_TOKEN || "";
  if (tok) h.Authorization = `Bearer ${tok}`;
  return h;
}

/**
 * Validate Hugging Face Space metadata against the entry's expected mode:
 * - `"static"`: strictly requires `sdk === "static"`
 * - `"docker-snapshot"`: requires `sdk === "docker"` (or `"static"`) and public access
 * - `"docker-static-crawl"`: requires `sdk === "docker"` (or `"static"`) and public access
 * - `"auto"`: accepts `sdk === "static"` or `sdk === "docker"` (which falls back to static-HTML crawl)
 */
export function assertSpaceMeta(meta, repoId, mode = "static") {
  assertAllowedHfRepo(repoId);
  if (!meta || typeof meta !== "object") {
    throw new Error(`Empty Space metadata for ${repoId}`);
  }
  if (meta.private || meta.gated) {
    throw new Error(`Space ${repoId} is private or gated`);
  }
  const sdk = String(meta.sdk || "").trim().toLowerCase();
  if (mode === "auto") {
    if (sdk !== "static" && sdk !== "docker") {
      throw new Error(
        `Space ${repoId} uses sdk="${sdk || "unknown"}" (only sdk="static" and static-built sdk="docker" Spaces are supported; skipping Gradio/Streamlit/GPU)`,
      );
    }
  } else if (mode === "docker-snapshot" || mode === "docker-static-crawl") {
    if (sdk !== "docker" && sdk !== "static") {
      throw new Error(`Space ${repoId} uses sdk="${sdk || "unknown"}" (${mode} requires sdk="docker" or "static")`);
    }
  } else if (sdk !== "static") {
    throw new Error(`Space ${repoId} uses sdk="${sdk || "unknown"}" (only sdk="static" is allowed; skipping Gradio/Docker/GPU)`);
  }
  const resolvedMode =
    mode === "auto"
      ? sdk === "docker"
        ? "docker-static-crawl"
        : "static"
      : mode;
  return {
    repoId,
    sdk: sdk || "static",
    resolvedMode,
    sha: String(meta.sha || "").trim(),
    lastModified: String(meta.lastModified || "").trim(),
    title: String(meta.cardData?.title || "").trim(),
    shortDescription: String(meta.cardData?.short_description || "").trim(),
  };
}

/**
 * Validate Hugging Face Space metadata — strictly allow only `sdk === "static"`.
 */
export function assertStaticSpaceMeta(meta, repoId) {
  return assertSpaceMeta(meta, repoId, "static");
}

export async function fetchHfSpaceMeta(repoId, fetchImpl = fetch, hfOrigin = DEFAULT_HF_ORIGIN, mode = "static") {
  const url = `${hfOrigin}/api/spaces/${repoId}`;
  const res = await fetchImpl(url, { headers: hfHeaders(), signal: AbortSignal.timeout(20_000) });
  if (res.status === 404) throw new Error(`Space not found on Hugging Face: ${repoId}`);
  if (!res.ok) throw new Error(`HF Spaces API HTTP ${res.status} for ${repoId}`);
  const meta = await res.json();
  return assertSpaceMeta(meta, repoId, mode);
}

export async function fetchHfSpaceTree(repoId, sha = "main", fetchImpl = fetch, hfOrigin = DEFAULT_HF_ORIGIN) {
  const files = [];
  let url = `${hfOrigin}/api/spaces/${repoId}/tree/${encodeURIComponent(sha || "main")}?recursive=true&limit=1000`;
  while (url) {
    const res = await fetchImpl(url, { headers: hfHeaders(), signal: AbortSignal.timeout(25_000) });
    if (!res.ok) throw new Error(`HF Space tree HTTP ${res.status} for ${repoId}`);
    const page = await res.json();
    for (const item of page) {
      if (item.type === "file") {
        files.push({
          path: item.path,
          size: Number(item.size || 0),
          lfsSha256: item.lfs?.oid ? String(item.lfs.oid).toLowerCase() : null,
        });
      }
    }
    const link = res.headers?.get?.("link") || "";
    const m = link.match(/<([^>]+)>;\s*rel="next"/);
    url = m ? m[1] : null;
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

export function guessContentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".avif": "image/avif",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".wasm": "application/wasm",
    ".txt": "text/plain; charset=utf-8",
    ".csv": "text/csv; charset=utf-8",
    ".tsv": "text/tab-separated-values; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
    ".pdf": "application/pdf",
  };
  if (map[ext]) return map[ext];
  // Extensionless API snapshot paths like `/api/latest` or `/api/index` are JSON
  if (filePath.startsWith("/api/") || filePath.startsWith("api/")) {
    return "application/json; charset=utf-8";
  }
  return "application/octet-stream";
}

/**
 * Create a BUD-02 Blossom upload authorization header (`Nostr <base64(kind:24242)>`).
 */
export function buildBlossomUploadAuth(sha256, sk, nowSec = Math.floor(Date.now() / 1000)) {
  const ev = finalizeEvent(
    {
      kind: BLOSSOM_AUTH_KIND,
      created_at: nowSec,
      tags: [
        ["t", "upload"],
        ["x", sha256],
        ["expiration", String(nowSec + 300)],
      ],
      content: `Upload ${sha256}`,
    },
    sk,
  );
  return "Nostr " + Buffer.from(JSON.stringify(ev), "utf8").toString("base64");
}

/**
 * Upload a buffer to Blossom with SHA-256 deduplication (`HEAD /<sha256>` first).
 * When `fallbackServers` are supplied and the primary server rejects with 415/413/5xx
 * (e.g. Primal's strict MIME sniffer rejecting minified JS / woff2 / wasm as
 * `application/octet-stream`), transparently fails over to the next Blossom server.
 */
export async function uploadBlobDeduped({
  bytes,
  filePath,
  blossomServer = DEFAULT_BLOSSOM_SERVER,
  fallbackServers = [],
  sk,
  dryRun = false,
  fetchImpl = fetch,
}) {
  const hash = sha256Hex(bytes);
  const candidates = Array.from(
    new Set([blossomServer, ...(Array.isArray(fallbackServers) ? fallbackServers : [])].filter(Boolean).map((s) => s.replace(/\/+$/, ""))),
  );

  if (dryRun) {
    return { sha256: hash, uploaded: false, deduped: false, dryRun: true, server: candidates[0] || blossomServer };
  }

  let lastErr = null;
  for (let i = 0; i < candidates.length; i++) {
    const base = candidates[i];
    const hasNext = i + 1 < candidates.length;

    // 1. Check if blob already exists on this Blossom server (SHA-256 dedup)
    try {
      const headRes = await fetchImpl(`${base}/${hash}`, {
        method: "HEAD",
        signal: AbortSignal.timeout(10_000),
      });
      if (headRes.ok) {
        return { sha256: hash, uploaded: false, deduped: true, server: base };
      }
    } catch {
      // proceed to upload
    }

    if (!sk) {
      throw new Error("Signing key required to upload to Blossom (set SPACES_NSEC / ARCHIVER_NSEC / NF_NSEC)");
    }

    // 2. PUT /upload with BUD-02 auth
    const auth = buildBlossomUploadAuth(hash, sk);
    try {
      const putRes = await fetchImpl(`${base}/upload`, {
        method: "PUT",
        headers: {
          Authorization: auth,
          "Content-Type": guessContentType(filePath),
        },
        body: bytes,
        signal: AbortSignal.timeout(60_000),
      });
      if (putRes.ok) {
        return { sha256: hash, uploaded: true, deduped: false, server: base };
      }
      const bodyText = await putRes.text().catch(() => "");
      lastErr = new Error(`Blossom upload failed (${putRes.status}) on ${base} for ${filePath}: ${bodyText.slice(0, 200)}`);
      // Retry on fallback server for 401/402/403/413/415/429/5xx
      if (
        hasNext &&
        (putRes.status === 401 ||
          putRes.status === 402 ||
          putRes.status === 403 ||
          putRes.status === 413 ||
          putRes.status === 415 ||
          putRes.status === 429 ||
          putRes.status >= 500)
      ) {
        continue;
      }
      throw lastErr;
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
      if (hasNext && !lastErr.message.startsWith("Blossom upload failed (400)")) {
        continue;
      }
      throw lastErr;
    }
  }
  throw lastErr || new Error(`Blossom upload failed for ${filePath}`);
}

/**
 * Build and sign a NIP-5A Named Nsite manifest (`kind:35128`).
 */
export function buildNamedNsiteEvent(
  {
    dTag,
    repoId,
    title,
    description,
    lastModified,
    commitSha,
    snapshotMode = "",
    blossomServers = [DEFAULT_BLOSSOM_SERVER],
    files,
    mirror = true,
    createdAt = Math.floor(Date.now() / 1000),
  },
  sk,
) {
  if (!isValidNsiteDTag(dTag)) {
    throw new Error(`Invalid NIP-5A d tag "${dTag}" (must match ^[a-z0-9-]{1,13}$ and not end with "-")`);
  }
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error(`Named Nsite for ${repoId} must include at least one file`);
  }
  const tags = [
    ["d", dTag],
    ["source", `hf:${repoId}`],
  ];
  if (mirror) tags.push(["mirror", "true"]);
  if (snapshotMode) tags.push(["snapshot_mode", snapshotMode]);
  if (title) tags.push(["title", title]);
  if (description) tags.push(["description", description]);
  if (lastModified) tags.push(["last_modified", lastModified]);
  if (commitSha) tags.push(["revision", commitSha]);
  for (const srv of blossomServers) {
    if (srv) tags.push(["server", srv.replace(/\/+$/, "")]);
  }
  for (const f of files) {
    const normPath = f.path.startsWith("/") ? f.path : `/${f.path}`;
    tags.push(["path", normPath, f.sha256]);
  }

  return finalizeEvent(
    {
      kind: NAMED_NSITE_KIND,
      created_at: createdAt,
      tags,
      content: "",
    },
    sk,
  );
}

/**
 * Expand declarative `repoAssets` rules (`{ from, to }`) against the HF repo tree.
 */
export function mapRepoAssets(allFiles, repoAssets) {
  const mapped = [];
  const seenDest = new Set();
  for (const rule of repoAssets || []) {
    const fromClean = String(rule.from || "").replace(/^\/+|\/+$/g, "");
    const toClean = String(rule.to || "").replace(/^\/+|\/+$/g, "");
    if (!fromClean || !toClean) continue;

    // Exact file match
    const exact = allFiles.find((f) => f.path === fromClean);
    if (exact) {
      if (!seenDest.has(toClean)) {
        seenDest.add(toClean);
        mapped.push({ srcPath: exact.path, destPath: toClean, size: exact.size });
      }
      continue;
    }

    // Directory prefix match
    const prefix = `${fromClean}/`;
    for (const f of allFiles) {
      if (!f.path.startsWith(prefix)) continue;
      if (!shouldIncludeSpaceFile(f.path, null)) continue;
      const rel = f.path.slice(prefix.length);
      const destPath = `${toClean}/${rel}`;
      if (!seenDest.has(destPath)) {
        seenDest.add(destPath);
        mapped.push({ srcPath: f.path, destPath, size: f.size });
      }
    }
  }
  return mapped;
}

/**
 * Fetch live read-only JSON snapshots from a `docker-snapshot` Space runtime host,
 * following any configured JSON pointer fields (e.g. `rest: "/page-data/<hash>.json"`).
 */
async function fetchApiSnapshots(entry, fetchImpl) {
  const spaceHost = resolveSpaceHost(entry);
  const snapshots = [];
  const seenPaths = new Set();
  let generatedAt = "";

  const fetchOnePath = async (relPath, optional = false) => {
    const norm = relPath.startsWith("/") ? relPath : `/${relPath}`;
    if (norm.includes("..")) throw new Error(`Invalid snapshot path: ${relPath}`);
    if (seenPaths.has(norm)) return null;
    seenPaths.add(norm);
    const url = `${spaceHost}${norm}`;
    const res = await safeFetchManualRedirects(
      url,
      {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json,*/*" },
        signal: AbortSignal.timeout(30_000),
      },
      { allowedHostRe: HF_SPACE_HOST_RE, fetchImpl, checkDns: fetchImpl === fetch },
    );
    if (!res.ok) {
      if (optional) return null;
      throw new Error(`Space snapshot endpoint ${url} returned HTTP ${res.status}`);
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    snapshots.push({ destPath: norm.replace(/^\/+/, ""), bytes });
    return bytes;
  };

  for (const spec of entry.apiSnapshots || []) {
    const bytes = await fetchOnePath(spec.path, Boolean(spec.optional));
    if (!bytes) continue;
    let parsed = null;
    try {
      parsed = JSON.parse(bytes.toString("utf8"));
    } catch {
      parsed = null;
    }
    if (parsed && typeof parsed === "object") {
      if (spec.freshnessField && typeof parsed[spec.freshnessField] === "string" && !generatedAt) {
        generatedAt = parsed[spec.freshnessField].trim();
      }
      if (Array.isArray(spec.followPointers)) {
        for (const field of spec.followPointers) {
          const ptr = parsed[field];
          if (typeof ptr === "string" && ptr.startsWith("/") && !ptr.startsWith("//")) {
            await fetchOnePath(ptr, false);
          }
        }
      }
    }
  }

  return { snapshots, generatedAt, spaceHost };
}

const STATIC_ASSET_EXT_RE =
  /\.(?:js|mjs|cjs|css|json|csv|tsv|svg|png|jpe?g|webp|gif|avif|ico|woff2?|ttf|otf|wasm|txt|xml|pdf)$/i;

/**
 * Detect interactive runtime/backend app shells or HF sleeping/error pages that
 * cannot function as a static NIP-5A Nsite mirror. Returns a rejection reason or `null`.
 */
export function isDynamicAppHtml(html) {
  if (typeof html !== "string" || !html.trim()) {
    return "empty HTML response";
  }
  const sample = html.slice(0, 200_000);
  if (!/<(?:!doctype\s+html|html|head|body)\b/i.test(sample)) {
    return "response is not an HTML document";
  }
  if (/<gradio-app\b|window\.gradio_config\s*=|\/gradio_api\/|gradio_client/i.test(sample)) {
    return "Gradio runtime requires a live Python backend";
  }
  if (/\/_stcore\/|window\.__streamlit|streamlit-container|<title>\s*Streamlit\s*<\/title>/i.test(sample)) {
    return "Streamlit runtime requires a live Python backend";
  }
  if (/__chainlit__|\/project\/settings["'][^>]*chainlit/i.test(sample)) {
    return "Chainlit runtime requires a live backend";
  }
  if (/_dash-loading|id=["']react-entry-point["'][^>]*_dash|bokeh-root|jupyter-config-data/i.test(sample)) {
    return "interactive Python notebook/dashboard requires a live backend";
  }
  if (
    /Your space is sleeping|This Space has been paused|Building your Space|Runtime error/i.test(sample) &&
    html.length < 40_000
  ) {
    return "Hugging Face Space is sleeping, building, or in runtime error";
  }
  return null;
}

function normalizeCrawlPath(rawRef, currentPath = "/") {
  if (typeof rawRef !== "string") return null;
  let ref = rawRef.trim();
  if (!ref) return null;
  if (
    ref.startsWith("#") ||
    ref.startsWith("data:") ||
    ref.startsWith("mailto:") ||
    ref.startsWith("tel:") ||
    ref.startsWith("javascript:") ||
    ref.startsWith("blob:") ||
    ref.startsWith("//")
  ) {
    return null;
  }
  // Reject template literal placeholders, HTML/JS junk, or whitespace
  if (/[\s`${}<>\\"'|]/.test(ref)) return null;
  if (/^https?:\/\//i.test(ref)) return null;

  try {
    const base = `https://space.invalid${currentPath.startsWith("/") ? currentPath : `/${currentPath}`}`;
    const u = new URL(ref, base);
    if (u.origin !== "https://space.invalid") return null;
    const pathname = u.pathname;
    if (!pathname.startsWith("/") || pathname.includes("..")) return null;
    // Block infinite relative-link crawler traps like `/embeds/embeds/foo.html`
    if (/(?:^|\/)([^/]+)\/\1(?:\/|$)/.test(pathname)) return null;
    if (EXCLUDE_RE.test(pathname.replace(/^\/+/, ""))) return null;
    return pathname;
  } catch {
    return null;
  }
}

/**
 * Extract same-origin static asset paths (and optionally shallow local HTML links)
 * referenced by an HTML, CSS, or JS file from a static-built Docker Space.
 */
export function extractStaticCrawlRefs(text, currentPath = "/", contentType = "text/html") {
  if (typeof text !== "string" || !text) return [];
  const ct = String(contentType || "").toLowerCase();
  const out = new Set();

  const add = (raw, { allowExtensionless = false } = {}) => {
    const norm = normalizeCrawlPath(raw, currentPath);
    if (!norm || norm === "/") return;
    if (!allowExtensionless && !STATIC_ASSET_EXT_RE.test(norm) && !HTML_FILE_RE.test(norm)) {
      return;
    }
    out.add(norm);
  };

  if (ct.includes("html")) {
    // 1. Standard asset attributes: src, poster, data-src
    for (const m of text.matchAll(/\b(?:src|poster|data-src)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
      add(m[1] || m[2], { allowExtensionless: false });
    }
    // 2. <link href="..."> (stylesheets, icons, modulepreload, manifest)
    for (const m of text.matchAll(/<link\b[^>]{0,500}\bhref\s*=\s*(?:"([^"]{1,300})"|'([^']{1,300})')/gi)) {
      add(m[1] || m[2], { allowExtensionless: false });
    }
    // 3. srcset="url 1x, url2 2x"
    for (const m of text.matchAll(/\bsrcset\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
      const val = m[1] || m[2] || "";
      for (const part of val.split(",")) {
        const token = part.trim().split(/\s+/)[0];
        if (token) add(token, { allowExtensionless: false });
      }
    }
    // 4. Inline CSS url(...)
    for (const m of text.matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^)'"\s]+))\s*\)/gi)) {
      add(m[1] || m[2] || m[3], { allowExtensionless: false });
    }
    // 5. Root-relative or `./`-relative static asset strings inside inline scripts or HTML-escaped JSON props (`&#34;./data/foo.csv&#34;`)
    let sawDataDir = false;
    for (const m of text.matchAll(
      /(?:["']|&#34;|&quot;)(\.?\/(?:_astro|_next\/static|assets|scripts|static|data|images|img|fonts|media|chunks|js|css|pdf)\/[A-Za-z0-9._/@%+-]+\.(?:js|mjs|css|json|csv|tsv|svg|png|jpe?g|webp|gif|avif|ico|woff2?|ttf|otf|wasm|txt|xml|pdf))(?:["']|&#34;|&quot;)/gi,
    )) {
      if (/^\.?\/data\//i.test(m[1])) sawDataDir = true;
      add(m[1], { allowExtensionless: false });
    }
    // 5b. Bare data filenames (`'aggregated-loss-data.csv'`) when the page references `/data/`
    if (sawDataDir) {
      for (const m of text.matchAll(
        /(?:["']|&#34;|&quot;)([A-Za-z0-9._-]{2,120}\.(?:csv|tsv|json))(?:["']|&#34;|&quot;)/gi,
      )) {
        add(`/data/${m[1]}`, { allowExtensionless: false });
      }
    }
    // 6. Local <a href="..."> pointing to explicit .html or static downloadable assets (e.g. .pdf/.csv)
    for (const m of text.matchAll(/<a\b[^>]{0,500}\bhref\s*=\s*(?:"([^"]{1,300})"|'([^']{1,300})')/gi)) {
      const target = m[1] || m[2] || "";
      if (STATIC_ASSET_EXT_RE.test(target) || HTML_FILE_RE.test(target)) {
        add(target, { allowExtensionless: false });
      }
    }
  } else if (ct.includes("css")) {
    for (const m of text.matchAll(/url\(\s*(?:"([^"]{1,300})"|'([^']{1,300})'|([^)'"\s]{1,300}))\s*\)/gi)) {
      add(m[1] || m[2] || m[3], { allowExtensionless: false });
    }
    for (const m of text.matchAll(/@import\s+(?:url\(\s*)?(?:"([^"]{1,300})"|'([^']{1,300})')/gi)) {
      add(m[1] || m[2], { allowExtensionless: false });
    }
  } else if (ct.includes("javascript") || ct.includes("ecmascript") || /\.m?js$/i.test(currentPath)) {
    // Strictly linear-time O(n) patterns (safe on multi-MB single-line minified bundles like Mermaid):
    // 1. Bare side-effect ES imports: `import"./foo.js"`
    for (const m of text.matchAll(/\bimport\s*["']((?:\.\.?\/|\/)[^"'\s]{1,240})["']/g)) {
      add(m[1], { allowExtensionless: false });
    }
    // 2. Named/default ES imports & re-exports: `import{a}from"./foo.js"`, `export*from"./bar.js"`
    for (const m of text.matchAll(/\bfrom\s*["']((?:\.\.?\/|\/)[^"'\s]{1,240})["']/g)) {
      add(m[1], { allowExtensionless: false });
    }
    // 3. Dynamic import("./chunk.js")
    for (const m of text.matchAll(/\bimport\(\s*["']((?:\.\.?\/|\/)[^"'\s]{1,240})["']\s*\)/g)) {
      add(m[1], { allowExtensionless: false });
    }
    // 4. Vite __vite__mapDeps / bundler relative asset manifests (e.g. "_astro/mermaid.core.xyz.js")
    for (const m of text.matchAll(
      /["'](\/?(?:_astro|_next\/static|assets|scripts|static|data|images|fonts|chunks)\/[A-Za-z0-9._/@%+-]{1,240}\.(?:js|mjs|css|json|csv|svg|png|jpe?g|webp|woff2?|wasm))["']/gi,
    )) {
      const raw = m[1];
      add(raw.startsWith("/") ? raw : `/${raw}`, { allowExtensionless: false });
    }
  }

  return Array.from(out);
}

/**
 * Probe a Docker Space's live `https://<slug>.hf.space/` endpoint to confirm it
 * serves a real static-built HTML site (Astro, Vite, Docusaurus, MkDocs, nginx, etc.)
 * rather than a live Python/Gradio/Streamlit backend.
 */
export async function probeDockerStaticSpace(entryOrRepoId, fetchImpl = fetch) {
  const entry = typeof entryOrRepoId === "string" ? { repoId: entryOrRepoId } : entryOrRepoId;
  assertAllowedHfRepo(entry.repoId);
  const spaceHost = resolveSpaceHost(entry);
  const res = await safeFetchManualRedirects(
    `${spaceHost}/`,
    {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
      },
      signal: AbortSignal.timeout(25_000),
    },
    {
      allowedHostRe: HF_SPACE_HOST_RE,
      fetchImpl,
      checkDns: fetchImpl === fetch,
    },
  );
  if (!res.ok) {
    throw new Error(`Docker Space ${entry.repoId} runtime (${spaceHost}/) returned HTTP ${res.status}`);
  }
  const contentType = String(res.headers?.get?.("content-type") || "").toLowerCase();
  if (!contentType.includes("text/html")) {
    throw new Error(
      `Docker Space ${entry.repoId} root returned "${contentType || "unknown"}" instead of text/html (cannot mirror as static Nsite)`,
    );
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  const html = bytes.toString("utf8");
  const dynamicReason = isDynamicAppHtml(html);
  if (dynamicReason) {
    throw new Error(`Docker Space ${entry.repoId} cannot be mirrored as a static Nsite: ${dynamicReason}`);
  }
  const lastModifiedHeader = String(res.headers?.get?.("last-modified") || "").trim();
  const lastModifiedIso = lastModifiedHeader && !Number.isNaN(Date.parse(lastModifiedHeader))
    ? new Date(lastModifiedHeader).toISOString()
    : "";
  return {
    spaceHost,
    bytes,
    html,
    contentType,
    lastModified: lastModifiedIso,
  };
}

/**
 * Crawl a static-built `sdk="docker"` Space directly from its live `*.hf.space`
 * nginx/static runtime, collecting `/index.html` plus all reachable same-origin
 * static assets (JS/CSS/images/fonts/data) bounded by `maxFiles` and `maxBytes`.
 */
export async function crawlDockerStaticSpace(
  entry,
  {
    fetchImpl = fetch,
    maxFiles = PUBLIC_SPACE_MAX_FILES,
    maxBytes = PUBLIC_SPACE_MAX_BYTES,
    enforcePublicCaps = true,
    rootProbe = null,
  } = {},
) {
  const probe = rootProbe || (await probeDockerStaticSpace(entry, fetchImpl));
  const { spaceHost } = probe;
  const rootHtmlSha = sha256Hex(probe.bytes);
  const crawled = [];
  const seen = new Set(["/", "/index.html"]);
  let totalBytes = probe.bytes.byteLength;
  let htmlPages = 1;

  if (enforcePublicCaps && totalBytes > maxBytes) {
    throw new Error(
      `Space ${entry.repoId} exceeds ${(maxBytes / (1024 * 1024)).toFixed(0)} MiB static Space size cap`,
    );
  }

  crawled.push({ destPath: "index.html", bytes: probe.bytes });

  const queue = [];
  for (const ref of extractStaticCrawlRefs(probe.html, "/", probe.contentType)) {
    if (!seen.has(ref)) {
      seen.add(ref);
      queue.push(ref);
    }
  }

  const fetchOne = async (relPath) => {
    const isHtmlTarget = HTML_FILE_RE.test(relPath);
    if (isHtmlTarget && htmlPages >= DOCKER_CRAWL_MAX_HTML_PAGES) return;
    if (crawled.length >= maxFiles) return;

    const url = `${spaceHost}${relPath}`;
    let res;
    let bytes;
    let ct = "";
    try {
      res = await safeFetchManualRedirects(
        url,
        {
          headers: { "User-Agent": USER_AGENT, Accept: "*/*" },
          signal: AbortSignal.timeout(45_000),
        },
        {
          allowedHostRe: HF_SPACE_HOST_RE,
          fetchImpl,
          checkDns: fetchImpl === fetch,
        },
      );
      if (!res.ok) return;
      ct = String(res.headers?.get?.("content-type") || "").toLowerCase();
      // Skip SPA index.html fallback when fetching a non-HTML asset (JS/CSS/image/JSON/CSV)
      if (!isHtmlTarget && ct.includes("text/html")) return;
      const cl = Number(res.headers?.get?.("content-length") || 0);
      if (cl > DOCKER_CRAWL_MAX_SINGLE_FILE_BYTES) return;
      bytes = Buffer.from(await res.arrayBuffer());
    } catch {
      return;
    }
    if (!bytes || bytes.byteLength === 0) return;
    if (bytes.byteLength > DOCKER_CRAWL_MAX_SINGLE_FILE_BYTES) return;
    // Skip nginx SPA `try_files ... /index.html` fallback copies (identical bytes to root `/`)
    if (isHtmlTarget && sha256Hex(bytes) === rootHtmlSha) return;
    if (enforcePublicCaps && totalBytes + bytes.byteLength > maxBytes) {
      throw new Error(
        `Space ${entry.repoId} exceeds ${(maxBytes / (1024 * 1024)).toFixed(0)} MiB static Space size cap`,
      );
    }
    if (crawled.length >= maxFiles) return;

    const destPath = relPath.replace(/^\/+/, "");
    totalBytes += bytes.byteLength;
    if (isHtmlTarget) htmlPages++;
    crawled.push({ destPath, bytes });

    if (
      ct.includes("html") ||
      ct.includes("css") ||
      ct.includes("javascript") ||
      ct.includes("ecmascript") ||
      /\.m?js$|\.css$/i.test(relPath)
    ) {
      const text = bytes.toString("utf8");
      for (const nextRef of extractStaticCrawlRefs(text, relPath, ct)) {
        if (!seen.has(nextRef) && seen.size < maxFiles * 4) {
          seen.add(nextRef);
          queue.push(nextRef);
        }
      }
    }
  };

  while (queue.length > 0 && crawled.length < maxFiles) {
    const batch = queue.splice(0, DOCKER_CRAWL_CONCURRENCY);
    await Promise.all(batch.map((p) => fetchOne(p)));
  }

  return {
    files: crawled,
    generatedAt: probe.lastModified || new Date().toISOString(),
    spaceHost,
  };
}

export async function syncOneSpace(entry, opts = {}) {
  const {
    blossomServer = DEFAULT_BLOSSOM_SERVER,
    fallbackBlossomServers = FALLBACK_BLOSSOM_SERVERS,
    hfOrigin = DEFAULT_HF_ORIGIN,
    sk = null,
    dryRun = false,
    force = false,
    prevState = null,
    enforcePublicCaps = false,
    maxFiles = PUBLIC_SPACE_MAX_FILES,
    maxBytes = PUBLIC_SPACE_MAX_BYTES,
    fetchImpl = fetch,
    publishEvent = null,
  } = opts;

  if (!isValidNsiteDTag(entry.dTag)) {
    throw new Error(`Invalid dTag "${entry.dTag}" for ${entry.repoId}`);
  }

  const requestedMode =
    entry.mode === "docker-snapshot" || entry.mode === "docker-static-crawl" || entry.mode === "auto"
      ? entry.mode
      : "static";
  const meta = await fetchHfSpaceMeta(entry.repoId, fetchImpl, hfOrigin, requestedMode);
  const mode = meta.resolvedMode || requestedMode;

  let apiSnapshots = [];
  let crawledFiles = null;
  let generatedAt = "";
  if (mode === "docker-snapshot") {
    const snap = await fetchApiSnapshots(entry, fetchImpl);
    apiSnapshots = snap.snapshots;
    generatedAt = snap.generatedAt;
  } else if (mode === "docker-static-crawl") {
    const crawl = await crawlDockerStaticSpace(entry, {
      fetchImpl,
      maxFiles,
      maxBytes,
      enforcePublicCaps,
    });
    crawledFiles = crawl.files;
    generatedAt = crawl.generatedAt;
  }

  const effectiveLastModified = generatedAt || meta.lastModified;

  if (
    !force &&
    prevState &&
    prevState.lastModified &&
    effectiveLastModified &&
    prevState.lastModified === effectiveLastModified &&
    (!meta.sha || prevState.sha === meta.sha)
  ) {
    return {
      repoId: entry.repoId,
      dTag: entry.dTag,
      mode,
      status: "unchanged",
      lastModified: effectiveLastModified,
      sha: meta.sha,
    };
  }

  let filesToFetch = [];
  if (mode === "docker-static-crawl") {
    if (!crawledFiles || crawledFiles.length === 0) {
      throw new Error(`No static files crawled for ${entry.repoId}`);
    }
  } else {
    const allFiles = await fetchHfSpaceTree(entry.repoId, meta.sha || "main", fetchImpl, hfOrigin);
    filesToFetch =
      mode === "docker-snapshot"
        ? mapRepoAssets(allFiles, entry.repoAssets)
        : allFiles
            .filter((f) => shouldIncludeSpaceFile(f.path, entry.allowFiles))
            .map((f) => ({ srcPath: f.path, destPath: f.path, size: f.size }));
  }

  const totalCount =
    mode === "docker-static-crawl"
      ? crawledFiles.length
      : filesToFetch.length + apiSnapshots.length;
  if (totalCount === 0) {
    throw new Error(`No static files found for ${entry.repoId}`);
  }
  if (enforcePublicCaps && totalCount > maxFiles) {
    throw new Error(`Space ${entry.repoId} has ${totalCount} files (exceeds ${maxFiles}-file static Space cap)`);
  }

  const uploadedFiles = [];
  const usedBlossomServers = new Set([blossomServer.replace(/\/+$/, "")]);
  let dedupedCount = 0;
  let uploadedCount = 0;
  let totalBytes = 0;
  const isDockerReadonly = mode === "docker-snapshot" || mode === "docker-static-crawl";

  const pushAndUpload = async (destPath, rawBytes) => {
    let bytes = rawBytes;
    if (HTML_FILE_RE.test(destPath)) {
      let html = bytes.toString("utf8");
      if (mode === "docker-snapshot" && entry.readonlyShim) {
        html = injectReadonlySnapshotShim(html, entry.readonlyShim);
      }
      const isEmbedFrame = /(^|\/)embeds?\//i.test(destPath);
      if (!isEmbedFrame) {
        html = injectNostrFaceMirrorBar(html, {
          repoId: entry.repoId,
          generatedAt,
          snapshotMode: isDockerReadonly ? "docker-readonly" : "",
        });
      }
      bytes = Buffer.from(html, "utf8");
    } else if (JS_FILE_RE.test(destPath)) {
      bytes = escapeJsControlBytes(bytes);
    }
    totalBytes += bytes.byteLength;
    if (enforcePublicCaps && totalBytes > maxBytes) {
      throw new Error(
        `Space ${entry.repoId} exceeds ${(maxBytes / (1024 * 1024)).toFixed(0)} MiB static Space size cap`,
      );
    }
    const up = await uploadBlobDeduped({
      bytes,
      filePath: destPath,
      blossomServer,
      fallbackServers: fallbackBlossomServers,
      sk,
      dryRun,
      fetchImpl,
    });
    if (up.server) usedBlossomServers.add(up.server.replace(/\/+$/, ""));
    if (up.deduped) dedupedCount++;
    if (up.uploaded) uploadedCount++;
    uploadedFiles.push({ path: destPath, sha256: up.sha256, size: bytes.byteLength });
  };

  if (mode === "docker-static-crawl") {
    for (const f of crawledFiles) {
      await pushAndUpload(f.destPath, f.bytes);
    }
  } else {
    for (const f of filesToFetch) {
      const encPath = f.srcPath.split("/").map(encodeURIComponent).join("/");
      const rawUrl = `${hfOrigin}/spaces/${entry.repoId}/resolve/${encodeURIComponent(meta.sha || "main")}/${encPath}`;
      const res = await safeFetchManualRedirects(
        rawUrl,
        { headers: hfHeaders(), signal: AbortSignal.timeout(60_000) },
        { fetchImpl, checkDns: fetchImpl === fetch },
      );
      if (!res.ok) throw new Error(`Failed to fetch ${f.srcPath} (HTTP ${res.status})`);
      await pushAndUpload(f.destPath, Buffer.from(await res.arrayBuffer()));
    }

    for (const snap of apiSnapshots) {
      await pushAndUpload(snap.destPath, snap.bytes);
    }
  }

  let event = null;
  let nsiteUrl = null;
  if (sk) {
    event = buildNamedNsiteEvent(
      {
        dTag: entry.dTag,
        repoId: entry.repoId,
        title: entry.title || meta.title || entry.repoId,
        description: entry.description || meta.shortDescription || "",
        lastModified: effectiveLastModified,
        commitSha: meta.sha,
        snapshotMode: isDockerReadonly ? "docker-readonly" : "",
        blossomServers: Array.from(usedBlossomServers),
        files: uploadedFiles,
        mirror: true,
      },
      sk,
    );
    nsiteUrl = namedNsiteUrl(getPublicKey(sk), entry.dTag);
    if (!dryRun && typeof publishEvent === "function") {
      await publishEvent(event);
    }
  }

  return {
    repoId: entry.repoId,
    dTag: entry.dTag,
    mode,
    status: dryRun ? "dry_run" : "synced",
    lastModified: effectiveLastModified,
    sha: meta.sha,
    filesCount: uploadedFiles.length,
    totalBytes,
    uploadedCount,
    dedupedCount,
    eventId: event?.id || null,
    nsiteUrl,
  };
}

function loadState(statePath) {
  if (!statePath || !existsSync(statePath)) return {};
  try {
    return JSON.parse(readFileSync(statePath, "utf8")) || {};
  } catch {
    return {};
  }
}

function saveState(statePath, data) {
  if (!statePath) return;
  mkdirSync(path.dirname(statePath), { recursive: true });
  const tmp = `${statePath}.tmp.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2));
  renameSync(tmp, statePath);
}

function argVal(prefix, fallback = "") {
  const hit = process.argv.find((a) => a.startsWith(prefix + "="));
  if (hit) return hit.slice(prefix.length + 1);
  const idx = process.argv.indexOf(prefix);
  if (idx >= 0 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith("--")) {
    return process.argv[idx + 1];
  }
  return fallback;
}

export function buildSpaceSyncTargets(state = {}, allowlist = STATIC_SPACE_ALLOWLIST) {
  const out = [...allowlist];
  const seen = new Set(allowlist.map((s) => s.repoId.toLowerCase()));
  for (const [repoId, saved] of Object.entries(state || {})) {
    const clean = String(repoId || "").trim();
    if (!clean || !/^[^/\s]+\/[^/\s]+$/.test(clean)) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    try {
      assertAllowedHfRepo(clean);
    } catch {
      continue;
    }
    const dTag =
      saved && typeof saved === "object" && typeof saved.dTag === "string" && isValidNsiteDTag(saved.dTag)
        ? saved.dTag
        : suggestSpaceDTag(clean);
    if (!isValidNsiteDTag(dTag)) continue;
    const mode =
      saved && typeof saved === "object" && typeof saved.mode === "string" && saved.mode.trim()
        ? saved.mode.trim()
        : "auto";
    seen.add(key);
    out.push({ repoId: clean, dTag, mode });
  }
  return out;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const force = process.argv.includes("--force");
  const filterSpace = argVal("--space", "");
  const statePath = argVal("--state", process.env.SPACES_STATE || "");
  const blossomServer = argVal("--blossom", DEFAULT_BLOSSOM_SERVER);
  const relaysRaw = argVal("--relays", "");
  const relays = relaysRaw
    ? relaysRaw.split(",").map((s) => s.trim()).filter(Boolean)
    : DEFAULT_RELAYS;

  const sk = loadSigningKey();
  if (!dryRun && !sk) {
    console.error("[sync-hf-spaces] ERROR: set SPACES_NSEC / ARCHIVER_NSEC / NF_NSEC (or pass --dry-run)");
    process.exit(1);
  }

  let publishEvent = null;
  if (!dryRun) {
    const { RelayPool } = await import(pathToFileURL(path.join(CORE_DIR, "relay.js")).href);
    publishEvent = async (ev) => {
      let accepted = 0;
      await Promise.all(
        relays.map(async (relayUrl) => {
          const pool = new RelayPool([relayUrl], { timeoutMs: 15_000 });
          try {
            await pool.connect();
            const res = await pool.publish(ev);
            if (res.accepted) accepted++;
          } catch (err) {
            console.error(`[sync-hf-spaces] relay publish warn (${relayUrl}): ${err.message}`);
          } finally {
            pool.close();
          }
        }),
      );
      if (accepted === 0) {
        throw new Error(`kind:35128 event ${ev.id} was not accepted by any relay`);
      }
    };
  }

  const state = loadState(statePath);
  let targets;
  if (filterSpace) {
    const allowMatch = STATIC_SPACE_ALLOWLIST.filter(
      (s) => s.repoId.toLowerCase() === filterSpace.toLowerCase(),
    );
    targets =
      allowMatch.length > 0
        ? allowMatch
        : [{ repoId: filterSpace, dTag: suggestSpaceDTag(filterSpace), mode: "auto" }];
  } else {
    targets = buildSpaceSyncTargets(state, STATIC_SPACE_ALLOWLIST);
  }

  const summary = [];
  for (const entry of targets) {
    try {
      const res = await syncOneSpace(entry, {
        blossomServer,
        sk,
        dryRun,
        force,
        enforcePublicCaps: true,
        prevState: state[entry.repoId] || null,
        publishEvent,
      });
      if (res.status === "synced") {
        state[entry.repoId] = {
          dTag: entry.dTag,
          mode: res.mode || entry.mode || "static",
          lastModified: res.lastModified,
          sha: res.sha,
          eventId: res.eventId,
          nsiteUrl: res.nsiteUrl,
          syncedAt: new Date().toISOString(),
        };
      }
      summary.push(res);
    } catch (err) {
      summary.push({ repoId: entry.repoId, dTag: entry.dTag, status: "error", error: err.message });
      console.error(`[sync-hf-spaces] ERROR ${entry.repoId}: ${err.message}`);
    }
  }

  if (!dryRun && statePath) {
    saveState(statePath, state);
  }
  console.log(JSON.stringify({ ok: true, results: summary }, null, 2));
}

export function isDirectRunEntrypoint(metaUrl, argv1, platform = process.platform) {
  if (!argv1) return false;
  const isWin = platform === "win32";
  const pathImpl = isWin ? path.win32 : path;
  let selfPath;
  try {
    selfPath =
      platform === process.platform
        ? fileURLToPath(metaUrl)
        : fileURLToPath(metaUrl, { windows: isWin });
  } catch {
    return false;
  }
  if (platform === process.platform) {
    try {
      selfPath = realpathSync.native(selfPath);
    } catch {
      selfPath = pathImpl.resolve(selfPath);
    }
  } else {
    selfPath = pathImpl.resolve(selfPath);
  }
  let entryPath;
  if (platform === process.platform) {
    try {
      entryPath = realpathSync.native(argv1);
    } catch {
      entryPath = pathImpl.resolve(argv1);
    }
  } else {
    entryPath = pathImpl.resolve(argv1);
  }
  return isWin ? selfPath.toLowerCase() === entryPath.toLowerCase() : selfPath === entryPath;
}

if (isDirectRunEntrypoint(import.meta.url, process.argv[1])) {
  await main();
}
