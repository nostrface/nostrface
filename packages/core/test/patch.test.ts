import { describe, it, expect } from "vitest";
import { generateSecretKey } from "nostr-tools";
import {
  WEIGHT_PATCH_EVENT_KIND,
  MAX_QR_BINARY_BYTES,
  createWeightPatchEvent,
  parseWeightPatchEvent,
  decodeAndVerifyWeightPatch,
  parseSafetensorsHeader,
  dequantizeQ4NibbleVector,
  inspectWeightPatchBytes,
} from "../src/patch.js";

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
});
