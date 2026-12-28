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

/** Max zlib-compressed payload size allowed in a safetensors kind-2006 event (64 KiB). */
export const MAX_PATCH_ZLIB_BYTES = 64 * 1024;

/** Max uncompressed safetensors size (512 KiB zip-bomb safety cap). */
export const MAX_PATCH_RAW_BYTES = 512 * 1024;

/** Max zlib-compressed payload size allowed in a Weightless GLP GGUF v3 kind-2006 event (1.375 MiB; fits inside 2 MiB relay frame after base64). */
export const MAX_GLP_PATCH_ZLIB_BYTES = 1408 * 1024;

/** Max uncompressed Weightless GLP GGUF v3 size (2 MiB zip-bomb safety cap). */
export const MAX_GLP_PATCH_RAW_BYTES = 2 * 1024 * 1024;

/** Max binary payload capacity of a single Version-40 ECC-L QR code. */
export const MAX_QR_BINARY_BYTES = 2953;

export const PATCH_ENCODING = "safetensors+zlib+base64";
export const GLP_GGUF_ENCODING = "gguf+zlib+base64";

export type WeightPatchFormat = "rank1-q4" | "lora" | "steering" | "glp-gguf" | "safetensors";

export interface ParsedGlpMetadata {
  specVersion: number;
  mode: string;
  hookPoint?: string;
  alphaDefault?: number;
  rank?: number;
  hiddenSize: number;
  baseModel?: string;
  baseRevision?: string;
  author?: string;
  license?: string;
  name?: string;
  description?: string;
  layerIndices: number[];
  layerRange: string;
  contentSha256?: string;
  computedContentSha256?: string;
}

export interface SafetensorsTensorInfo {
  name: string;
  dtype: string;
  shape: number[];
  dataOffsets: [number, number];
  byteLength: number;
}

export interface ParsedSafetensorsHeader {
  container?: "safetensors" | "gguf";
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
  /** Extracted Weightless GLP GGUF v3 metadata when format === "glp-gguf". */
  glp?: ParsedGlpMetadata;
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
  /** Optional Weightless GLP GGUF summary tags (available immediately without decompressing). */
  glpVersion?: number;
  glpHook?: string;
  glpAlpha?: number;
  glpHidden?: number;
  glpLayers?: string;
  glpContentSha256?: string;
  /** Base64-encoded zlib payload stored in `event.content` (empty when deferred via metadata index). */
  payloadBase64: string;
  /** True when loaded from a metadata-only index (`/api/patches-index.json`) and binary content must be fetched on demand before verify/download. */
  payloadOmitted?: boolean;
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
    container: "safetensors",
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

// ---------------------------------------------------------------------------
// Weightless GLP GGUF v3 header parser & integrity verification
// ---------------------------------------------------------------------------

export function isGgufHeader(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x47 && // 'G'
    bytes[1] === 0x47 && // 'G'
    bytes[2] === 0x55 && // 'U'
    bytes[3] === 0x46 // 'F'
  );
}

function parseGlpLayerIndex(tensorName: string): number | null {
  let numStr: string | null = null;
  if (tensorName.startsWith("direction.")) {
    numStr = tensorName.slice("direction.".length);
  } else if (tensorName.startsWith("glp.layer.") && tensorName.endsWith(".direction")) {
    numStr = tensorName.slice("glp.layer.".length, -".direction".length);
  } else if (tensorName.startsWith("glp.layers.") && tensorName.endsWith(".direction")) {
    numStr = tensorName.slice("glp.layers.".length, -".direction".length);
  } else if (tensorName.startsWith("blk.") && tensorName.endsWith(".glp.direction")) {
    numStr = tensorName.slice("blk.".length, -".glp.direction".length);
  } else if (tensorName.startsWith("layer.") && tensorName.endsWith(".direction")) {
    numStr = tensorName.slice("layer.".length, -".direction".length);
  }
  if (!numStr || !/^\d+$/.test(numStr)) return null;
  const idx = Number(numStr);
  return Number.isSafeInteger(idx) && idx >= 0 && idx <= 4096 ? idx : null;
}

export function formatGlpLayerRange(sortedIndices: number[]): string {
  if (sortedIndices.length === 0) return "";
  const parts: string[] = [];
  let start = sortedIndices[0];
  let prev = sortedIndices[0];
  for (let i = 1; i < sortedIndices.length; i++) {
    const cur = sortedIndices[i];
    if (cur === prev + 1) {
      prev = cur;
    } else {
      parts.push(start === prev ? `L${start}` : `L${start}-${prev}`);
      start = cur;
      prev = cur;
    }
  }
  parts.push(start === prev ? `L${start}` : `L${start}-${prev}`);
  return parts.join(",");
}

/**
 * Strictly parse and validate a Weightless GLP GGUF v3 control-vector binary.
 * Verifies GGUF v3 magic/header, `glp.*` KV metadata, finite `F32` unit-norm
 * direction tensors (`|norm - 1| <= 1e-3`), non-overlapping bounds, and
 * `glp.layer_ids_zero_based` consistency.
 */
export function parseGlpGgufHeader(raw: Uint8Array): ParsedSafetensorsHeader {
  if (!isGgufHeader(raw) || raw.byteLength < 24) {
    throw new Error("Invalid GGUF header (too short or bad magic)");
  }
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const dec = new TextDecoder("utf-8", { fatal: true });
  let pos = 4;

  const ensure = (n: number) => {
    if (n < 0 || pos + n > raw.byteLength) {
      throw new Error("Truncated GGUF v3 payload");
    }
  };
  const readU32 = (): number => {
    ensure(4);
    const v = dv.getUint32(pos, true);
    pos += 4;
    return v;
  };
  const readU64Safe = (): number => {
    ensure(8);
    const lo = dv.getUint32(pos, true);
    const hi = dv.getUint32(pos + 4, true);
    pos += 8;
    if (hi > 0x1fffff) throw new Error("GGUF u64 integer overflow");
    return hi * 4294967296 + lo;
  };
  const readStr = (): string => {
    const len = readU64Safe();
    if (len > 65536) throw new Error(`GGUF string exceeds 64 KiB (${len})`);
    ensure(len);
    const s = dec.decode(raw.subarray(pos, pos + len));
    pos += len;
    return s;
  };

  const version = readU32();
  if (version !== 3) {
    throw new Error(`Unsupported GGUF version ${version} (expected 3 for Weightless GLP)`);
  }
  const tensorCount = readU64Safe();
  const kvCount = readU64Safe();
  if (tensorCount === 0 || tensorCount > 512) {
    throw new Error(`Invalid GLP GGUF tensor count (${tensorCount})`);
  }
  if (kvCount > 2048) {
    throw new Error(`GGUF KV count exceeds limit (${kvCount})`);
  }

  type GgufVal = number | bigint | boolean | string | GgufVal[];
  const readVal = (vt: number, depth = 0): GgufVal => {
    if (depth > 4) throw new Error("GGUF nested array depth exceeded");
    switch (vt) {
      case 0: {
        ensure(1);
        return raw[pos++];
      }
      case 1: {
        ensure(1);
        const v = dv.getInt8(pos);
        pos += 1;
        return v;
      }
      case 2: {
        ensure(2);
        const v = dv.getUint16(pos, true);
        pos += 2;
        return v;
      }
      case 3: {
        ensure(2);
        const v = dv.getInt16(pos, true);
        pos += 2;
        return v;
      }
      case 4:
        return readU32();
      case 5: {
        ensure(4);
        const v = dv.getInt32(pos, true);
        pos += 4;
        return v;
      }
      case 6: {
        ensure(4);
        const v = dv.getFloat32(pos, true);
        pos += 4;
        return v;
      }
      case 7: {
        ensure(1);
        return raw[pos++] !== 0;
      }
      case 8:
        return readStr();
      case 9: {
        const elemType = readU32();
        const cnt = readU64Safe();
        if (cnt > 8192) throw new Error(`GGUF array count exceeds limit (${cnt})`);
        const arr: GgufVal[] = [];
        for (let i = 0; i < cnt; i++) arr.push(readVal(elemType, depth + 1));
        return arr;
      }
      case 10:
        return readU64Safe();
      case 11: {
        ensure(8);
        const v = dv.getBigInt64(pos, true);
        pos += 8;
        return v;
      }
      case 12: {
        ensure(8);
        const v = dv.getFloat64(pos, true);
        pos += 8;
        return v;
      }
      default:
        throw new Error(`Unsupported GGUF KV value type ${vt}`);
    }
  };

  const kvs = new Map<string, GgufVal>();
  const metadata: Record<string, string> = {};
  for (let i = 0; i < kvCount; i++) {
    const k = readStr();
    const vt = readU32();
    const v = readVal(vt);
    kvs.set(k, v);
    metadata[k] = Array.isArray(v) ? JSON.stringify(v) : String(v);
  }

  // Parse tensor info table
  interface RawTensor {
    name: string;
    layerIndex: number;
    dims: number[];
    ggmlType: number;
    offset: number;
    byteLength: number;
  }
  const rawTensors: RawTensor[] = [];
  const seenLayers = new Set<number>();
  let hiddenSize = 0;

  for (let i = 0; i < tensorCount; i++) {
    const name = readStr();
    const ndim = readU32();
    if (ndim < 1 || ndim > 4) {
      throw new Error(`Invalid GGUF tensor ndim (${ndim}) on "${name}"`);
    }
    const dims: number[] = [];
    for (let d = 0; d < ndim; d++) dims.push(readU64Safe());
    const ggmlType = readU32();
    const offset = readU64Safe();

    if (ggmlType !== 0) {
      throw new Error(`GLP tensor "${name}" must be GGML_TYPE_F32 (0), got ${ggmlType}`);
    }
    const layerIndex = parseGlpLayerIndex(name);
    if (layerIndex === null) {
      throw new Error(`Unrecognized GLP direction tensor name "${name}"`);
    }
    if (seenLayers.has(layerIndex)) {
      throw new Error(`Duplicate GLP layer index ${layerIndex}`);
    }
    seenLayers.add(layerIndex);

    let dim = 0;
    if (dims.length === 1) {
      dim = dims[0];
    } else if (dims.length === 2 && (dims[0] === 1 || dims[1] === 1)) {
      dim = Math.max(dims[0], dims[1]);
    } else {
      throw new Error(`GLP tensor "${name}" must be 1-D vector, got shape [${dims.join(",")}]`);
    }
    if (dim < 1 || dim > 131072) {
      throw new Error(`GLP tensor "${name}" has invalid hidden dimension ${dim}`);
    }
    if (hiddenSize === 0) {
      hiddenSize = dim;
    } else if (dim !== hiddenSize) {
      throw new Error(`GLP tensor "${name}" dim ${dim} mismatches hidden_size ${hiddenSize}`);
    }
    rawTensors.push({
      name,
      layerIndex,
      dims: [dim],
      ggmlType,
      offset,
      byteLength: dim * 4,
    });
  }

  const alignRaw = kvs.get("general.alignment");
  const alignment = typeof alignRaw === "number" ? alignRaw : 32;
  if (
    !Number.isInteger(alignment) ||
    alignment < 1 ||
    alignment > 65536 ||
    (alignment & (alignment - 1)) !== 0
  ) {
    throw new Error(`Invalid GGUF general.alignment (${alignment})`);
  }
  const dataStart = Math.ceil(pos / alignment) * alignment;
  if (dataStart > raw.byteLength) {
    throw new Error("GGUF tensor data offset exceeds file length");
  }
  const dataByteLength = raw.byteLength - dataStart;

  // Validate GLP metadata
  const vSpec = kvs.get("glp.spec_version");
  const vLegacy = kvs.get("glp.version");
  const numOf = (v: GgufVal | undefined): number | undefined =>
    typeof v === "number" && Number.isFinite(v) ? v : undefined;
  const strOf = (v: GgufVal | undefined): string | undefined =>
    typeof v === "string" && v.trim() ? v.trim() : undefined;

  const specV = numOf(vSpec);
  const legV = numOf(vLegacy);
  if (specV !== undefined && legV !== undefined && specV !== legV) {
    throw new Error("Conflicting glp.spec_version and glp.version metadata");
  }
  const specVersion = specV ?? legV;
  if (specVersion === undefined || !Number.isInteger(specVersion) || specVersion < 1 || specVersion > 3) {
    throw new Error("Missing or invalid glp.spec_version / glp.version (expected 1, 2, or 3)");
  }

  const mode = strOf(kvs.get("glp.mode")) ?? "project";
  if (mode !== "project") {
    throw new Error(`Unsupported glp.mode "${mode}" (expected "project")`);
  }
  const hookPoint = strOf(kvs.get("glp.hook_point"));
  if (specVersion === 3 && !hookPoint) {
    throw new Error("glp.spec_version=3 requires explicit glp.hook_point metadata");
  }
  const alphaDef = numOf(kvs.get("glp.alpha_default"));
  const alphaLeg = numOf(kvs.get("glp.alpha"));
  if (alphaDef !== undefined && alphaLeg !== undefined && Math.abs(alphaDef - alphaLeg) > 1e-6) {
    throw new Error("Conflicting glp.alpha_default and glp.alpha metadata");
  }
  const alphaDefault = alphaDef ?? alphaLeg;
  if (alphaDefault !== undefined && (!Number.isFinite(alphaDefault) || alphaDefault < 0 || alphaDefault > 8)) {
    throw new Error(`Invalid glp.alpha (${alphaDefault}; must be finite in [0.0, 8.0])`);
  }
  const rank = numOf(kvs.get("glp.rank"));
  if (rank !== undefined && rank !== 1) {
    throw new Error(`Unsupported glp.rank (${rank}; expected 1)`);
  }
  const metaHidden = numOf(kvs.get("glp.hidden_size"));
  if (metaHidden !== undefined && metaHidden !== hiddenSize) {
    throw new Error(`glp.hidden_size (${metaHidden}) mismatches tensor width (${hiddenSize})`);
  }

  const contentSha256 = strOf(kvs.get("glp.content_sha256"))?.toLowerCase();
  if (contentSha256 !== undefined && !/^[0-9a-f]{64}$/.test(contentSha256)) {
    throw new Error("glp.content_sha256 must be 64 lowercase hex characters");
  }

  // Validate bounds, non-overlap, finiteness, and unit L2 norm on every tensor
  const byOffset = [...rawTensors].sort((a, b) => a.offset - b.offset);
  for (let i = 0; i < byOffset.length; i++) {
    const t = byOffset[i];
    if (t.offset + t.byteLength > dataByteLength) {
      throw new Error(`GLP tensor "${t.name}" exceeds GGUF data section bounds`);
    }
    if (i > 0 && t.offset < byOffset[i - 1].offset + byOffset[i - 1].byteLength) {
      throw new Error(`Overlapping GGUF tensor spans between "${byOffset[i - 1].name}" and "${t.name}"`);
    }
    const baseOff = dataStart + t.offset;
    let sumSq = 0;
    for (let j = 0; j < hiddenSize; j++) {
      const f = dv.getFloat32(baseOff + j * 4, true);
      if (!Number.isFinite(f)) {
        throw new Error(`GLP tensor "${t.name}" contains non-finite float at index ${j}`);
      }
      sumSq += f * f;
    }
    const norm = Math.sqrt(sumSq);
    if (Math.abs(norm - 1.0) > 1e-3) {
      throw new Error(`GLP tensor "${t.name}" L2 norm ${norm.toFixed(6)} outside unit tolerance (1 ± 1e-3)`);
    }
  }

  // Sort tensors ascending by layer index
  rawTensors.sort((a, b) => a.layerIndex - b.layerIndex);
  const layerIndices = rawTensors.map((t) => t.layerIndex);

  const layerIdsStr = strOf(kvs.get("glp.layer_ids_zero_based"));
  if (layerIdsStr !== undefined) {
    const declared = layerIdsStr
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        if (!/^\d+$/.test(s)) throw new Error(`Invalid integer "${s}" in glp.layer_ids_zero_based`);
        return Number(s);
      })
      .sort((a, b) => a - b);
    if (
      declared.length !== layerIndices.length ||
      declared.some((v, idx) => v !== layerIndices[idx])
    ) {
      throw new Error("glp.layer_ids_zero_based does not match direction tensor layer indices");
    }
  }

  const baseOrg = strOf(kvs.get("general.base_model.0.organization"));
  const baseName = strOf(kvs.get("general.base_model.0.name"));
  const baseModel =
    strOf(kvs.get("glp.base_model")) ??
    strOf(kvs.get("glp.model")) ??
    (baseOrg && baseName ? `${baseOrg}/${baseName}` : baseName);
  const baseRevision =
    strOf(kvs.get("glp.base_revision")) ?? strOf(kvs.get("general.base_model.0.version"));

  const tensors: SafetensorsTensorInfo[] = rawTensors.map((t) => ({
    name: t.name,
    dtype: "F32",
    shape: t.dims,
    dataOffsets: [t.offset, t.offset + t.byteLength],
    byteLength: t.byteLength,
  }));

  return {
    container: "gguf",
    headerByteLength: dataStart,
    dataByteLength,
    totalByteLength: raw.byteLength,
    metadata,
    tensors,
    layers: rawTensors.map((t) => t.name),
    format: "glp-gguf",
    rank1Layers: [],
    glp: {
      specVersion,
      mode,
      hookPoint,
      alphaDefault,
      rank,
      hiddenSize,
      baseModel,
      baseRevision,
      author: strOf(kvs.get("general.author")),
      license: strOf(kvs.get("general.license")),
      name: strOf(kvs.get("general.name")),
      description: strOf(kvs.get("general.description")),
      layerIndices,
      layerRange: formatGlpLayerRange(layerIndices),
      contentSha256,
    },
  };
}

/**
 * Compute and verify `glp.content_sha256` (SHA-256 over raw FP32 tensor bytes
 * in ascending layer index order, matching `msuiche/weightless`).
 */
export async function verifyGlpContentSha256(
  raw: Uint8Array,
  header: ParsedSafetensorsHeader,
): Promise<string> {
  if (!header.glp) throw new Error("Header is not a Weightless GLP GGUF container");
  const totalBytes = header.tensors.reduce((acc, t) => acc + t.byteLength, 0);
  const concat = new Uint8Array(totalBytes);
  let cursor = 0;
  for (const t of header.tensors) {
    const start = header.headerByteLength + t.dataOffsets[0];
    const end = header.headerByteLength + t.dataOffsets[1];
    concat.set(raw.subarray(start, end), cursor);
    cursor += t.byteLength;
  }
  const computed = await sha256Hex(concat);
  if (header.glp.contentSha256 && computed !== header.glp.contentSha256) {
    throw new Error(
      `glp.content_sha256 mismatch: header=${header.glp.contentSha256}, computed=${computed}`,
    );
  }
  header.glp.computedContentSha256 = computed;
  return computed;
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
 * Decode a raw (safetensors or Weightless GLP GGUF v3) or zlib-compressed patch
 * payload and inspect its header, SHA-256 digests, and QR eligibility.
 */
export async function inspectWeightPatchBytes(inputBytes: Uint8Array): Promise<{
  safetensorsBytes: Uint8Array;
  zlibBytes: Uint8Array;
  header: ParsedSafetensorsHeader;
  sha256: string;
  zlibSha256: string;
  qrReady: boolean;
}> {
  let rawBytes: Uint8Array;
  let zlibBytes: Uint8Array;
  if (isZlibHeader(inputBytes)) {
    if (inputBytes.byteLength > MAX_GLP_PATCH_ZLIB_BYTES) {
      throw new Error(`Compressed patch exceeds max ${MAX_GLP_PATCH_ZLIB_BYTES} bytes`);
    }
    zlibBytes = inputBytes;
    rawBytes = await zlibDecompress(inputBytes, MAX_GLP_PATCH_RAW_BYTES);
  } else {
    if (inputBytes.byteLength > MAX_GLP_PATCH_RAW_BYTES) {
      throw new Error(`Patch exceeds max ${MAX_GLP_PATCH_RAW_BYTES} bytes`);
    }
    rawBytes = inputBytes;
    zlibBytes = await zlibCompress(rawBytes);
  }

  let header: ParsedSafetensorsHeader;
  if (isGgufHeader(rawBytes)) {
    if (rawBytes.byteLength > MAX_GLP_PATCH_RAW_BYTES) {
      throw new Error(`GLP GGUF patch exceeds max ${MAX_GLP_PATCH_RAW_BYTES} bytes`);
    }
    if (zlibBytes.byteLength > MAX_GLP_PATCH_ZLIB_BYTES) {
      throw new Error(
        `Compressed GLP GGUF patch (${zlibBytes.byteLength} B) exceeds max ${MAX_GLP_PATCH_ZLIB_BYTES} bytes`,
      );
    }
    header = parseGlpGgufHeader(rawBytes);
    await verifyGlpContentSha256(rawBytes, header);
  } else {
    if (rawBytes.byteLength > MAX_PATCH_RAW_BYTES) {
      throw new Error(`Safetensors patch exceeds max ${MAX_PATCH_RAW_BYTES} bytes`);
    }
    if (zlibBytes.byteLength > MAX_PATCH_ZLIB_BYTES) {
      throw new Error(
        `Compressed patch (${zlibBytes.byteLength} B) exceeds max ${MAX_PATCH_ZLIB_BYTES} bytes`,
      );
    }
    header = parseSafetensorsHeader(rawBytes);
  }

  const [rawDigest, zlibDigest] = await Promise.all([sha256Hex(rawBytes), sha256Hex(zlibBytes)]);
  return {
    safetensorsBytes: rawBytes,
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
  const encoding = inspected.header.format === "glp-gguf" ? GLP_GGUF_ENCODING : PATCH_ENCODING;

  const tags: string[][] = [
    ["title", title],
    ["base", baseModelId],
    ["format", inspected.header.format],
    ["encoding", encoding],
    ["sha256", inspected.sha256],
    ["zsha256", inspected.zlibSha256],
    ["size", String(inspected.safetensorsBytes.byteLength)],
    ["zsize", String(inspected.zlibBytes.byteLength)],
  ];

  if (inspected.header.glp) {
    const g = inspected.header.glp;
    tags.push(["glp_version", String(g.specVersion)]);
    if (g.hookPoint) tags.push(["glp_hook", g.hookPoint]);
    if (g.alphaDefault !== undefined) tags.push(["glp_alpha", String(g.alphaDefault)]);
    tags.push(["glp_hidden", String(g.hiddenSize)]);
    if (g.layerRange) tags.push(["glp_layers", g.layerRange]);
    const csha = g.contentSha256 ?? g.computedContentSha256;
    if (csha) tags.push(["glp_content_sha256", csha]);
  }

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
  if (inspected.header.format === "glp-gguf") {
    tagSet.add("weightless");
    tagSet.add("steering");
  }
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
  opts?: { skipSignatureVerification?: boolean; allowOmittedPayload?: boolean },
): ParsedWeightPatchEvent | null {
  if (!event || event.kind !== WEIGHT_PATCH_EVENT_KIND) return null;
  const isOmitted = Boolean(opts?.allowOmittedPayload && (!event.content || event.content.length === 0));
  if (!opts?.skipSignatureVerification && !isOmitted) {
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
  const isGlp = encoding === GLP_GGUF_ENCODING;
  if (
    !title ||
    !baseModelId ||
    (encoding !== PATCH_ENCODING && !isGlp) ||
    !sha ||
    !/^[0-9a-f]{64}$/.test(sha)
  ) {
    return null;
  }

  const maxZlib = isGlp ? MAX_GLP_PATCH_ZLIB_BYTES : MAX_PATCH_ZLIB_BYTES;
  const maxRaw = isGlp ? MAX_GLP_PATCH_RAW_BYTES : MAX_PATCH_RAW_BYTES;
  let zlibByteLength = 0;
  let payloadBase64 = "";

  if (isOmitted) {
    const zsizeTag = Number(tagVal("zsize") ?? 0);
    if (!Number.isInteger(zsizeTag) || zsizeTag <= 0 || zsizeTag > maxZlib) {
      return null;
    }
    zlibByteLength = zsizeTag;
  } else {
    let zlibBytes: Uint8Array;
    try {
      zlibBytes = base64ToBytes(event.content);
    } catch {
      return null;
    }
    if (zlibBytes.byteLength === 0 || zlibBytes.byteLength > maxZlib) {
      return null;
    }
    if (!isZlibHeader(zlibBytes)) {
      return null;
    }
    zlibByteLength = zlibBytes.byteLength;
    payloadBase64 = event.content.replace(/\s+/g, "");
  }

  const rawSizeTag = Number(tagVal("size") ?? 0);
  const rawSize =
    Number.isInteger(rawSizeTag) && rawSizeTag > 0 && rawSizeTag <= maxRaw ? rawSizeTag : 0;
  const zlibSha = tagVal("zsha256")?.toLowerCase();
  const baseHash = tagVal("x")?.toLowerCase();
  const baseEventId = tagVal("e")?.toLowerCase();
  const formatRaw = tagVal("format") ?? (isGlp ? "glp-gguf" : "safetensors");
  const format: WeightPatchFormat = isGlp
    ? "glp-gguf"
    : formatRaw === "rank1-q4" || formatRaw === "lora" || formatRaw === "steering"
      ? formatRaw
      : "safetensors";

  const glpVersionRaw = Number(tagVal("glp_version"));
  const glpVersion =
    Number.isInteger(glpVersionRaw) && glpVersionRaw >= 1 && glpVersionRaw <= 3
      ? glpVersionRaw
      : undefined;
  const glpAlphaRaw = Number(tagVal("glp_alpha"));
  const glpAlpha =
    tagVal("glp_alpha") !== undefined &&
    Number.isFinite(glpAlphaRaw) &&
    glpAlphaRaw >= 0 &&
    glpAlphaRaw <= 8
      ? glpAlphaRaw
      : undefined;
  const glpHiddenRaw = Number(tagVal("glp_hidden"));
  const glpHidden =
    Number.isInteger(glpHiddenRaw) && glpHiddenRaw > 0 && glpHiddenRaw <= 131072
      ? glpHiddenRaw
      : undefined;
  const glpContentSha = tagVal("glp_content_sha256")?.toLowerCase();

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
    zlibSize: zlibByteLength,
    qrReady: zlibByteLength <= MAX_QR_BINARY_BYTES,
    layers,
    summary: tagVal("summary"),
    tags,
    glpVersion,
    glpHook: tagVal("glp_hook"),
    glpAlpha,
    glpHidden,
    glpLayers: tagVal("glp_layers"),
    glpContentSha256: glpContentSha && /^[0-9a-f]{64}$/.test(glpContentSha) ? glpContentSha : undefined,
    payloadBase64,
    ...(isOmitted ? { payloadOmitted: true } : {}),
  };
}

/**
 * Full async verification of a parsed kind-2006 event: decompresses zlib,
 * parses the safetensors or Weightless GLP GGUF v3 header, and verifies
 * SHA-256 (plus `glp.content_sha256` when present) against the signed tags.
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
  const isGlp = parsed.encoding === GLP_GGUF_ENCODING;
  const rawBytes = await zlibDecompress(
    zlibBytes,
    isGlp ? MAX_GLP_PATCH_RAW_BYTES : MAX_PATCH_RAW_BYTES,
  );
  const rawDigest = await sha256Hex(rawBytes);
  if (rawDigest !== parsed.sha256) {
    throw new Error(
      `${isGlp ? "GLP GGUF" : "Safetensors"} SHA-256 mismatch: expected ${parsed.sha256}, got ${rawDigest}`,
    );
  }
  let header: ParsedSafetensorsHeader;
  if (isGlp) {
    header = parseGlpGgufHeader(rawBytes);
    await verifyGlpContentSha256(rawBytes, header);
  } else {
    header = parseSafetensorsHeader(rawBytes);
  }
  return { safetensorsBytes: rawBytes, zlibBytes, header };
}
