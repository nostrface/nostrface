import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, it, expect } from "vitest";
import { generateSecretKey } from "nostr-tools";
import {
  WEIGHT_PATCH_EVENT_KIND,
  MAX_QR_BINARY_BYTES,
  GLP_GGUF_ENCODING,
  createWeightPatchEvent,
  parseWeightPatchEvent,
  decodeAndVerifyWeightPatch,
  parseSafetensorsHeader,
  parseGlpGgufHeader,
  dequantizeQ4NibbleVector,
  inspectWeightPatchBytes,
} from "../src/patch.js";

function buildMockGlpGguf(opts?: {
  layers?: number[];
  hiddenSize?: number;
  normScale?: number;
  badContentSha?: boolean;
}): Uint8Array {
  const layers = opts?.layers ?? [1, 2, 3];
  const hiddenSize = opts?.hiddenSize ?? 16;
  const normScale = opts?.normScale ?? 1.0;
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const pushU32 = (v: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v, true);
    chunks.push(b);
  };
  const pushU64 = (v: number) => {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setUint32(0, v >>> 0, true);
    new DataView(b.buffer).setUint32(4, Math.floor(v / 4294967296), true);
    chunks.push(b);
  };
  const pushF32 = (v: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setFloat32(0, v, true);
    chunks.push(b);
  };
  const pushStr = (s: string) => {
    const b = enc.encode(s);
    pushU64(b.byteLength);
    chunks.push(b);
  };
  const pushKvStr = (k: string, v: string) => {
    pushStr(k);
    pushU32(8);
    pushStr(v);
  };
  const pushKvU32 = (k: string, v: number) => {
    pushStr(k);
    pushU32(4);
    pushU32(v);
  };
  const pushKvF32 = (k: string, v: number) => {
    pushStr(k);
    pushU32(6);
    pushF32(v);
  };

  // Build unit-norm FP32 vectors for each layer
  const tensorDatas: Uint8Array[] = [];
  const val = (1 / Math.sqrt(hiddenSize)) * normScale;
  for (let i = 0; i < layers.length; i++) {
    const td = new Uint8Array(hiddenSize * 4);
    const dv = new DataView(td.buffer);
    for (let j = 0; j < hiddenSize; j++) {
      dv.setFloat32(j * 4, j % 2 === 0 ? val : -val, true);
    }
    tensorDatas.push(td);
  }
  const hasher = createHash("sha256");
  for (const td of tensorDatas) hasher.update(td);
  const contentSha = opts?.badContentSha ? "0".repeat(64) : hasher.digest("hex");

  chunks.push(enc.encode("GGUF"));
  pushU32(3); // version
  pushU64(layers.length);
  pushU64(9); // kv_count
  pushKvU32("glp.spec_version", 3);
  pushKvStr("glp.mode", "project");
  pushKvStr("glp.hook_point", "hc_fold_pre_engram");
  pushKvF32("glp.alpha_default", 1.0);
  pushKvU32("glp.rank", 1);
  pushKvU32("glp.hidden_size", hiddenSize);
  pushKvStr("glp.base_model", "deepseek-ai/DeepSeek-V4.1-Flash-1214");
  pushKvStr("glp.layer_ids_zero_based", layers.join(","));
  pushKvStr("glp.content_sha256", contentSha);

  let offset = 0;
  for (const layer of layers) {
    pushStr(`direction.${layer}`);
    pushU32(1); // ndim
    pushU64(hiddenSize);
    pushU32(0); // GGML_TYPE_F32
    pushU64(offset);
    offset += hiddenSize * 4;
  }

  const hdrLen = chunks.reduce((a, c) => a + c.byteLength, 0);
  const aligned = Math.ceil(hdrLen / 32) * 32;
  if (aligned > hdrLen) chunks.push(new Uint8Array(aligned - hdrLen));
  for (const td of tensorDatas) chunks.push(td);

  const total = chunks.reduce((a, c) => a + c.byteLength, 0);
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.byteLength;
  }
  return out;
}

function buildMockRank1Safetensors(layer = "layers.42.routed_expert_up_proj"): Uint8Array {
  const scalesBytes = new Uint8Array(12);
  const sdv = new DataView(scalesBytes.buffer);
  sdv.setFloat32(0, 0.01, true);
  sdv.setFloat32(4, 0.02, true);
  sdv.setFloat32(8, 0.9, true);

  const uBytes = new Uint8Array(32).fill(0x97); // lo=7 (-1), hi=9 (+1)
  const vBytes = new Uint8Array(16).fill(0xa6); // lo=6 (-2), hi=10 (+2)

  const headerObj = {
    [`${layer}::scales`]: { dtype: "F32", shape: [3], data_offsets: [0, 12] },
    [`${layer}::u_q4`]: { dtype: "U8", shape: [32], data_offsets: [12, 44] },
    [`${layer}::v_q4`]: { dtype: "U8", shape: [16], data_offsets: [44, 60] },
  };
  const headerBytes = new TextEncoder().encode(JSON.stringify(headerObj));
  const out = new Uint8Array(8 + headerBytes.length + 60);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, headerBytes.length, true);
  dv.setUint32(4, 0, true);
  out.set(headerBytes, 8);
  out.set(scalesBytes, 8 + headerBytes.length);
  out.set(uBytes, 8 + headerBytes.length + 12);
  out.set(vBytes, 8 + headerBytes.length + 44);
  return out;
}

describe("kind: 2006 weight patches & QR safetensors", () => {
  it("parses rank-1 Q4 safetensors headers, scales, and nibble vectors", () => {
    const raw = buildMockRank1Safetensors();
    const header = parseSafetensorsHeader(raw);
    expect(header.format).toBe("rank1-q4");
    expect(header.layers).toEqual(["layers.42.routed_expert_up_proj"]);
    expect(header.rank1Layers).toHaveLength(1);
    expect(header.rank1Layers[0].outDim).toBe(64);
    expect(header.rank1Layers[0].inDim).toBe(32);
    expect(header.rank1Layers[0].scales?.[0]).toBeCloseTo(0.01, 5);
    expect(header.rank1Layers[0].scales?.[2]).toBeCloseTo(0.9, 5);

    const vec = dequantizeQ4NibbleVector(new Uint8Array([0x97]), 0.5);
    expect(vec[0]).toBeCloseTo(-0.5, 5);
    expect(vec[1]).toBeCloseTo(0.5, 5);
  });

  it("creates, signs, parses, and round-trips a QR-ready kind-2006 event", async () => {
    const raw = buildMockRank1Safetensors();
    const sk = generateSecretKey();
    const ev = await createWeightPatchEvent(
      {
        title: "Kimi-K3 Layer 42 Rank-1 Patch",
        baseModelId: "moonshotai/Kimi-K3",
        baseInfoHashHex: "a".repeat(40),
        summary: "Compact 4-bit rank-1 delta for layer 42.",
        tags: ["kimi-k3", "micro-adapter"],
        safetensorsBytes: raw,
      },
      sk,
    );

    expect(ev.kind).toBe(WEIGHT_PATCH_EVENT_KIND);
    const parsed = parseWeightPatchEvent(ev);
    expect(parsed).not.toBeNull();
    expect(parsed!.title).toBe("Kimi-K3 Layer 42 Rank-1 Patch");
    expect(parsed!.baseModelId).toBe("moonshotai/Kimi-K3");
    expect(parsed!.format).toBe("rank1-q4");
    expect(parsed!.qrReady).toBe(true);
    expect(parsed!.zlibSize).toBeLessThanOrEqual(MAX_QR_BINARY_BYTES);
    expect(parsed!.layers).toEqual(["layers.42.routed_expert_up_proj"]);
    expect(parsed!.tags).toContain("qr-ready");

    const verified = await decodeAndVerifyWeightPatch(parsed!);
    expect(verified.safetensorsBytes).toEqual(raw);
    expect(verified.header.format).toBe("rank1-q4");

    // Inspecting the zlib payload directly yields identical digests
    const fromZlib = await inspectWeightPatchBytes(verified.zlibBytes);
    expect(fromZlib.sha256).toBe(parsed!.sha256);
    expect(fromZlib.zlibSha256).toBe(parsed!.zlibSha256);
  });

  it("rejects tampered kind-2006 signatures and malformed safetensors", async () => {
    const raw = buildMockRank1Safetensors();
    const sk = generateSecretKey();
    const ev = await createWeightPatchEvent(
      {
        title: "Test Patch",
        baseModelId: "Qwen/Qwen3.8-27B",
        safetensorsBytes: raw,
      },
      sk,
    );
    const tampered = { ...ev, content: "not-valid-base64!!!" };
    expect(parseWeightPatchEvent(tampered)).toBeNull();
    expect(() => parseSafetensorsHeader(new Uint8Array([1, 2, 3]))).toThrow();
  });

  it("rejects float offsets, overlapping data_offsets, and shape*dtype byte mismatches", () => {
    const mkRaw = (headerObj: Record<string, unknown>, payloadBytes = 32): Uint8Array => {
      const hb = new TextEncoder().encode(JSON.stringify(headerObj));
      const out = new Uint8Array(8 + hb.length + payloadBytes);
      new DataView(out.buffer).setUint32(0, hb.length, true);
      out.set(hb, 8);
      return out;
    };

    // Float offset
    expect(() =>
      parseSafetensorsHeader(
        mkRaw({ t: { dtype: "F32", shape: [4], data_offsets: [0.5, 16.5] } }),
      ),
    ).toThrow(/Malformed safetensors descriptor|data_offsets/i);

    // shape * dtypeBytes (4 * 4 = 16) != byteLength (8)
    expect(() =>
      parseSafetensorsHeader(
        mkRaw({ t: { dtype: "F32", shape: [4], data_offsets: [0, 8] } }),
      ),
    ).toThrow(/does not match|mismatch/i);

    // Overlapping tensor byte ranges [0, 16] and [8, 24]
    expect(() =>
      parseSafetensorsHeader(
        mkRaw({
          a: { dtype: "F32", shape: [4], data_offsets: [0, 16] },
          b: { dtype: "F32", shape: [4], data_offsets: [8, 24] },
        }),
      ),
    ).toThrow(/overlap/i);
  });

  it("parses, signs, and verifies Weightless GLP GGUF v3 steering vectors", async () => {
    const raw = buildMockGlpGguf({ layers: [1, 2, 3], hiddenSize: 32 });
    const sk = generateSecretKey();
    const ev = await createWeightPatchEvent(
      {
        title: "DeepSeek-V4.1-Flash GLP L1-3",
        baseModelId: "deepseek-ai/DeepSeek-V4.1-Flash-1214",
        summary: "Zero-RAM Weightless GLP dual-model steering vector",
        safetensorsBytes: raw,
      },
      sk,
    );

    const parsed = parseWeightPatchEvent(ev);
    expect(parsed).not.toBeNull();
    expect(parsed!.format).toBe("glp-gguf");
    expect(parsed!.encoding).toBe(GLP_GGUF_ENCODING);
    expect(parsed!.glpVersion).toBe(3);
    expect(parsed!.glpHook).toBe("hc_fold_pre_engram");
    expect(parsed!.glpAlpha).toBeCloseTo(1.0, 5);
    expect(parsed!.glpHidden).toBe(32);
    expect(parsed!.glpLayers).toBe("L1-3");
    expect(parsed!.tags).toContain("weightless");

    const verified = await decodeAndVerifyWeightPatch(parsed!);
    expect(verified.safetensorsBytes).toEqual(raw);
    expect(verified.header.format).toBe("glp-gguf");
    expect(verified.header.glp?.layerRange).toBe("L1-3");
    expect(verified.header.glp?.computedContentSha256).toBe(parsed!.glpContentSha256);

    // Non-unit L2 norm must be rejected
    const badNorm = buildMockGlpGguf({ normScale: 2.0 });
    expect(() => parseGlpGgufHeader(badNorm)).toThrow(/L2 norm/i);

    // Mismatched glp.content_sha256 must be rejected during inspection
    const badSha = buildMockGlpGguf({ badContentSha: true });
    await expect(inspectWeightPatchBytes(badSha)).rejects.toThrow(/content_sha256 mismatch/i);

    // Verify real Spark Weightless GLP GGUF file if staged locally
    const realPath = "/tmp/glp-real-fixture.gguf";
    if (existsSync(realPath)) {
      const realBytes = new Uint8Array(readFileSync(realPath));
      const realEv = await createWeightPatchEvent(
        {
          title: "glp.dsv41-flash-1214-GLP-40-L1-30-a1",
          baseModelId: "deepseek-ai/DeepSeek-V4.1-Flash-1214",
          safetensorsBytes: realBytes,
        },
        sk,
      );
      const realParsed = parseWeightPatchEvent(realEv);
      expect(realParsed).not.toBeNull();
      expect(realParsed!.format).toBe("glp-gguf");
      expect(realParsed!.glpLayers).toBe("L1-30");
      expect(realParsed!.glpHidden).toBe(5120);
      expect(realParsed!.glpContentSha256).toBe(
        "59a8ced8ef231d81544de76559a407c48258a1aadd9efb60bb035c0c1836f4cf",
      );
      const realVerified = await decodeAndVerifyWeightPatch(realParsed!);
      expect(realVerified.safetensorsBytes.byteLength).toBe(617664);
      expect(realVerified.header.tensors).toHaveLength(30);
    }
  });
});
