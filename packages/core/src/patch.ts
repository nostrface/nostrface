/**
 * Nostr-native Weight Patches & QR Micro-Adapters (kind: 2006).
 *
 * Tiny cryptographically signed safetensors weight deltas (rank-1 Q4 patches,
 * micro-LoRAs, steering vectors) fit directly inside a Nostr event (<= 64 KiB
 * zlib-compressed) and — when <= 2,953 bytes compressed — inside a single
 * scannable Version-40 binary QR code for air-gapped / offline distribution.
 *
 * Browser-safe: uses Web Crypto SHA-256 and native CompressionStream /
 * DecompressionStream ("deflate" = RFC 1950 zlib), zero Node built-ins.
 */

import {
  finalizeEvent,
  verifyEvent,
  type Event,
  type EventTemplate,
} from "nostr-tools";
import { sha256Hex } from "./browser/crypto.js";

export const WEIGHT_PATCH_EVENT_KIND = 2006;

/** Max zlib-compressed payload size allowed in a kind-2006 event (64 KiB). */
export const MAX_PATCH_ZLIB_BYTES = 64 * 1024;

/** Max uncompressed safetensors size (512 KiB zip-bomb safety cap). */
export const MAX_PATCH_RAW_BYTES = 512 * 1024;

/** Max binary payload capacity of a single Version-40 ECC-L QR code. */
export const MAX_QR_BINARY_BYTES = 2953;

export const PATCH_ENCODING = "safetensors+zlib+base64";

export type WeightPatchFormat = "rank1-q4" | "lora" | "steering" | "safetensors";

export interface SafetensorsTensorInfo {
  name: string;
  dtype: string;
  shape: number[];
  dataOffsets: [number, number];
  byteLength: number;
}

export interface ParsedSafetensorsHeader {
  headerByteLength: number;
  dataByteLength: number;
  totalByteLength: number;
  metadata: Record<string, string>;
  tensors: SafetensorsTensorInfo[];
  layers: string[];
  format: WeightPatchFormat;
  /** Extracted rank-1 Q4 layer descriptors when format === "rank1-q4". */
  rank1Layers: {
    layer: string;
    outDim: number;
    inDim: number;
    scales?: [number, number, number];
  }[];
}

export interface WeightPatchInput {
  title: string;
  /** Target base model repo ID (e.g. "moonshotai/Kimi-K3", "Qwen/Qwen3.8-27B"). */
  baseModelId: string;
  /** Optional NostrFace archive v1/v2 infohash (`x` tag). */
  baseInfoHashHex?: string;
  /** Optional kind-2003 event id (`e` tag). */
  baseEventId?: string;
  /** Human-readable summary/description of what this weight patch does. */
  summary?: string;
  /** Optional extra tags (e.g. ["abliterated", "coding", "kimi-k3"]). */
  tags?: string[];
  /** Raw uncompressed `.safetensors` bytes OR pre-compressed zlib bytes. */
  safetensorsBytes?: Uint8Array;
  zlibBytes?: Uint8Array;
  createdAt?: number;
}

export interface ParsedWeightPatchEvent {
  event: Event;
  id: string;
  pubkey: string;
  createdAt: number;
  title: string;
  baseModelId: string;
  baseInfoHashHex?: string;
  baseEventId?: string;
  format: WeightPatchFormat;
  encoding: string;
  sha256: string;
  zlibSha256?: string;
  rawSize: number;
  zlibSize: number;
  qrReady: boolean;
  layers: string[];
  summary?: string;
  tags: string[];
  /** Base64-encoded zlib payload stored in `event.content`. */
  payloadBase64: string;
}

// ---------------------------------------------------------------------------
// Base64 & zlib helpers (browser + Node 22+ compatible)
// ---------------------------------------------------------------------------

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, "");
  if (!clean || clean.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) {
    throw new Error("Invalid base64 payload");
  }
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(clean, "base64");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function isZlibHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 2) return false;
  const cmf = bytes[0];
  const flg = bytes[1];
  // RFC 1950: compression method 8 (deflate), CINFO <= 7, (CMF*256 + FLG) % 31 === 0
  return (cmf & 0x0f) === 8 && (cmf >> 4) <= 7 && ((cmf << 8) | flg) % 31 === 0;
}

async function runTransformStream(
  bytes: Uint8Array,
  stream: CompressionStream | DecompressionStream,
  maxBytes?: number,
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const writePromise = writer.write(copy).then(() => writer.close());
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (maxBytes !== undefined && total > maxBytes) {
          await reader.cancel();
          throw new Error(`Payload exceeds max size (${maxBytes} bytes)`);
        }
        chunks.push(value);
      }
    }
    await writePromise;
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/** Compress raw bytes with RFC 1950 zlib ("deflate" in Web Streams). */
export async function zlibCompress(bytes: Uint8Array): Promise<Uint8Array> {
  return await runTransformStream(bytes, new CompressionStream("deflate"));
}

/** Decompress RFC 1950 zlib bytes with a hard maxBytes zip-bomb guard. */
export async function zlibDecompress(
  bytes: Uint8Array,
  maxBytes = MAX_PATCH_RAW_BYTES,
): Promise<Uint8Array> {
  if (!isZlibHeader(bytes)) {
    throw new Error("Input does not have a valid RFC 1950 zlib header");
  }
  return await runTransformStream(bytes, new DecompressionStream("deflate"), maxBytes);
}

// ---------------------------------------------------------------------------
// Safetensors header inspection & format classification
// ---------------------------------------------------------------------------

function extractLayerName(tensorName: string): string {
  return tensorName
    .replace(/::(u_q4|v_q4|scales|u|v|alpha|weight|bias)$/i, "")
    .replace(/\.(lora_[ab]|lora_down|lora_up|alpha)(\.weight)?$/i, "")
    .replace(/\.(weight|bias)$/i, "");
}

/**
 * Strictly parse and validate a `.safetensors` binary header and classify
 * its patch format (`rank1-q4`, `lora`, `steering`, or generic `safetensors`).
 */
const SAFETENSORS_DTYPE_BYTES: Record<string, number> = {
  BOOL: 1,
  U8: 1,
  I8: 1,
  F8_E4M3: 1,
  F8_E5M2: 1,
  F16: 2,
  BF16: 2,
  I16: 2,
  U16: 2,
  F32: 4,
  I32: 4,
  U32: 4,
  F64: 8,
  I64: 8,
  U64: 8,
};

export function parseSafetensorsHeader(raw: Uint8Array): ParsedSafetensorsHeader {
  if (raw.byteLength < 10) {
    throw new Error("Safetensors payload too short");
  }
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const lo = dv.getUint32(0, true);
  const hi = dv.getUint32(4, true);
  if (hi !== 0 || lo === 0 || lo > 256 * 1024 || 8 + lo > raw.byteLength) {
    throw new Error("Invalid safetensors header length");
  }
  const headerText = new TextDecoder("utf-8", { fatal: true }).decode(raw.subarray(8, 8 + lo));
  const parsed = JSON.parse(headerText) as Record<string, unknown>;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Safetensors header must be a JSON object");
  }

  const dataByteLength = raw.byteLength - 8 - lo;
  const metadata: Record<string, string> = {};
  const tensors: SafetensorsTensorInfo[] = [];
  const layerSet = new Set<string>();

  for (const [name, val] of Object.entries(parsed)) {
    if (name === "__metadata__") {
      if (val && typeof val === "object" && !Array.isArray(val)) {
        for (const [mk, mv] of Object.entries(val as Record<string, unknown>)) {
          if (typeof mv === "string") metadata[mk] = mv;
        }
      }
      continue;
    }
    if (!val || typeof val !== "object" || Array.isArray(val)) {
      throw new Error(`Invalid tensor entry "${name}"`);
    }
    const t = val as Record<string, unknown>;
    const dtype = typeof t.dtype === "string" ? t.dtype.toUpperCase() : "";
    const elemBytes = SAFETENSORS_DTYPE_BYTES[dtype];
    const shape =
      Array.isArray(t.shape) &&
      t.shape.every((n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0)
        ? (t.shape as number[])
        : null;
    const offsets =
      Array.isArray(t.data_offsets) &&
      t.data_offsets.length === 2 &&
      typeof t.data_offsets[0] === "number" &&
      typeof t.data_offsets[1] === "number" &&
      Number.isSafeInteger(t.data_offsets[0]) &&
      Number.isSafeInteger(t.data_offsets[1]) &&
      t.data_offsets[0] >= 0 &&
      t.data_offsets[1] >= t.data_offsets[0] &&
      t.data_offsets[1] <= dataByteLength
        ? ([t.data_offsets[0], t.data_offsets[1]] as [number, number])
        : null;
    if (!dtype || !elemBytes || !shape || !offsets) {
      throw new Error(`Malformed safetensors descriptor for "${name}"`);
    }
    const byteLength = offsets[1] - offsets[0];
    let elemCount = 1;
    for (const dim of shape) {
      const next = elemCount * dim;
      if (!Number.isSafeInteger(next)) {
        throw new Error(`Safetensors shape overflow for "${name}"`);
      }
      elemCount = next;
    }
    const expectedBytes = elemCount * elemBytes;
    if (!Number.isSafeInteger(expectedBytes) || expectedBytes !== byteLength) {
      throw new Error(
        `Safetensors byte length mismatch for "${name}" (shape*${dtype}=${expectedBytes}, offsets=${byteLength})`,
      );
    }
    tensors.push({
      name,
      dtype,
      shape,
      dataOffsets: offsets,
      byteLength,
    });
    const layer = extractLayerName(name);
    if (layer) layerSet.add(layer);
  }

  if (tensors.length === 0) {
    throw new Error("Safetensors file contains no tensors");
  }

  // Reject overlapping non-empty tensor spans
  const nonEmptySpans = tensors
    .filter((t) => t.byteLength > 0)
    .sort((a, b) => a.dataOffsets[0] - b.dataOffsets[0]);
  for (let i = 1; i < nonEmptySpans.length; i++) {
    if (nonEmptySpans[i].dataOffsets[0] < nonEmptySpans[i - 1].dataOffsets[1]) {
      throw new Error(
        `Overlapping safetensors data_offsets between "${nonEmptySpans[i - 1].name}" and "${nonEmptySpans[i].name}"`,
      );
    }
  }

  // Detect rank1-q4 triplets (`<layer>::u_q4`, `<layer>::v_q4`, `<layer>::scales`)
  const byName = new Map(tensors.map((t) => [t.name, t]));
  const rank1Layers: ParsedSafetensorsHeader["rank1Layers"] = [];
  const dataStart = 8 + lo;
  for (const layer of layerSet) {
    const u = byName.get(`${layer}::u_q4`);
    const v = byName.get(`${layer}::v_q4`);
    const sc = byName.get(`${layer}::scales`);
    if (u && v && u.shape.length === 1 && v.shape.length === 1) {
      let scales: [number, number, number] | undefined;
      if (sc && sc.dtype === "F32" && sc.byteLength >= 12) {
        const sOff = dataStart + sc.dataOffsets[0];
        scales = [
          dv.getFloat32(sOff, true),
          dv.getFloat32(sOff + 4, true),
          dv.getFloat32(sOff + 8, true),
        ];
      }
      const outDim = u.shape[0] * 2;
      const inDim = v.shape[0] * 2;
      if (!Number.isSafeInteger(outDim) || !Number.isSafeInteger(inDim)) {
        throw new Error(`Safetensors rank1-q4 dimension overflow on layer "${layer}"`);
      }
      rank1Layers.push({
        layer,
        outDim,
        inDim,
        scales,
      });
    }
  }

  let format: WeightPatchFormat = "safetensors";
  if (rank1Layers.length > 0) {
    format = "rank1-q4";
  } else if (tensors.some((t) => /lora_[ab]|lora_down|lora_up/i.test(t.name))) {
    format = "lora";
  } else if (tensors.every((t) => t.shape.length === 1)) {
    format = "steering";
  }

  return {
    headerByteLength: lo,
    dataByteLength,
    totalByteLength: raw.byteLength,
    metadata,
    tensors,
    layers: [...layerSet],
    format,
    rank1Layers,
  };
}

/**
 * Unpack a packed 4-bit unsigned nibble vector (`U8[N]` -> `Float32Array(2*N)`)
 * where each byte holds two signed-centered 4-bit integers `(nibble - 8) * scale`.
 */
export function dequantizeQ4NibbleVector(packed: Uint8Array, scale: number): Float32Array {
  const out = new Float32Array(packed.length * 2);
  for (let i = 0; i < packed.length; i++) {
    const b = packed[i];
    const lo = (b & 0x0f) - 8;
    const hi = ((b >> 4) & 0x0f) - 8;
    out[i * 2] = lo * scale;
    out[i * 2 + 1] = hi * scale;
  }
  return out;
}

/**
 * Decode a raw (safetensors) or zlib-compressed patch payload and inspect its
 * header, SHA-256 digests, and QR eligibility.
 */
export async function inspectWeightPatchBytes(inputBytes: Uint8Array): Promise<{
  safetensorsBytes: Uint8Array;
  zlibBytes: Uint8Array;
  header: ParsedSafetensorsHeader;
  sha256: string;
  zlibSha256: string;
  qrReady: boolean;
}> {
  let safetensorsBytes: Uint8Array;
  let zlibBytes: Uint8Array;
  if (isZlibHeader(inputBytes)) {
    if (inputBytes.byteLength > MAX_PATCH_ZLIB_BYTES) {
      throw new Error(`Compressed patch exceeds max ${MAX_PATCH_ZLIB_BYTES} bytes`);
    }
    zlibBytes = inputBytes;
    safetensorsBytes = await zlibDecompress(inputBytes, MAX_PATCH_RAW_BYTES);
  } else {
    if (inputBytes.byteLength > MAX_PATCH_RAW_BYTES) {
      throw new Error(`Safetensors patch exceeds max ${MAX_PATCH_RAW_BYTES} bytes`);
    }
    safetensorsBytes = inputBytes;
    zlibBytes = await zlibCompress(safetensorsBytes);
    if (zlibBytes.byteLength > MAX_PATCH_ZLIB_BYTES) {
      throw new Error(`Compressed patch (${zlibBytes.byteLength} B) exceeds max ${MAX_PATCH_ZLIB_BYTES} bytes`);
    }
  }
  const header = parseSafetensorsHeader(safetensorsBytes);
  const [rawDigest, zlibDigest] = await Promise.all([sha256Hex(safetensorsBytes), sha256Hex(zlibBytes)]);
  return {
    safetensorsBytes,
    zlibBytes,
    header,
    sha256: rawDigest,
    zlibSha256: zlibDigest,
    qrReady: zlibBytes.byteLength <= MAX_QR_BINARY_BYTES,
  };
}

// ---------------------------------------------------------------------------
// kind: 2006 Nostr event builders & strict parser
// ---------------------------------------------------------------------------

/** Build an unsigned kind-2006 EventTemplate from raw safetensors or zlib bytes. */
export async function buildWeightPatchEventTemplate(
  input: WeightPatchInput,
): Promise<{
  template: EventTemplate;
  header: ParsedSafetensorsHeader;
  sha256: string;
  zlibSha256: string;
  rawSize: number;
  zlibSize: number;
  qrReady: boolean;
}> {
  const title = input.title.trim();
  const baseModelId = input.baseModelId.trim();
  if (!title) throw new Error("Weight patch requires a non-empty title");
  if (!baseModelId) throw new Error("Weight patch requires a baseModelId (e.g. org/model)");

  const sourceBytes = input.zlibBytes ?? input.safetensorsBytes;
  if (!sourceBytes || sourceBytes.byteLength === 0) {
    throw new Error("Weight patch requires safetensorsBytes or zlibBytes");
  }

  const inspected = await inspectWeightPatchBytes(sourceBytes);
  const payloadBase64 = bytesToBase64(inspected.zlibBytes);

  const tags: string[][] = [
    ["title", title],
    ["base", baseModelId],
    ["format", inspected.header.format],
    ["encoding", PATCH_ENCODING],
    ["sha256", inspected.sha256],
    ["zsha256", inspected.zlibSha256],
    ["size", String(inspected.safetensorsBytes.byteLength)],
    ["zsize", String(inspected.zlibBytes.byteLength)],
  ];

  if (input.baseInfoHashHex) {
    const h = input.baseInfoHashHex.trim().toLowerCase();
    if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(h)) {
      throw new Error(`Invalid baseInfoHashHex "${input.baseInfoHashHex}"`);
    }
    tags.push(["x", h]);
  }
  if (input.baseEventId) {
    const eid = input.baseEventId.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(eid)) {
      throw new Error(`Invalid baseEventId "${input.baseEventId}"`);
    }
    tags.push(["e", eid]);
  }
  if (input.summary && input.summary.trim()) {
    tags.push(["summary", input.summary.trim().slice(0, 500)]);
  }
  for (const layer of inspected.header.layers.slice(0, 32)) {
    tags.push(["layer", layer]);
  }

  const tagSet = new Set<string>(["weight-patch", inspected.header.format]);
  if (inspected.qrReady) tagSet.add("qr-ready");
  for (const t of input.tags ?? []) {
    const clean = t.trim().toLowerCase();
    if (clean && clean.length <= 48) tagSet.add(clean);
  }
  for (const t of tagSet) {
    tags.push(["t", t]);
  }

  const template: EventTemplate = {
    kind: WEIGHT_PATCH_EVENT_KIND,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
    tags,
    content: payloadBase64,
  };

  return {
    template,
    header: inspected.header,
    sha256: inspected.sha256,
    zlibSha256: inspected.zlibSha256,
    rawSize: inspected.safetensorsBytes.byteLength,
    zlibSize: inspected.zlibBytes.byteLength,
    qrReady: inspected.qrReady,
  };
}

/** Create and sign a kind-2006 weight patch event with a local secret key. */
export async function createWeightPatchEvent(
  input: WeightPatchInput,
  secretKey: Uint8Array,
): Promise<Event> {
  const { template } = await buildWeightPatchEventTemplate(input);
  return finalizeEvent(template, secretKey);
}

/**
 * Synchronous structural & signature validator for kind-2006 events (used by
 * relays at ingest and clients on load). Verifies signature, tags, base64,
 * RFC 1950 zlib header, and compressed size cap.
 */
export function parseWeightPatchEvent(
  event: Event,
  opts?: { skipSignatureVerification?: boolean },
): ParsedWeightPatchEvent | null {
  if (!event || event.kind !== WEIGHT_PATCH_EVENT_KIND) return null;
  if (!opts?.skipSignatureVerification) {
    try {
      if (!verifyEvent(event)) return null;
    } catch {
      return null;
    }
  }

  const tagVal = (name: string): string | undefined =>
    event.tags.find((t) => t[0] === name && typeof t[1] === "string")?.[1]?.trim();

  const title = tagVal("title");
  const baseModelId = tagVal("base");
  const encoding = tagVal("encoding");
  const sha = tagVal("sha256")?.toLowerCase();
  if (!title || !baseModelId || encoding !== PATCH_ENCODING || !sha || !/^[0-9a-f]{64}$/.test(sha)) {
    return null;
  }

  let zlibBytes: Uint8Array;
  try {
    zlibBytes = base64ToBytes(event.content);
  } catch {
    return null;
  }
  if (zlibBytes.byteLength === 0 || zlibBytes.byteLength > MAX_PATCH_ZLIB_BYTES) {
    return null;
  }
  if (!isZlibHeader(zlibBytes)) {
    return null;
  }

  const rawSizeTag = Number(tagVal("size") ?? 0);
  const rawSize = Number.isInteger(rawSizeTag) && rawSizeTag > 0 && rawSizeTag <= MAX_PATCH_RAW_BYTES
    ? rawSizeTag
    : 0;
  const zlibSha = tagVal("zsha256")?.toLowerCase();
  const baseHash = tagVal("x")?.toLowerCase();
  const baseEventId = tagVal("e")?.toLowerCase();
  const formatRaw = tagVal("format") ?? "safetensors";
  const format: WeightPatchFormat =
    formatRaw === "rank1-q4" || formatRaw === "lora" || formatRaw === "steering"
      ? formatRaw
      : "safetensors";

  const layers = event.tags
    .filter((t) => t[0] === "layer" && typeof t[1] === "string" && t[1].trim())
    .map((t) => t[1].trim());
  const tags = event.tags
    .filter((t) => t[0] === "t" && typeof t[1] === "string" && t[1].trim())
    .map((t) => t[1].trim());

  return {
    event,
    id: event.id,
    pubkey: event.pubkey,
    createdAt: event.created_at,
    title,
    baseModelId,
    baseInfoHashHex: baseHash && /^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(baseHash) ? baseHash : undefined,
    baseEventId: baseEventId && /^[0-9a-f]{64}$/.test(baseEventId) ? baseEventId : undefined,
    format,
    encoding,
    sha256: sha,
    zlibSha256: zlibSha && /^[0-9a-f]{64}$/.test(zlibSha) ? zlibSha : undefined,
    rawSize,
    zlibSize: zlibBytes.byteLength,
    qrReady: zlibBytes.byteLength <= MAX_QR_BINARY_BYTES,
    layers,
    summary: tagVal("summary"),
    tags,
    payloadBase64: event.content.replace(/\s+/g, ""),
  };
}

/**
 * Full async verification of a parsed kind-2006 event: decompresses zlib,
 * parses the safetensors header, and verifies SHA-256 against the signed tag.
 */
export async function decodeAndVerifyWeightPatch(parsed: ParsedWeightPatchEvent): Promise<{
  safetensorsBytes: Uint8Array;
  zlibBytes: Uint8Array;
  header: ParsedSafetensorsHeader;
}> {
  const zlibBytes = base64ToBytes(parsed.payloadBase64);
  if (parsed.zlibSha256) {
    const zDigest = await sha256Hex(zlibBytes);
    if (zDigest !== parsed.zlibSha256) {
      throw new Error(`Compressed patch SHA-256 mismatch: expected ${parsed.zlibSha256}, got ${zDigest}`);
    }
  }
  const safetensorsBytes = await zlibDecompress(zlibBytes, MAX_PATCH_RAW_BYTES);
  const rawDigest = await sha256Hex(safetensorsBytes);
  if (rawDigest !== parsed.sha256) {
    throw new Error(`Safetensors SHA-256 mismatch: expected ${parsed.sha256}, got ${rawDigest}`);
  }
  const header = parseSafetensorsHeader(safetensorsBytes);
  return { safetensorsBytes, zlibBytes, header };
}
