/**
 * `nf patch <inspect|list|publish|export|apply>` — Nostr-native safetensors
 * weight patches & QR micro-adapters (kind: 2006).
 */
import { readFile, writeFile, copyFile, stat } from "node:fs/promises";
import path from "node:path";
import { nip19 } from "nostr-tools";
import {
  RelayPool,
  WEIGHT_PATCH_EVENT_KIND,
  MAX_QR_BINARY_BYTES,
  createWeightPatchEvent,
  decodeAndVerifyWeightPatch,
  dequantizeQ4NibbleVector,
  inspectWeightPatchBytes,
  parseSafetensorsHeader,
  parseWeightPatchEvent,
  type ParsedWeightPatchEvent,
} from "@nostrface/core/node";
import { decodeSecretKey } from "./nsec.js";
import { safeJoin } from "./engine/store.js";

const HEX64_RE = /^[0-9a-f]{64}$/i;

async function fetchPatchEventById(
  eventId: string,
  relays: string[],
): Promise<ParsedWeightPatchEvent> {
  if (relays.length === 0) {
    throw new Error("patch: --relays ws://... or NF_RELAYS env is required to fetch an event ID");
  }
  const pool = new RelayPool(relays, { timeoutMs: 15_000 });
  await pool.connect();
  try {
    const events = await pool.query({
      ids: [eventId.toLowerCase()],
      kinds: [WEIGHT_PATCH_EVENT_KIND],
      limit: 1,
    });
    const ev = events[0];
    if (!ev) throw new Error(`patch: event ${eventId} not found on relays`);
    const parsed = parseWeightPatchEvent(ev);
    if (!parsed) throw new Error(`patch: event ${eventId} failed signature or payload validation`);
    return parsed;
  } finally {
    pool.close();
  }
}

export async function runPatchInspect(
  opts: { target: string; relays: string[] },
  write: (s: string) => void = (s) => process.stdout.write(s),
): Promise<number> {
  const target = opts.target.trim();
  if (HEX64_RE.test(target)) {
    const parsed = await fetchPatchEventById(target, opts.relays);
    const verified = await decodeAndVerifyWeightPatch(parsed);
    write(
      JSON.stringify(
        {
          ok: true,
          source: "nostr",
          eventId: parsed.id,
          pubkey: parsed.pubkey,
          npub: nip19.npubEncode(parsed.pubkey),
          createdAt: parsed.createdAt,
          title: parsed.title,
          baseModelId: parsed.baseModelId,
          baseInfoHashHex: parsed.baseInfoHashHex ?? null,
          summary: parsed.summary ?? null,
          format: verified.header.format,
          sha256: parsed.sha256,
          zlibSha256: parsed.zlibSha256 ?? null,
          rawSize: verified.safetensorsBytes.byteLength,
          zlibSize: verified.zlibBytes.byteLength,
          qrReady: parsed.qrReady,
          qrMaxBytes: MAX_QR_BINARY_BYTES,
          layers: verified.header.layers,
          rank1Layers: verified.header.rank1Layers,
          glp: verified.header.glp ?? null,
          tensors: verified.header.tensors,
        },
        null,
        2,
      ) + "\n",
    );
    return 0;
  }

  const bytes = new Uint8Array(await readFile(path.resolve(target)));
  const inspected = await inspectWeightPatchBytes(bytes);
  write(
    JSON.stringify(
      {
        ok: true,
        source: "file",
        file: path.resolve(target),
        format: inspected.header.format,
        sha256: inspected.sha256,
        zlibSha256: inspected.zlibSha256,
        rawSize: inspected.safetensorsBytes.byteLength,
        zlibSize: inspected.zlibBytes.byteLength,
        qrReady: inspected.qrReady,
        qrMaxBytes: MAX_QR_BINARY_BYTES,
        layers: inspected.header.layers,
        rank1Layers: inspected.header.rank1Layers,
        glp: inspected.header.glp ?? null,
        tensors: inspected.header.tensors,
      },
      null,
      2,
    ) + "\n",
  );
  return 0;
}

export async function runPatchList(
  opts: { base?: string; limit?: number; relays: string[] },
  write: (s: string) => void = (s) => process.stdout.write(s),
): Promise<number> {
  if (opts.relays.length === 0) {
    throw new Error("patch list: --relays ws://... or NF_RELAYS env is required");
  }
  const pool = new RelayPool(opts.relays, { timeoutMs: 15_000 });
  await pool.connect();
  try {
    const events = await pool.query({
      kinds: [WEIGHT_PATCH_EVENT_KIND],
      limit: opts.limit ?? 100,
    });
    const baseFilter = opts.base?.trim().toLowerCase();
    const patches = events
      .map((ev) => parseWeightPatchEvent(ev))
      .filter((p): p is ParsedWeightPatchEvent => p !== null)
      .filter((p) => !baseFilter || p.baseModelId.toLowerCase().includes(baseFilter))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, opts.limit ?? 50);

    write(
      JSON.stringify(
        {
          ok: true,
          count: patches.length,
          patches: patches.map((p) => ({
            id: p.id,
            title: p.title,
            baseModelId: p.baseModelId,
            baseInfoHashHex: p.baseInfoHashHex ?? null,
            format: p.format,
            rawSize: p.rawSize,
            zlibSize: p.zlibSize,
            qrReady: p.qrReady,
            layers: p.layers,
            sha256: p.sha256,
            pubkey: p.pubkey,
            npub: nip19.npubEncode(p.pubkey),
            createdAt: p.createdAt,
            summary: p.summary ?? null,
          })),
        },
        null,
        2,
      ) + "\n",
    );
    return 0;
  } finally {
    pool.close();
  }
}

export async function runPatchPublish(
  opts: {
    file: string;
    baseModelId?: string;
    title?: string;
    baseInfoHashHex?: string;
    summary?: string;
    tags?: string[];
    dryRun?: boolean;
    relays: string[];
    nsec?: string;
  },
  write: (s: string) => void = (s) => process.stdout.write(s),
): Promise<number> {
  const bytes = new Uint8Array(await readFile(path.resolve(opts.file)));
  const inspected = await inspectWeightPatchBytes(bytes);
  const baseModelId = (opts.baseModelId?.trim() || inspected.header.glp?.baseModel || "").trim();
  if (!baseModelId) {
    throw new Error("patch publish: --base org/model is required (not found in file metadata)");
  }
  const title =
    opts.title?.trim() ||
    inspected.header.glp?.name ||
    `${baseModelId.split("/").pop() ?? baseModelId} ${inspected.header.format} patch`;
  const summary = opts.summary?.trim() || inspected.header.glp?.description || undefined;

  if (opts.dryRun) {
    write(
      JSON.stringify(
        {
          ok: true,
          dryRun: true,
          title,
          baseModelId,
          format: inspected.header.format,
          rawSize: inspected.safetensorsBytes.byteLength,
          zlibSize: inspected.zlibBytes.byteLength,
          qrReady: inspected.qrReady,
          layers: inspected.header.layers,
          glp: inspected.header.glp ?? null,
          sha256: inspected.sha256,
        },
        null,
        2,
      ) + "\n",
    );
    return 0;
  }

  if (!opts.nsec) {
    throw new Error(
      "patch publish: Nostr key required (--nsec nsec1..., NF_NSEC env, or ~/.config/nostrface/nkey via `nf ui`)",
    );
  }
  if (opts.relays.length === 0) {
    throw new Error("patch publish: --relays ws://... or NF_RELAYS env is required");
  }

  const secretKey = decodeSecretKey(opts.nsec);
  const event = await createWeightPatchEvent(
    {
      title,
      baseModelId,
      baseInfoHashHex: opts.baseInfoHashHex,
      summary,
      tags: opts.tags,
      zlibBytes: inspected.zlibBytes,
    },
    secretKey,
  );

  const pool = new RelayPool(opts.relays, { timeoutMs: 15_000 });
  await pool.connect();
  try {
    const res = await pool.publish(event);
    write(
      JSON.stringify(
        {
          ok: res.accepted,
          eventId: event.id,
          pubkey: event.pubkey,
          npub: nip19.npubEncode(event.pubkey),
          title,
          baseModelId,
          format: inspected.header.format,
          rawSize: inspected.safetensorsBytes.byteLength,
          zlibSize: inspected.zlibBytes.byteLength,
          qrReady: inspected.qrReady,
          glp: inspected.header.glp ?? null,
          sha256: inspected.sha256,
          relaysAccepted: res.accepted ? opts.relays.length : 0,
        },
        null,
        2,
      ) + "\n",
    );
    return res.accepted ? 0 : 1;
  } finally {
    pool.close();
  }
}

export async function runPatchExport(
  opts: { eventId: string; outPath: string; zlib?: boolean; relays: string[] },
  write: (s: string) => void = (s) => process.stdout.write(s),
): Promise<number> {
  const parsed = await fetchPatchEventById(opts.eventId, opts.relays);
  const verified = await decodeAndVerifyWeightPatch(parsed);
  const outBytes = opts.zlib ? verified.zlibBytes : verified.safetensorsBytes;
  const resolved = path.resolve(opts.outPath);
  await writeFile(resolved, outBytes);
  const isGlp = verified.header.format === "glp-gguf";
  const alpha = verified.header.glp?.alphaDefault ?? parsed.glpAlpha ?? 1.0;
  write(
    JSON.stringify(
      {
        ok: true,
        eventId: parsed.id,
        out: resolved,
        format: verified.header.format,
        encoding: opts.zlib ? "zlib" : isGlp ? "gguf" : "safetensors",
        bytes: outBytes.byteLength,
        sha256: parsed.sha256,
        ...(isGlp
          ? {
              glp: verified.header.glp ?? null,
              ds41ServeHint: `--glp ${resolved} --glp-alpha ${alpha} --glp-dual-model`,
            }
          : {}),
      },
      null,
      2,
    ) + "\n",
  );
  return 0;
}

// ---------------------------------------------------------------------------
// BF16 / F16 / F32 conversion helpers for in-place rank-1 Q4 patch application
// ---------------------------------------------------------------------------

function bf16ToF32(u16: number): number {
  const buf = new ArrayBuffer(4);
  const dv = new DataView(buf);
  dv.setUint32(0, u16 << 16, true);
  return dv.getFloat32(0, true);
}

function f32ToBf16(val: number): number {
  const buf = new ArrayBuffer(4);
  const dv = new DataView(buf);
  dv.setFloat32(0, val, true);
  const bits = dv.getUint32(0, true);
  // Round-to-nearest-even
  const lsb = (bits >>> 16) & 1;
  return ((bits + 0x7fff + lsb) >>> 16) & 0xffff;
}

function f16ToF32(h: number): number {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 0x1f) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

function f32ToF16(val: number): number {
  const buf = new ArrayBuffer(4);
  const dv = new DataView(buf);
  dv.setFloat32(0, val, true);
  const x = dv.getUint32(0, true);
  const sign = (x >>> 16) & 0x8000;
  let exp = ((x >>> 23) & 0xff) - 127 + 15;
  let frac = (x >>> 13) & 0x03ff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    frac = (frac | 0x0400) >>> (1 - exp);
    return sign | frac;
  }
  if (exp >= 31) return sign | 0x7c00;
  return sign | (exp << 10) | frac;
}

/**
 * Apply a rank-1 Q4 weight patch (`W_new = W_old + alpha * (u @ v^T)`) to a
 * local `.safetensors` file (or sharded directory with `model.safetensors.index.json`).
 * Supports `F32`, `BF16`, and `F16` target weight matrices.
 */
export async function runPatchApply(
  opts: {
    target: string;
    modelPath: string;
    outPath?: string;
    dryRun?: boolean;
    relays: string[];
  },
  write: (s: string) => void = (s) => process.stdout.write(s),
): Promise<number> {
  let safetensorsBytes: Uint8Array;
  let inspectedHeaderFormat: string | null = null;
  let glpAlpha: number | undefined;
  if (HEX64_RE.test(opts.target.trim())) {
    const parsed = await fetchPatchEventById(opts.target.trim(), opts.relays);
    const verified = await decodeAndVerifyWeightPatch(parsed);
    safetensorsBytes = verified.safetensorsBytes;
    inspectedHeaderFormat = verified.header.format;
    glpAlpha = verified.header.glp?.alphaDefault ?? parsed.glpAlpha;
  } else {
    const raw = new Uint8Array(await readFile(path.resolve(opts.target)));
    const inspected = await inspectWeightPatchBytes(raw);
    safetensorsBytes = inspected.safetensorsBytes;
    inspectedHeaderFormat = inspected.header.format;
    glpAlpha = inspected.header.glp?.alphaDefault;
  }

  if (inspectedHeaderFormat === "glp-gguf") {
    throw new Error(
      `patch apply: Weightless GLP GGUF vectors steer activations at runtime with 0 B extra weight RAM (no weight repacking needed). Export with 'nf patch export ${opts.target.trim()} --out vector.gguf' and pass '--glp vector.gguf --glp-alpha ${glpAlpha ?? 1.0} --glp-dual-model' to ds41-serve.`,
    );
  }

  const patchHeader = parseSafetensorsHeader(safetensorsBytes);
  if (patchHeader.format !== "rank1-q4" || patchHeader.rank1Layers.length === 0) {
    throw new Error(
      `patch apply: currently supports rank1-q4 patches (got "${patchHeader.format}"); use 'nf patch export' to save raw safetensors`,
    );
  }

  const patchDataStart = 8 + patchHeader.headerByteLength;
  const patchTensorMap = new Map(patchHeader.tensors.map((t) => [t.name, t]));
  const modelResolved = path.resolve(opts.modelPath);
  const st = await stat(modelResolved);

  // Resolve target shard file(s)
  let indexWeightMap: Record<string, string> | null = null;
  if (st.isDirectory()) {
    const idxPath = path.join(modelResolved, "model.safetensors.index.json");
    try {
      const idx = JSON.parse(await readFile(idxPath, "utf8")) as {
        weight_map?: Record<string, string>;
      };
      indexWeightMap = idx.weight_map ?? null;
    } catch {
      indexWeightMap = null;
    }
  }

  const applied: { layer: string; tensor: string; shard: string; dtype: string; shape: number[] }[] = [];

  for (const r1 of patchHeader.rank1Layers) {
    const uInfo = patchTensorMap.get(`${r1.layer}::u_q4`)!;
    const vInfo = patchTensorMap.get(`${r1.layer}::v_q4`)!;
    const [uScale, vScale, alpha] = r1.scales ?? [1, 1, 1];
    const uVec = dequantizeQ4NibbleVector(
      safetensorsBytes.subarray(patchDataStart + uInfo.dataOffsets[0], patchDataStart + uInfo.dataOffsets[1]),
      uScale,
    );
    const vVec = dequantizeQ4NibbleVector(
      safetensorsBytes.subarray(patchDataStart + vInfo.dataOffsets[0], patchDataStart + vInfo.dataOffsets[1]),
      vScale,
    );

    const candidateNames = [
      r1.layer,
      `${r1.layer}.weight`,
      `model.${r1.layer}`,
      `model.${r1.layer}.weight`,
    ];

    let shardPath: string;
    if (st.isFile()) {
      shardPath = modelResolved;
    } else if (indexWeightMap) {
      const matchedName = candidateNames.find((n) => Boolean(indexWeightMap![n]));
      if (!matchedName) {
        throw new Error(`patch apply: layer "${r1.layer}" not found in model.safetensors.index.json`);
      }
      const rawShard = indexWeightMap[matchedName];
      const resolvedShard = safeJoin(modelResolved, rawShard);
      if (!resolvedShard) {
        throw new Error(
          `patch apply: unsafe shard path "${rawShard}" in model.safetensors.index.json`,
        );
      }
      shardPath = resolvedShard;
    } else {
      shardPath = path.join(modelResolved, "model.safetensors");
    }

    const shardBuf = new Uint8Array(await readFile(shardPath));
    const shardHeader = parseSafetensorsHeader(shardBuf);
    const targetTensor = shardHeader.tensors.find((t) => candidateNames.includes(t.name));
    if (!targetTensor) {
      throw new Error(`patch apply: tensor for layer "${r1.layer}" not found in ${shardPath}`);
    }
    if (
      targetTensor.shape.length !== 2 ||
      targetTensor.shape[0] !== uVec.length ||
      targetTensor.shape[1] !== vVec.length
    ) {
      throw new Error(
        `patch apply: shape mismatch for "${targetTensor.name}" (model [${targetTensor.shape.join(",")}], patch [${uVec.length},${vVec.length}])`,
      );
    }
    if (!["F32", "BF16", "F16"].includes(targetTensor.dtype)) {
      throw new Error(`patch apply: unsupported target tensor dtype "${targetTensor.dtype}" (need F32, BF16, or F16)`);
    }

    if (!opts.dryRun) {
      const shardDataStart = 8 + shardHeader.headerByteLength + targetTensor.dataOffsets[0];
      const dv = new DataView(shardBuf.buffer, shardBuf.byteOffset, shardBuf.byteLength);
      const rows = uVec.length;
      const cols = vVec.length;
      if (targetTensor.dtype === "F32") {
        for (let r = 0; r < rows; r++) {
          const ua = uVec[r] * alpha;
          const rowOff = shardDataStart + r * cols * 4;
          for (let c = 0; c < cols; c++) {
            const off = rowOff + c * 4;
            dv.setFloat32(off, dv.getFloat32(off, true) + ua * vVec[c], true);
          }
        }
      } else if (targetTensor.dtype === "BF16") {
        for (let r = 0; r < rows; r++) {
          const ua = uVec[r] * alpha;
          const rowOff = shardDataStart + r * cols * 2;
          for (let c = 0; c < cols; c++) {
            const off = rowOff + c * 2;
            const cur = bf16ToF32(dv.getUint16(off, true));
            dv.setUint16(off, f32ToBf16(cur + ua * vVec[c]), true);
          }
        }
      } else if (targetTensor.dtype === "F16") {
        for (let r = 0; r < rows; r++) {
          const ua = uVec[r] * alpha;
          const rowOff = shardDataStart + r * cols * 2;
          for (let c = 0; c < cols; c++) {
            const off = rowOff + c * 2;
            const cur = f16ToF32(dv.getUint16(off, true));
            dv.setUint16(off, f32ToF16(cur + ua * vVec[c]), true);
          }
        }
      }

      const destPath = opts.outPath ? path.resolve(opts.outPath) : shardPath;
      if (destPath === shardPath) {
        const bakPath = `${shardPath}.bak`;
        await copyFile(shardPath, bakPath);
      }
      await writeFile(destPath, shardBuf);
    }

    applied.push({
      layer: r1.layer,
      tensor: targetTensor.name,
      shard: opts.outPath ? path.resolve(opts.outPath) : shardPath,
      dtype: targetTensor.dtype,
      shape: targetTensor.shape,
    });
  }

  write(
    JSON.stringify(
      {
        ok: true,
        dryRun: Boolean(opts.dryRun),
        applied,
      },
      null,
      2,
    ) + "\n",
  );
  return 0;
}
