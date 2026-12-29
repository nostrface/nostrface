#!/usr/bin/env node
/**
 * Sync Weightless GLP `.gguf` patches from Hugging Face to NostrFace relays
 * (kind:2006) using a curated trusted-author allowlist + pending review queue.
 *
 * Security & trust model:
 *   1. Discovers candidate HF model repos from:
 *        - Full repo listings of trusted authors (default: msuiche, VOIDASI)
 *        - Broad HF search queries for GLP / weightless control vectors
 *        - Optional explicit `--approve=<org/repo>` overrides
 *   2. Lists repo files via `/api/models/<repo>/tree/main` and ONLY considers
 *      `.gguf` files with `0 < size <= MAX_GLP_PATCH_RAW_BYTES` (2 MiB).
 *      Regular model quants (hundreds of MB/GB) are skipped without downloading.
 *   3. Deduplicates before & after download against live `/patches.json`
 *      (`sha256`, `glp_content_sha256`) and persistent local state (`checked`
 *      blob OIDs), so unchanged files are never re-downloaded.
 *   4. Verifies every downloaded file via `@nostrface/core`'s
 *      `inspectWeightPatchBytes()` — strictly enforcing GGUF v3 `glp.*`
 *      headers, `glp.content_sha256`, and `MAX_GLP_PATCH_ZLIB_BYTES` (1.375 MiB).
 *   5. Trusted authors (or `--approve` repos) are signed with `NF_NSEC` and
 *      published to all configured relays with auto-matched base model
 *      `infoHashHex`. Unknown authors passing binary GLP validation are NOT
 *      auto-signed; they are written to `--pending` (`pending-patches.json`)
 *      for manual review.
 *
 * Usage:
 *   node scripts/sync-hf-patches.mjs \
 *     --relay-http=http://127.0.0.1:7777 \
 *     --relays=wss://relay.nostrface.co,wss://relay2.nostrface.co,wss://relay3.nostrface.co \
 *     --state=/var/lib/nostrface/patch-sync-state.json \
 *     --pending=/var/lib/nostrface/pending-patches.json \
 *     [--trusted-authors=msuiche,voidasi] \
 *     [--approve=org/repo] \
 *     [--max-publish=10] \
 *     [--dry-run]
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dir = path.dirname(fileURLToPath(import.meta.url));
const corePath = path.resolve(__dir, "../packages/core/dist/index.js");
const coreReq = createRequire(path.resolve(__dir, "../packages/core/package.json"));
const { nip19 } = coreReq("nostr-tools");
const {
  MAX_GLP_PATCH_RAW_BYTES,
  MAX_GLP_PATCH_ZLIB_BYTES,
  RelayPool,
  createWeightPatchEvent,
  inspectWeightPatchBytes,
} = await import(pathToFileURL(corePath).href);

export function decodeSecretKey(input) {
  const s = String(input || "").trim();
  if (/^[0-9a-fA-F]{64}$/.test(s)) {
    return Uint8Array.from(Buffer.from(s, "hex"));
  }
  if (s.startsWith("nsec1")) {
    const decoded = nip19.decode(s);
    if (decoded.type === "nsec" && decoded.data instanceof Uint8Array && decoded.data.length === 32) {
      return decoded.data;
    }
  }
  throw new Error("Invalid Nostr secret key (expected nsec1... or 64-hex)");
}

export const DEFAULT_TRUSTED_AUTHORS = ["msuiche", "voidasi"];
export const DEFAULT_SEARCH_QUERIES = [
  "GLP",
  "weightless-glp",
  "abliterated-GLP",
  "steered-GLP",
];
export const DEFAULT_RELAYS = [
  "wss://relay.nostrface.co",
  "wss://relay2.nostrface.co",
  "wss://relay3.nostrface.co",
];

const SAFE_REPO_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

export function isSafeHfRepoId(repoId) {
  return (
    typeof repoId === "string" &&
    SAFE_REPO_RE.test(repoId) &&
    !repoId.includes("..") &&
    !repoId.startsWith("-")
  );
}

export function isSafeGgufFilePath(filePath) {
  if (typeof filePath !== "string" || !filePath.toLowerCase().endsWith(".gguf")) return false;
  if (filePath.startsWith("/") || filePath.includes("\\") || filePath.includes("\0")) return false;
  const parts = filePath.split("/");
  return parts.every((seg) => seg.length > 0 && seg !== "." && seg !== "..");
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function atomicWriteJson(filePath, data) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  renameSync(tmp, filePath);
}

function readJsonOrNull(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function extractExistingHashes(patchesDoc) {
  const sha256s = new Set();
  const contentSha256s = new Set();
  const list = Array.isArray(patchesDoc?.patches) ? patchesDoc.patches : [];
  for (const ev of list) {
    const tags = Array.isArray(ev?.tags) ? ev.tags : [];
    for (const t of tags) {
      if (!Array.isArray(t) || t.length < 2 || typeof t[1] !== "string") continue;
      const val = t[1].trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(val)) continue;
      if (t[0] === "sha256") sha256s.add(val);
      else if (t[0] === "glp_content_sha256") contentSha256s.add(val);
    }
  }
  return { sha256s, contentSha256s };
}

/**
 * Build a case-insensitive lookup `modelId -> best infoHashHex` from either
 * `/catalog-index.json` (v2 compact) or `/stats.json`.
 */
export function buildBaseModelIndex(catalogDoc) {
  const byModel = new Map(); // lower modelId -> { infoHashHex, seeders, createdAt }

  const consider = (modelId, infoHashHex, seeders = 0, createdAt = 0) => {
    if (typeof modelId !== "string" || typeof infoHashHex !== "string") return;
    const key = modelId.trim().toLowerCase();
    const hash = infoHashHex.trim().toLowerCase();
    if (!key || !/^[0-9a-f]{40,64}$/.test(hash)) return;
    const prev = byModel.get(key);
    if (
      !prev ||
      seeders > prev.seeders ||
      (seeders === prev.seeders && createdAt > prev.createdAt)
    ) {
      byModel.set(key, { infoHashHex: hash, seeders, createdAt });
    }
  };

  if (catalogDoc?.v === 2 && Array.isArray(catalogDoc.rows)) {
    for (const r of catalogDoc.rows) {
      if (!Array.isArray(r) || r.length < 20) continue;
      // Compact v2 layout: [0]=modelId, [3]=infoHashHex, [17]=createdAt, [19]=seeders
      consider(r[0], r[3], Number(r[19]) || 0, Number(r[17]) || 0);
    }
  } else if (Array.isArray(catalogDoc?.archives)) {
    for (const a of catalogDoc.archives) {
      consider(a?.modelId, a?.infoHashHex, Number(a?.seeders) || 0, Number(a?.createdAt) || 0);
    }
  }
  return byModel;
}

export function resolveBaseInfoHash(baseModelId, baseModelIndex) {
  if (!baseModelId || !(baseModelIndex instanceof Map)) return undefined;
  const exact = baseModelIndex.get(baseModelId.trim().toLowerCase());
  if (exact) return exact.infoHashHex;
  return undefined;
}

export function formatPatchMetadata(repoId, filePath, glp) {
  const baseModel = (glp?.baseModel || "").trim();
  const shortModel = baseModel.includes("/") ? baseModel.split("/").pop() : baseModel || repoId;
  const author = (glp?.author || repoId.split("/")[0] || "unknown").trim();
  const license = (glp?.license || "").trim();
  const layerRange = (glp?.layerRange || "").trim();
  const alpha =
    typeof glp?.alphaDefault === "number" && Number.isFinite(glp.alphaDefault)
      ? glp.alphaDefault
      : null;

  const repoLower = `${repoId}/${filePath}`.toLowerCase();
  const descLower = (glp?.description || "").toLowerCase();
  const kindLabel =
    descLower.includes("refusal") || repoLower.includes("abliterated") || repoLower.includes("refusal")
      ? "Refusal Vector"
      : descLower.includes("steer") || repoLower.includes("steer")
        ? "Steering Vector"
        : "Control Vector";

  const parenParts = [];
  if (layerRange) parenParts.push(layerRange);
  if (alpha !== null && alpha !== 1) parenParts.push(`α=${alpha}`);
  const suffix = parenParts.length > 0 ? ` (${parenParts.join(", ")})` : "";
  const title = `${shortModel} · Weightless GLP ${kindLabel}${suffix}`;

  const descBody = (glp?.description || "").trim();
  const metaBits = [
    author,
    license,
    glp?.mode ? `${glp.mode} Weightless GLP` : "Weightless GLP",
    glp?.hiddenSize ? `hidden=${glp.hiddenSize}` : "",
    alpha !== null ? `alpha=${alpha}` : "",
  ].filter(Boolean);

  const summary = descBody
    ? `${descBody} Source: https://huggingface.co/${repoId}`
    : `${metaBits.join(" · ")} for ${baseModel || shortModel}. Source: https://huggingface.co/${repoId}`;

  const tags = ["glp-gguf", "weightless", "steering"];
  if (glp?.mode && typeof glp.mode === "string") {
    const cleanMode = glp.mode.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
    if (cleanMode && !tags.includes(cleanMode)) tags.push(cleanMode);
  }

  return { title, baseModelId: baseModel, summary, tags };
}

function makeHfHeaders(hfToken) {
  const headers = {
    Accept: "application/json",
    "User-Agent": "nostrface-patch-sync/0.7 (+https://nostrface.co)",
  };
  if (hfToken) headers.Authorization = `Bearer ${hfToken}`;
  return headers;
}

async function fetchJsonWithRetry(fetchImpl, url, headers, maxAttempts = 3) {
  let attempt = 0;
  while (attempt < maxAttempts) {
    attempt++;
    const res = await fetchImpl(url, {
      headers,
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 429 || res.status === 503) {
      const retryAfter = Number(res.headers?.get?.("retry-after") || "0");
      const waitMs = Math.min(15_000, Math.max(1000 * attempt, retryAfter * 1000));
      if (attempt < maxAttempts) {
        await sleep(waitMs);
        continue;
      }
    }
    if (!res.ok) {
      return { ok: false, status: res.status, data: null };
    }
    return { ok: true, status: res.status, data: await res.json() };
  }
  return { ok: false, status: 429, data: null };
}

async function fetchBoundedBytes(fetchImpl, url, headers, maxBytes) {
  const res = await fetchImpl(url, {
    headers: {
      "User-Agent": headers["User-Agent"],
      ...(headers.Authorization ? { Authorization: headers.Authorization } : {}),
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} fetching ${url}`);
    err.status = res.status;
    err.hfErrorCode = res.headers?.get?.("x-error-code") || "";
    throw err;
  }
  const cl = Number(res.headers?.get?.("content-length") || "0");
  if (Number.isFinite(cl) && cl > maxBytes) {
    throw new Error(`file size ${cl} exceeds cap ${maxBytes}`);
  }
  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
        throw new Error(`stream exceeded cap ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  }
  const ab = await res.arrayBuffer();
  if (ab.byteLength > maxBytes) {
    throw new Error(`body ${ab.byteLength} exceeds cap ${maxBytes}`);
  }
  return new Uint8Array(ab);
}

/**
 * Core sync runner — accepts injectable `fetchImpl` and `publishEvent` for
 * deterministic unit testing without touching network or relays.
 */
export async function syncHfPatches(options = {}) {
  const {
    relayHttp = "http://127.0.0.1:7777",
    relays = DEFAULT_RELAYS,
    nsec = "",
    hfToken = "",
    trustedAuthors = DEFAULT_TRUSTED_AUTHORS,
    searchQueries = DEFAULT_SEARCH_QUERIES,
    approveRepos = [],
    statePath = "",
    pendingPath = "",
    maxPublish = 10,
    dryRun = false,
    paceMs = 150,
    fetchImpl = globalThis.fetch,
    publishEvent = null,
    log = () => {},
  } = options;

  const baseRelayHttp = relayHttp.replace(/\/+$/, "");
  const headers = makeHfHeaders(hfToken);
  const trustedSet = new Set(trustedAuthors.map((a) => a.trim().toLowerCase()).filter(Boolean));
  const approvedSet = new Set(approveRepos.map((r) => r.trim().toLowerCase()).filter(Boolean));

  // 1. Load existing patches & catalog index from relay
  const existingRes = await fetchJsonWithRetry(
    fetchImpl,
    `${baseRelayHttp}/patches.json`,
    { Accept: "application/json" },
  );
  if (!existingRes.ok) {
    throw new Error(`failed to load ${baseRelayHttp}/patches.json (HTTP ${existingRes.status})`);
  }
  const { sha256s: existingSha256s, contentSha256s: existingContentSha256s } =
    extractExistingHashes(existingRes.data);

  let baseModelIndex = new Map();
  for (const p of ["/catalog-index.json", "/stats.json"]) {
    const catRes = await fetchJsonWithRetry(fetchImpl, `${baseRelayHttp}${p}`, {
      Accept: "application/json",
    });
    if (catRes.ok && catRes.data) {
      baseModelIndex = buildBaseModelIndex(catRes.data);
      break;
    }
  }

  // 2. Load local state (avoids re-downloading already-checked unchanged blobs)
  const rawState = readJsonOrNull(statePath);
  const state = {
    version: 1,
    updatedAt: Math.floor(Date.now() / 1000),
    checked: rawState?.checked && typeof rawState.checked === "object" ? { ...rawState.checked } : {},
    published:
      rawState?.published && typeof rawState.published === "object" ? { ...rawState.published } : {},
  };

  const existingPendingDoc = readJsonOrNull(pendingPath);
  const pendingByKey = new Map();
  if (Array.isArray(existingPendingDoc?.pending)) {
    for (const item of existingPendingDoc.pending) {
      if (item?.sha256) pendingByKey.set(item.sha256, item);
    }
  }

  // 3. Discover candidate HF model repos
  const candidateRepos = new Map(); // lower repoId -> { id, author, likes, downloads, source }

  const addRepo = (raw, source) => {
    const id = typeof raw === "string" ? raw : raw?.id || raw?.modelId;
    if (!isSafeHfRepoId(id)) return;
    const key = id.toLowerCase();
    const author = id.split("/")[0];
    const likes = typeof raw === "object" ? Number(raw?.likes) || 0 : 0;
    const downloads = typeof raw === "object" ? Number(raw?.downloads) || 0 : 0;
    const prev = candidateRepos.get(key);
    if (!prev) {
      candidateRepos.set(key, { id, author, likes, downloads, source });
    } else {
      prev.likes = Math.max(prev.likes, likes);
      prev.downloads = Math.max(prev.downloads, downloads);
    }
  };

  for (const repo of approveRepos) addRepo(repo, "approve");

  for (const author of trustedSet) {
    const url = `https://huggingface.co/api/models?author=${encodeURIComponent(author)}&sort=lastModified&direction=-1&limit=100`;
    const r = await fetchJsonWithRetry(fetchImpl, url, headers);
    if (r.ok && Array.isArray(r.data)) {
      for (const m of r.data) addRepo(m, `author:${author}`);
    } else {
      log(`warn: author listing failed for ${author} (HTTP ${r.status})`);
    }
    if (paceMs > 0) await sleep(paceMs);
  }

  for (const q of searchQueries) {
    const url = `https://huggingface.co/api/models?search=${encodeURIComponent(q)}&sort=lastModified&direction=-1&limit=50`;
    const r = await fetchJsonWithRetry(fetchImpl, url, headers);
    if (r.ok && Array.isArray(r.data)) {
      for (const m of r.data) addRepo(m, `search:${q}`);
    } else {
      log(`warn: search listing failed for "${q}" (HTTP ${r.status})`);
    }
    if (paceMs > 0) await sleep(paceMs);
  }

  // 4. Inspect candidate repo trees for small .gguf files (<= 2 MiB)
  const summary = {
    reposScanned: candidateRepos.size,
    ggufCandidates: 0,
    skippedExisting: 0,
    skippedCached: 0,
    skippedGated: 0,
    gatedRepos: [],
    rejectedNonGlp: 0,
    published: [],
    queuedPending: [],
    errors: [],
  };
  const seenGatedRepos = new Set();

  let secretKey = null;
  let pool = null;

  const ensurePublisher = async () => {
    if (publishEvent) return publishEvent;
    if (!nsec) {
      throw new Error("NF_NSEC / --nsec is required to publish trusted patches (or pass --dry-run)");
    }
    if (!secretKey) secretKey = decodeSecretKey(nsec);
    if (!pool) {
      pool = new RelayPool(relays, { timeoutMs: 15_000 });
      await pool.connect();
    }
    return async (patchInput) => {
      const ev = await createWeightPatchEvent(patchInput, secretKey);
      const res = await pool.publish(ev);
      if (!res.accepted) {
        throw new Error(`all relays rejected event ${ev.id}`);
      }
      const relaysAccepted = Array.isArray(res.results)
        ? res.results.filter((r) => r?.accepted || r?.ok).length
        : relays.length;
      return { eventId: ev.id, pubkey: ev.pubkey, relaysAccepted };
    };
  };

  try {
    for (const repo of candidateRepos.values()) {
      const treeUrl = `https://huggingface.co/api/models/${encodeURI(repo.id)}/tree/main?recursive=true`;
      const treeRes = await fetchJsonWithRetry(fetchImpl, treeUrl, headers);
      if (paceMs > 0) await sleep(paceMs);
      if (!treeRes.ok || !Array.isArray(treeRes.data)) continue;

      const ggufs = treeRes.data.filter(
        (entry) =>
          entry?.type === "file" &&
          isSafeGgufFilePath(entry.path) &&
          typeof entry.size === "number" &&
          entry.size > 0 &&
          entry.size <= MAX_GLP_PATCH_RAW_BYTES,
      );

      for (const file of ggufs) {
        summary.ggufCandidates++;
        const blobOid = (file?.lfs?.oid || file?.oid || `${file.size}`).toLowerCase();
        const cacheKey = `${repo.id.toLowerCase()}:${file.path}`;
        const isTrustedOrApproved =
          trustedSet.has(repo.author.toLowerCase()) || approvedSet.has(repo.id.toLowerCase());

        // Fast LFS SHA-256 dedupe before downloading a single byte
        if (/^[0-9a-f]{64}$/.test(blobOid) && existingSha256s.has(blobOid)) {
          summary.skippedExisting++;
          pendingByKey.delete(blobOid);
          continue;
        }

        // Skip unchanged files we already inspected & classified (unless now newly trusted/approved)
        const cached = state.checked[cacheKey];
        if (cached && cached.oid === blobOid) {
          if (cached.status === "not_glp" || cached.status === "too_large" || cached.status === "published") {
            summary.skippedCached++;
            continue;
          }
          if (cached.status === "pending" && !isTrustedOrApproved) {
            summary.skippedCached++;
            continue;
          }
        }

        // Download bounded <= 2 MiB .gguf and cryptographically verify GLP header + content_sha256
        const downloadUrl = `https://huggingface.co/${repo.id}/resolve/main/${encodeURI(file.path)}`;
        let bytes;
        try {
          bytes = await fetchBoundedBytes(fetchImpl, downloadUrl, headers, MAX_GLP_PATCH_RAW_BYTES);
        } catch (err) {
          if (err?.status === 401 || err?.status === 403) {
            summary.skippedGated++;
            if (!seenGatedRepos.has(repo.id)) {
              seenGatedRepos.add(repo.id);
              summary.gatedRepos.push(repo.id);
            }
            continue;
          }
          summary.errors.push(`${repo.id}/${file.path}: ${err.message}`);
          continue;
        }

        let inspected;
        try {
          inspected = await inspectWeightPatchBytes(bytes);
        } catch (err) {
          summary.rejectedNonGlp++;
          state.checked[cacheKey] = {
            oid: blobOid,
            status: "not_glp",
            reason: String(err.message || err).slice(0, 160),
            checkedAt: Math.floor(Date.now() / 1000),
          };
          continue;
        }

        const glp = inspected.header?.glp;
        if (inspected.header?.format !== "glp-gguf" || !glp || !glp.baseModel) {
          summary.rejectedNonGlp++;
          state.checked[cacheKey] = {
            oid: blobOid,
            status: "not_glp",
            reason: "missing glp-gguf header or baseModel",
            checkedAt: Math.floor(Date.now() / 1000),
          };
          continue;
        }

        if (inspected.zlibBytes.byteLength > MAX_GLP_PATCH_ZLIB_BYTES) {
          summary.rejectedNonGlp++;
          state.checked[cacheKey] = {
            oid: blobOid,
            status: "too_large",
            zlibSize: inspected.zlibBytes.byteLength,
            checkedAt: Math.floor(Date.now() / 1000),
          };
          continue;
        }

        // Post-download dedupe by raw sha256 OR glp.contentSha256
        const rawSha = inspected.sha256.toLowerCase();
        const contentSha = (glp.contentSha256 || glp.computedContentSha256 || "").toLowerCase();
        if (
          existingSha256s.has(rawSha) ||
          (contentSha && existingContentSha256s.has(contentSha))
        ) {
          summary.skippedExisting++;
          pendingByKey.delete(rawSha);
          state.checked[cacheKey] = {
            oid: blobOid,
            status: "published",
            sha256: rawSha,
            checkedAt: Math.floor(Date.now() / 1000),
          };
          continue;
        }

        const meta = formatPatchMetadata(repo.id, file.path, glp);
        const baseInfoHashHex = resolveBaseInfoHash(meta.baseModelId, baseModelIndex);

        if (!isTrustedOrApproved) {
          const item = {
            repoId: repo.id,
            author: repo.author,
            filePath: file.path,
            downloadUrl,
            likes: repo.likes,
            downloads: repo.downloads,
            title: meta.title,
            baseModelId: meta.baseModelId,
            baseInfoHashHex: baseInfoHashHex ?? null,
            summary: meta.summary,
            sha256: rawSha,
            contentSha256: contentSha || null,
            rawSize: inspected.safetensorsBytes.byteLength,
            zlibSize: inspected.zlibBytes.byteLength,
            glp: {
              specVersion: glp.specVersion,
              mode: glp.mode,
              hookPoint: glp.hookPoint,
              alphaDefault: glp.alphaDefault,
              hiddenSize: glp.hiddenSize,
              layerRange: glp.layerRange,
              author: glp.author,
              license: glp.license,
            },
            discoveredAt: Math.floor(Date.now() / 1000),
          };
          pendingByKey.set(rawSha, item);
          summary.queuedPending.push({
            repoId: repo.id,
            filePath: file.path,
            title: meta.title,
            sha256: rawSha,
          });
          state.checked[cacheKey] = {
            oid: blobOid,
            status: "pending",
            sha256: rawSha,
            checkedAt: Math.floor(Date.now() / 1000),
          };
          log(`queued pending (untrusted author ${repo.author}): ${repo.id}/${file.path}`);
          continue;
        }

        if (summary.published.length >= maxPublish) {
          log(`max-publish (${maxPublish}) reached; deferring ${repo.id}/${file.path} to next run`);
          continue;
        }

        if (dryRun) {
          summary.published.push({
            dryRun: true,
            repoId: repo.id,
            filePath: file.path,
            title: meta.title,
            baseModelId: meta.baseModelId,
            baseInfoHashHex: baseInfoHashHex ?? null,
            sha256: rawSha,
            rawSize: inspected.safetensorsBytes.byteLength,
            zlibSize: inspected.zlibBytes.byteLength,
          });
          existingSha256s.add(rawSha);
          if (contentSha) existingContentSha256s.add(contentSha);
          log(`[dry-run] would publish: ${meta.title} (${repo.id}/${file.path})`);
          continue;
        }

        try {
          const pub = await ensurePublisher();
          const res = await pub({
            title: meta.title,
            baseModelId: meta.baseModelId,
            baseInfoHashHex,
            summary: meta.summary,
            tags: meta.tags,
            zlibBytes: inspected.zlibBytes,
          });
          existingSha256s.add(rawSha);
          if (contentSha) existingContentSha256s.add(contentSha);
          pendingByKey.delete(rawSha);
          state.checked[cacheKey] = {
            oid: blobOid,
            status: "published",
            sha256: rawSha,
            eventId: res.eventId,
            checkedAt: Math.floor(Date.now() / 1000),
          };
          state.published[rawSha] = {
            repoId: repo.id,
            filePath: file.path,
            title: meta.title,
            baseModelId: meta.baseModelId,
            eventId: res.eventId,
            publishedAt: Math.floor(Date.now() / 1000),
          };
          summary.published.push({
            repoId: repo.id,
            filePath: file.path,
            title: meta.title,
            baseModelId: meta.baseModelId,
            baseInfoHashHex: baseInfoHashHex ?? null,
            sha256: rawSha,
            eventId: res.eventId,
            relaysAccepted: res.relaysAccepted,
          });
          log(`published: ${meta.title} -> event ${res.eventId} (${res.relaysAccepted} relays)`);
        } catch (err) {
          summary.errors.push(`publish ${repo.id}/${file.path}: ${err.message}`);
        }
      }
    }
  } finally {
    if (pool) {
      try {
        pool.close();
      } catch {
        /* ignore */
      }
    }
  }

  // Prune any pending items that are now live on relays
  for (const [sha, item] of pendingByKey.entries()) {
    if (
      existingSha256s.has(sha) ||
      (item?.contentSha256 && existingContentSha256s.has(item.contentSha256))
    ) {
      pendingByKey.delete(sha);
    }
  }

  if (!dryRun && statePath) {
    state.updatedAt = Math.floor(Date.now() / 1000);
    atomicWriteJson(statePath, state);
  }

  if (!dryRun && pendingPath) {
    const pendingList = Array.from(pendingByKey.values()).sort(
      (a, b) => (b.discoveredAt || 0) - (a.discoveredAt || 0),
    );
    atomicWriteJson(pendingPath, {
      updatedAt: Math.floor(Date.now() / 1000),
      trustedAuthors: Array.from(trustedSet),
      count: pendingList.length,
      pending: pendingList,
    });
  }

  return summary;
}

// ---------------------------------------------------------------------------
// CLI entrypoint
// ---------------------------------------------------------------------------

function argValue(name, fallback = "") {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

function argValues(name) {
  const prefix = `--${name}=`;
  return process.argv
    .filter((a) => a.startsWith(prefix))
    .flatMap((a) => a.slice(prefix.length).split(","))
    .map((s) => s.trim())
    .filter(Boolean);
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`);
}

async function main() {
  const relayHttp = argValue("relay-http", process.env.NF_RELAY_HTTP || "http://127.0.0.1:7777");
  const relaysRaw = argValue("relays", process.env.NF_RELAYS || DEFAULT_RELAYS.join(","));
  const relays = relaysRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const trustedRaw = argValue(
    "trusted-authors",
    process.env.NF_PATCH_TRUSTED_AUTHORS || DEFAULT_TRUSTED_AUTHORS.join(","),
  );
  const trustedAuthors = trustedRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const approveRepos = argValues("approve");
  const statePath = argValue("state", "/var/lib/nostrface/patch-sync-state.json");
  const pendingPath = argValue("pending", "/var/lib/nostrface/pending-patches.json");
  const maxPublish = Math.max(1, Math.min(50, Number(argValue("max-publish", "10")) || 10));
  const dryRun = hasFlag("dry-run");
  const nsec = (argValue("nsec", "") || process.env.NF_NSEC || "").trim();
  const hfToken = (process.env.HF_TOKEN || "").trim();

  const result = await syncHfPatches({
    relayHttp,
    relays,
    nsec,
    hfToken,
    trustedAuthors,
    approveRepos,
    statePath,
    pendingPath,
    maxPublish,
    dryRun,
    log: (msg) => console.error(`[sync-hf-patches] ${msg}`),
  });

  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}

const isDirectRun =
  typeof process.argv[1] === "string" &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  main().catch((err) => {
    console.error(`[sync-hf-patches] fatal: ${err?.message || err}`);
    process.exit(1);
  });
}
