import assert from "node:assert/strict";
import { test } from "node:test";
import { generateSecretKey, finalizeEvent } from "nostr-tools";
import {
  RelayPool,
  createModelEvent,
  createWeightPatchEvent,
  WEIGHT_PATCH_EVENT_KIND,
} from "@nostrface/core/node";
import { startRelay } from "../dist/index.js";

function mockRank1Patch() {
  const scales = new Uint8Array(12);
  const sdv = new DataView(scales.buffer);
  sdv.setFloat32(0, 0.01, true);
  sdv.setFloat32(4, 0.02, true);
  sdv.setFloat32(8, 0.9, true);
  const u = new Uint8Array(16).fill(0x97);
  const v = new Uint8Array(8).fill(0xa6);
  const hdr = new TextEncoder().encode(
    JSON.stringify({
      "layers.12.mlp::scales": { dtype: "F32", shape: [3], data_offsets: [0, 12] },
      "layers.12.mlp::u_q4": { dtype: "U8", shape: [16], data_offsets: [12, 28] },
      "layers.12.mlp::v_q4": { dtype: "U8", shape: [8], data_offsets: [28, 36] },
    }),
  );
  const out = new Uint8Array(8 + hdr.length + 36);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, hdr.length, true);
  dv.setUint32(4, 0, true);
  out.set(hdr, 8);
  out.set(scales, 8 + hdr.length);
  out.set(u, 8 + hdr.length + 12);
  out.set(v, 8 + hdr.length + 28);
  return out;
}

test("relay accepts, indexes, exposes /patches.json & /model/:hash.json patches, and rejects malformed kind:2006", async () => {
  const relay = await startRelay(0);
  const pool = new RelayPool([relay.url]);
  await pool.connect();
  try {
    const sk = generateSecretKey();
    const infoHash = "a".repeat(40);
    const modelEv = createModelEvent(
      {
        title: "Kimi-K3",
        modelId: "moonshotai/Kimi-K3",
        infoHashHex: infoHash,
        files: [{ name: "model.safetensors", size: 1024 }],
      },
      sk,
    );
    const mRes = await pool.publish(modelEv);
    assert.equal(mRes.accepted, true);

    // Valid kind:2006 weight patch
    const patchEv = await createWeightPatchEvent(
      {
        title: "Layer 12 Micro-Adapter",
        baseModelId: "moonshotai/Kimi-K3",
        baseInfoHashHex: infoHash,
        safetensorsBytes: mockRank1Patch(),
      },
      sk,
    );
    const pRes = await pool.publish(patchEv);
    assert.equal(pRes.accepted, true);

    // Malformed kind:2006 (not zlib base64) must be rejected
    const badPatch = finalizeEvent(
      {
        kind: WEIGHT_PATCH_EVENT_KIND,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ["title", "Bad"],
          ["base", "moonshotai/Kimi-K3"],
          ["encoding", "safetensors+zlib+base64"],
          ["sha256", "b".repeat(64)],
        ],
        content: "bm90LXpsaWI=", // "not-zlib"
      },
      sk,
    );
    const bRes = await pool.publish(badPatch);
    assert.equal(bRes.accepted, false);

    // HTTP /patches.json
    const pHttp = await fetch(`http://127.0.0.1:${relay.port}/patches.json`);
    assert.equal(pHttp.status, 200);
    const pJson = await pHttp.json();
    assert.equal(pJson.totalPatches, 1);
    assert.equal(pJson.patches[0].id, patchEv.id);

    // HTTP /model/:hash.json includes matched patches
    const mHttp = await fetch(`http://127.0.0.1:${relay.port}/model/${infoHash}.json`);
    assert.equal(mHttp.status, 200);
    const mJson = await mHttp.json();
    assert.equal(mJson.patches.length, 1);
    assert.equal(mJson.patches[0].id, patchEv.id);
  } finally {
    pool.close();
    await relay.close();
  }
});
