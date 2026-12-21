import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { generateSecretKey, nip19 } from "nostr-tools";
import { startRelay, type RelayHandle } from "@nostrface/relay";
import {
  runPatchApply,
  runPatchExport,
  runPatchInspect,
  runPatchList,
  runPatchPublish,
} from "../src/patch.js";

function buildMockPatchSafetensors(): Uint8Array {
  // u_q4: 2 bytes -> 4 elements: nibble 9 (+1), nibble 7 (-1), nibble 10 (+2), nibble 6 (-2)
  // v_q4: 1 byte  -> 2 elements: nibble 9 (+1), nibble 10 (+2)
  // scales: u_scale=0.5, v_scale=1.0, alpha=2.0
  // -> u = [0.5, -0.5, 1.0, -1.0], v = [1.0, 2.0], alpha * (u @ v^T) row 0 = [1.0, 2.0]
  const scales = new Uint8Array(12);
  const sdv = new DataView(scales.buffer);
  sdv.setFloat32(0, 0.5, true);
  sdv.setFloat32(4, 1.0, true);
  sdv.setFloat32(8, 2.0, true);
  const u = new Uint8Array([(7 << 4) | 9, (6 << 4) | 10]);
  const v = new Uint8Array([(10 << 4) | 9]);

  const hdr = new TextEncoder().encode(
    JSON.stringify({
      "layers.0.proj::scales": { dtype: "F32", shape: [3], data_offsets: [0, 12] },
      "layers.0.proj::u_q4": { dtype: "U8", shape: [2], data_offsets: [12, 14] },
      "layers.0.proj::v_q4": { dtype: "U8", shape: [1], data_offsets: [14, 15] },
    }),
  );
  const out = new Uint8Array(8 + hdr.length + 15);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, hdr.length, true);
  dv.setUint32(4, 0, true);
  out.set(hdr, 8);
  out.set(scales, 8 + hdr.length);
  out.set(u, 8 + hdr.length + 12);
  out.set(v, 8 + hdr.length + 14);
  return out;
}

function buildMockModelSafetensors(): Uint8Array {
  // 4x2 F32 matrix initialized to 10.0
  const data = new Uint8Array(4 * 2 * 4);
  const ddv = new DataView(data.buffer);
  for (let i = 0; i < 8; i++) ddv.setFloat32(i * 4, 10.0, true);
  const hdr = new TextEncoder().encode(
    JSON.stringify({
      "model.layers.0.proj.weight": { dtype: "F32", shape: [4, 2], data_offsets: [0, 32] },
    }),
  );
  const out = new Uint8Array(8 + hdr.length + 32);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, hdr.length, true);
  dv.setUint32(4, 0, true);
  out.set(hdr, 8);
  out.set(data, 8 + hdr.length);
  return out;
}

describe("nf patch (inspect, publish, list, export, apply)", () => {
  const relays: RelayHandle[] = [];
  const tmpDirs: string[] = [];

  afterEach(async () => {
    for (const r of relays.splice(0)) await r.close();
    for (const d of tmpDirs.splice(0)) await rm(d, { recursive: true, force: true });
  });

  it("publishes, lists, inspects, exports, and numerically applies a rank-1 Q4 weight patch", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "nf-patch-"));
    tmpDirs.push(dir);
    const patchFile = path.join(dir, "patch.safetensors");
    const modelFile = path.join(dir, "model.safetensors");
    const patchedFile = path.join(dir, "model.patched.safetensors");
    const exportedFile = path.join(dir, "exported.safetensors");
    const patchBytes = buildMockPatchSafetensors();
    await writeFile(patchFile, patchBytes);
    await writeFile(modelFile, buildMockModelSafetensors());

    const relay = await startRelay(0);
    relays.push(relay);
    const nsec = nip19.nsecEncode(generateSecretKey());

    // 1. Publish
    let pubOut = "";
    const pubCode = await runPatchPublish(
      {
        file: patchFile,
        baseModelId: "moonshotai/Kimi-K3",
        title: "Test Rank-1 Patch",
        relays: [relay.url],
        nsec,
      },
      (s) => {
        pubOut += s;
      },
    );
    expect(pubCode).toBe(0);
    const pubJson = JSON.parse(pubOut);
    expect(pubJson.ok).toBe(true);
    expect(pubJson.qrReady).toBe(true);
    expect(pubJson.format).toBe("rank1-q4");

    // 2. List
    let listOut = "";
    await runPatchList({ base: "kimi-k3", relays: [relay.url] }, (s) => {
      listOut += s;
    });
    const listJson = JSON.parse(listOut);
    expect(listJson.count).toBe(1);
    expect(listJson.patches[0].id).toBe(pubJson.eventId);

    // 3. Inspect from relay by event ID
    let inspOut = "";
    await runPatchInspect({ target: pubJson.eventId, relays: [relay.url] }, (s) => {
      inspOut += s;
    });
    const inspJson = JSON.parse(inspOut);
    expect(inspJson.ok).toBe(true);
    expect(inspJson.rank1Layers[0]).toMatchObject({ layer: "layers.0.proj", outDim: 4, inDim: 2 });

    // 4. Export verified safetensors
    await runPatchExport({ eventId: pubJson.eventId, outPath: exportedFile, relays: [relay.url] }, () => {});
    const exportedBytes = new Uint8Array(await readFile(exportedFile));
    expect(exportedBytes).toEqual(patchBytes);

    // 5. Apply directly from relay event ID to F32 model shard
    let applyOut = "";
    const applyCode = await runPatchApply(
      { target: pubJson.eventId, modelPath: modelFile, outPath: patchedFile, relays: [relay.url] },
      (s) => {
        applyOut += s;
      },
    );
    expect(applyCode).toBe(0);
    const applyJson = JSON.parse(applyOut);
    expect(applyJson.applied).toHaveLength(1);

    // Verify exact math: row 0 = [10 + 1.0, 10 + 2.0] = [11.0, 12.0], row 1 = [9.0, 8.0]
    const outBuf = await readFile(patchedFile);
    const dv = new DataView(outBuf.buffer, outBuf.byteOffset, outBuf.byteLength);
    const hdrLen = dv.getUint32(0, true);
    const dataStart = 8 + hdrLen;
    expect(dv.getFloat32(dataStart + 0, true)).toBeCloseTo(11.0, 5);
    expect(dv.getFloat32(dataStart + 4, true)).toBeCloseTo(12.0, 5);
    expect(dv.getFloat32(dataStart + 8, true)).toBeCloseTo(9.0, 5);
    expect(dv.getFloat32(dataStart + 12, true)).toBeCloseTo(8.0, 5);
  });
});
