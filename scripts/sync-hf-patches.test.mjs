import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  buildBaseModelIndex,
  decodeSecretKey,
  extractExistingHashes,
  formatPatchMetadata,
  isSafeGgufFilePath,
  isSafeHfRepoId,
  resolveBaseInfoHash,
  syncHfPatches,
} from "./sync-hf-patches.mjs";

/** Build a minimal valid Weightless GLP GGUF v3 binary for testing. */
function buildSyntheticGlpGguf({
  baseModel = "Qwen/Qwen4-35B-A3B-FP8",
  author = "msuiche",
  license = "MIT",
  name = "glp-test-vector",
  description = "Projective refusal control vector for testing.",
  seed = 1,
} = {}) {
  const hidden = 4;
  const rawVals = Array.from({ length: hidden }, (_, i) => (seed + i) * 0.25);
  const norm = Math.hypot(...rawVals);
  const tensorData = new Float32Array(rawVals.map((v) => v / norm));
  const tensorBytes = new Uint8Array(tensorData.buffer);
  const contentSha = createHash("sha256").update(tensorBytes).digest("hex");

  const enc = new TextEncoder();
  const chunks = [];
  const push = (u8) => chunks.push(u8);
  const pushU32 = (v) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v, true);
    push(b);
  };
  const pushU64 = (v) => {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, BigInt(v), true);
    push(b);
  };
  const pushF32 = (v) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setFloat32(0, v, true);
    push(b);
  };
  const pushStr = (s) => {
    const b = enc.encode(s);
    pushU64(b.byteLength);
    push(b);
  };
  const pushKvStr = (k, v) => {
    pushStr(k);
    pushU32(8); // GGUF_TYPE_STRING
    pushStr(v);
  };
  const pushKvU32 = (k, v) => {
    pushStr(k);
    pushU32(4); // GGUF_TYPE_UINT32
    pushU32(v);
  };
  const pushKvF32 = (k, v) => {
    pushStr(k);
    pushU32(6); // GGUF_TYPE_FLOAT32
    pushF32(v);
  };

  // GGUF v3 header
  push(enc.encode("GGUF"));
  pushU32(3); // version
  pushU64(1); // tensor_count
  pushU64(11); // kv_count

  pushKvU32("glp.spec_version", 1);
  pushKvStr("glp.mode", "project");
  pushKvStr("glp.hook_point", "residual_stream_post_layer");
  pushKvF32("glp.alpha_default", 1.5);
  pushKvU32("glp.rank", 1);
  pushKvU32("glp.hidden_size", hidden);
  pushKvStr("glp.base_model", baseModel);
  pushKvStr("glp.author", author);
  pushKvStr("glp.license", license);
  pushKvStr("glp.name", name);
  pushKvStr("glp.content_sha256", contentSha);

  // Tensor info: glp.layer.1.direction, 1D [hidden], F32 (type 0), offset 0
  pushStr("glp.layer.1.direction");
  pushU32(1);
  pushU64(hidden);
  pushU32(0);
  pushU64(0);

  // Align to 32 bytes
  const headerLen = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const pad = (32 - (headerLen % 32)) % 32;
  if (pad > 0) push(new Uint8Array(pad));
  push(tensorBytes);

  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return { bytes: out, sha256: createHash("sha256").update(out).digest("hex"), contentSha };
}

test("repo ID and gguf path validation rejects traversal and bad names", () => {
  assert.equal(isSafeHfRepoId("msuiche/Qwen4-35B-A3B-GLP"), true);
  assert.equal(isSafeHfRepoId("../etc/passwd"), false);
  assert.equal(isSafeHfRepoId("-bad/repo"), false);
  assert.equal(isSafeHfRepoId("onlyone"), false);

  assert.equal(isSafeGgufFilePath("glp.gguf"), true);
  assert.equal(isSafeGgufFilePath("sub/dir/vec.gguf"), true);
  assert.equal(isSafeGgufFilePath("../evil.gguf"), false);
  assert.equal(isSafeGgufFilePath("/abs.gguf"), false);
  assert.equal(isSafeGgufFilePath("README.md"), false);
});

test("extractExistingHashes and buildBaseModelIndex parse relay JSON cleanly", () => {
  const sha = "a".repeat(64);
  const csha = "b".repeat(64);
  const hashes = extractExistingHashes({
    patches: [
      {
        tags: [
          ["sha256", sha.toUpperCase()],
          ["glp_content_sha256", csha],
        ],
      },
    ],
  });
  assert.equal(hashes.sha256s.has(sha), true);
  assert.equal(hashes.contentSha256s.has(csha), true);

  const infoHash = "1".repeat(40);
  const idx = buildBaseModelIndex({
    archives: [
      { modelId: "Qwen/Qwen4-35B-A3B-FP8", infoHashHex: infoHash, seeders: 12, createdAt: 100 },
    ],
  });
  assert.equal(resolveBaseInfoHash("qwen/qwen4-35b-a3b-fp8", idx), infoHash);
});

test("syncHfPatches auto-publishes trusted authors, queues unknown authors, and dedupes", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "nf-patch-sync-test-"));
  try {
    const statePath = path.join(tmpDir, "state.json");
    const pendingPath = path.join(tmpDir, "pending.json");

    const trustedVec = buildSyntheticGlpGguf({
      baseModel: "Qwen/Qwen4-35B-A3B-FP8",
      author: "msuiche",
      seed: 1,
    });
    const dupVec = buildSyntheticGlpGguf({
      baseModel: "Qwen/Qwen4-35B-A3B-FP8",
      author: "msuiche",
      seed: 2,
    });
    const unknownVec = buildSyntheticGlpGguf({
      baseModel: "deepseek-ai/DeepSeek-V4.1-Flash",
      author: "stranger",
      seed: 3,
    });
    const junkGguf = new Uint8Array([0x47, 0x47, 0x55, 0x46, 0, 0, 0, 0]); // invalid GGUF

    const baseInfoHash = "2".repeat(40);
    const publishedPayloads = [];

    const mockFetch = async (url) => {
      const s = String(url);
      const jsonRes = (obj) => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => obj,
      });
      const binRes = (u8) => ({
        ok: true,
        status: 200,
        headers: new Headers({ "content-length": String(u8.byteLength) }),
        arrayBuffer: async () => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength),
      });

      if (s.endsWith("/patches.json")) {
        return jsonRes({
          patches: [
            {
              tags: [
                ["sha256", dupVec.sha256],
                ["glp_content_sha256", dupVec.contentSha],
              ],
            },
          ],
        });
      }
      if (s.endsWith("/catalog-index.json")) {
        return jsonRes({
          archives: [
            {
              modelId: "Qwen/Qwen4-35B-A3B-FP8",
              infoHashHex: baseInfoHash,
              seeders: 5,
              createdAt: 10,
            },
          ],
        });
      }
      if (s.includes("author=msuiche")) {
        return jsonRes([
          { id: "msuiche/qwen4-glp", likes: 42, downloads: 500 },
          { id: "msuiche/already-published-glp", likes: 10, downloads: 100 },
        ]);
      }
      if (s.includes("search=GLP")) {
        return jsonRes([
          { id: "stranger/deepseek-glp", likes: 3, downloads: 20 },
          { id: "stranger/not-a-glp", likes: 1, downloads: 5 },
          { id: "msuiche/gated-glp", likes: 9, downloads: 50 },
        ]);
      }
      if (s.includes("/msuiche/gated-glp/tree/main")) {
        return jsonRes([
          { type: "file", path: "gated.gguf", size: 2048, oid: "gated-oid-1" },
        ]);
      }
      if (s.endsWith("/msuiche/gated-glp/resolve/main/gated.gguf")) {
        return {
          ok: false,
          status: 401,
          headers: new Headers({ "x-error-code": "GatedRepo" }),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      if (s.includes("/msuiche/qwen4-glp/tree/main")) {
        return jsonRes([
          { type: "file", path: "vec.gguf", size: trustedVec.bytes.byteLength, lfs: { oid: trustedVec.sha256 } },
        ]);
      }
      if (s.includes("/msuiche/already-published-glp/tree/main")) {
        return jsonRes([
          { type: "file", path: "dup.gguf", size: dupVec.bytes.byteLength, lfs: { oid: dupVec.sha256 } },
        ]);
      }
      if (s.includes("/stranger/deepseek-glp/tree/main")) {
        return jsonRes([
          { type: "file", path: "ds.gguf", size: unknownVec.bytes.byteLength, lfs: { oid: unknownVec.sha256 } },
        ]);
      }
      if (s.includes("/stranger/not-a-glp/tree/main")) {
        return jsonRes([
          { type: "file", path: "junk.gguf", size: junkGguf.byteLength, oid: "junk-oid-1" },
        ]);
      }
      if (s.endsWith("/msuiche/qwen4-glp/resolve/main/vec.gguf")) return binRes(trustedVec.bytes);
      if (s.endsWith("/stranger/deepseek-glp/resolve/main/ds.gguf")) return binRes(unknownVec.bytes);
      if (s.endsWith("/stranger/not-a-glp/resolve/main/junk.gguf")) return binRes(junkGguf);
      return { ok: false, status: 404, headers: new Headers(), json: async () => null };
    };

    const run1 = await syncHfPatches({
      relayHttp: "http://mock-relay",
      trustedAuthors: ["msuiche"],
      searchQueries: ["GLP"],
      statePath,
      pendingPath,
      paceMs: 0,
      fetchImpl: mockFetch,
      publishEvent: async (input) => {
        publishedPayloads.push(input);
        return { eventId: "e".repeat(64), pubkey: "f".repeat(64), relaysAccepted: 3 };
      },
    });

    assert.equal(run1.published.length, 1);
    assert.equal(run1.published[0].repoId, "msuiche/qwen4-glp");
    assert.equal(run1.published[0].baseInfoHashHex, baseInfoHash);
    assert.equal(publishedPayloads.length, 1);
    assert.equal(publishedPayloads[0].baseInfoHashHex, baseInfoHash);

    assert.equal(run1.skippedExisting, 1); // dupVec skipped via LFS oid before download
    assert.equal(run1.skippedGated, 1); // gated-glp classified cleanly, not an error
    assert.deepEqual(run1.gatedRepos, ["msuiche/gated-glp"]);
    assert.equal(run1.errors.length, 0);
    assert.equal(run1.rejectedNonGlp, 1); // junkGguf rejected
    assert.equal(run1.queuedPending.length, 1);
    assert.equal(run1.queuedPending[0].repoId, "stranger/deepseek-glp");

    const pendingDoc = JSON.parse(readFileSync(pendingPath, "utf8"));
    assert.equal(pendingDoc.count, 1);
    assert.equal(pendingDoc.pending[0].repoId, "stranger/deepseek-glp");
    assert.equal(pendingDoc.pending[0].sha256, unknownVec.sha256);

    // Second run: cached junk & pending are skipped without re-downloading; approving stranger publishes it!
    const run2 = await syncHfPatches({
      relayHttp: "http://mock-relay",
      trustedAuthors: ["msuiche"],
      searchQueries: ["GLP"],
      approveRepos: ["stranger/deepseek-glp"],
      statePath,
      pendingPath,
      paceMs: 0,
      fetchImpl: mockFetch,
      publishEvent: async (input) => {
        publishedPayloads.push(input);
        return { eventId: "d".repeat(64), pubkey: "f".repeat(64), relaysAccepted: 3 };
      },
    });
    assert.equal(run2.published.length, 1);
    assert.equal(run2.published[0].repoId, "stranger/deepseek-glp");
    assert.equal(run2.skippedCached, 2); // trustedVec (already published in state) + junkGguf (not_glp)
    const pendingAfter = JSON.parse(readFileSync(pendingPath, "utf8"));
    assert.equal(pendingAfter.count, 0);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("formatPatchMetadata produces clean title and summary with source URL", () => {
  const m = formatPatchMetadata("msuiche/Qwen4-35B-A3B-msuiche-cyber-GLP-L39", "vec.gguf", {
    baseModel: "Qwen/Qwen4-35B-A3B-FP8",
    author: "msuiche",
    license: "MIT",
    mode: "project",
    layerRange: "L1-39",
    alphaDefault: 0.5,
    hiddenSize: 8192,
    description: "Projective per-layer refusal control vector.",
  });
  assert.equal(m.title, "Qwen4-35B-A3B-FP8 · Weightless GLP Refusal Vector (L1-39, α=0.5)");
  assert.ok(m.summary.includes("https://huggingface.co/msuiche/Qwen4-35B-A3B-msuiche-cyber-GLP-L39"));
});

test("decodeSecretKey handles 64-hex and rejects invalid keys", () => {
  const hex = "11".repeat(32);
  const sk = decodeSecretKey(hex);
  assert.equal(sk.length, 32);
  assert.equal(sk[0], 0x11);
  assert.throws(() => decodeSecretKey("not-a-key"));
});
