#!/usr/bin/env node
/**
 * NostrFace Decentralized Static Spaces Mirror (NIP-5A kind:35128 + Blossom).
 *
 * Mirrors curated `sdk === "static"` Hugging Face Spaces (leaderboards, eval viewers,
 * pure-JS tools) onto NIP-5A Named Nsites (`kind:35128`) with mirror-first / claim-later
 * handoff. Strictly skips Gradio, Streamlit, Docker, and GPU Spaces.
 *
 * Usage:
 *   node scripts/sync-hf-spaces.mjs [--dry-run] [--force] [--space OpenEvals/local-llm-leaderboard]
 *                                   [--state /var/lib/nostrface/hf-spaces-state.json]
 *                                   [--blossom https://blossom.primal.net]
 *                                   [--relays wss://relay.nostrface.co,wss://relay2.nostrface.co]
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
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
export const DEFAULT_HF_ORIGIN = (process.env.HF_ENDPOINT || "https://" + "huggingface.co").replace(/\/+$/, "");
export const DEFAULT_RELAYS = (
  process.env.SPACES_RELAYS ||
  process.env.ARCHIVER_RELAYS ||
  "wss://relay.nostrface.co,wss://relay2.nostrface.co,wss://relay3.nostrface.co,wss://relay.primal.net,wss://nos.lol,wss://purplepag.es"
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const USER_AGENT = "nostrface-spaces-mirror/1.0";

/**
 * Curated allowlist of `sdk: "static"` Hugging Face Spaces.
 * Every `d` tag MUST match `^[a-z0-9-]{1,13}$` and NOT end with `-` (NIP-5A DNS label limit).
 */
export const STATIC_SPACE_ALLOWLIST = [
  {
    repoId: "OpenEvals/local-llm-leaderboard",
    dTag: "local-llm-lb",
    title: "Local LLM Leaderboard",
    description:
      "OpenEvals local coding & agentic LLM benchmark (DeepSWE + Terminal-Bench 2.1) filtered by GPU/Unified Memory.",
    allowFiles: null, // mirror all non-excluded static files (index.html, index.json, results.json, tb21.json, tb41.json, ple.json, etc.)
  },
];

const EXCLUDE_RE = /(^|\/)(\.|__pycache__\/|id_rsa)|\.(pem|key|tmp|lock|part)$/;
const D_TAG_RE = /^[a-z0-9-]{1,13}$/;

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
 * Validate Hugging Face Space metadata — strictly allow only `sdk === "static"`.
 */
export function assertStaticSpaceMeta(meta, repoId) {
  if (!meta || typeof meta !== "object") {
    throw new Error(`Empty Space metadata for ${repoId}`);
  }
  if (meta.private || meta.gated) {
    throw new Error(`Space ${repoId} is private or gated`);
  }
  const sdk = String(meta.sdk || "").trim().toLowerCase();
  if (sdk !== "static") {
    throw new Error(`Space ${repoId} uses sdk="${sdk || "unknown"}" (only sdk="static" is allowed; skipping Gradio/Docker/GPU)`);
  }
  return {
    repoId,
    sdk: "static",
    sha: String(meta.sha || "").trim(),
    lastModified: String(meta.lastModified || "").trim(),
    title: String(meta.cardData?.title || "").trim(),
    shortDescription: String(meta.cardData?.short_description || "").trim(),
  };
}

export async function fetchHfSpaceMeta(repoId, fetchImpl = fetch, hfOrigin = DEFAULT_HF_ORIGIN) {
  const url = `${hfOrigin}/api/spaces/${repoId}`;
  const res = await fetchImpl(url, { headers: hfHeaders(), signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`HF Spaces API HTTP ${res.status} for ${repoId}`);
  const meta = await res.json();
  return assertStaticSpaceMeta(meta, repoId);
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
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".wasm": "application/wasm",
    ".txt": "text/plain; charset=utf-8",
    ".csv": "text/csv; charset=utf-8",
  };
  return map[ext] || "application/octet-stream";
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
 */
export async function uploadBlobDeduped({
  bytes,
  filePath,
  blossomServer = DEFAULT_BLOSSOM_SERVER,
  sk,
  dryRun = false,
  fetchImpl = fetch,
}) {
  const hash = sha256Hex(bytes);
  const base = blossomServer.replace(/\/+$/, "");

  if (dryRun) {
    return { sha256: hash, uploaded: false, deduped: false, dryRun: true };
  }

  // 1. Check if blob already exists on Blossom server (SHA-256 dedup)
  try {
    const headRes = await fetchImpl(`${base}/${hash}`, {
      method: "HEAD",
      signal: AbortSignal.timeout(10_000),
    });
    if (headRes.ok) {
      return { sha256: hash, uploaded: false, deduped: true };
    }
  } catch {
    // proceed to upload
  }

  if (!sk) {
    throw new Error("Signing key required to upload to Blossom (set SPACES_NSEC / ARCHIVER_NSEC / NF_NSEC)");
  }

  // 2. PUT /upload with BUD-02 auth
  const auth = buildBlossomUploadAuth(hash, sk);
  const putRes = await fetchImpl(`${base}/upload`, {
    method: "PUT",
    headers: {
      Authorization: auth,
      "Content-Type": guessContentType(filePath),
    },
    body: bytes,
    signal: AbortSignal.timeout(60_000),
  });
  if (!putRes.ok) {
    const bodyText = await putRes.text().catch(() => "");
    throw new Error(`Blossom upload failed (${putRes.status}) for ${filePath}: ${bodyText.slice(0, 200)}`);
  }
  return { sha256: hash, uploaded: true, deduped: false };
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

export async function syncOneSpace(entry, opts = {}) {
  const {
    blossomServer = DEFAULT_BLOSSOM_SERVER,
    hfOrigin = DEFAULT_HF_ORIGIN,
    sk = null,
    dryRun = false,
    force = false,
    prevState = null,
    fetchImpl = fetch,
    publishEvent = null,
  } = opts;

  if (!isValidNsiteDTag(entry.dTag)) {
    throw new Error(`Invalid dTag "${entry.dTag}" for ${entry.repoId}`);
  }

  const meta = await fetchHfSpaceMeta(entry.repoId, fetchImpl, hfOrigin);
  if (
    !force &&
    prevState &&
    prevState.lastModified &&
    meta.lastModified &&
    prevState.lastModified === meta.lastModified &&
    (!meta.sha || prevState.sha === meta.sha)
  ) {
    return {
      repoId: entry.repoId,
      dTag: entry.dTag,
      status: "unchanged",
      lastModified: meta.lastModified,
      sha: meta.sha,
    };
  }

  const allFiles = await fetchHfSpaceTree(entry.repoId, meta.sha || "main", fetchImpl, hfOrigin);
  const selected = allFiles.filter((f) => shouldIncludeSpaceFile(f.path, entry.allowFiles));
  if (selected.length === 0) {
    throw new Error(`No static files found for ${entry.repoId}`);
  }

  const uploadedFiles = [];
  let dedupedCount = 0;
  let uploadedCount = 0;

  for (const f of selected) {
    const encPath = f.path.split("/").map(encodeURIComponent).join("/");
    const rawUrl = `${hfOrigin}/spaces/${entry.repoId}/resolve/${encodeURIComponent(meta.sha || "main")}/${encPath}`;
    const res = await fetchImpl(rawUrl, { headers: hfHeaders(), signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`Failed to fetch ${f.path} (HTTP ${res.status})`);
    const bytes = Buffer.from(await res.arrayBuffer());
    const up = await uploadBlobDeduped({
      bytes,
      filePath: f.path,
      blossomServer,
      sk,
      dryRun,
      fetchImpl,
    });
    if (up.deduped) dedupedCount++;
    if (up.uploaded) uploadedCount++;
    uploadedFiles.push({ path: f.path, sha256: up.sha256, size: bytes.byteLength });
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
        lastModified: meta.lastModified,
        commitSha: meta.sha,
        blossomServers: [blossomServer],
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
    status: dryRun ? "dry_run" : "synced",
    lastModified: meta.lastModified,
    sha: meta.sha,
    filesCount: uploadedFiles.length,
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
  const targets = filterSpace
    ? STATIC_SPACE_ALLOWLIST.filter((s) => s.repoId.toLowerCase() === filterSpace.toLowerCase())
    : STATIC_SPACE_ALLOWLIST;

  if (targets.length === 0) {
    console.error(`[sync-hf-spaces] Space "${filterSpace}" is not in STATIC_SPACE_ALLOWLIST`);
    process.exit(1);
  }

  const summary = [];
  for (const entry of targets) {
    try {
      const res = await syncOneSpace(entry, {
        blossomServer,
        sk,
        dryRun,
        force,
        prevState: state[entry.repoId] || null,
        publishEvent,
      });
      if (res.status === "synced") {
        state[entry.repoId] = {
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

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
