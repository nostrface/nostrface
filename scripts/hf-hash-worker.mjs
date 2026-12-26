#!/usr/bin/env node
/**
 * Dedicated worker_threads file stream-hasher for NostrFace zero-disk archiver.
 *
 * Offloads HTTP Range fetching + SHA-256 + BEP-47 padded/unpadded SHA-1 pieces +
 * BEP-52 16 KiB Merkle tree hashing onto separate OS threads so multi-vCPU hosts
 * saturate all cores instead of bottlenecking on Node's single main thread.
 */

import { createHash } from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parentPort } from "node:worker_threads";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CORE_DIR = process.env.CORE_DIR || path.resolve(__dirname, "../packages/core/dist");
const { MerkleFileHasher } = await import(pathToFileURL(path.join(CORE_DIR, "merkle.js")).href);
const { padLength } = await import(pathToFileURL(path.join(CORE_DIR, "hybrid.js")).href);

function parseRetryAfterMs(res, fallbackMs = 65_000) {
  const ra = res.headers?.get?.("retry-after");
  if (!ra) return fallbackMs;
  const secs = Number(ra);
  if (Number.isFinite(secs) && secs > 0) return Math.min(310_000, Math.max(5_000, secs * 1000 + 2000));
  const dateMs = Date.parse(ra);
  if (Number.isFinite(dateMs) && dateMs > Date.now()) {
    return Math.min(310_000, Math.max(5_000, dateMs - Date.now() + 2000));
  }
  return fallbackMs;
}

function isPrivateOrReservedIp(rawIp) {
  const ip = String(rawIp || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!ip) return true;
  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice(7);
    if (net.isIPv4(mapped)) return isPrivateOrReservedIp(mapped);
    const hexParts = mapped.split(":");
    if (
      hexParts.length === 2 &&
      /^[0-9a-f]{1,4}$/.test(hexParts[0]) &&
      /^[0-9a-f]{1,4}$/.test(hexParts[1])
    ) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      return isPrivateOrReservedIp(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
    }
    return true;
  }
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    if (ip === "::" || ip === "::1") return true;
    if (ip.startsWith("fc") || ip.startsWith("fd")) return true;
    if (/^fe[89ab]/.test(ip)) return true;
    if (ip.startsWith("ff")) return true;
    return false;
  }
  return true;
}

const safeHostCache = new Map();
async function assertSafeWorkerUrl(rawUrl) {
  const u = new URL(rawUrl);
  if (u.protocol !== "https:") {
    throw new Error(`Disallowed worker fetch protocol "${u.protocol}"`);
  }
  if (u.username || u.password) {
    throw new Error("Credentials in URL are not allowed");
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error(`Blocked internal hostname "${host}"`);
  }
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) throw new Error(`Blocked private/reserved IP "${host}"`);
    return u;
  }
  const now = Date.now();
  const cached = safeHostCache.get(host);
  if (cached && now - cached < 60_000) return u;
  const addrs = await dns.lookup(host, { all: true, verbatim: true });
  if (!Array.isArray(addrs) || addrs.length === 0) {
    throw new Error(`DNS lookup returned no addresses for "${host}"`);
  }
  for (const rec of addrs) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error(`Blocked SSRF target "${host}" resolving to ${rec.address}`);
    }
  }
  if (safeHostCache.size > 512) safeHostCache.clear();
  safeHostCache.set(host, now);
  return u;
}

function headersForTarget(originUrl, targetUrl, baseHeaders) {
  const out = { ...(baseHeaders || {}) };
  try {
    if (new URL(originUrl).origin !== new URL(targetUrl).origin) {
      delete out.Authorization;
      delete out.authorization;
    }
  } catch {
    delete out.Authorization;
    delete out.authorization;
  }
  return out;
}

async function readBoundedBuffer(res, maxBytes) {
  const cl = Number(res.headers?.get?.("content-length") || "0");
  if (cl > maxBytes) {
    try {
      await res.body?.cancel?.();
    } catch {
      /* ignore */
    }
    throw new Error(`response Content-Length ${cl} exceeds chunk bound ${maxBytes}`);
  }
  if (!res.body) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  for await (const part of res.body) {
    const buf = Buffer.isBuffer(part) ? part : Buffer.from(part);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new Error(`streamed response exceeded chunk bound ${maxBytes} (upstream ignored Range)`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

/**
 * Resolve Hugging Face 302 redirect ONCE per file to the underlying signed CDN / Xet URL
 * so multi-GB Range fetches don't hit huggingface.co's rate-limited redirect tier per chunk.
 */
async function resolveDirectUrl(url, headers) {
  let cur = url;
  for (let hop = 0; hop < 5; hop++) {
    await assertSafeWorkerUrl(cur);
    let rateWaits = 0;
    while (true) {
      const res = await fetch(cur, {
        method: "HEAD",
        headers: headersForTarget(url, cur, headers),
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      });
      if (res.status === 429 && rateWaits < 5) {
        rateWaits++;
        const waitMs = parseRetryAfterMs(res, 65_000 * rateWaits);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) return cur;
        const next = new URL(loc, cur).href;
        await assertSafeWorkerUrl(next);
        cur = next;
        break;
      }
      return cur;
    }
  }
  return cur;
}

async function fetchRangeChunkWithRetries(urlState, start, end, headers) {
  const want = end - start + 1;
  const maxAcceptBytes = Math.max(want * 2, 64 * 1024 * 1024);
  let lastErr;
  let rateWaits = 0;
  let refreshedUrl = false;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      let curUrl = urlState.directUrl || urlState.originUrl;
      let res = null;
      for (let hop = 0; hop <= 4; hop++) {
        await assertSafeWorkerUrl(curUrl);
        res = await fetch(curUrl, {
          headers: { ...headersForTarget(urlState.originUrl, curUrl, headers), Range: `bytes=${start}-${end}` },
          redirect: "manual",
          signal: AbortSignal.timeout(90_000),
        });
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get("location");
          if (!loc || hop === 4) throw new Error(`Too many redirects fetching range ${start}-${end}`);
          curUrl = new URL(loc, curUrl).href;
          continue;
        }
        break;
      }
      if (res.status === 429 && rateWaits < 5) {
        rateWaits++;
        const waitMs = parseRetryAfterMs(res, 65_000) + Math.floor(Math.random() * 4000);
        await new Promise((r) => setTimeout(r, waitMs));
        attempt--; // don't burn normal error retries on transient 429 backoff
        continue;
      }
      // Signed CDN URL expired mid-file -> re-resolve once from origin URL
      if ((res.status === 401 || res.status === 403 || res.status === 410) && curUrl !== urlState.originUrl && !refreshedUrl) {
        refreshedUrl = true;
        urlState.directUrl = await resolveDirectUrl(urlState.originUrl, headers).catch(() => urlState.originUrl);
        attempt--;
        continue;
      }
      if (res.status === 206 || (res.status === 200 && start === 0)) {
        const buf = await readBoundedBuffer(res, maxAcceptBytes);
        if (buf.byteLength === want) return buf;
        if (res.status === 200 && buf.byteLength >= end + 1) {
          return buf.subarray(start, end + 1);
        }
        throw new Error(`short range chunk: got ${buf.byteLength}, want ${want}`);
      }
      throw new Error(`HTTP ${res.status} for range ${start}-${end}`);
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, Math.min(15_000, 1200 * attempt)));
    }
  }
  throw lastErr;
}

async function hashStream(iterable, pieceLength, padLast, onProgress) {
  const merkle = new MerkleFileHasher(pieceLength);
  const sha = createHash("sha256");
  const v1Pieces = [];
  let v1 = createHash("sha1");
  let v1Fill = 0;

  const feedV1 = (chunk) => {
    let off = 0;
    while (off < chunk.byteLength) {
      const n = Math.min(pieceLength - v1Fill, chunk.byteLength - off);
      v1.update(chunk.subarray(off, off + n));
      v1Fill += n;
      off += n;
      if (v1Fill === pieceLength) {
        v1Pieces.push(v1.digest());
        v1 = createHash("sha1");
        v1Fill = 0;
      }
    }
  };

  for await (const raw of iterable) {
    const chunk = raw instanceof Uint8Array ? raw : Buffer.from(raw);
    if (chunk.byteLength === 0) continue;
    merkle.update(chunk);
    sha.update(chunk);
    feedV1(chunk);
    onProgress(chunk.byteLength);
  }

  const d = merkle.digest();
  const padIfBounded = padLength(d.length, pieceLength);

  const v1PiecesUnpadded = [...v1Pieces];
  if (v1Fill > 0) {
    v1PiecesUnpadded.push(v1.copy().digest());
  }

  const v1PiecesPadded = [...v1Pieces];
  if (padIfBounded > 0) {
    const zeroChunk = Buffer.alloc(Math.min(pieceLength, 1 << 20));
    let left = padIfBounded;
    while (left > 0) {
      const slice = left >= zeroChunk.length ? zeroChunk : zeroChunk.subarray(0, left);
      v1.update(slice);
      left -= slice.length;
    }
    v1PiecesPadded.push(v1.digest());
  } else if (v1Fill > 0) {
    v1PiecesPadded.push(v1.digest());
  }

  const v1PiecesPaddedHex = Buffer.concat(v1PiecesPadded).toString("hex");
  const v1PiecesUnpaddedHex = Buffer.concat(v1PiecesUnpadded).toString("hex");
  const pad = padLast ? padIfBounded : 0;

  return {
    length: d.length,
    sha256: sha.digest("hex"),
    piecesRoot: d.piecesRoot ? d.piecesRoot.toString("hex") : null,
    v1PiecesHex: padLast ? v1PiecesPaddedHex : v1PiecesUnpaddedHex,
    v1PiecesPaddedHex,
    v1PiecesUnpaddedHex,
    pad,
  };
}

parentPort.on("message", async (msg) => {
  const { id, url, totalSize, expectedSha256, pieceLength, padLast, chunkBytes, prefetch, headers } = msg;
  try {
    const directUrl = await resolveDirectUrl(url, headers).catch(() => url);
    const urlState = { originUrl: url, directUrl };
    const totalChunks = Math.ceil(totalSize / chunkBytes);
    async function* orderedChunks() {
      const inflight = new Map();
      let launchIdx = 0;
      const launch = () => {
        while (launchIdx < totalChunks && inflight.size < prefetch) {
          const ci = launchIdx++;
          const start = ci * chunkBytes;
          const end = Math.min(totalSize - 1, start + chunkBytes - 1);
          const p = fetchRangeChunkWithRetries(urlState, start, end, headers);
          p.catch(() => {}); // prevent unhandled rejection if an earlier chunk fails first
          inflight.set(ci, p);
        }
      };
      launch();
      for (let ci = 0; ci < totalChunks; ci++) {
        const buf = await inflight.get(ci);
        inflight.delete(ci);
        launch();
        yield buf;
      }
    }

    let pendingBytes = 0;
    let lastEmit = Date.now();
    const onProgress = (n) => {
      pendingBytes += n;
      const now = Date.now();
      if (now - lastEmit >= 400) {
        parentPort.postMessage({ type: "progress", id, bytes: pendingBytes });
        pendingBytes = 0;
        lastEmit = now;
      }
    };

    const r = await hashStream(orderedChunks(), pieceLength, padLast, onProgress);
    if (pendingBytes > 0) {
      parentPort.postMessage({ type: "progress", id, bytes: pendingBytes });
    }
    if (r.length !== totalSize) {
      throw new Error(`length mismatch: ${r.length} != ${totalSize}`);
    }
    if (expectedSha256 && r.sha256 !== expectedSha256) {
      throw new Error(`upstream SHA-256 mismatch: ${r.sha256} != ${expectedSha256}`);
    }
    parentPort.postMessage({ type: "done", id, result: r });
  } catch (err) {
    parentPort.postMessage({ type: "error", id, error: err?.message || String(err) });
  }
});
