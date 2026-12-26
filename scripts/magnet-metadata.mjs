/**
 * Pure-JS BEP-15 (UDP tracker) + BEP-3 (HTTP tracker) + BEP-10/BEP-9 (ut_metadata)
 * torrent metadata resolver and AI-payload validator for NostrFace.
 *
 * Zero native addons, zero external npm dependencies beyond Node built-ins and
 * @nostrface/core — safe for scripts/build-service-bundle.sh.
 */

import { createHash, randomBytes } from "node:crypto";
import dgram from "node:dgram";
import dns from "node:dns/promises";
import net from "node:net";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const CORE_DIR = process.env.CORE_DIR || path.join(REPO_ROOT, "packages/core/dist");

const { BencodeDict, bencode } = await import(
  pathToFileURL(path.join(CORE_DIR, "bencode.js")).href
);
const { bdecode, parseTorrentInfoDict } = await import(
  pathToFileURL(path.join(CORE_DIR, "browser/bdecode.js")).href
);
const { parseMagnet } = await import(
  pathToFileURL(path.join(CORE_DIR, "magnet-uri.js")).href
);
const { DEFAULT_TRACKERS } = await import(
  pathToFileURL(path.join(CORE_DIR, "trackers.js")).href
);

export const MAX_METADATA_BYTES = 4 * 1024 * 1024; // 4 MiB
export const METADATA_PIECE_SIZE = 16384; // 16 KiB (BEP-9)
const BT_PROTOCOL = Buffer.from("BitTorrent protocol", "ascii");
const UDP_CONNECT_MAGIC = 0x41727101980n;
const OUR_UT_METADATA_ID = 1;

// ---------------------------------------------------------------------------
// Magnet detection, anti-squatting modelId, and AI-payload anti-warez filter
// ---------------------------------------------------------------------------

export function isMagnetInput(raw) {
  return String(raw || "").trim().toLowerCase().startsWith("magnet:?");
}

/**
 * Deterministic, squat-proof NostrFace modelId for anonymous magnet submissions:
 *   magnet/<slug>-<btih8>
 * Never allows an unauthenticated magnet submitter to claim an arbitrary org/repo.
 */
export function magnetArchiveModelId(displayName, infoHashHex) {
  const shortHash = String(infoHashHex || "").toLowerCase().slice(0, 8);
  const stripped = String(displayName || "")
    .trim()
    .replace(/\.(gguf|safetensors|torrent|bin|onnx|parquet)$/i, "");
  const slug = stripped
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72)
    .replace(/-+$/, "");
  return `magnet/${slug || "release"}-${shortHash}`;
}

const BANNED_EXT_RE =
  /\.(?:mkv|mp4|avi|mov|wmv|flv|m4v|iso|img|exe|msi|dmg|pkg|apk|ipa|deb|rpm|scr|bat|cmd|vbs|ps1|lnk|srt|sub|idx|nfo)$/i;

const DIRECT_AI_EXT_RE =
  /\.(?:gguf|ggml|safetensors|mlx|onnx|parquet|arrow|jsonl|ndjson|tflite|mlmodel|ckpt|h5|keras|msgpack|npz|npy|exl2)(?:\.(?:gz|zst|bz2|xz))?$/i;

const SECONDARY_WEIGHT_EXT_RE = /\.(?:bin|pt|pth)$/i;

const AI_CONFIG_BASENAME_RE =
  /^(?:config|tokenizer|tokenizer_config|generation_config|model_index|adapter_config|params|preprocessor_config|special_tokens_map)\.json$|\.safetensors\.index\.json$/i;

/**
 * Enforce that a magnet torrent contains legitimate AI model/dataset payloads
 * and no pirated media, disc images, or executables.
 */
export function validateAiTorrentFiles(files) {
  if (!Array.isArray(files) || files.length === 0) {
    return { ok: false, reason: "Torrent metadata contains no files" };
  }

  for (const f of files) {
    const name = String(f?.name || "");
    if (BANNED_EXT_RE.test(name)) {
      const base = name.split("/").pop() || name;
      return {
        ok: false,
        reason: `Rejected non-AI media/executable file "${base}" — only AI model weights & datasets are allowed`,
      };
    }
  }

  const directAi = files.filter((f) => DIRECT_AI_EXT_RE.test(String(f?.name || "")));
  if (directAi.length > 0) {
    return { ok: true, primaryFiles: directAi };
  }

  const secondaryWeights = files.filter((f) => SECONDARY_WEIGHT_EXT_RE.test(String(f?.name || "")));
  const hasAiConfig = files.some((f) => {
    const base = String(f?.name || "").split("/").pop() || "";
    return AI_CONFIG_BASENAME_RE.test(base);
  });
  if (secondaryWeights.length > 0 && hasAiConfig) {
    return { ok: true, primaryFiles: secondaryWeights };
  }

  return {
    ok: false,
    reason:
      "No AI weight or dataset files detected (.gguf, .safetensors, .parquet, .onnx, .mlx, or .bin/.pt with config.json)",
  };
}

// ---------------------------------------------------------------------------
// IPv4 validation & compact peer decoding
// ---------------------------------------------------------------------------

function isPrivateOrInvalidIpv4(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT RFC 6598
  if (a >= 224) return true;
  return false;
}

export function isPrivateOrReservedTrackerIp(rawIp) {
  const ip = String(rawIp || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!ip) return true;
  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice(7);
    if (net.isIPv4(mapped)) return isPrivateOrInvalidIpv4(mapped);
    const hexParts = mapped.split(":");
    if (
      hexParts.length === 2 &&
      /^[0-9a-f]{1,4}$/.test(hexParts[0]) &&
      /^[0-9a-f]{1,4}$/.test(hexParts[1])
    ) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      return isPrivateOrInvalidIpv4(
        `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`,
      );
    }
    return true;
  }
  if (net.isIPv4(ip)) return isPrivateOrInvalidIpv4(ip);
  if (net.isIPv6(ip)) {
    if (ip === "::" || ip === "::1") return true;
    if (ip.startsWith("fc") || ip.startsWith("fd")) return true; // ULA fc00::/7
    if (/^fe[89ab]/.test(ip)) return true; // link-local fe80::/10
    if (ip.startsWith("ff")) return true; // multicast
    return false;
  }
  return true;
}

async function resolveSafeTrackerHost(rawHostname, { allowPrivateIps = false, ipv4Only = false } = {}) {
  const host = String(rawHostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) throw new Error("Empty tracker hostname");
  if (!allowPrivateIps && (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal"))) {
    throw new Error(`Blocked internal tracker hostname "${host}"`);
  }
  if (net.isIP(host)) {
    if (!allowPrivateIps && isPrivateOrReservedTrackerIp(host)) {
      throw new Error(`Blocked private/reserved tracker IP "${host}"`);
    }
    if (ipv4Only && !net.isIPv4(host)) {
      throw new Error(`IPv4 tracker required for UDP ("${host}")`);
    }
    return host;
  }
  const addrs = await dns.lookup(host, { all: true, verbatim: true });
  if (!Array.isArray(addrs) || addrs.length === 0) {
    throw new Error(`DNS lookup returned no addresses for "${host}"`);
  }
  if (!allowPrivateIps) {
    for (const rec of addrs) {
      if (isPrivateOrReservedTrackerIp(rec.address)) {
        throw new Error(`Blocked tracker "${host}" resolving to private/reserved IP ${rec.address}`);
      }
    }
  }
  if (ipv4Only) {
    const v4 = addrs.find((r) => net.isIPv4(r.address));
    if (!v4) throw new Error(`No IPv4 address for UDP tracker "${host}"`);
    return v4.address;
  }
  return addrs[0].address;
}

function parseCompactPeers(bytes, allowPrivateIps = false) {
  const peers = [];
  if (!(bytes instanceof Uint8Array)) return peers;
  for (let off = 0; off + 6 <= bytes.length; off += 6) {
    const host = `${bytes[off]}.${bytes[off + 1]}.${bytes[off + 2]}.${bytes[off + 3]}`;
    const port = (bytes[off + 4] << 8) | bytes[off + 5];
    if (port <= 0 || port > 65535) continue;
    if (!allowPrivateIps && isPrivateOrInvalidIpv4(host)) continue;
    peers.push({ host, port });
  }
  return peers;
}

function percentEncodeBytes(buf) {
  let out = "";
  for (const b of buf) {
    out += `%${b.toString(16).padStart(2, "0")}`;
  }
  return out;
}

// ---------------------------------------------------------------------------
// BEP-15 UDP tracker announce
// ---------------------------------------------------------------------------

export async function announceUdpTracker(
  trackerUrl,
  infoHashBuf,
  peerId,
  { timeoutMs = 4500, allowPrivateIps = false } = {},
) {
  const empty = () => ({ peers: [], seeders: 0, leechers: 0, tracker: trackerUrl });
  let u;
  try {
    u = new URL(trackerUrl);
  } catch {
    return empty();
  }
  if (u.protocol !== "udp:") return empty();
  if (u.username || u.password) return empty();
  const port = Number(u.port || "80");
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return empty();

  let address;
  try {
    address = await resolveSafeTrackerHost(u.hostname, { allowPrivateIps, ipv4Only: true });
  } catch {
    return empty();
  }

  return new Promise((resolve) => {
    const sock = dgram.createSocket("udp4");
    let settled = false;
    let stage = "connect";
    const txId = randomBytes(4).readUInt32BE(0);
    let announceTxId = 0;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        sock.close();
      } catch {
        /* ignore */
      }
      resolve(result);
    };

    const timer = setTimeout(() => finish(empty()), timeoutMs);

    sock.on("error", () => finish(empty()));

    sock.on("message", (msg) => {
      if (stage === "connect") {
        if (msg.length < 16) return;
        const action = msg.readUInt32BE(0);
        const rxTx = msg.readUInt32BE(4);
        if (action !== 0 || rxTx !== txId) return;
        const connId = msg.readBigUInt64BE(8);

        stage = "announce";
        announceTxId = randomBytes(4).readUInt32BE(0);
        const req = Buffer.alloc(98);
        req.writeBigUInt64BE(connId, 0);
        req.writeUInt32BE(1, 8); // action = announce
        req.writeUInt32BE(announceTxId, 12);
        infoHashBuf.copy(req, 16);
        peerId.copy(req, 36);
        req.writeBigUInt64BE(0n, 56); // downloaded
        req.writeBigUInt64BE(1n, 64); // left
        req.writeBigUInt64BE(0n, 72); // uploaded
        req.writeUInt32BE(0, 80); // event = none
        req.writeUInt32BE(0, 84); // IP = default
        randomBytes(4).copy(req, 88); // key
        req.writeInt32BE(50, 92); // num_want
        req.writeUInt16BE(6881, 96); // port
        sock.send(req, port, address, (err) => {
          if (err) finish(empty());
        });
      } else if (stage === "announce") {
        if (msg.length < 20) return;
        const action = msg.readUInt32BE(0);
        const rxTx = msg.readUInt32BE(4);
        if (action !== 1 || rxTx !== announceTxId) return;
        const leechers = msg.readUInt32BE(12);
        const seeders = msg.readUInt32BE(16);
        finish({
          peers: parseCompactPeers(new Uint8Array(msg.subarray(20)), allowPrivateIps),
          seeders,
          leechers,
          tracker: trackerUrl,
        });
      }
    });

    const connectReq = Buffer.alloc(16);
    connectReq.writeBigUInt64BE(UDP_CONNECT_MAGIC, 0);
    connectReq.writeUInt32BE(0, 8); // action = connect
    connectReq.writeUInt32BE(txId, 12);
    sock.send(connectReq, port, address, (err) => {
      if (err) finish(empty());
    });
  });
}

// ---------------------------------------------------------------------------
// BEP-3 HTTP/HTTPS tracker announce
// ---------------------------------------------------------------------------

export async function announceHttpTracker(
  trackerUrl,
  infoHashBuf,
  peerId,
  { timeoutMs = 4500, allowPrivateIps = false } = {},
) {
  const empty = () => ({ peers: [], seeders: 0, leechers: 0, tracker: trackerUrl });
  let u;
  try {
    u = new URL(trackerUrl);
  } catch {
    return empty();
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return empty();
  if (u.username || u.password) return empty();
  const sep = trackerUrl.includes("?") ? "&" : "?";
  let curUrl =
    `${trackerUrl}${sep}info_hash=${percentEncodeBytes(infoHashBuf)}` +
    `&peer_id=${percentEncodeBytes(peerId)}` +
    `&port=6881&uploaded=0&downloaded=0&left=1&compact=1&numwant=50`;

  try {
    let res = null;
    for (let hop = 0; hop <= 3; hop++) {
      const hopUrl = new URL(curUrl);
      if (hopUrl.protocol !== "http:" && hopUrl.protocol !== "https:") return empty();
      if (hopUrl.username || hopUrl.password) return empty();
      await resolveSafeTrackerHost(hopUrl.hostname, { allowPrivateIps });
      res = await fetch(curUrl, {
        headers: { "User-Agent": "nostrface-archiver/1.0" },
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc || hop === 3) return empty();
        curUrl = new URL(loc, curUrl).toString();
        continue;
      }
      break;
    }
    if (!res || !res.ok) return empty();
    const cl = Number(res.headers.get("content-length") || "0");
    if (cl > 2 * 1024 * 1024) return empty();
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > 2 * 1024 * 1024) return empty();
    const { value } = bdecode(buf);
    if (!value || typeof value !== "object" || Array.isArray(value) || value instanceof Uint8Array) {
      return empty();
    }
    const seeders = typeof value.complete === "number" ? Math.max(0, value.complete) : 0;
    const leechers = typeof value.incomplete === "number" ? Math.max(0, value.incomplete) : 0;
    const rawPeers = value.peers;
    let peers = [];
    if (rawPeers instanceof Uint8Array) {
      peers = parseCompactPeers(rawPeers, allowPrivateIps);
    } else if (Array.isArray(rawPeers)) {
      const dec = new TextDecoder();
      for (const p of rawPeers) {
        if (!p || typeof p !== "object" || Array.isArray(p) || p instanceof Uint8Array) continue;
        const host = p.ip instanceof Uint8Array ? dec.decode(p.ip) : "";
        const port = typeof p.port === "number" ? p.port : 0;
        if (!host || port <= 0 || port > 65535) continue;
        if (!allowPrivateIps && isPrivateOrInvalidIpv4(host)) continue;
        peers.push({ host, port });
      }
    }
    return { peers, seeders, leechers, tracker: trackerUrl };
  } catch {
    return empty();
  }
}

// ---------------------------------------------------------------------------
// BEP-10 + BEP-9 ut_metadata TCP peer exchange
// ---------------------------------------------------------------------------

function buildHandshake(infoHashBuf, peerId) {
  const buf = Buffer.alloc(68);
  buf[0] = 19;
  BT_PROTOCOL.copy(buf, 1);
  buf[25] = 0x10; // BEP-10 extension protocol bit
  infoHashBuf.copy(buf, 28);
  peerId.copy(buf, 48);
  return buf;
}

function buildExtMessage(extId, payloadBuf) {
  const frame = Buffer.alloc(6 + payloadBuf.length);
  frame.writeUInt32BE(2 + payloadBuf.length, 0);
  frame[4] = 20; // BEP-10 extended message id
  frame[5] = extId;
  payloadBuf.copy(frame, 6);
  return frame;
}

function buildExtHandshakePayload() {
  const m = new BencodeDict();
  m.set("ut_metadata", OUR_UT_METADATA_ID);
  const root = new BencodeDict();
  root.set("m", m);
  return bencode(root);
}

function buildMetadataRequestPayload(pieceIndex) {
  const d = new BencodeDict();
  d.set("msg_type", 0); // request
  d.set("piece", pieceIndex);
  return bencode(d);
}

export function fetchMetadataFromStream(
  readStream,
  writeStream,
  infoHashBuf,
  peerId,
  { timeoutMs = 10_000, expectedV2Hex = null, label = "peer", sendInitialHandshake = true, onCleanup = null } = {},
) {
  const expectedV1Hex = infoHashBuf.toString("hex").toLowerCase();

  return new Promise((resolve, reject) => {
    let settled = false;
    let handshakeDone = false;
    let peerUtMetadataId = null;
    let metadataSize = 0;
    let totalPieces = 0;
    let pieces = [];
    let receivedCount = 0;
    let rxBuf = Buffer.alloc(0);

    const cleanup = () => {
      clearTimeout(timer);
      if (onCleanup) {
        try {
          onCleanup();
        } catch {
          /* ignore */
        }
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const succeed = (infoBytes) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(infoBytes);
    };

    const timer = setTimeout(() => fail(new Error(`Peer ${label} timed out`)), timeoutMs);

    readStream.on("error", (err) => fail(err));
    writeStream.on("error", (err) => fail(err));
    readStream.on("close", () => fail(new Error(`Peer ${label} closed before metadata completed`)));

    if (sendInitialHandshake) {
      writeStream.write(buildHandshake(infoHashBuf, peerId));
    }

    readStream.on("data", (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      rxBuf = rxBuf.length === 0 ? buf : Buffer.concat([rxBuf, buf]);

      if (!handshakeDone) {
        if (rxBuf.length < 68) return;
        const hs = rxBuf.subarray(0, 68);
        rxBuf = rxBuf.subarray(68);
        if (hs[0] !== 19 || !hs.subarray(1, 20).equals(BT_PROTOCOL)) {
          return fail(new Error("Invalid BitTorrent handshake"));
        }
        if (!hs.subarray(28, 48).equals(infoHashBuf)) {
          return fail(new Error("Peer infohash mismatch"));
        }
        if ((hs[25] & 0x10) === 0) {
          return fail(new Error("Peer does not support BEP-10 extensions"));
        }
        handshakeDone = true;
        writeStream.write(buildExtMessage(0, buildExtHandshakePayload()));
      }

      // Parse length-prefixed BitTorrent wire messages
      while (rxBuf.length >= 4) {
        const msgLen = rxBuf.readUInt32BE(0);
        if (msgLen > MAX_METADATA_BYTES + 65536) {
          return fail(new Error("Oversized wire message from peer"));
        }
        if (rxBuf.length < 4 + msgLen) break;
        const body = rxBuf.subarray(4, 4 + msgLen);
        rxBuf = rxBuf.subarray(4 + msgLen);
        if (msgLen === 0) continue; // keep-alive

        const msgId = body[0];
        if (msgId !== 20 || body.length < 2) continue;

        const extId = body[1];
        const extPayload = body.subarray(2);

        if (extId === 0) {
          // Peer's BEP-10 extended handshake
          let hsDict;
          try {
            hsDict = bdecode(new Uint8Array(extPayload)).value;
          } catch {
            return fail(new Error("Malformed BEP-10 handshake"));
          }
          const m = hsDict && typeof hsDict === "object" ? hsDict.m : null;
          const utId = m && typeof m === "object" ? m.ut_metadata : null;
          const mSize = hsDict && typeof hsDict === "object" ? hsDict.metadata_size : null;
          if (typeof utId !== "number" || utId <= 0 || utId > 255) {
            return fail(new Error("Peer does not advertise ut_metadata"));
          }
          if (typeof mSize !== "number" || mSize <= 0 || mSize > MAX_METADATA_BYTES) {
            return fail(
              new Error(
                `Invalid or oversized metadata_size (${mSize ?? "missing"}, max ${MAX_METADATA_BYTES})`,
              ),
            );
          }
          peerUtMetadataId = utId;
          metadataSize = mSize;
          totalPieces = Math.ceil(metadataSize / METADATA_PIECE_SIZE);
          pieces = new Array(totalPieces).fill(null);
          receivedCount = 0;
          for (let i = 0; i < totalPieces; i++) {
            writeStream.write(buildExtMessage(peerUtMetadataId, buildMetadataRequestPayload(i)));
          }
        } else if (extId === OUR_UT_METADATA_ID && metadataSize > 0) {
          let header;
          let nextOffset;
          try {
            const decoded = bdecode(new Uint8Array(extPayload));
            header = decoded.value;
            nextOffset = decoded.nextOffset;
          } catch {
            return fail(new Error("Malformed ut_metadata response"));
          }
          const msgType = header && typeof header === "object" ? header.msg_type : -1;
          const pieceIdx = header && typeof header === "object" ? header.piece : -1;
          if (msgType === 2) {
            return fail(new Error("Peer rejected ut_metadata request"));
          }
          if (msgType !== 1) continue;
          if (!Number.isInteger(pieceIdx) || pieceIdx < 0 || pieceIdx >= totalPieces) {
            return fail(new Error(`Invalid ut_metadata piece index ${pieceIdx}`));
          }
          const dataSlice = extPayload.subarray(nextOffset);
          const expectedPieceLen =
            pieceIdx === totalPieces - 1
              ? metadataSize - pieceIdx * METADATA_PIECE_SIZE
              : METADATA_PIECE_SIZE;
          if (dataSlice.length !== expectedPieceLen) {
            return fail(
              new Error(`Unexpected ut_metadata piece length (${dataSlice.length} != ${expectedPieceLen})`),
            );
          }
          if (!pieces[pieceIdx]) {
            pieces[pieceIdx] = Buffer.from(dataSlice);
            receivedCount++;
          }
          if (receivedCount === totalPieces) {
            const infoBytes = Buffer.concat(pieces);
            const sha1Hex = createHash("sha1").update(infoBytes).digest("hex");
            if (sha1Hex !== expectedV1Hex) {
              return fail(new Error(`Metadata SHA-1 mismatch (${sha1Hex} != ${expectedV1Hex})`));
            }
            if (expectedV2Hex) {
              const sha256Hex = createHash("sha256").update(infoBytes).digest("hex");
              if (sha256Hex !== expectedV2Hex.toLowerCase()) {
                return fail(new Error(`Metadata SHA-256 mismatch (${sha256Hex} != ${expectedV2Hex})`));
              }
            }
            return succeed(infoBytes);
          }
        }
      }
    });
  });
}

export function fetchMetadataFromPeer(
  host,
  port,
  infoHashBuf,
  peerId,
  { timeoutMs = 10_000, expectedV2Hex = null } = {},
) {
  const sock = net.createConnection({ host, port });
  sock.on("connect", () => {
    sock.write(buildHandshake(infoHashBuf, peerId));
  });
  return fetchMetadataFromStream(sock, sock, infoHashBuf, peerId, {
    timeoutMs,
    expectedV2Hex,
    label: `${host}:${port}`,
    sendInitialHandshake: false,
    onCleanup: () => sock.destroy(),
  });
}

// ---------------------------------------------------------------------------
// High-level magnet metadata resolution
// ---------------------------------------------------------------------------

export async function resolveMagnetMetadata(
  magnetUri,
  { timeoutMs = 25_000, extraPeers = [], allowPrivateIps = false } = {},
) {
  const parsed = parseMagnet(magnetUri);
  if (!parsed.infoHashHex) {
    throw new Error("Magnet URI must include a BitTorrent v1 infohash (urn:btih) for BEP-9 metadata resolution");
  }
  const infoHashBuf = Buffer.from(parsed.infoHashHex, "hex");
  const peerId = Buffer.concat([Buffer.from("-NF0400-", "ascii"), randomBytes(12)]);

  const deadline = Date.now() + timeoutMs;
  const trackers = [...new Set([...parsed.trackers, ...DEFAULT_TRACKERS])].filter(
    (tr) => tr.startsWith("udp://") || tr.startsWith("http://") || tr.startsWith("https://"),
  );

  // Discover peers from trackers in parallel (skip network trackers when extraPeers are provided for local tests)
  const peerMap = new Map();
  for (const p of extraPeers) {
    peerMap.set(`${p.host}:${p.port}`, p);
  }

  let trackersQueried = 0;
  let maxSeeders = 0;
  let maxLeechers = 0;
  let bestTracker = null;
  if (peerMap.size === 0 && trackers.length > 0) {
    const selected = trackers.slice(0, 10);
    trackersQueried = selected.length;
    const trackerTimeout = Math.min(5000, Math.max(2000, Math.floor(timeoutMs * 0.3)));
    const results = await Promise.allSettled(
      selected.map((tr) =>
        tr.startsWith("udp://")
          ? announceUdpTracker(tr, infoHashBuf, peerId, { timeoutMs: trackerTimeout, allowPrivateIps })
          : announceHttpTracker(tr, infoHashBuf, peerId, { timeoutMs: trackerTimeout, allowPrivateIps }),
      ),
    );
    for (const r of results) {
      if (r.status !== "fulfilled" || !r.value) continue;
      const { peers: trPeers, seeders = 0, leechers = 0, tracker } = r.value;
      if (seeders > maxSeeders || (seeders === maxSeeders && leechers > maxLeechers)) {
        maxSeeders = seeders;
        maxLeechers = leechers;
        bestTracker = tracker || null;
      }
      for (const p of trPeers || []) {
        peerMap.set(`${p.host}:${p.port}`, p);
      }
    }
  }

  const peers = [...peerMap.values()];
  if (peers.length === 0) {
    throw new Error(
      `No active peers found on ${trackersQueried} tracker(s) for btih ${parsed.infoHashHex.slice(0, 12)} — ensure at least one seeder is online or publish directly with a .torrent file at /publish`,
    );
  }

  // Race peers in parallel batches until the first verified info dict arrives
  const BATCH_SIZE = 6;
  let peersTried = 0;
  let lastErr = null;
  let infoBytes = null;

  for (let i = 0; i < peers.length && Date.now() < deadline; i += BATCH_SIZE) {
    const batch = peers.slice(i, i + BATCH_SIZE);
    peersTried += batch.length;
    const remaining = Math.max(1500, deadline - Date.now());
    const perPeerTimeout = Math.min(9000, remaining);
    try {
      infoBytes = await Promise.any(
        batch.map((p) =>
          fetchMetadataFromPeer(p.host, p.port, infoHashBuf, peerId, {
            timeoutMs: perPeerTimeout,
            expectedV2Hex: parsed.infoHashV2Hex || null,
          }),
        ),
      );
      break;
    } catch (agg) {
      lastErr = agg?.errors?.[0] || agg;
    }
  }

  if (!infoBytes) {
    throw new Error(
      `Could not fetch BEP-9 metadata from ${peersTried} peer(s) within ${Math.round(timeoutMs / 1000)}s${lastErr?.message ? ` (${lastErr.message})` : ""}`,
    );
  }

  const info = parseTorrentInfoDict(new Uint8Array(infoBytes));
  const infoHashV1 = createHash("sha1").update(infoBytes).digest("hex");
  const infoHashV2 =
    parsed.infoHashV2Hex ||
    (info.metaVersion === 2 ? createHash("sha256").update(infoBytes).digest("hex") : null);

  return {
    parsedMagnet: parsed,
    info,
    infoBytes,
    infoHashV1,
    infoHashV2,
    peersTried,
    trackersQueried,
    swarmStats: { seeders: maxSeeders, leechers: maxLeechers, tracker: bestTracker },
  };
}

// ---------------------------------------------------------------------------
// In-memory BEP-9 ut_metadata wire-protocol self-test (zero socket binds)
// ---------------------------------------------------------------------------

export async function runInMemoryMetadataSelfTest(infoBytes) {
  const infoHashBuf = createHash("sha1").update(infoBytes).digest();
  const infoHashHex = infoHashBuf.toString("hex");
  const clientPeerId = Buffer.concat([Buffer.from("-NF0400-", "ascii"), randomBytes(12)]);
  const serverPeerId = Buffer.concat([Buffer.from("-NFMOCK-", "ascii"), randomBytes(12)]);

  const c2s = new PassThrough();
  const s2c = new PassThrough();

  let rx = Buffer.alloc(0);
  let hsDone = false;
  let clientUtId = 1;

  c2s.on("data", (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    rx = rx.length === 0 ? buf : Buffer.concat([rx, buf]);
    if (!hsDone) {
      if (rx.length < 68) return;
      rx = rx.subarray(68);
      hsDone = true;
      s2c.write(buildHandshake(infoHashBuf, serverPeerId));
      const m = new BencodeDict();
      m.set("ut_metadata", 3);
      const hs = new BencodeDict();
      hs.set("m", m);
      hs.set("metadata_size", infoBytes.length);
      s2c.write(buildExtMessage(0, bencode(hs)));
    }
    while (rx.length >= 4) {
      const len = rx.readUInt32BE(0);
      if (rx.length < 4 + len) break;
      const body = rx.subarray(4, 4 + len);
      rx = rx.subarray(4 + len);
      if (len < 2 || body[0] !== 20) continue;
      const extId = body[1];
      const payload = body.subarray(2);
      if (extId === 0) {
        const decoded = bdecode(new Uint8Array(payload)).value;
        if (decoded?.m?.ut_metadata) clientUtId = decoded.m.ut_metadata;
      } else if (extId === 3) {
        const req = bdecode(new Uint8Array(payload)).value;
        if (req?.msg_type === 0 && typeof req.piece === "number") {
          const start = req.piece * METADATA_PIECE_SIZE;
          const pieceData = infoBytes.subarray(start, Math.min(infoBytes.length, start + METADATA_PIECE_SIZE));
          const hdr = new BencodeDict();
          hdr.set("msg_type", 1);
          hdr.set("piece", req.piece);
          hdr.set("total_size", infoBytes.length);
          s2c.write(buildExtMessage(clientUtId, Buffer.concat([bencode(hdr), pieceData])));
        }
      }
    }
  });

  const gotBytes = await fetchMetadataFromStream(s2c, c2s, infoHashBuf, clientPeerId, {
    timeoutMs: 3000,
    label: "in-memory-mock",
    sendInitialHandshake: true,
    onCleanup: () => {
      c2s.destroy();
      s2c.destroy();
    },
  });
  const info = parseTorrentInfoDict(new Uint8Array(gotBytes));
  return { infoHashHex, info, infoBytes: gotBytes };
}

/**
 * Lightweight tracker-only swarm scrape (UDP BEP-15 + HTTP BEP-3 announce).
 * Queries up to `maxTrackers` trackers in parallel and returns the highest
 * reported seeder/leecher counts along with the list of responding trackers.
 */
export async function scrapeSwarmCounts(
  infoHashHex,
  extraTrackers = [],
  { timeoutMs = 4500, maxTrackers = 8, allowPrivateIps = false } = {},
) {
  const cleanHash = String(infoHashHex || "").trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(cleanHash)) {
    throw new Error("Invalid BitTorrent v1 infohash (expected 40-char hex)");
  }
  const infoHashBuf = Buffer.from(cleanHash, "hex");
  const peerId = Buffer.concat([Buffer.from("-NF0400-", "ascii"), randomBytes(12)]);
  const trackers = [...new Set([...(Array.isArray(extraTrackers) ? extraTrackers : []), ...DEFAULT_TRACKERS])]
    .filter((tr) => typeof tr === "string" && (tr.startsWith("udp://") || tr.startsWith("http://") || tr.startsWith("https://")))
    .slice(0, maxTrackers);

  const results = await Promise.allSettled(
    trackers.map((tr) =>
      tr.startsWith("udp://")
        ? announceUdpTracker(tr, infoHashBuf, peerId, { timeoutMs, allowPrivateIps })
        : announceHttpTracker(tr, infoHashBuf, peerId, { timeoutMs, allowPrivateIps }),
    ),
  );

  let maxSeeders = 0;
  let maxLeechers = 0;
  const answered = [];
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (r.status !== "fulfilled" || !r.value) continue;
    const { seeders = 0, leechers = 0, tracker } = r.value;
    answered.push(tracker || trackers[i]);
    if (seeders > maxSeeders || (seeders === maxSeeders && leechers > maxLeechers)) {
      maxSeeders = seeders;
      maxLeechers = leechers;
    }
  }

  return {
    seeders: maxSeeders,
    leechers: maxLeechers,
    trackers: answered,
    queried: trackers.length,
  };
}
