#!/usr/bin/env node
/**
 * Dedicated worker_threads file stream-hasher for NostrFace zero-disk archiver.
 *
 * Offloads HTTP Range fetching + SHA-256 + BEP-47 padded/unpadded SHA-1 pieces +
 * BEP-52 16 KiB Merkle tree hashing onto separate OS threads so multi-vCPU hosts
 * saturate all cores instead of bottlenecking on Node's single main thread.
 */

import { createHash } from "node:crypto";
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

/**
 * Resolve Hugging Face 302 redirect ONCE per file to the underlying signed CDN / Xet URL
 * so multi-GB Range fetches don't hit huggingface.co's rate-limited redirect tier per chunk.
 */
async function resolveDirectUrl(url, headers) {
  let cur = url;
  for (let hop = 0; hop < 5; hop++) {
    let rateWaits = 0;
    while (true) {
      const res = await fetch(cur, {
        method: "HEAD",
        headers,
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
        cur = new URL(loc, cur).href;
        break;
      }
      return cur;
    }
  }
  return cur;
}

async function fetchRangeChunkWithRetries(urlState, start, end, headers) {
  let lastErr;
  let rateWaits = 0;
  let refreshedUrl = false;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const targetUrl = urlState.directUrl || urlState.originUrl;
      const res = await fetch(targetUrl, {
        headers: { ...headers, Range: `bytes=${start}-${end}` },
        redirect: "follow",
        signal: AbortSignal.timeout(90_000),
      });
      if (res.status === 429 && rateWaits < 5) {
        rateWaits++;
        const waitMs = parseRetryAfterMs(res, 65_000) + Math.floor(Math.random() * 4000);
        await new Promise((r) => setTimeout(r, waitMs));
        attempt--; // don't burn normal error retries on transient 429 backoff
        continue;
      }
      // Signed CDN URL expired mid-file -> re-resolve once from origin URL
      if ((res.status === 401 || res.status === 403 || res.status === 410) && targetUrl !== urlState.originUrl && !refreshedUrl) {
        refreshedUrl = true;
        urlState.directUrl = await resolveDirectUrl(urlState.originUrl, headers).catch(() => urlState.originUrl);
        attempt--;
        continue;
      }
      if (res.status === 206 || (res.status === 200 && start === 0)) {
        const ab = await res.arrayBuffer();
        const buf = Buffer.from(ab);
        const want = end - start + 1;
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
          inflight.set(ci, fetchRangeChunkWithRetries(urlState, start, end, headers));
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
