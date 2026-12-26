import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { copyFile, mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generateSecretKey, nip19 } from "nostr-tools";
import { startRelay, type RelayHandle } from "@nostrface/relay";
import { createHybridTorrent, createModelEvent, RelayPool, suggestPieceLength } from "@nostrface/core/node";

import { parseHfCacheFolder, scanHfCache, runSeedHfCache } from "../src/seed-hf-cache.js";
import type { EngineFactory, SeedSession, TorrentEngine } from "../src/engine/types.js";

/** Build a realistic Hugging Face hub cache layout with symlinked blobs. */
async function createFakeHfRepo(
  hubDir: string,
  folderName: string,
  revision: string,
  files: Record<string, string>,
  setMainRef = true,
): Promise<string> {
  const repoDir = path.join(hubDir, folderName);
  const blobsDir = path.join(repoDir, "blobs");
  const snapDir = path.join(repoDir, "snapshots", revision);
  await mkdir(blobsDir, { recursive: true });
  await mkdir(snapDir, { recursive: true });
  if (setMainRef) {
    await mkdir(path.join(repoDir, "refs"), { recursive: true });
    await writeFile(path.join(repoDir, "refs", "main"), revision + "\n", "utf8");
  }
  let idx = 0;
  for (const [rel, content] of Object.entries(files)) {
    const blobName = `blob_${idx++}_${revision.slice(0, 6)}`;
    const blobAbs = path.join(blobsDir, blobName);
    await writeFile(blobAbs, content, "utf8");
    const linkAbs = path.join(snapDir, rel);
    await mkdir(path.dirname(linkAbs), { recursive: true });
    const relTarget = path.relative(path.dirname(linkAbs), blobAbs);
    try {
      await symlink(relTarget, linkAbs);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EPERM" || code === "EACCES" || code === "ENOSYS") {
        await copyFile(blobAbs, linkAbs);
      } else {
        throw err;
      }
    }
  }
  return snapDir;
}

function makeFakeEngine(): { factory: EngineFactory; seededDirs: string[] } {
  const seededDirs: string[] = [];
  const factory: EngineFactory = async () => {
    const eng: TorrentEngine = {
      name: "fake-test-engine",
      transports: ["tcp"],
      async download() {
        throw new Error("not used");
      },
      async seed(req) {
        seededDirs.push(req.dir);
        return {
          infoHash: "fake",
          complete: true,
          missingPieces: 0,
          stats: () => ({
            downloaded: 0,
            total: 1024,
            progress: 1,
            uploaded: 1024,
            peers: 0,
            downloadSpeed: 0,
            uploadSpeed: 0,
          }),
          async stop() {},
        };
      },
      async destroy() {},
    };
    return eng;
  };
  return { factory, seededDirs };
}

describe("seed-hf-cache", () => {
  let tmp: string;
  let relay: RelayHandle;
  let sk: Uint8Array;
  let nsec: string;

  beforeEach(async () => {
    vi.stubEnv("OW_ENGINE", "webtorrent");
    tmp = await mkdtemp(path.join(os.tmpdir(), "nf-hfcache-"));
    relay = await startRelay(0, "127.0.0.1");
    sk = generateSecretKey();
    nsec = nip19.nsecEncode(sk);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await relay.close();
    await rm(tmp, { recursive: true, force: true });
  });

  it("parses models-- and datasets-- HF cache folder names", () => {
    expect(parseHfCacheFolder("models--Qwen--Qwen4-35B-A3B")).toEqual({
      type: "model",
      modelId: "Qwen/Qwen4-35B-A3B",
    });
    expect(parseHfCacheFolder("datasets--HuggingFaceFW--fineweb-2")).toEqual({
      type: "dataset",
      modelId: "HuggingFaceFW/fineweb-2",
    });
    expect(parseHfCacheFolder("models--gpt2")).toEqual({
      type: "model",
      modelId: "gpt2",
    });
    expect(parseHfCacheFolder(".locks")).toBeNull();
  });

  it("scans symlinked HF snapshots and respects refs/main, --type, and --filter", async () => {
    await createFakeHfRepo(tmp, "models--Qwen--Qwen-Mini", "aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111", {
      "config.json": '{"arch":"qwen"}',
      "weights.safetensors": "fake-tensor-bytes-1234567890",
    });
    await createFakeHfRepo(tmp, "datasets--BigCode--tiny-code", "bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222", {
      "data/train.parquet": "parquet-payload-bytes",
    });

    const all = await scanHfCache(tmp);
    expect(all.map((s) => `${s.type}:${s.modelId}`)).toEqual([
      "dataset:BigCode/tiny-code",
      "model:Qwen/Qwen-Mini",
    ]);
    expect(all[1].files.map((f) => f.rel)).toEqual(["config.json", "weights.safetensors"]);

    const onlyModels = await scanHfCache(tmp, { type: "model" });
    expect(onlyModels).toHaveLength(1);
    expect(onlyModels[0].modelId).toBe("Qwen/Qwen-Mini");

    const filtered = await scanHfCache(tmp, { filter: "bigcode" });
    expect(filtered).toHaveLength(1);
    expect(filtered[0].type).toBe("dataset");
  });

  it("matches an already-indexed kind-2003 event and seeds symlinked HF snapshot with zero extra disk", async () => {
    const rev = "1111222233334444555566667777888899990000";
    const snapDir = await createFakeHfRepo(tmp, "models--TestOrg--MiniModel", rev, {
      "config.json": '{"hidden_size":64}',
      "model.gguf": "GGUF-payload-content-for-seeding-test",
    });

    // Publish matching kind-2003 event to the local relay first
    const files = [
      { path: "config.json", source: path.join(snapDir, "config.json"), length: 18 },
      { path: "model.gguf", source: path.join(snapDir, "model.gguf"), length: 37 },
    ];
    const built = await createHybridTorrent({
      name: "MiniModel",
      pieceLength: suggestPieceLength(55),
      files,
      sha256: true,
    });
    const ev = createModelEvent(
      {
        title: "MiniModel",
        modelId: "TestOrg/MiniModel",
        type: "model",
        infoHashHex: built.infoHashV1,
        infoHashV2Hex: built.infoHashV2,
        totalSize: 55,
        formats: ["gguf"],
        revision: rev,
        files: built.files.map((f) => ({ name: f.path, size: f.length, sha256: f.sha256! })),
      },
      sk,
    );
    const pool = new RelayPool([relay.url]);
    await pool.connect();
    await pool.publish(ev);
    pool.close();

    // Dry-run reports would-seed
    let dryOut = "";
    const rcDry = await runSeedHfCache(
      { cacheDir: tmp, relays: [relay.url], dryRun: true },
      (s) => { dryOut += s; },
    );
    expect(rcDry).toBe(0);
    const dryJson = JSON.parse(dryOut);
    expect(dryJson.results[0].status).toBe("would-seed");
    expect(dryJson.results[0].infoHash).toBe(built.infoHashV1);

    // Live seed with fake engine verifies infohash & seeds directly from snapDir
    const { factory, seededDirs } = makeFakeEngine();
    let liveOut = "";
    const rcLive = await runSeedHfCache(
      {
        cacheDir: tmp,
        relays: [relay.url],
        engineFactory: factory,
        seedStop: Promise.resolve(),
      },
      (s) => { liveOut += s; },
    );
    expect(rcLive).toBe(0);
    const firstJson = JSON.parse(liveOut.trim().split("\n}\n")[0] + "\n}");
    expect(firstJson.seedingCount).toBe(1);
    expect(firstJson.results[0].status).toBe("seeding");
    expect(seededDirs).toEqual([snapDir]);
  });

  it("publishes unindexed HF cache snapshots with --publish and seeds them immediately", async () => {
    const rev = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";
    const snapDir = await createFakeHfRepo(tmp, "models--NewLab--Fresh-1B", rev, {
      "config.json": '{"vocab_size":32000}',
      "model.safetensors": "safetensors-binary-payload-9876543210",
    });

    const { factory, seededDirs } = makeFakeEngine();
    let out = "";
    const rc = await runSeedHfCache(
      {
        cacheDir: tmp,
        relays: [relay.url],
        publish: true,
        nsec,
        noDefaultTrackers: true,
        engineFactory: factory,
        seedStop: Promise.resolve(),
      },
      (s) => { out += s; },
    );
    expect(rc).toBe(0);
    const firstJson = JSON.parse(out.trim().split("\n}\n")[0] + "\n}");
    expect(firstJson.seedingCount).toBe(1);
    expect(firstJson.results[0].status).toBe("published-and-seeding");
    expect(firstJson.results[0].infoHash).toMatch(/^[0-9a-f]{40}$/);
    expect(firstJson.results[0].infoHashV2).toMatch(/^[0-9a-f]{64}$/);
    expect(seededDirs).toEqual([snapDir]);

    // Verify the signed kind-2003 event landed on the relay with revision + flat HF webseed!
    const pool = new RelayPool([relay.url]);
    await pool.connect();
    const events = await pool.query({ kinds: [2003] });
    pool.close();
    expect(events).toHaveLength(1);
    expect(events[0].tags).toContainEqual(["revision", rev]);
    expect(events[0].tags).toContainEqual([
      "webseed",
      `https://huggingface.co/NewLab/Fresh-1B/resolve/${rev}/`,
      "flat",
    ]);
  });
});
