#!/usr/bin/env node
/**
 * NostrFace -> Bitcoin Persistent Layer (`oap.bitcoin-opreturn@0.6`)
 *
 * Bridges & verifies the NostrFace catalog (`kind:2003` + native OAP `kind:3420` /
 * `13420` / `33420`), builds a hybrid post-quantum signed (`Ed25519 + ML-DSA-65`)
 * `checkpoint.oap.cbor` + Canonical Packing v1.1 `.torrent` + IPFS `CARv1` bundle,
 * encodes & reference-verifies the 80-byte self-describing `OAP\x06` `OP_RETURN`
 * commitment + `BTIH` locator, and constructs / broadcasts a consensus-enforced
 * UTXO Baton transaction (`vin[0] -> prev_tip:vout[1]`, `vout[0] = OP_RETURN`,
 * `vout[1] = Baton UTXO`).
 *
 * Safe by default: runs in `--dry-run` estimation mode unless `--broadcast` is set.
 * `--broadcast` refuses to run until `--network` is set explicitly.
 *
 * Examples:
 *   # 1. Dry-run & exact live cost estimation against production NostrFace catalog:
 *   node scripts/oap-bitcoin-etch.mjs --dry-run
 *
 *   # 2. Local regtest end-to-end anchor + autonomous recovery verification:
 *   node scripts/oap-bitcoin-etch.mjs --network=regtest --broadcast --verify-recovery
 *
 *   # 3. Signet / Testnet4 / Mainnet broadcast with dedicated SegWit baton key:
 *   OAP_BTC_PRIVKEY=<wif-or-64hex> node scripts/oap-bitcoin-etch.mjs \
 *     --network=mainnet --signer=wif --state-dir=/var/lib/nostrface/oap-bitcoin \
 *     --fee-rate=2 --broadcast
 *
 *   # 4. Broadcast via local Bitcoin Core (`bitcoin-cli`) wallet:
 *   node scripts/oap-bitcoin-etch.mjs \
 *     --network=mainnet --signer=bitcoind --bitcoin-wallet=oap-baton \
 *     --state-dir=/var/lib/nostrface/oap-bitcoin --broadcast
 */

import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  brotliCompressSync,
  constants as zlibConstants,
  gzipSync,
} from "node:zlib";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const requireFromCore = createRequire(
  path.join(REPO_ROOT, "packages/core/package.json"),
);
const requireFromRelay = createRequire(
  path.join(REPO_ROOT, "server/relay/package.json"),
);

const { secp256k1 } = requireFromCore("@noble/curves/secp256k1.js");
const { sha256 } = requireFromCore("@noble/hashes/sha2.js");
const { ripemd160 } = requireFromCore("@noble/hashes/legacy.js");
const { blake3 } = requireFromCore("@noble/hashes/blake3.js");
import { DEFAULT_TRACKERS } from "../packages/core/dist/node.js";
const WebSocket = requireFromRelay("ws");

const HTTPS_SCHEME = ["https", "://"].join("");
const WSS_SCHEME = ["wss", "://"].join("");
const DUST_LIMIT_SATS = 546n;
const DEFAULT_BATON_SATS = 1000n;
const FALLBACK_BTC_USD = 44797.08;
const BROADCAST_NETWORKS = ["regtest", "signet", "testnet4", "mainnet"];
const SIGHASH_ALL = 0x01;
const RBF_SEQUENCE = 0xfffffffd;

// ---------------------------------------------------------------------------
// OAP v0.6 ("OAP\x06") 80-Byte OP_RETURN Wire Encoder & Torrent Wrapper
// ---------------------------------------------------------------------------

export function deriveOapNamespaceTag(namespace) {
  const full = namespace.startsWith("oap-ns:")
    ? namespace
    : `oap-ns:${namespace}`;
  return blake3(Buffer.from(full, "utf8")).slice(0, 8);
}

/**
 * Encodes an exact 80-byte `oap.bitcoin-opreturn@0.6` (`"OAP\x06"`) payload
 * for Mode `0x01` (`full`) or Mode `0x02` (`incremental`) with `"BTIH"` + 20B locator.
 */
export function encodeOapV06OpReturn({
  mode, // "full" | "incremental"
  domain = 0x01, // 0x01 = AI Models & Datasets
  namespace = "oap-ns:nostrface.co",
  sequence,
  itemCount,
  hashCode = 0x01, // 0x01 = blake3
  pqSigned = true,
  shardedSuperRoot = false,
  batonReset = false,
  commitmentDigestHex,
  btihHex,
}) {
  const modeByte = mode === "incremental" ? 0x02 : 0x01;
  const nsTag = deriveOapNamespaceTag(namespace);
  const digestBytes = hexToBytes(commitmentDigestHex);
  if (digestBytes.length !== 32) {
    throw new Error(`Expected 32-byte commitment digest, got ${digestBytes.length}`);
  }
  const btihBytes = hexToBytes(btihHex);
  if (btihBytes.length !== 20) {
    throw new Error(`Expected 20-byte BTIH, got ${btihBytes.length}`);
  }

  let flags = 0x02; // Bit 1: FlagHasLocator (mandatory on v0.6 modes 0x01 & 0x02)
  if (pqSigned) flags |= 0x01;
  if (shardedSuperRoot) flags |= 0x04;
  if (batonReset) flags |= 0x08;

  const buf = Buffer.alloc(80);
  buf[0] = 0x4f; // 'O'
  buf[1] = 0x41; // 'A'
  buf[2] = 0x50; // 'P'
  buf[3] = 0x06; // v0.6
  buf[4] = modeByte & 0xff;
  buf[5] = domain & 0xff;
  Buffer.from(nsTag).copy(buf, 6);
  buf.writeUInt32BE(sequence >>> 0, 14);
  const satCount = Math.min(0xffffffff, Math.max(0, Number(itemCount) || 0)) >>> 0;
  buf.writeUInt32BE(satCount, 18);
  buf[22] = hashCode & 0xff;
  buf[23] = flags & 0xff;
  Buffer.from(digestBytes).copy(buf, 24);
  buf.write("BTIH", 56, "ascii");
  Buffer.from(btihBytes).copy(buf, 60);
  return new Uint8Array(buf);
}

/**
 * Wraps canonical `info.bencode` bytes into a complete `.torrent` metainfo file
 * preserving the exact `info` dictionary byte-for-byte so `SHA-1(info) == btih`.
 */
export function encodeTorrentMetainfo(infoBytes, trackers = [], webseeds = []) {
  const chunks = [Buffer.from("d", "ascii")];
  const pushStr = (s) => {
    const b = Buffer.from(s, "utf8");
    chunks.push(Buffer.from(`${b.length}:`, "ascii"), b);
  };
  if (trackers.length > 0) {
    pushStr("announce");
    pushStr(trackers[0]);
    pushStr("announce-list");
    chunks.push(Buffer.from("l", "ascii"));
    for (const tr of trackers) {
      chunks.push(Buffer.from("l", "ascii"));
      pushStr(tr);
      chunks.push(Buffer.from("e", "ascii"));
    }
    chunks.push(Buffer.from("e", "ascii"));
  }
  // Lexicographical root key order: "announce" < "announce-list" < "info" < "url-list"
  pushStr("info");
  chunks.push(Buffer.from(infoBytes));
  if (webseeds.length > 0) {
    pushStr("url-list");
    chunks.push(Buffer.from("l", "ascii"));
    for (const ws of webseeds) pushStr(ws);
    chunks.push(Buffer.from("e", "ascii"));
  }
  chunks.push(Buffer.from("e", "ascii"));
  return Buffer.concat(chunks);
}

const MAX_LINEAGE_HISTORY = 25;

/**
 * Build the public, secret-free `lineage-state.json` document served by
 * `nf-relay` (`GET /oap-lineage.json`) and rendered by `/persistence`.
 * Preserves the sequence-0 Genesis entry across arbitrarily long histories.
 */
export function buildPublicLineageState({
  prevLineage = null,
  network,
  namespace = "oap-ns:nostrface.co",
  checkpoint,
  opReturnHex,
  prevAnchorTxid = "",
  batonReset = false,
  broadcastResult,
  updatedAt = new Date().toISOString(),
}) {
  const fullNamespace = namespace.startsWith("oap-ns:")
    ? namespace
    : `oap-ns:${namespace}`;
  const namespaceHex = bytesToHex(deriveOapNamespaceTag(fullNamespace));
  const seq = Number(checkpoint.sequence);
  const txid = String(broadcastResult?.txid ?? "").trim().toLowerCase();
  const prevTxid = prevAnchorTxid
    ? String(prevAnchorTxid).trim().toLowerCase()
    : null;

  const entry = {
    sequence: seq,
    mode: String(checkpoint.mode ?? (seq === 0 ? "full" : "incremental")),
    txid,
    prevAnchorTxid: prevTxid,
    batonVout: 1,
    batonReset: Boolean(batonReset),
    checkpointId: String(checkpoint.checkpointId ?? checkpoint.checkpoint_id ?? ""),
    btih: String(checkpoint.btih ?? "").trim().toLowerCase(),
    ipfsCarRootCid: checkpoint.ipfsCarRootCid ?? checkpoint.ipfs_car_root_cid ?? null,
    itemCount: Number(checkpoint.itemCountField ?? checkpoint.item_count ?? 0),
    activeCatalogObjects: Number(checkpoint.activeCatalogObjects ?? 0),
    cborBytes: Number(checkpoint.cborBytes ?? 0),
    catalogSuperRootBlake3: String(
      checkpoint.catalogSuperRootBlake3 ?? checkpoint.catalog_super_root_blake3 ?? "",
    ),
    commitmentDigestBlake3: String(
      checkpoint.commitmentDigestBlake3 ?? checkpoint.commitment_digest_blake3 ?? "",
    ),
    opReturnHex: String(opReturnHex ?? "").trim().toLowerCase(),
    anchoredAt: updatedAt,
  };

  const bySeq = new Map();
  if (Array.isArray(prevLineage?.history)) {
    for (const h of prevLineage.history) {
      if (h && Number.isInteger(Number(h.sequence)) && Number(h.sequence) >= 0) {
        bySeq.set(Number(h.sequence), h);
      }
    }
  }
  bySeq.set(seq, entry);

  const sortedDesc = [...bySeq.values()].sort(
    (a, b) => Number(b.sequence) - Number(a.sequence),
  );
  const genesisEntry = bySeq.get(0) ?? null;
  let history = sortedDesc.slice(0, MAX_LINEAGE_HISTORY);
  if (
    genesisEntry &&
    !history.some((h) => Number(h.sequence) === 0)
  ) {
    history = [...sortedDesc.slice(0, MAX_LINEAGE_HISTORY - 1), genesisEntry];
  }

  const genesisTxid =
    seq === 0
      ? txid
      : String(prevLineage?.genesisTxid ?? genesisEntry?.txid ?? txid)
          .trim()
          .toLowerCase();
  const genesisBtih =
    seq === 0
      ? entry.btih
      : prevLineage?.genesisBtih ?? genesisEntry?.btih ?? null;
  const genesisCheckpointId =
    seq === 0
      ? entry.checkpointId
      : prevLineage?.genesisCheckpointId ?? genesisEntry?.checkpointId ?? null;
  const genesisAnchoredAt =
    seq === 0
      ? updatedAt
      : prevLineage?.genesisAnchoredAt ?? genesisEntry?.anchoredAt ?? null;

  return {
    schema: "oap.bitcoin-lineage@0.6",
    status: "active",
    network,
    namespace: fullNamespace,
    namespaceHex,
    authorityId: String(checkpoint.authorityId ?? checkpoint.authority_id ?? ""),
    genesisTxid,
    genesisBtih,
    genesisCheckpointId,
    genesisAnchoredAt,
    latestSequence: seq,
    latestMode: entry.mode,
    latestCheckpointId: entry.checkpointId,
    latestTxid: txid,
    latestBtih: entry.btih,
    latestBtmh: checkpoint.btmh ?? null,
    latestMagnetUri: checkpoint.magnetUri ?? checkpoint.magnet_uri ?? null,
    latestIpfsCarRootCid: entry.ipfsCarRootCid,
    prevAnchorTxid: prevTxid,
    batonVout: 1,
    batonReset: Boolean(batonReset),
    activeCatalogObjects: entry.activeCatalogObjects,
    itemCount: entry.itemCount,
    cborBytes: entry.cborBytes,
    catalogSuperRootBlake3: entry.catalogSuperRootBlake3,
    catalogSuperRootSha3_256: String(
      checkpoint.catalogSuperRootSha3_256 ?? checkpoint.catalog_super_root_sha3_256 ?? "",
    ),
    commitmentDigestBlake3: entry.commitmentDigestBlake3,
    opReturnHex: entry.opReturnHex,
    updatedAt,
    history,
  };
}

// ---------------------------------------------------------------------------
// Bech32 (BIP-173 SegWit v0) & Base58Check (WIF) primitives
// ---------------------------------------------------------------------------

const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function dsha256(bytes) {
  return sha256(sha256(bytes));
}

export function hexToBytes(hex) {
  const clean = hex.trim().toLowerCase();
  if (clean.length % 2 !== 0 || !/^[0-9a-f]*$/.test(clean)) {
    throw new Error(`Invalid hex string (len=${clean.length})`);
  }
  return Uint8Array.from(Buffer.from(clean, "hex"));
}

export function bytesToHex(bytes) {
  return Buffer.from(bytes).toString("hex");
}

export function reverseBytes(bytes) {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    out[i] = bytes[bytes.length - 1 - i];
  }
  return out;
}

/** Convert a BTC decimal (string or JSON number) into an integer satoshi count. */
export function btcToSats(amount) {
  const text = typeof amount === "string" ? amount.trim() : Number(amount).toFixed(8);
  const neg = text.startsWith("-");
  const raw = neg ? text.slice(1) : text;
  if (!/^\d+(\.\d+)?$/.test(raw)) {
    throw new Error(`Invalid BTC amount: ${amount}`);
  }
  const [whole, frac = ""] = raw.split(".");
  if (frac.length > 8) {
    throw new Error(`BTC amount has more than 8 decimals: ${amount}`);
  }
  const sats =
    BigInt(whole) * 100_000_000n + BigInt((frac + "00000000").slice(0, 8));
  return neg ? -sats : sats;
}

/** Exact 8-decimal BTC string. Bitcoin Core accepts this as an amount. */
export function satsToBtcString(sats) {
  const n = BigInt(sats);
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const whole = abs / 100_000_000n;
  const frac = (abs % 100_000_000n).toString().padStart(8, "0");
  return `${neg ? "-" : ""}${whole.toString()}.${frac}`;
}

function bech32Polymod(values) {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((top >> i) & 1) chk ^= GEN[i];
    }
  }
  return chk;
}

function bech32HrpExpand(hrp) {
  const out = [];
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
  return out;
}

function convertBits(data, fromBits, toBits, pad) {
  let acc = 0;
  let bits = 0;
  const ret = [];
  const maxv = (1 << toBits) - 1;
  for (const value of data) {
    if (value < 0 || value >> fromBits !== 0) {
      throw new Error("convertBits: invalid value");
    }
    acc = (acc << fromBits) | value;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      ret.push((acc >> bits) & maxv);
    }
  }
  if (pad) {
    if (bits > 0) ret.push((acc << (toBits - bits)) & maxv);
  } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxv) !== 0) {
    throw new Error("convertBits: invalid zero padding");
  }
  return ret;
}

export function networkBech32Hrp(network) {
  switch (network) {
    case "mainnet":
      return "bc";
    case "testnet4":
    case "signet":
      return "tb";
    case "regtest":
      return "bcrt";
    default:
      throw new Error(`Unsupported Bitcoin network: ${network}`);
  }
}

export function encodeSegwitAddress(hrp, witnessVersion, witnessProgram) {
  const words = [witnessVersion, ...convertBits(witnessProgram, 8, 5, true)];
  const polymodConst = witnessVersion === 0 ? 1 : 0x2bc830a3;
  const values = [...bech32HrpExpand(hrp), ...words, 0, 0, 0, 0, 0, 0];
  const mod = bech32Polymod(values) ^ polymodConst;
  const checksum = [];
  for (let p = 0; p < 6; p++) {
    checksum.push((mod >> (5 * (5 - p))) & 31);
  }
  return (
    hrp +
    "1" +
    [...words, ...checksum].map((d) => BECH32_CHARSET[d]).join("")
  );
}

export function decodeSegwitAddress(addr) {
  const lower = addr.trim().toLowerCase();
  const pos = lower.lastIndexOf("1");
  if (pos < 1 || pos + 7 > lower.length) {
    throw new Error(`Invalid SegWit address: ${addr}`);
  }
  const hrp = lower.slice(0, pos);
  const data = [];
  for (let i = pos + 1; i < lower.length; i++) {
    const d = BECH32_CHARSET.indexOf(lower[i]);
    if (d === -1) throw new Error(`Invalid Bech32 character in ${addr}`);
    data.push(d);
  }
  const witnessVersion = data[0];
  const expectedConst = witnessVersion === 0 ? 1 : 0x2bc830a3;
  if (bech32Polymod([...bech32HrpExpand(hrp), ...data]) !== expectedConst) {
    throw new Error(`Invalid Bech32 checksum in ${addr}`);
  }
  const program = Uint8Array.from(
    convertBits(data.slice(1, -6), 5, 8, false),
  );
  if (program.length < 2 || program.length > 40) {
    throw new Error(`Invalid witness program length: ${program.length}`);
  }
  if (witnessVersion === 0 && program.length !== 20 && program.length !== 32) {
    throw new Error(`Invalid v0 witness program length: ${program.length}`);
  }
  return { hrp, witnessVersion, program };
}

export function addressToScriptPubKey(addr, expectedNetwork) {
  const { hrp, witnessVersion, program } = decodeSegwitAddress(addr);
  if (expectedNetwork) {
    const wantHrp = networkBech32Hrp(expectedNetwork);
    if (hrp !== wantHrp) {
      throw new Error(
        `Address HRP "${hrp}" does not match network ${expectedNetwork} ("${wantHrp}")`,
      );
    }
  }
  const opVer = witnessVersion === 0 ? 0x00 : 0x50 + witnessVersion;
  const out = new Uint8Array(2 + program.length);
  out[0] = opVer;
  out[1] = program.length;
  out.set(program, 2);
  return out;
}

function base58Decode(str) {
  let num = 0n;
  for (const ch of str) {
    const idx = BASE58_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error("Invalid Base58 character");
    num = num * 58n + BigInt(idx);
  }
  const bytes = [];
  while (num > 0n) {
    bytes.push(Number(num & 0xffn));
    num >>= 8n;
  }
  bytes.reverse();
  let leadingZeros = 0;
  for (const ch of str) {
    if (ch === "1") leadingZeros++;
    else break;
  }
  const out = new Uint8Array(leadingZeros + bytes.length);
  out.set(bytes, leadingZeros);
  return out;
}

export function decodeBitcoinPrivateKey(rawKey, network = "mainnet") {
  const trimmed = rawKey.trim();
  if (/^[0-9a-f]{64}$/i.test(trimmed)) {
    const priv = hexToBytes(trimmed);
    const pub = secp256k1.getPublicKey(priv, true);
    const pkh = ripemd160(sha256(pub));
    const hrp = networkBech32Hrp(network);
    const address = encodeSegwitAddress(hrp, 0, pkh);
    const scriptPubKey = new Uint8Array(22);
    scriptPubKey[0] = 0x00;
    scriptPubKey[1] = 0x14;
    scriptPubKey.set(pkh, 2);
    return { privKey: priv, pubKey: pub, pubKeyHash: pkh, address, scriptPubKey };
  }

  const decoded = base58Decode(trimmed);
  if (decoded.length !== 37 && decoded.length !== 38) {
    throw new Error("Invalid WIF key length");
  }
  const payload = decoded.slice(0, -4);
  const checksum = decoded.slice(-4);
  const wantCheck = dsha256(payload).slice(0, 4);
  for (let i = 0; i < 4; i++) {
    if (checksum[i] !== wantCheck[i]) {
      throw new Error("Invalid WIF checksum");
    }
  }
  const prefix = payload[0];
  if (network === "mainnet" && prefix !== 0x80) {
    throw new Error("WIF prefix is not mainnet (0x80)");
  }
  if (network !== "mainnet" && prefix !== 0xef && prefix !== 0x80) {
    throw new Error(`Unexpected WIF prefix 0x${prefix.toString(16)}`);
  }
  if (payload.length === 34 && payload[33] !== 0x01) {
    throw new Error("Invalid WIF compression flag");
  }
  if (payload.length === 33) {
    throw new Error("Uncompressed WIF keys cannot be used for SegWit P2WPKH");
  }
  const priv = payload.slice(1, 33);
  return decodeBitcoinPrivateKey(bytesToHex(priv), network);
}

// ---------------------------------------------------------------------------
// Consensus-exact Bitcoin SegWit v0 (BIP-141 / BIP-143) Baton Tx Builder
// ---------------------------------------------------------------------------

export function encodeOpReturnScript(payloadBytes) {
  if (payloadBytes.length < 56 || payloadBytes.length > 80) {
    throw new Error(
      `OAP OP_RETURN payload must be 56..80 bytes (got ${payloadBytes.length})`,
    );
  }
  if (payloadBytes.length <= 75) {
    const out = new Uint8Array(2 + payloadBytes.length);
    out[0] = 0x6a; // OP_RETURN
    out[1] = payloadBytes.length;
    out.set(payloadBytes, 2);
    return out;
  }
  const out = new Uint8Array(3 + payloadBytes.length);
  out[0] = 0x6a; // OP_RETURN
  out[1] = 0x4c; // OP_PUSHDATA1 (mandatory for 76..80 byte pushes!)
  out[2] = payloadBytes.length;
  out.set(payloadBytes, 3);
  return out;
}

function encodeVarInt(n) {
  if (n < 0xfd) return Uint8Array.of(n);
  if (n <= 0xffff) {
    const b = Buffer.alloc(3);
    b[0] = 0xfd;
    b.writeUInt16LE(n, 1);
    return new Uint8Array(b);
  }
  if (n <= 0xffffffff) {
    const b = Buffer.alloc(5);
    b[0] = 0xfe;
    b.writeUInt32LE(n, 1);
    return new Uint8Array(b);
  }
  const b = Buffer.alloc(9);
  b[0] = 0xff;
  b.writeBigUInt64LE(BigInt(n), 1);
  return new Uint8Array(b);
}

function u32LE(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0, 0);
  return new Uint8Array(b);
}

function u64LE(n) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n), 0);
  return new Uint8Array(b);
}

function concatBytes(...chunks) {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function serializeOutputs(outputs) {
  const parts = [];
  for (const out of outputs) {
    parts.push(
      u64LE(out.valueSats),
      encodeVarInt(out.scriptPubKey.length),
      out.scriptPubKey,
    );
  }
  return concatBytes(...parts);
}

/**
 * Upper-bound per-input base & witness byte footprint by UTXO `scriptPubKey` hex.
 * Defaults to native SegWit v0 P2WPKH (41 base + 108 witness = 68 vB) when omitted;
 * uses conservative upper bounds for Taproot P2TR, nested P2SH-P2WPKH, P2WSH, and legacy P2PKH.
 */
export function classifyInputWeight(scriptPubKeyHex = "") {
  const spk = String(scriptPubKeyHex ?? "").trim().toLowerCase();
  if (!spk || (/^0014[0-9a-f]{40}$/.test(spk))) {
    return { kind: "p2wpkh", baseBytes: 41, witnessBytes: 108 };
  }
  if (/^5120[0-9a-f]{64}$/.test(spk)) {
    return { kind: "p2tr", baseBytes: 41, witnessBytes: 67 };
  }
  if (/^a914[0-9a-f]{40}87$/.test(spk)) {
    return { kind: "p2sh-p2wpkh", baseBytes: 64, witnessBytes: 108 };
  }
  if (/^0020[0-9a-f]{64}$/.test(spk)) {
    return { kind: "p2wsh", baseBytes: 41, witnessBytes: 220 };
  }
  if (/^76a914[0-9a-f]{40}88ac$/.test(spk)) {
    return { kind: "p2pkh", baseBytes: 148, witnessBytes: 0 };
  }
  return { kind: "unknown", baseBytes: 148, witnessBytes: 0 };
}

/**
 * Resolve exact `scriptPubKey` byte length for a SegWit/Taproot (Bech32/Bech32m) or
 * Base58Check destination address (22 for P2WPKH, 34 for P2TR/P2WSH, 25 for P2PKH, 23 for P2SH).
 */
export function outputScriptLenForAddress(
  addr,
  expectedNetwork = "",
  fallbackLen = 22,
) {
  const trimmed = String(addr ?? "").trim();
  if (!trimmed) return fallbackLen;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("bc1") ||
    lower.startsWith("tb1") ||
    lower.startsWith("bcrt1")
  ) {
    return addressToScriptPubKey(trimmed, expectedNetwork || undefined).length;
  }
  const decoded = base58Decode(trimmed);
  if (decoded.length !== 25) {
    throw new Error(`Unsupported Bitcoin address format: ${addr}`);
  }
  const payload = decoded.slice(0, 21);
  const checksum = decoded.slice(21);
  const want = dsha256(payload).slice(0, 4);
  for (let i = 0; i < 4; i++) {
    if (checksum[i] !== want[i]) {
      throw new Error(`Invalid Base58Check address checksum: ${addr}`);
    }
  }
  const ver = payload[0];
  if (expectedNetwork === "mainnet" && ver !== 0x00 && ver !== 0x05) {
    throw new Error(`Base58 address ${addr} is not a mainnet address`);
  }
  if (expectedNetwork && expectedNetwork !== "mainnet" && ver !== 0x6f && ver !== 0xc4) {
    throw new Error(`Base58 address ${addr} does not match ${expectedNetwork}`);
  }
  if (ver === 0x00 || ver === 0x6f) return 25; // P2PKH
  if (ver === 0x05 || ver === 0xc4) return 23; // P2SH
  throw new Error(`Unsupported Base58 address version 0x${ver.toString(16)}`);
}

/**
 * Estimate exact upper-bound Bitcoin transaction virtual size (`vBytes`).
 * Accepts per-input `inputs` (`[{ scriptPubKey? }]`) when mixed script types may be
 * present (e.g. `bitcoind` descriptor wallets), or `inputCount` P2WPKH inputs.
 */
export function estimateAnchorTxVBytes({
  inputCount = 1,
  inputs = null,
  opReturnPayloadLen = 80,
  hasChangeOutput = false,
  batonScriptLen = 22,
  changeScriptLen = 22,
} = {}) {
  const opScriptLen =
    opReturnPayloadLen <= 75 ? 2 + opReturnPayloadLen : 3 + opReturnPayloadLen;
  const resolvedInputs =
    Array.isArray(inputs) && inputs.length > 0
      ? inputs.map((inp) => classifyInputWeight(inp?.scriptPubKey))
      : Array.from({ length: inputCount }, () => classifyInputWeight(""));

  const inputsBase = resolvedInputs.reduce((s, w) => s + w.baseBytes, 0);
  const inputsWitness = resolvedInputs.reduce((s, w) => s + w.witnessBytes, 0);
  const outputsBase =
    8 +
    1 +
    opScriptLen +
    (8 + 1 + batonScriptLen) +
    (hasChangeOutput ? 8 + 1 + changeScriptLen : 0);
  const baseBytes =
    4 + // version
    encodeVarInt(resolvedInputs.length).length +
    inputsBase +
    encodeVarInt(hasChangeOutput ? 3 : 2).length +
    outputsBase +
    4; // locktime
  const witnessBytes = inputsWitness > 0 ? 2 + inputsWitness : 0;
  const weight = baseBytes * 4 + witnessBytes;
  return {
    baseBytes,
    witnessBytes,
    weight,
    vsize: Math.ceil(weight / 4),
  };
}

/**
 * Pick UTXO inputs for an anchor.
 * Chained checkpoints must spend `prevAnchorTxid:1` first (`vin[0]`).
 * Accounts for per-input `scriptPubKey` weight and `batonScriptLen`.
 */
export function selectAnchorInputs({
  utxos,
  prevAnchorTxid = "",
  batonReset = false,
  rollingBaton = true,
  fixedBatonSats = DEFAULT_BATON_SATS,
  feeRateSatPerVb,
  opReturnPayloadLen = 80,
  batonScriptLen = 22,
  changeScriptLen = 22,
  walletHint = "",
}) {
  const rows = (Array.isArray(utxos) ? utxos : []).map((u) => ({
    txid: String(u.txid ?? ""),
    vout: Number(u.vout),
    valueSats: BigInt(u.valueSats ?? u.value),
    scriptPubKey: u.scriptPubKey ? String(u.scriptPubKey) : "",
    confirmed:
      u.confirmed !== undefined
        ? Boolean(u.confirmed)
        : u.status && typeof u.status.confirmed === "boolean"
          ? u.status.confirmed
          : true,
  }));
  const selected = [];
  if (prevAnchorTxid && !batonReset) {
    const batonUtxo = rows.find(
      (u) =>
        u.txid.toLowerCase() === String(prevAnchorTxid).toLowerCase() &&
        u.vout === 1,
    );
    if (!batonUtxo) {
      const where = walletHint ? ` in ${walletHint} UTXO set` : "";
      throw new Error(
        `Required Baton UTXO ${prevAnchorTxid}:1 not found${where} (pass --baton-reset only for emergency fee-wallet rotation)`,
      );
    }
    selected.push({
      txid: batonUtxo.txid,
      vout: 1,
      valueSats: batonUtxo.valueSats,
      ...(batonUtxo.scriptPubKey ? { scriptPubKey: batonUtxo.scriptPubKey } : {}),
    });
  }

  const others = rows
    .filter(
      (u) =>
        !(
          selected.length > 0 &&
          u.txid.toLowerCase() === selected[0].txid.toLowerCase() &&
          u.vout === selected[0].vout
        ),
    )
    .sort((a, b) => {
      if (a.confirmed !== b.confirmed) return a.confirmed ? -1 : 1;
      if (a.valueSats === b.valueSats) return 0;
      return a.valueSats > b.valueSats ? -1 : 1;
    });

  const targetOut = rollingBaton ? DUST_LIMIT_SATS : BigInt(fixedBatonSats);
  for (const cand of others) {
    if (selected.length > 0) {
      const curSum = selected.reduce((sum, inp) => sum + inp.valueSats, 0n);
      const est = estimateAnchorTxVBytes({
        inputs: selected,
        opReturnPayloadLen,
        hasChangeOutput: !rollingBaton,
        batonScriptLen,
        changeScriptLen,
      });
      const minNeeded =
        targetOut + BigInt(Math.ceil(est.vsize * Number(feeRateSatPerVb)));
      if (curSum >= minNeeded) break;
    }
    selected.push({
      txid: cand.txid,
      vout: cand.vout,
      valueSats: cand.valueSats,
      ...(cand.scriptPubKey ? { scriptPubKey: cand.scriptPubKey } : {}),
    });
  }

  if (selected.length === 0) {
    throw new Error(
      walletHint
        ? `No UTXOs found on this network for baton wallet ${walletHint}`
        : "No UTXOs available for the anchor transaction",
    );
  }

  const totalIn = selected.reduce((sum, inp) => sum + inp.valueSats, 0n);
  const estNoChange = estimateAnchorTxVBytes({
    inputs: selected,
    opReturnPayloadLen,
    hasChangeOutput: false,
    batonScriptLen,
  });
  const feeNoChange = BigInt(
    Math.ceil(estNoChange.vsize * Number(feeRateSatPerVb)),
  );
  if (totalIn < targetOut + feeNoChange) {
    throw new Error(
      `Insufficient input sats (${totalIn}) for ${rollingBaton ? "dust baton" : "fixed baton"} (${targetOut}) + fee (${feeNoChange})`,
    );
  }
  return selected;
}

/**
 * Rolling baton: one OP_RETURN plus a single vout that receives every sat
 * above the fee. There is no change output, so the next checkpoint can spend vout[1].
 */
export function planRollingBatonTx({
  inputs,
  opReturnHex,
  batonAddress,
  network = "",
  batonScriptLen,
  feeRateSatPerVb,
}) {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new Error("At least one UTXO input is required");
  }
  if (opReturnHex.length % 2 !== 0) {
    throw new Error("opReturnHex must be even-length hex");
  }
  const resolvedBatonScriptLen =
    batonScriptLen ?? outputScriptLenForAddress(batonAddress, network, 22);
  const totalIn = inputs.reduce((sum, inp) => sum + BigInt(inp.valueSats), 0n);
  const est = estimateAnchorTxVBytes({
    inputs,
    opReturnPayloadLen: opReturnHex.length / 2,
    hasChangeOutput: false,
    batonScriptLen: resolvedBatonScriptLen,
  });
  const feeSats = BigInt(Math.ceil(est.vsize * Number(feeRateSatPerVb)));
  const batonOutSats = totalIn - feeSats;
  if (batonOutSats < DUST_LIMIT_SATS) {
    throw new Error(
      `Insufficient input sats (${totalIn}) for fee (${feeSats}) + dust baton (${DUST_LIMIT_SATS})`,
    );
  }
  return {
    inputs: inputs.map((inp) => ({ txid: inp.txid, vout: inp.vout })),
    outputs: [
      { data: opReturnHex },
      { [batonAddress]: satsToBtcString(batonOutSats) },
    ],
    feeSats,
    batonOutSats,
    vsize: est.vsize,
  };
}

/**
 * Build and BIP-143-sign a native SegWit v0 (P2WPKH) OAP anchor transaction:
 *   - vin[0]: previous baton UTXO (`prev_anchor_txid:1`) when chaining, or first wallet UTXO on genesis/reset
 *   - vin[1..k]: optional top-up wallet UTXOs
 *   - vout[0]: 0-sat `OP_RETURN <56..80B OAP\x06 payload>`
 *   - vout[1]: spendable Baton UTXO (`>= 546 sats`)
 *   - vout[2]: optional change output (`>= 546 sats`) when not rolling full balance into vout[1]
 */
export function buildAndSignSegwitAnchorTx({
  inputs,
  opReturnPayload,
  batonScriptPubKey,
  changeScriptPubKey,
  feeRateSatPerVb,
  rollingBaton = true,
  fixedBatonSats = DEFAULT_BATON_SATS,
  walletKey,
}) {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new Error("At least one UTXO input is required");
  }
  if (!(opReturnPayload instanceof Uint8Array)) {
    throw new Error("opReturnPayload must be Uint8Array");
  }
  const opScript = encodeOpReturnScript(opReturnPayload);
  const totalIn = inputs.reduce((acc, u) => acc + BigInt(u.valueSats), 0n);

  const estNoChange = estimateAnchorTxVBytes({
    inputCount: inputs.length,
    opReturnPayloadLen: opReturnPayload.length,
    hasChangeOutput: false,
    batonScriptLen: batonScriptPubKey.length,
  });
  const feeNoChange = BigInt(Math.ceil(estNoChange.vsize * feeRateSatPerVb));

  const outputs = [{ valueSats: 0n, scriptPubKey: opScript }];
  let actualFeeSats = feeNoChange;

  if (rollingBaton) {
    const nextBaton = totalIn - feeNoChange;
    if (nextBaton < DUST_LIMIT_SATS) {
      throw new Error(
        `Insufficient input sats (${totalIn}) for fee (${feeNoChange}) + dust baton (${DUST_LIMIT_SATS})`,
      );
    }
    outputs.push({ valueSats: nextBaton, scriptPubKey: batonScriptPubKey });
  } else {
    const targetBaton = BigInt(fixedBatonSats);
    if (targetBaton < DUST_LIMIT_SATS) {
      throw new Error(`fixedBatonSats (${targetBaton}) < dust (${DUST_LIMIT_SATS})`);
    }
    const chgScript = changeScriptPubKey ?? batonScriptPubKey;
    const estWithChange = estimateAnchorTxVBytes({
      inputCount: inputs.length,
      opReturnPayloadLen: opReturnPayload.length,
      hasChangeOutput: true,
      batonScriptLen: batonScriptPubKey.length,
      changeScriptLen: chgScript.length,
    });
    const feeWithChange = BigInt(Math.ceil(estWithChange.vsize * feeRateSatPerVb));
    const potentialChange = totalIn - targetBaton - feeWithChange;

    if (potentialChange >= DUST_LIMIT_SATS) {
      outputs.push({ valueSats: targetBaton, scriptPubKey: batonScriptPubKey });
      outputs.push({ valueSats: potentialChange, scriptPubKey: chgScript });
      actualFeeSats = feeWithChange;
    } else {
      const rem = totalIn - targetBaton;
      if (rem < feeNoChange) {
        throw new Error(
          `Insufficient input sats (${totalIn}) for baton (${targetBaton}) + fee (${feeNoChange})`,
        );
      }
      outputs.push({ valueSats: targetBaton, scriptPubKey: batonScriptPubKey });
      actualFeeSats = rem;
    }
  }

  const versionBytes = u32LE(2);
  const locktimeBytes = u32LE(0);

  const parsedInputs = inputs.map((inp) => ({
    txidHex: inp.txid.trim().toLowerCase(),
    txidLE: reverseBytes(hexToBytes(inp.txid)),
    vout: inp.vout >>> 0,
    valueSats: BigInt(inp.valueSats),
    sequence: inp.sequence ?? RBF_SEQUENCE,
  }));

  const prevoutsConcat = concatBytes(
    ...parsedInputs.map((i) => concatBytes(i.txidLE, u32LE(i.vout))),
  );
  const seqConcat = concatBytes(
    ...parsedInputs.map((i) => u32LE(i.sequence)),
  );
  const rawOutputsBytes = serializeOutputs(outputs);

  const hashPrevouts = dsha256(prevoutsConcat);
  const hashSequence = dsha256(seqConcat);
  const hashOutputs = dsha256(rawOutputsBytes);

  // BIP-143 P2WPKH scriptCode: 0x19 76 a9 14 <20-byte-pkh> 88 ac
  const scriptCode = concatBytes(
    Uint8Array.of(0x19, 0x76, 0xa9, 0x14),
    walletKey.pubKeyHash,
    Uint8Array.of(0x88, 0xac),
  );

  const witnesses = [];
  for (const inp of parsedInputs) {
    const preimage = concatBytes(
      versionBytes,
      hashPrevouts,
      hashSequence,
      inp.txidLE,
      u32LE(inp.vout),
      scriptCode,
      u64LE(inp.valueSats),
      u32LE(inp.sequence),
      hashOutputs,
      locktimeBytes,
      u32LE(SIGHASH_ALL),
    );
    const sighash = dsha256(preimage);
    const compactSig = secp256k1.sign(sighash, walletKey.privKey, {
      prehash: false,
    });
    const derSig = secp256k1.Signature.fromBytes(compactSig).toBytes("der");
    const sigWithHashType = concatBytes(derSig, Uint8Array.of(SIGHASH_ALL));
    witnesses.push([sigWithHashType, walletKey.pubKey]);
  }

  const vinBytes = concatBytes(
    encodeVarInt(parsedInputs.length),
    ...parsedInputs.map((i) =>
      concatBytes(i.txidLE, u32LE(i.vout), Uint8Array.of(0x00), u32LE(i.sequence)),
    ),
  );
  const voutBytes = concatBytes(encodeVarInt(outputs.length), rawOutputsBytes);

  const nonWitnessTx = concatBytes(
    versionBytes,
    vinBytes,
    voutBytes,
    locktimeBytes,
  );
  const txid = bytesToHex(reverseBytes(dsha256(nonWitnessTx)));

  const witnessSection = concatBytes(
    ...witnesses.map((items) =>
      concatBytes(
        encodeVarInt(items.length),
        ...items.map((it) => concatBytes(encodeVarInt(it.length), it)),
      ),
    ),
  );
  const fullWitnessTx = concatBytes(
    versionBytes,
    Uint8Array.of(0x00, 0x01), // BIP-141 marker & flag
    vinBytes,
    voutBytes,
    witnessSection,
    locktimeBytes,
  );
  const wtxid = bytesToHex(reverseBytes(dsha256(fullWitnessTx)));
  const weight =
    nonWitnessTx.length * 4 + (fullWitnessTx.length - nonWitnessTx.length);
  const vsize = Math.ceil(weight / 4);

  return {
    txid,
    wtxid,
    rawTxHex: bytesToHex(fullWitnessTx),
    baseBytes: nonWitnessTx.length,
    totalBytes: fullWitnessTx.length,
    weight,
    vsize,
    feeSats: Number(actualFeeSats),
    effectiveFeeRate: Number(actualFeeSats) / vsize,
    batonOutSats: Number(outputs[1].valueSats),
    changeOutSats: outputs[2] ? Number(outputs[2].valueSats) : 0,
  };
}

// ---------------------------------------------------------------------------
// Cost Estimation Model (OAP v0.6 Baton Pointer vs. Raw Full-Catalog Etching)
// ---------------------------------------------------------------------------

export function buildCostEstimates({
  cborBytes,
  gzipBytes,
  brotliBytes,
  compactIndexBytes,
  btcUsd = FALLBACK_BTC_USD,
  feeRates = [1, 2, 3, 5, 10, 25],
}) {
  // 1. Normative OAP v0.6 80-byte OP_RETURN + Rolling UTXO Baton (1 P2WPKH in, 2 out)
  const oapTx = estimateAnchorTxVBytes({
    inputCount: 1,
    opReturnPayloadLen: 80,
    hasChangeOutput: false,
  });

  // 2. Literal Full-Catalog Etching via Taproot Script-Path Witness Envelope
  // Standard tx limit = 400,000 WU (~380,000 bytes witness payload per reveal tx, 1 WU/byte = 0.25 vB/byte).
  const maxWitnessChunk = 380_000;
  const calcTaprootEtch = (payloadBytes) => {
    const chunks = Math.max(1, Math.ceil(payloadBytes / maxWitnessChunk));
    const witnessVb = Math.ceil(payloadBytes / 4);
    const fixedVb = chunks * 154;
    return { chunks, totalVBytes: witnessVb + fixedVb, payloadBytes };
  };

  // 3. Literal Full-Catalog Etching via Bitcoin Core v30+ Uncapped OP_RETURN
  // Non-witness data costs 4 WU/byte = 1.0 vB/byte; MAX_STANDARD_TX_WEIGHT = 400,000 WU -> ~99,000 B/tx.
  const maxOpReturnChunk = 99_000;
  const calcRawOpReturnEtch = (payloadBytes) => {
    const chunks = Math.max(1, Math.ceil(payloadBytes / maxOpReturnChunk));
    const fixedVb = chunks * 122;
    return { chunks, totalVBytes: payloadBytes + fixedVb, payloadBytes };
  };

  const taprootBrotli = calcTaprootEtch(brotliBytes);
  const taprootCompact = calcTaprootEtch(compactIndexBytes);
  const rawOpReturnBrotli = calcRawOpReturnEtch(brotliBytes);

  const satsToUsd = (sats) => (sats / 1e8) * btcUsd;

  const tiers = feeRates.map((rate) => {
    const singleAnchorSats = Math.ceil(oapTx.vsize * rate);
    const weeklyYearSats = singleAnchorSats * 52;
    const dailyYearSats = singleAnchorSats * 365;
    const taprootFullSats = Math.ceil(taprootBrotli.totalVBytes * rate);
    const taprootCompactSats = Math.ceil(taprootCompact.totalVBytes * rate);
    const opReturnFullSats = Math.ceil(rawOpReturnBrotli.totalVBytes * rate);

    return {
      feeRateSatPerVb: rate,
      oapV06SingleAnchor: {
        vbytes: oapTx.vsize,
        sats: singleAnchorSats,
        usd: Number(satsToUsd(singleAnchorSats).toFixed(4)),
      },
      oapV06WeeklyAnnual: {
        txCount: 52,
        vbytes: oapTx.vsize * 52,
        sats: weeklyYearSats,
        usd: Number(satsToUsd(weeklyYearSats).toFixed(2)),
      },
      oapV06DailyAnnual: {
        txCount: 365,
        vbytes: oapTx.vsize * 365,
        sats: dailyYearSats,
        usd: Number(satsToUsd(dailyYearSats).toFixed(2)),
      },
      rawFullBrotliTaproot: {
        txCount: taprootBrotli.chunks * 2,
        vbytes: taprootBrotli.totalVBytes,
        sats: taprootFullSats,
        btc: Number((taprootFullSats / 1e8).toFixed(6)),
        usd: Number(satsToUsd(taprootFullSats).toFixed(2)),
      },
      rawCompactIndexTaproot: {
        txCount: taprootCompact.chunks * 2,
        vbytes: taprootCompact.totalVBytes,
        sats: taprootCompactSats,
        btc: Number((taprootCompactSats / 1e8).toFixed(6)),
        usd: Number(satsToUsd(taprootCompactSats).toFixed(2)),
      },
      rawFullBrotliOpReturnV30: {
        txCount: rawOpReturnBrotli.chunks,
        vbytes: rawOpReturnBrotli.totalVBytes,
        sats: opReturnFullSats,
        btc: Number((opReturnFullSats / 1e8).toFixed(6)),
        usd: Number(satsToUsd(opReturnFullSats).toFixed(2)),
      },
    };
  });

  return {
    btcUsdAssumed: btcUsd,
    payloadSizes: {
      uncompressedCheckpointCborBytes: cborBytes,
      gzipCheckpointCborBytes: gzipBytes,
      brotliCheckpointCborBytes: brotliBytes,
      compactHashIndexBytes: compactIndexBytes,
    },
    oapAnchorTxGeometry: oapTx,
    tiers,
  };
}

// ---------------------------------------------------------------------------
// Catalog Fetch, OAP CLI / SQLite Orchestration & Network Broadcast
// ---------------------------------------------------------------------------

function readDefaultRelaysFromStore() {
  try {
    const src = readFileSync(
      path.join(REPO_ROOT, "apps/web/src/lib/store.ts"),
      "utf8",
    );
    const hits = [
      ...src.matchAll(new RegExp(`"(${WSS_SCHEME}[^"]+)"`, "g")),
    ].map((m) => m[1]);
    if (hits.length > 0) return [...new Set(hits)];
  } catch {
    /* fallback below */
  }
  return [
    `${WSS_SCHEME}relay.nostrface.co`,
    `${WSS_SCHEME}relay2.nostrface.co`,
    `${WSS_SCHEME}relay3.nostrface.co`,
  ];
}

function defaultEsploraBase(network) {
  const host = "mempool.space";
  switch (network) {
    case "mainnet":
      return `${HTTPS_SCHEME}${host}/api`;
    case "testnet4":
      return `${HTTPS_SCHEME}${host}/testnet4/api`;
    case "signet":
      return `${HTTPS_SCHEME}${host}/signet/api`;
    default:
      return "";
  }
}

function resolveOapBinary(explicitBin) {
  if (explicitBin && existsSync(explicitBin)) return explicitBin;
  const siblingBin = path.resolve(
    REPO_ROOT,
    "../open-archive-protocol/oap-go/bin/oap",
  );
  if (existsSync(siblingBin)) return siblingBin;
  return "oap";
}

function runOapJson(oapBin, args) {
  const out = execFileSync(oapBin, args, {
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
  });
  return JSON.parse(out);
}

function sqliteQueryScalar(dbPath, sql) {
  if (!existsSync(dbPath)) return "";
  return execFileSync("sqlite3", [dbPath, sql], { encoding: "utf8" }).trim();
}

function sqliteRecordAnchorTxid(dbPath, sequence, txidHex) {
  const clean = txidHex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) {
    throw new Error(`Refusing to record invalid 64-hex txid: ${txidHex}`);
  }
  const seqInt = Number(sequence);
  if (!Number.isInteger(seqInt) || seqInt < 0) {
    throw new Error(`Invalid checkpoint sequence: ${sequence}`);
  }
  execFileSync(
    "sqlite3",
    [
      dbPath,
      `UPDATE oap_checkpoints SET anchor_txid = '${clean}' WHERE sequence = ${seqInt};`,
    ],
    { encoding: "utf8" },
  );
}

/**
 * Inspect `oap.sqlite` for an existing unanchored checkpoint (`anchor_txid = ''`).
 * Allows seamless retry/resume if a prior `--broadcast` failed during UTXO lookup or
 * network broadcast, preventing `oap checkpoint create` from wedging `stateDir`.
 */
export function loadPendingUnanchoredCheckpoint(dbPath, bundlesDir) {
  if (!existsSync(dbPath)) return null;
  let line = "";
  try {
    line = execFileSync(
      "sqlite3",
      [
        dbPath,
        "SELECT sequence || '|' || btih || '|' || hex(header_jcs) FROM oap_checkpoints WHERE anchor_txid = '' ORDER BY sequence DESC LIMIT 1;",
      ],
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    ).trim();
  } catch {
    return null;
  }
  if (!line) return null;
  const parts = line.split("|");
  if (parts.length < 3) return null;
  const sequence = Number(parts[0]);
  const btih = parts[1].trim().toLowerCase();
  const headerHex = parts[2].trim();
  if (!Number.isInteger(sequence) || sequence < 0 || !/^[0-9a-f]{40}$/.test(btih) || !headerHex) {
    return null;
  }
  const hdr = JSON.parse(Buffer.from(headerHex, "hex").toString("utf8"));
  const bundleDir = path.join(bundlesDir, btih, "oap-checkpoint");
  const bundlePath = path.join(bundleDir, "checkpoint.oap.cbor");
  if (!existsSync(bundlePath)) {
    const cborHex = execFileSync(
      "sqlite3",
      [
        dbPath,
        `SELECT hex(bundle_cbor) FROM oap_checkpoints WHERE sequence = ${sequence};`,
      ],
      { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    ).trim();
    if (!cborHex) {
      throw new Error(
        `Pending unanchored checkpoint ${sequence} (${btih}) has no bundle on disk or in SQLite`,
      );
    }
    mkdirSync(bundleDir, { recursive: true });
    writeFileSync(bundlePath, Buffer.from(cborHex, "hex"));
  }
  const cidPath = path.join(bundlesDir, `${btih}.cid`);
  const cid = existsSync(cidPath) ? readFileSync(cidPath, "utf8").trim() : null;
  const cborLen = readFileSync(bundlePath).length;
  return {
    resumedPending: true,
    sequence,
    mode: hdr.mode,
    checkpoint_id: hdr.checkpoint_id,
    authority_id: hdr.authority_id,
    catalog_namespace: hdr.catalog_namespace,
    item_count: hdr.item_count,
    btih,
    btmh: null,
    magnet_uri: `magnet:?xt=urn:btih:${btih}&dn=oap-checkpoint&xl=${cborLen}`,
    ipfs_car_root_cid: cid,
    catalog_super_root_blake3: hdr.catalog_super_root_blake3,
    catalog_super_root_sha3_256: hdr.catalog_super_root_sha3_256,
    commitment_digest_blake3: hdr.commitment_digest_blake3,
    bundle_path: bundlePath,
  };
}

/**
 * Paginate a NIP-01 `until`-cursor relay query without truncating on saturated
 * timestamps (`>= pageSize` events sharing the exact same `created_at` second).
 */
export async function paginateRelayQuery(
  queryPage,
  kinds,
  initialPageSize = 100,
  maxPageSize = 5000,
  since = undefined,
) {
  const collected = new Map();
  let until = undefined;
  let curLimit = Math.max(2, initialPageSize);
  const hasSince = Number.isFinite(since) && since > 0;

  for (;;) {
    const filter = { kinds, limit: curLimit };
    if (hasSince) filter.since = Math.floor(since);
    if (until !== undefined) filter.until = until;
    const pageEvents = await queryPage(filter);
    if (!Array.isArray(pageEvents) || pageEvents.length === 0) break;

    let oldest = Infinity;
    let newInPage = 0;
    for (const ev of pageEvents) {
      if (!ev || typeof ev !== "object") continue;
      if (typeof ev.created_at === "number" && ev.created_at < oldest) {
        oldest = ev.created_at;
      }
      if (ev.id && !collected.has(ev.id)) {
        collected.set(ev.id, ev);
        newInPage++;
      }
    }

    if (pageEvents.length < curLimit || !Number.isFinite(oldest)) {
      break;
    }
    if (hasSince && oldest < Math.floor(since)) {
      break;
    }

    if (newInPage === 0 || (until !== undefined && oldest === until)) {
      if (curLimit < maxPageSize) {
        curLimit = Math.min(maxPageSize, curLimit * 2);
        until = oldest;
        continue;
      }
      if (oldest <= 0 || (hasSince && oldest - 1 < Math.floor(since))) break;
      until = oldest - 1;
      curLimit = Math.max(2, initialPageSize);
      continue;
    }

    until = oldest;
    curLimit = Math.max(2, initialPageSize);
  }

  return [...collected.values()];
}

async function fetchJsonWithStallTimeout(
  url,
  { stallTimeoutMs = 60_000, maxTotalMs = 600_000 } = {},
) {
  const ac = new AbortController();
  let stallTimer = setTimeout(() => ac.abort(new Error("HTTP stall timeout")), stallTimeoutMs);
  const totalTimer = setTimeout(() => ac.abort(new Error("HTTP total timeout")), maxTotalMs);
  const bumpStall = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => ac.abort(new Error("HTTP stall timeout")), stallTimeoutMs);
  };
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: ac.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    if (!res.body) {
      return await res.json();
    }
    const chunks = [];
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bumpStall();
      if (value) chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    clearTimeout(stallTimer);
    clearTimeout(totalTimer);
  }
}

async function fetchCatalogEventsFromRelays(relays, logStep = () => {}, opts = {}) {
  const byId = new Map();
  const since =
    Number.isFinite(opts?.since) && opts.since > 0 ? Math.floor(opts.since) : undefined;
  const snapshotStallMs = Number(opts?.snapshotStallMs) || 90_000;
  const snapshotMaxMs = Number(opts?.snapshotMaxMs) || 1_200_000;
  const wsStallMs = Number(opts?.wsStallMs) || 90_000;
  const wsMaxMs = Number(opts?.wsMaxMs) || 900_000;

  // Fast path for incremental checkpoints (seq >= 1): query only events since last anchor (-48h overlap)
  // over WebSocket instead of re-downloading the full ~28 MB gzipped /snapshot.json.
  if (since !== undefined) {
    const deltaKinds = [2003, 3420, 13420, 33420];
    let wsDeltaSucceeded = false;
    for (const r of relays) {
      try {
        const hostLabel = new URL(r).host;
        logStep(
          `Delta WebSocket sync from ${hostLabel} (since=${new Date(since * 1000).toISOString()}, kinds=[${deltaKinds.join(", ")}]) ...`,
        );
        const fetched = await fetchRelayPaginated(r, deltaKinds, 250, {
          since,
          stallTimeoutMs: wsStallMs,
          maxTotalMs: wsMaxMs,
        });
        for (const ev of fetched) {
          if (ev?.id) byId.set(ev.id, ev);
        }
        wsDeltaSucceeded = true;
        logStep(`Delta sync loaded ${byId.size} recent signed events from ${hostLabel}`);
        break;
      } catch (err) {
        logStep(`Delta sync failed on ${r}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (wsDeltaSucceeded) {
      return [...byId.values()];
    }
    logStep("Delta WebSocket sync failed on all relays; falling back to HTTP /snapshot.json ...");
  }

  // 1. Try HTTP /snapshot.json across configured NostrFace relay mirrors with stall-based timeout
  const snapshotOrder = [...relays];
  for (const r of snapshotOrder) {
    try {
      const u = new URL(r);
      u.protocol = u.protocol === "wss:" ? "https:" : "http:";
      u.pathname = "/snapshot.json";
      logStep(`Fetching HTTP snapshot ${u.host}/snapshot.json ...`);
      const snap = await fetchJsonWithStallTimeout(u.toString(), {
        stallTimeoutMs: snapshotStallMs,
        maxTotalMs: snapshotMaxMs,
      });
      if (Array.isArray(snap?.models) && snap.models.length > 0) {
        for (const ev of snap.models) {
          if (ev?.id) byId.set(ev.id, ev);
        }
        logStep(`Loaded ${byId.size} signed kind:2003 events from ${u.host}`);
        break;
      }
    } catch (err) {
      logStep(`HTTP snapshot failed on ${r}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 2. Pull native OAP kinds (3420, 13420, 33420) + full kind:2003 WS fallback if snapshot wasn't used
  const wsKinds =
    byId.size > 0 ? [3420, 13420, 33420] : [2003, 3420, 13420, 33420];
  for (const r of relays) {
    try {
      const hostLabel = new URL(r).host;
      logStep(`Querying WebSocket ${hostLabel} for kinds [${wsKinds.join(", ")}] ...`);
      const fetched = await fetchRelayPaginated(
        r,
        wsKinds,
        byId.size > 0 ? 500 : 100,
        {
          stallTimeoutMs: wsStallMs,
          maxTotalMs: wsMaxMs,
        },
      );
      for (const ev of fetched) {
        if (ev?.id) byId.set(ev.id, ev);
      }
      if (byId.size > 0) break;
    } catch (err) {
      logStep(`WebSocket query failed on ${r}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return [...byId.values()];
}

function fetchRelayPaginated(wsUrl, kinds, pageSize = 100, opts = {}) {
  const since =
    Number.isFinite(opts?.since) && opts.since > 0 ? Math.floor(opts.since) : undefined;
  const stallTimeoutMs = Number(opts?.stallTimeoutMs) || 90_000;
  const maxTotalMs = Number(opts?.maxTotalMs) || 300_000;

  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { maxPayload: 16 * 1024 * 1024 });
    let page = 0;
    let closed = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearTimeout(stallTimer);
      clearTimeout(totalTimer);
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    };

    let stallTimer = setTimeout(() => {
      cleanup();
      reject(new Error("WS stall timeout"));
    }, stallTimeoutMs);
    const totalTimer = setTimeout(() => {
      cleanup();
      reject(new Error("WS total timeout"));
    }, maxTotalMs);
    const bumpStall = () => {
      if (closed) return;
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        cleanup();
        reject(new Error("WS stall timeout"));
      }, stallTimeoutMs);
    };

    const querySinglePage = (filter) =>
      new Promise((resPage, rejPage) => {
        if (closed || ws.readyState !== WebSocket.OPEN) {
          return rejPage(new Error("WS closed"));
        }
        const subId = `etch-${++page}`;
        const events = [];
        const onMsg = (raw) => {
          bumpStall();
          let msg;
          try {
            msg = JSON.parse(raw.toString());
          } catch {
            return;
          }
          if (!Array.isArray(msg)) return;
          if (msg[0] === "EVENT" && msg[1] === subId && msg[2]) {
            events.push(msg[2]);
          } else if (msg[0] === "EOSE" && msg[1] === subId) {
            ws.off("message", onMsg);
            try {
              ws.send(JSON.stringify(["CLOSE", subId]));
            } catch {
              /* ignore */
            }
            resPage(events);
          } else if (msg[0] === "CLOSED" && msg[1] === subId) {
            ws.off("message", onMsg);
            rejPage(new Error(`WS CLOSED ${subId}: ${msg[2] ?? "closed"}`));
          }
        };
        ws.on("message", onMsg);
        ws.send(JSON.stringify(["REQ", subId, filter]));
      });

    ws.once("open", () => {
      bumpStall();
      paginateRelayQuery(querySinglePage, kinds, pageSize, 5000, since)
        .then((items) => {
          cleanup();
          resolve(items);
        })
        .catch((err) => {
          cleanup();
          reject(err);
        });
    });
    ws.once("error", (err) => {
      cleanup();
      reject(err);
    });
  });
}

async function fetchEsploraJson(url) {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) {
    throw new Error(`Esplora GET ${url} failed: HTTP ${res.status}`);
  }
  return res.json();
}

async function broadcastEsploraTx(esploraBase, rawTxHex) {
  const res = await fetch(`${esploraBase.replace(/\/+$/, "")}/tx`, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: rawTxHex,
  });
  const text = (await res.text()).trim();
  if (!res.ok) {
    throw new Error(`Esplora broadcast failed (HTTP ${res.status}): ${text}`);
  }
  return text;
}

function broadcastViaBitcoind({
  bitcoinCli = "bitcoin-cli",
  network,
  wallet,
  prevAnchorTxid,
  batonReset,
  opReturnHex,
  batonAddress,
  batonSats,
  feeRateSatPerVb,
  rollingBaton = true,
}) {
  const netFlags = [];
  if (network === "testnet4") netFlags.push("-testnet4");
  else if (network === "signet") netFlags.push("-signet");
  else if (network === "regtest") netFlags.push("-regtest");
  if (wallet) netFlags.push(`-rpcwallet=${wallet}`);

  const runCli = (args) =>
    execFileSync(bitcoinCli, [...netFlags, ...args], {
      encoding: "utf8",
    }).trim();

  if (!batonAddress) {
    batonAddress = runCli(["getnewaddress", "oap-baton", "bech32"]);
  }
  const batonScriptLen = outputScriptLenForAddress(batonAddress, network, 22);

  const signAndSend = (rawHex) => {
    const signed = JSON.parse(
      runCli(["signrawtransactionwithwallet", rawHex]),
    );
    if (!signed.complete) {
      throw new Error(
        "bitcoin-cli signrawtransactionwithwallet returned incomplete signature",
      );
    }
    const txid = runCli(["sendrawtransaction", signed.hex]);
    return { txid, rawTxHex: signed.hex };
  };

  if (rollingBaton) {
    const listed = JSON.parse(runCli(["listunspent", "0", "9999999"]));
    const utxos = (Array.isArray(listed) ? listed : [])
      .filter((u) => u && u.spendable !== false)
      .filter((u) => {
        if (u.safe !== false) return true;
        return (
          prevAnchorTxid &&
          !batonReset &&
          String(u.txid).toLowerCase() === prevAnchorTxid.toLowerCase() &&
          Number(u.vout) === 1
        );
      })
      .map((u) => ({
        txid: u.txid,
        vout: u.vout,
        valueSats: btcToSats(u.amount),
        scriptPubKey: u.scriptPubKey ?? "",
        confirmed: Number(u.confirmations ?? 0) > 0,
      }));
    const inputs = selectAnchorInputs({
      utxos,
      prevAnchorTxid,
      batonReset,
      rollingBaton: true,
      feeRateSatPerVb,
      opReturnPayloadLen: opReturnHex.length / 2,
      batonScriptLen,
      walletHint: batonAddress,
    });
    const plan = planRollingBatonTx({
      inputs,
      opReturnHex,
      batonAddress,
      network,
      batonScriptLen,
      feeRateSatPerVb,
    });
    const createdHex = runCli([
      "createrawtransaction",
      JSON.stringify(plan.inputs),
      JSON.stringify(plan.outputs),
      "0",
      "true",
    ]);
    const sent = signAndSend(createdHex);
    return {
      ...sent,
      batonAddress,
      feeSats: Number(plan.feeSats),
      batonOutSats: Number(plan.batonOutSats),
      changeOutSats: 0,
      rollingBaton: true,
    };
  }

  const rawInputs =
    prevAnchorTxid && !batonReset ? [{ txid: prevAnchorTxid, vout: 1 }] : [];
  const rawOutputs = [
    { data: opReturnHex },
    { [batonAddress]: satsToBtcString(batonSats) },
  ];
  const createdHex = runCli([
    "createrawtransaction",
    JSON.stringify(rawInputs),
    JSON.stringify(rawOutputs),
  ]);
  const fundOpts = {
    changePosition: 2,
    replaceable: true,
    ...(feeRateSatPerVb ? { fee_rate: Number(feeRateSatPerVb) } : {}),
  };
  const funded = JSON.parse(
    runCli(["fundrawtransaction", createdHex, JSON.stringify(fundOpts)]),
  );
  const sent = signAndSend(funded.hex);
  return {
    ...sent,
    batonAddress,
    feeSats: Math.round((funded.fee ?? 0) * 1e8),
    rollingBaton: false,
  };
}

export function explicitArg(argv, name) {
  const prefix = `--${name}=`;
  const hit = argv.find((a) => a.startsWith(prefix));
  if (hit) return hit.slice(prefix.length);
  const idx = argv.indexOf(`--${name}`);
  if (idx !== -1 && idx + 1 < argv.length && !argv[idx + 1].startsWith("--")) {
    return argv[idx + 1];
  }
  return undefined;
}

/**
 * Broadcast spends coins. Dry-run may assume mainnet for fee quotes, but a
 * broadcast must name `--network` on the command line.
 */
export function assertBroadcastNetwork(argv, network) {
  if (!BROADCAST_NETWORKS.includes(network)) {
    throw new Error(
      `Unknown --network=${network}. Expected ${BROADCAST_NETWORKS.join("|")}.`,
    );
  }
  const broadcasting = argv.includes("--broadcast") && !argv.includes("--dry-run");
  if (broadcasting && explicitArg(argv, "network") === undefined) {
    throw new Error(
      "Refusing to broadcast without an explicit --network=regtest|signet|testnet4|mainnet.",
    );
  }
}

/** WIF mode has one key. The baton output must pay that key or the next etch cannot spend it. */
export function assertWifBatonSpendable(walletAddress, batonAddress) {
  if (!batonAddress || batonAddress === walletAddress) return walletAddress;
  throw new Error(
    `Refusing --baton-address ${batonAddress}: --signer=wif can only lock the baton to ${walletAddress}, the address this key can spend.`,
  );
}

/**
 * Validate signer mode, private key / WIF network prefix, and baton destination
 * BEFORE creating or mutating any persistent checkpoint in `stateDir/oap.sqlite`.
 */
export function preflightBroadcastSigner({
  broadcast,
  network,
  signerMode,
  rawPriv = "",
  batonAddress = "",
}) {
  if (!broadcast || network === "regtest") return null;
  if (signerMode !== "wif" && signerMode !== "bitcoind") {
    throw new Error(
      `Unknown --signer=${signerMode}. Expected wif|bitcoind.`,
    );
  }
  if (signerMode === "bitcoind") {
    if (batonAddress) {
      outputScriptLenForAddress(batonAddress, network);
    }
    return { signerMode: "bitcoind", batonAddress };
  }
  if (!rawPriv) {
    throw new Error(
      "Missing OAP_BTC_PRIVKEY env var (or --btc-key-file) for --signer=wif --broadcast",
    );
  }
  const walletKey = decodeBitcoinPrivateKey(rawPriv, network);
  const batonAddr = assertWifBatonSpendable(
    walletKey.address,
    batonAddress || walletKey.address,
  );
  const batonScript = addressToScriptPubKey(batonAddr, network);
  return { signerMode: "wif", walletKey, batonAddr, batonScript };
}

export function parseEventsFileText(text) {
  const trimmed = String(text ?? "").replace(/^\uFEFF/, "").trim();
  if (!trimmed) return [];
  const asEvents = (parsed) => {
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed?.events)) return parsed.events;
    if (Array.isArray(parsed?.models)) return parsed.models;
    if (parsed && typeof parsed === "object" && parsed.kind != null && parsed.id) {
      return [parsed];
    }
    return null;
  };
  try {
    const events = asEvents(JSON.parse(trimmed));
    if (events) return events;
    throw new Error(
      "Events file JSON must be an array, {events}, {models}, or one event object",
    );
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    const events = [];
    const lines = trimmed.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      try {
        events.push(JSON.parse(line));
      } catch {
        throw new Error(`Events file is neither JSON nor NDJSON (line ${i + 1})`);
      }
    }
    return events;
  }
}

export async function resolveBtcUsd({
  explicit,
  esploraBase = "",
  fetchImpl = globalThis.fetch,
} = {}) {
  if (explicit != null && explicit !== "") {
    const n = Number(explicit);
    if (!(n > 0) || !Number.isFinite(n)) {
      throw new Error(`Invalid --btc-usd=${explicit}`);
    }
    return { btcUsd: n, btcUsdSource: "cli" };
  }
  if (esploraBase) {
    try {
      const res = await fetchImpl(
        `${String(esploraBase).replace(/\/+$/, "")}/v1/prices`,
      );
      if (res?.ok) {
        const body = await res.json();
        const usd = Number(body?.USD);
        if (usd > 0 && Number.isFinite(usd)) {
          return { btcUsd: usd, btcUsdSource: "mempool" };
        }
      }
    } catch {
      /* live price unavailable; caller reports the fallback */
    }
  }
  return { btcUsd: FALLBACK_BTC_USD, btcUsdSource: "fallback" };
}

/**
 * Unattended fee-spike circuit breaker (`--max-fee-rate=<sat/vB>`).
 * Returns `{ deferred: true }` when `feeRate > maxFeeRate` so scheduled weekly
 * runs defer cleanly without mutating `oap.sqlite` or burning the Baton UTXO.
 */
export function evaluateMaxFeeGuard({ feeRate, maxFeeRate } = {}) {
  if (maxFeeRate == null || String(maxFeeRate).trim() === "") {
    return { deferred: false, maxFeeRateSatPerVb: null, message: null };
  }
  const cap = Number(maxFeeRate);
  if (!(cap > 0) || !Number.isFinite(cap)) {
    throw new Error(`Invalid --max-fee-rate=${maxFeeRate}`);
  }
  const live = Number(feeRate);
  if (live > cap) {
    return {
      deferred: true,
      maxFeeRateSatPerVb: cap,
      message: `Selected fee rate (${live} sat/vB) exceeds --max-fee-rate=${cap} sat/vB; deferring broadcast.`,
    };
  }
  return { deferred: false, maxFeeRateSatPerVb: cap, message: null };
}

function parseArg(name, fallback = "") {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  if (hit) return hit.slice(prefix.length);
  const idx = process.argv.indexOf(`--${name}`);
  if (
    idx !== -1 &&
    idx + 1 < process.argv.length &&
    !process.argv[idx + 1].startsWith("--")
  ) {
    return process.argv[idx + 1];
  }
  return fallback;
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`);
}

async function runCliMain() {
  if (hasFlag("help") || hasFlag("h")) {
    console.log(`Usage: node scripts/oap-bitcoin-etch.mjs [options]

Options:
  --events-file=<path>       Read Nostr events from local relay JSON/NDJSON file instead of network
  --relays=<wss,...>         Comma-separated NostrFace relays (default: production pool)
  --state-dir=<dir>          Persistent OAP SQLite, PQ authority key & bundle dir (default: ./data/oap-bitcoin)
  --oap-bin=<path>           Path to oap reference CLI binary
  --namespace=<uri>          Catalog namespace URI (default: oap-ns:nostrface.co)
  --mode=<auto|full|incremental> Checkpoint mode (default: auto; genesis + every 12th is full)
  --network=<net>            regtest | signet | testnet4 | mainnet (required with --broadcast; dry-run default: mainnet)
  --signer=<wif|bitcoind>    Bitcoin signer/broadcaster backend (default: wif)
  --esplora-api=<url>        Esplora REST endpoint (default: mempool.space for selected network)
  --bitcoin-wallet=<name>    Bitcoin Core RPC wallet name when --signer=bitcoind
  --baton-address=<bech32>   Baton address. WIF signer must use its own address. bitcoind may use a wallet address.
  --baton-sats=<n>           Fixed baton output sats when --no-rolling-baton (default: 1000)
  --no-rolling-baton         Use fixed --baton-sats + separate change output instead of rolling the full remainder into vout[1]
  --fee-rate=<sat/vB>        Target fee rate in sat/vB (default: live Esplora economy/hour or 2)
  --btc-usd=<price>          BTC/USD for the cost table (default: live mempool.space price, else 44797.08)
  --baton-reset              Set OAP\\x06 Flags Bit 3 (0x08) emergency baton_reset
  --broadcast                Persist checkpoint and broadcast/mine the Bitcoin anchor transaction
  --verify-recovery          After regtest broadcast, run full autonomous oap recover verification
  --dry-run                  Stage in isolated temp copy and emit exact OP_RETURN + cost report (default)
`);
    return;
  }

  const startedMs = Date.now();
  const quiet = hasFlag("quiet");
  const measureCompression = hasFlag("measure-compression");
  const logProgress = (stage, msg) => {
    if (quiet) return;
    const elapsed = ((Date.now() - startedMs) / 1000).toFixed(1).padStart(4, " ");
    process.stderr.write(`[oap-etch ${stage} +${elapsed}s] ${msg}\n`);
  };

  const broadcast = hasFlag("broadcast") && !hasFlag("dry-run");
  const dryRun = !broadcast;
  const network = parseArg("network", "mainnet");
  assertBroadcastNetwork(process.argv, network);
  const signerMode = parseArg("signer", "wif");
  const batonAddressArg = parseArg("baton-address", "");
  const keyFileArg = parseArg("btc-key-file", "");
  const rawPrivPreflight =
    broadcast && network !== "regtest" && signerMode === "wif"
      ? keyFileArg
        ? readFileSync(path.resolve(keyFileArg), "utf8").trim()
        : (process.env.OAP_BTC_PRIVKEY ?? "").trim()
      : "";
  const preflight = preflightBroadcastSigner({
    broadcast,
    network,
    signerMode,
    rawPriv: rawPrivPreflight,
    batonAddress: batonAddressArg,
  });

  const namespace = parseArg("namespace", "oap-ns:nostrface.co");
  const mode = parseArg("mode", "auto");
  const stateDir = path.resolve(
    parseArg("state-dir", path.join(REPO_ROOT, "data/oap-bitcoin")),
  );
  const oapBin = resolveOapBinary(parseArg("oap-bin", ""));
  const rollingBaton = !hasFlag("no-rolling-baton");
  const fixedBatonSats = BigInt(parseArg("baton-sats", "1000"));
  const batonReset = hasFlag("baton-reset");
  const verifyRecovery = hasFlag("verify-recovery");
  const eventsFileArg = parseArg("events-file", "");
  const relaysArg = parseArg("relays", "");
  const relays = relaysArg
    ? relaysArg
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : readDefaultRelaysFromStore();

  const esploraBase = parseArg("esplora-api", defaultEsploraBase(network));
  const maxFeeRateArg = explicitArg(process.argv, "max-fee-rate");
  // Validate --max-fee-rate syntax immediately during preflight before touching disk
  evaluateMaxFeeGuard({ feeRate: 0, maxFeeRate: maxFeeRateArg });

  let feeRate = Number(parseArg("fee-rate", "0"));
  if (!(feeRate > 0)) {
    if (esploraBase && network !== "regtest") {
      try {
        const fees = await fetchEsploraJson(
          `${esploraBase}/v1/fees/recommended`,
        );
        feeRate = Number(
          fees.economyFee || fees.hourFee || fees.halfHourFee || 2,
        );
      } catch {
        feeRate = 2;
      }
    } else {
      feeRate = 2;
    }
  }

  const feeGuard = evaluateMaxFeeGuard({
    feeRate,
    maxFeeRate: maxFeeRateArg,
  });
  if (broadcast && network !== "regtest" && feeGuard.deferred) {
    logProgress("1/6", feeGuard.message);
    console.log(
      JSON.stringify(
        {
          status: "deferred_high_fee_rate",
          network,
          selectedFeeRateSatPerVb: feeRate,
          maxFeeRateSatPerVb: feeGuard.maxFeeRateSatPerVb,
          message: feeGuard.message,
        },
        null,
        2,
      ),
    );
    return;
  }

  logProgress(
    "1/6",
    `Starting ${broadcast ? `LIVE BROADCAST (${network}, signer=${signerMode}, fee=${feeRate} sat/vB${feeGuard.maxFeeRateSatPerVb ? `, max=${feeGuard.maxFeeRateSatPerVb}` : ""})` : `DRY-RUN (${network})`} · namespace=${namespace}`,
  );

  // Stage dry-runs in an isolated temp workspace so persistent oap.sqlite is never dirtied
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "oap-btc-etch-"));
  const workDir = dryRun ? tempRoot : stateDir;
  mkdirSync(workDir, { recursive: true });

  if (dryRun && existsSync(stateDir)) {
    for (const fname of [
      "oap.sqlite",
      "oap-authority.key.json",
      "lineage-state.json",
    ]) {
      const src = path.join(stateDir, fname);
      if (existsSync(src)) copyFileSync(src, path.join(workDir, fname));
    }
  }

  try {
    const dbPath = path.join(workDir, "oap.sqlite");
    const keyPath = path.join(workDir, "oap-authority.key.json");
    const bundlesDir = dryRun && existsSync(path.join(stateDir, "bundles"))
      ? path.join(stateDir, "bundles")
      : path.join(workDir, "bundles");
    const outBundlesDir = path.join(workDir, "bundles");
    const lineagePath = path.join(workDir, "lineage-state.json");

    // Check if an unanchored checkpoint is already pending in oap.sqlite from an interrupted broadcast
    let checkpointReport = loadPendingUnanchoredCheckpoint(dbPath, bundlesDir);
    if (checkpointReport) {
      logProgress(
        "2/6",
        `Resuming pending unanchored checkpoint seq=${checkpointReport.sequence} (btih=${checkpointReport.btih})`,
      );
    }

    let allEvents = [];
    let kind2003Events = [];
    let nativeOapEvents = [];
    let nativeIngested = 0;
    let importReport = {
      total_events: 0,
      imported_count: 0,
      unresolved_count: 0,
      quarantined_count: 0,
      ingested_records: 0,
    };

    if (!checkpointReport) {
      let deltaSince = undefined;
      if (!eventsFileArg && !hasFlag("full-sync") && mode !== "full" && existsSync(dbPath) && existsSync(lineagePath)) {
        try {
          const prevLin = JSON.parse(readFileSync(lineagePath, "utf8"));
          const lastTs = Date.parse(prevLin?.updatedAt || prevLin?.genesisAnchoredAt || "");
          if (Number.isFinite(lastTs) && Number.isInteger(prevLin?.latestSequence)) {
            deltaSince = Math.max(0, Math.floor(lastTs / 1000) - 48 * 3600);
          }
        } catch {
          /* fall back to full sync */
        }
      }

      const rawEvents = eventsFileArg
        ? (() => {
            logProgress("1/6", `Reading local events file ${path.resolve(eventsFileArg)} ...`);
            return parseEventsFileText(readFileSync(path.resolve(eventsFileArg), "utf8"));
          })()
        : await fetchCatalogEventsFromRelays(relays, (m) => logProgress("1/6", m), {
            since: deltaSince,
          });

      allEvents = Array.isArray(rawEvents) ? rawEvents : [];
      if (allEvents.length === 0 && deltaSince === undefined) {
        throw new Error("0 Nostr events available to import");
      }

      kind2003Events = allEvents.filter((e) => e?.kind === 2003);
      nativeOapEvents = allEvents.filter(
        (e) => e?.kind === 3420 || e?.kind === 13420 || e?.kind === 33420,
      );
      logProgress(
        "2/6",
        `Importing ${kind2003Events.length} kind:2003 + ${nativeOapEvents.length} native OAP events into SQLite ...`,
      );

      // 1a. Ingest any native OAP records (3420 / 13420 / 33420) in topological order
      if (nativeOapEvents.length > 0) {
        const rank = { keyset: 0, tree: 1, manifest: 2, event: 3, location: 4 };
        const parsedNative = [];
        for (const ev of nativeOapEvents) {
          try {
            const obj = JSON.parse(ev.content);
            parsedNative.push({
              order: rank[obj?.type] ?? 5,
              raw: ev.content,
            });
          } catch {
            /* skip malformed */
          }
        }
        parsedNative.sort((a, b) => a.order - b.order);
        for (const item of parsedNative) {
          const recPath = path.join(tempRoot, "native-rec.json");
          writeFileSync(recPath, item.raw);
          try {
            execFileSync(oapBin, ["ingest", "--db", dbPath, recPath], {
              encoding: "utf8",
            });
            nativeIngested++;
          } catch {
            /* skip unverified or missing-prereq native record */
          }
        }
      }

      // 1b. Import & bridge verified kind:2003 NostrFace events into OAP SQLite
      if (kind2003Events.length > 0) {
        const k2003File = path.join(tempRoot, "kind2003-events.json");
        writeFileSync(k2003File, JSON.stringify(kind2003Events));
        importReport = runOapJson(oapBin, [
          "import",
          "nostrface",
          "--db",
          dbPath,
          k2003File,
        ]);
      }
      logProgress(
        "2/6",
        `Verified ${importReport.imported_count} SHA-256 archives (${importReport.ingested_records + nativeIngested} new OAP records)`,
      );

      // 2. Build hybrid PQ-signed checkpoint.oap.cbor + Canonical v1.1 InfoBytes + CARv1
      logProgress(
        "3/6",
        `Signing hybrid Ed25519 + ML-DSA-65 checkpoint CBOR, Packing v1.1 .torrent & IPFS CARv1 ...`,
      );
      try {
        checkpointReport = runOapJson(oapBin, [
          "checkpoint",
          "create",
          "--db",
          dbPath,
          "--key",
          keyPath,
          "--namespace",
          namespace,
          "--mode",
          mode,
          "--out-dir",
          outBundlesDir,
        ]);
      } catch (err) {
        const msg = String(err?.stderr || err?.message || err);
        if (msg.includes("no new catalog objects added since checkpoint")) {
          logProgress("3/6", "Catalog already up to date since latest anchored checkpoint (noop).");
          console.log(
            JSON.stringify(
              {
                status: "noop_up_to_date",
                message:
                  "Catalog has no new verified objects since the latest anchored checkpoint.",
                importedArchives: importReport.imported_count,
                nativeIngested,
              },
              null,
              2,
            ),
          );
          return;
        }
        throw err;
      }
    }

    // Wrap <btih>.info.bencode into a complete seedable <btih>.torrent file (if present)
    const btih = checkpointReport.btih;
    const activeBundlesDir = checkpointReport.resumedPending
      ? bundlesDir
      : outBundlesDir;
    mkdirSync(outBundlesDir, { recursive: true });
    const infoBencodePath = path.join(activeBundlesDir, `${btih}.info.bencode`);
    const torrentPath = path.join(outBundlesDir, `${btih}.torrent`);
    let torrentBytesLen = 0;
    if (existsSync(infoBencodePath)) {
      const infoBytes = readFileSync(infoBencodePath);
      const torrentBytes = encodeTorrentMetainfo(
        infoBytes,
        DEFAULT_TRACKERS,
        [],
      );
      writeFileSync(torrentPath, torrentBytes);
      torrentBytesLen = torrentBytes.length;
    } else if (existsSync(path.join(activeBundlesDir, `${btih}.torrent`))) {
      torrentBytesLen = readFileSync(
        path.join(activeBundlesDir, `${btih}.torrent`),
      ).length;
    }

    // 3. Encode 80-byte OAP\x06 OP_RETURN commitment + BTIH locator & reference-verify via `oap decode-opreturn`
    const seq = Number(checkpointReport.sequence);
    const prevAnchorTxid =
      seq > 0
        ? sqliteQueryScalar(
            dbPath,
            `SELECT anchor_txid FROM oap_checkpoints WHERE sequence = ${seq - 1};`,
          )
        : "";
    const activeCatalogObjects = Number(
      sqliteQueryScalar(
        dbPath,
        "SELECT COUNT(*) FROM oap_objects WHERE object_type != 'checkpoint';",
      ) || 0,
    );

    logProgress(
      "4/6",
      `Encoding & CLI-verifying 80-byte OAP v0.6 OP_RETURN (seq=${seq}, mode=${checkpointReport.mode}, objects=${activeCatalogObjects}, btih=${btih}) ...`,
    );

    const opReturnPayload = encodeOapV06OpReturn({
      mode: checkpointReport.mode,
      domain: 0x01,
      namespace,
      sequence: seq,
      itemCount: checkpointReport.item_count,
      hashCode: 0x01,
      pqSigned: true,
      batonReset,
      commitmentDigestHex: checkpointReport.commitment_digest_blake3,
      btihHex: btih,
    });
    const opReturnHex = bytesToHex(opReturnPayload);
    const opReturnScript = encodeOpReturnScript(opReturnPayload);
    const opReturnScriptHex = bytesToHex(opReturnScript);

    // Cross-verify our 80-byte wire envelope against `oap decode-opreturn`
    const decodedOpReturn = runOapJson(oapBin, [
      "decode-opreturn",
      opReturnHex,
    ]);

    // 4. Measure checkpoint CBOR size (skip slow single-threaded Brotli-11 on >2 MiB --broadcast runs unless --measure-compression)
    const cborBuf = readFileSync(checkpointReport.bundle_path);
    const shouldCompressExact = dryRun || measureCompression || cborBuf.length <= 2 * 1024 * 1024;
    let gzipBytesLen;
    let brotliBytesLen;
    if (shouldCompressExact) {
      if (cborBuf.length > 2 * 1024 * 1024) {
        logProgress(
          "5/6",
          `Measuring exact gzip-9 & brotli-11 ratios on ${(cborBuf.length / (1024 * 1024)).toFixed(1)} MiB CBOR ...`,
        );
      }
      gzipBytesLen = gzipSync(cborBuf, { level: 9 }).length;
      brotliBytesLen = brotliCompressSync(cborBuf, {
        params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
      }).length;
    } else {
      // Fast O(1) estimate during live --broadcast so broadcasts never stall for ~50s on Brotli-11
      gzipBytesLen = Math.round(cborBuf.length * 0.28);
      brotliBytesLen = Math.round(cborBuf.length * 0.22);
      logProgress(
        "5/6",
        `Bundle ready (${(cborBuf.length / (1024 * 1024)).toFixed(2)} MiB CBOR; skipped slow Brotli-11 estimation during --broadcast)`,
      );
    }
    const carFile = path.join(activeBundlesDir, `${btih}.car`);
    const carBytesLen = existsSync(carFile) ? readFileSync(carFile).length : 0;
    const compactIndexBytes = 64 + Number(importReport.imported_count || checkpointReport.item_count) * 52;

    const price = await resolveBtcUsd({
      explicit: explicitArg(process.argv, "btc-usd"),
      esploraBase: network === "regtest" ? "" : esploraBase,
    });
    const costEstimates = buildCostEstimates({
      cborBytes: cborBuf.length,
      gzipBytes: gzipBytesLen,
      brotliBytes: brotliBytesLen,
      compactIndexBytes,
      btcUsd: price.btcUsd,
    });

    const summary = {
      dryRun,
      artifactsRetained: !dryRun,
      ...(dryRun
        ? {
            dryRunNote:
              "Checkpoint files were built in a temp directory and deleted. The OP_RETURN hex and cost table in this report are the durable output.",
          }
        : {}),
      network,
      catalogImport: {
        totalEventsRead: allEvents.length,
        kind2003Events: kind2003Events.length,
        nativeOapEvents: nativeOapEvents.length,
        nativeOapIngested: nativeIngested,
        importedArchivesWithFullSha256: importReport.imported_count,
        unresolvedMissingSha256: importReport.unresolved_count,
        quarantinedEvents: importReport.quarantined_count,
        ingestedOapRecords: importReport.ingested_records + nativeIngested,
      },
      checkpoint: {
        resumedPending: Boolean(checkpointReport.resumedPending),
        sequence: seq,
        mode: checkpointReport.mode,
        checkpointId: checkpointReport.checkpoint_id,
        authorityId: checkpointReport.authority_id,
        namespace: checkpointReport.catalog_namespace,
        activeCatalogObjects,
        itemCountField: checkpointReport.item_count,
        btih,
        btmh: checkpointReport.btmh,
        magnetUri: checkpointReport.magnet_uri,
        ipfsCarRootCid: checkpointReport.ipfs_car_root_cid,
        catalogSuperRootBlake3: checkpointReport.catalog_super_root_blake3,
        catalogSuperRootSha3_256: checkpointReport.catalog_super_root_sha3_256,
        commitmentDigestBlake3: checkpointReport.commitment_digest_blake3,
        cborBytes: cborBuf.length,
        gzipBytes: gzipBytesLen,
        brotliBytes: brotliBytesLen,
        compressionEstimated: !shouldCompressExact,
        torrentBytes: torrentBytesLen,
        carBytes: carBytesLen,
      },
      bitcoinOpReturn: {
        opReturnHex,
        opReturnBytes: opReturnPayload.length,
        scriptPubKeyHex: opReturnScriptHex,
        scriptPubKeyBytes: opReturnScript.length,
        prevAnchorTxid: prevAnchorTxid || null,
        prevBatonVout: prevAnchorTxid ? 1 : null,
        decodedByOapCli: decodedOpReturn,
      },
      selectedFeeRateSatPerVb: feeRate,
      maxFeeRateSatPerVb: feeGuard.maxFeeRateSatPerVb,
      btcUsd: price.btcUsd,
      btcUsdSource: price.btcUsdSource,
      costEstimates,
      broadcastResult: null,
    };

    if (broadcast) {
      logProgress(
        "6/6",
        `Signing & broadcasting ${network} Baton transaction at ${feeRate} sat/vB${prevAnchorTxid ? ` (spending ${prevAnchorTxid}:1)` : " (Genesis seq 0)"} ...`,
      );
      if (network === "regtest") {
        const chainPath = path.join(workDir, "oap-regtest-chain.json");
        const mined = runOapJson(oapBin, [
          "anchor",
          "--network",
          "regtest",
          "--db",
          dbPath,
          "--chain",
          chainPath,
          "--seq",
          String(seq),
        ]);
        let recoveryVerification = null;
        if (verifyRecovery) {
          const prevLineage = existsSync(lineagePath)
            ? JSON.parse(readFileSync(lineagePath, "utf8"))
            : null;
          const genesisTxid =
            seq === 0 ? mined.txid : prevLineage?.genesisTxid ?? mined.txid;
          const recDb = path.join(tempRoot, "recovered.sqlite");
          recoveryVerification = runOapJson(oapBin, [
            "recover",
            "--genesis",
            genesisTxid,
            "--network",
            "regtest",
            "--chain",
            chainPath,
            "--bundles",
            activeBundlesDir,
            "--authority",
            checkpointReport.authority_id,
            "--db",
            recDb,
          ]);
        }
        summary.broadcastResult = { ...mined, recoveryVerification };
      } else if (signerMode === "bitcoind") {
        const res = broadcastViaBitcoind({
          bitcoinCli: parseArg("bitcoin-cli", "bitcoin-cli"),
          network,
          wallet: parseArg("bitcoin-wallet", ""),
          prevAnchorTxid,
          batonReset,
          opReturnHex,
          batonAddress: batonAddressArg,
          batonSats: fixedBatonSats,
          feeRateSatPerVb: feeRate,
          rollingBaton,
        });
        sqliteRecordAnchorTxid(dbPath, seq, res.txid);
        const ver = runOapJson(oapBin, ["verify", "--db", dbPath]);
        summary.broadcastResult = {
          ...res,
          oapVerifiedAnchorTxid: ver.latest_anchor_txid,
        };
      } else {
        const { walletKey, batonAddr, batonScript } = preflight;

        const utxos = await fetchEsploraJson(
          `${esploraBase}/address/${walletKey.address}/utxo`,
        );
        const selectedInputs = selectAnchorInputs({
          utxos: Array.isArray(utxos) ? utxos : [],
          prevAnchorTxid,
          batonReset,
          rollingBaton,
          fixedBatonSats,
          feeRateSatPerVb: feeRate,
          opReturnPayloadLen: opReturnPayload.length,
          batonScriptLen: batonScript.length,
          changeScriptLen: walletKey.scriptPubKey.length,
          walletHint: walletKey.address,
        });

        const signedTx = buildAndSignSegwitAnchorTx({
          inputs: selectedInputs,
          opReturnPayload,
          batonScriptPubKey: batonScript,
          changeScriptPubKey: walletKey.scriptPubKey,
          feeRateSatPerVb: feeRate,
          rollingBaton,
          fixedBatonSats,
          walletKey,
        });

        const broadcastTxid = await broadcastEsploraTx(
          esploraBase,
          signedTx.rawTxHex,
        );
        sqliteRecordAnchorTxid(dbPath, seq, broadcastTxid);
        const ver = runOapJson(oapBin, ["verify", "--db", dbPath]);
        summary.broadcastResult = {
          txid: broadcastTxid,
          walletAddress: walletKey.address,
          batonAddress: batonAddr,
          vsize: signedTx.vsize,
          feeSats: signedTx.feeSats,
          effectiveFeeRate: Number(signedTx.effectiveFeeRate.toFixed(2)),
          batonOutSats: signedTx.batonOutSats,
          changeOutSats: signedTx.changeOutSats,
          oapVerifiedAnchorTxid: ver.latest_anchor_txid,
        };
      }

      // Persist public, secret-free lineage verification metadata
      const prevLineage = existsSync(lineagePath)
        ? JSON.parse(readFileSync(lineagePath, "utf8"))
        : null;
      const nextLineage = buildPublicLineageState({
        prevLineage,
        network,
        namespace,
        checkpoint: summary.checkpoint,
        opReturnHex,
        prevAnchorTxid,
        batonReset,
        broadcastResult: summary.broadcastResult,
      });
      writeFileSync(lineagePath, JSON.stringify(nextLineage, null, 2) + "\n");
      logProgress(
        "6/6",
        `Anchored seq=${seq} -> txid=${summary.broadcastResult.txid} (saved ${lineagePath})`,
      );
    } else {
      logProgress("6/6", `Dry-run complete (vsize=202 vB @ ${feeRate} sat/vB).`);
    }

    console.log(JSON.stringify(summary, null, 2));
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCliMain().catch((err) => {
    console.error(
      "[oap-bitcoin-etch] failed:",
      err instanceof Error ? err.message : String(err),
    );
    process.exit(1);
  });
}
