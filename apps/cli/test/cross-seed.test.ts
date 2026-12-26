import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, mkdir, readlink, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generateSecretKey } from "nostr-tools";
import { startRelay, type RelayHandle } from "@nostrface/relay";
import {
  createHybridTorrent,
  createModelEvent,
  parseModelEvent,
  pirateFacePieceLength,
  RelayPool,
  suggestPieceLength,
} from "@nostrface/core/node";

import {
  runCrossSeed,
  scanLocalStoresForHashes,
  stageCrossSeedSymlinks,
} from "../src/cross-seed.js";
import { infoBytesOf, infoHashesOf, withIndexedPads } from "../src/engine/torrent-file.js";
import type { EngineFactory, TorrentEngine } from "../src/engine/types.js";
import { matchTorrent } from "../src/seed.js";

function sha256Hex(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

function makeFakeEngine(): { factory: EngineFactory; seededDirs: string[] } {
  const seededDirs: string[] = [];
  const factory: EngineFactory = async () => {
    const eng: TorrentEngine = {
      name: "fake-cross-seed-engine",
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

async function publishIndexedModel(
  relayUrl: string,
  sk: Uint8Array,
  modelId: string,
  fileMap: Record<string, string>,
  type: "model" | "dataset" = "model",
) {
  const stage = await mkdtemp(path.join(os.tmpdir(), "nf-pub-"));
  try {
    const entries: { path: string; source: string; length: number }[] = [];
    let totalSize = 0;
    for (const [rel, body] of Object.entries(fileMap)) {
      const abs = path.join(stage, rel);
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, body, "utf8");
      const buf = Buffer.from(body, "utf8");
      entries.push({ path: rel, source: abs, length: buf.length });
      totalSize += buf.length;
    }
    const tail = modelId.split("/").pop() ?? modelId;
    const built = await createHybridTorrent({
      name: tail,
      pieceLength: suggestPieceLength(totalSize),
      files: entries,
      sha256: true,
    });
    const ev = createModelEvent(
      {
        title: tail,
        modelId,
        type,
        infoHashHex: built.infoHashV1,
        infoHashV2Hex: built.infoHashV2,
        totalSize,
        formats: ["gguf"],
        files: built.files.map((f) => ({
          name: f.path,
          size: f.length,
          sha256: f.sha256!,
        })),
      },
      sk,
    );
    const pool = new RelayPool([relayUrl]);
    await pool.connect();
    await pool.publish(ev);
    pool.close();
    return { infoHashV1: built.infoHashV1, infoHashV2: built.infoHashV2, event: ev };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

describe("cross-seed", () => {
  let tmp: string;
  let relay: RelayHandle;
  let sk: Uint8Array;

  beforeEach(async () => {
    vi.stubEnv("OW_ENGINE", "webtorrent");
    tmp = await mkdtemp(path.join(os.tmpdir(), "nf-xseed-"));
    relay = await startRelay(0, "127.0.0.1");
    sk = generateSecretKey();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await relay.close();
    await rm(tmp, { recursive: true, force: true });
  });

  it("cross-seeds renamed Ollama blobs + LM Studio + NAS files by SHA-256 with 0 extra disk", async () => {
    const ggufBody = "GGUF-weights-binary-payload-alpha-1234567890-abcdef";
    const cfgBody = '{"model_type":"qwen2","hidden_size":128}';
    const lmBody = "LM-Studio-GGUF-weights-payload-beta-0987654321";

    // Index two models on the relay
    const m1 = await publishIndexedModel(relay.url, sk, "Qwen/Qwen-Cross-1B", {
      "weights/model.gguf": ggufBody,
      "config.json": cfgBody,
    });
    const m2 = await publishIndexedModel(relay.url, sk, "Meta/Llama-LMStudio-3B", {
      "llama-q4.gguf": lmBody,
    });

    // Place files across DIFFERENT local stores with unrelated noise files
    const ollamaDir = path.join(tmp, "ollama-blobs");
    const lmDir = path.join(tmp, "lmstudio-models", "Meta");
    const nasDir = path.join(tmp, "nas-archive");
    const stagingDir = path.join(tmp, "staging");
    await mkdir(ollamaDir, { recursive: true });
    await mkdir(lmDir, { recursive: true });
    await mkdir(nasDir, { recursive: true });

    // Ollama content-addressed blob (instant filename fast path, zero hashing!)
    const ollamaBlobPath = path.join(ollamaDir, `sha256-${sha256Hex(ggufBody)}`);
    await writeFile(ollamaBlobPath, ggufBody, "utf8");
    // Unrelated large noise file (different size -> skipped in O(1) without hashing)
    await writeFile(path.join(nasDir, "unrelated-video.bin"), "x".repeat(4096), "utf8");
    // Config file in NAS under a totally different filename
    const nasCfgPath = path.join(nasDir, "my-renamed-qwen-config.json");
    await writeFile(nasCfgPath, cfgBody, "utf8");
    // LM Studio GGUF under its own path
    const lmFilePath = path.join(lmDir, "renamed-lm.gguf");
    await writeFile(lmFilePath, lmBody, "utf8");

    // 1. Dry-run finds both models and writes zero symlinks
    let dryOut = "";
    const rcDry = await runCrossSeed(
      {
        auto: true,
        defaultRoots: [
          { kind: "ollama", dir: ollamaDir },
          { kind: "lmstudio", dir: path.join(tmp, "lmstudio-models") },
        ],
        dirs: [nasDir],
        stagingDir,
        relays: [relay.url],
        dryRun: true,
      },
      (s) => {
        dryOut += s;
      },
    );
    expect(rcDry).toBe(0);
    const dryJson = JSON.parse(dryOut);
    expect(dryJson.matchedCount).toBe(2);
    expect(dryJson.scan.ollamaFastMatches).toBe(1);
    expect(dryJson.scan.filesHashed).toBe(2); // only cfg + lmBody hashed; 4096B noise skipped!
    expect(dryJson.results.map((r: any) => r.status)).toEqual(["would-seed", "would-seed"]);

    // 2. Live cross-seed creates 0-byte symlinks and seeds both swarms on one engine
    const { factory, seededDirs } = makeFakeEngine();
    let liveOut = "";
    const rcLive = await runCrossSeed(
      {
        auto: true,
        defaultRoots: [
          { kind: "ollama", dir: ollamaDir },
          { kind: "lmstudio", dir: path.join(tmp, "lmstudio-models") },
        ],
        dirs: [nasDir],
        stagingDir,
        relays: [relay.url],
        engineFactory: factory,
        seedStop: Promise.resolve(),
      },
      (s) => {
        liveOut += s;
      },
    );
    expect(rcLive).toBe(0);
    const firstJson = JSON.parse(liveOut.trim().split("\n}\n")[0] + "\n}");
    expect(firstJson.seedingCount).toBe(2);
    expect(seededDirs).toHaveLength(2);

    // Verify staged entries are symlinks (or NTFS hardlink fallback on unprivileged Windows)
    const stagedGguf = path.join(stagingDir, m1.infoHashV1, "weights", "model.gguf");
    const stagedCfg = path.join(stagingDir, m1.infoHashV1, "config.json");
    const stagedLm = path.join(stagingDir, m2.infoHashV1, "llama-q4.gguf");
    const lstGguf = await lstat(stagedGguf);
    const lstCfg = await lstat(stagedCfg);
    const lstLm = await lstat(stagedLm);
    expect(lstGguf.isSymbolicLink() || lstGguf.nlink >= 2).toBe(true);
    expect(lstCfg.isSymbolicLink() || lstCfg.nlink >= 2).toBe(true);
    expect(lstLm.isSymbolicLink() || lstLm.nlink >= 2).toBe(true);
    if (lstGguf.isSymbolicLink()) {
      expect(await readlink(stagedGguf)).toContain(`sha256-${sha256Hex(ggufBody)}`);
    }
    if (lstCfg.isSymbolicLink()) {
      expect(await readlink(stagedCfg)).toContain("my-renamed-qwen-config.json");
    }
  });

  it("refuses to seed a spoofed Ollama blob filename whose bytes were tampered", async () => {
    const realBody = "ORIGINAL-UNMODIFIED-GGUF-PAYLOAD-123456";
    const fakeBody = "TAMPERED-MALICIOUS-GGUF-PAYLOAD-999999!"; // exact same length (39 bytes)
    expect(Buffer.byteLength(realBody)).toBe(Buffer.byteLength(fakeBody));

    await publishIndexedModel(relay.url, sk, "Acme/TamperCheck", {
      "model.gguf": realBody,
    });

    const ollamaDir = path.join(tmp, "ollama-spoof");
    await mkdir(ollamaDir, { recursive: true });
    // Spoof the expected sha256 filename with tampered bytes of identical size
    await writeFile(path.join(ollamaDir, `sha256-${sha256Hex(realBody)}`), fakeBody, "utf8");

    const { factory, seededDirs } = makeFakeEngine();
    let out = "";
    const rc = await runCrossSeed(
      {
        auto: true,
        defaultRoots: [{ kind: "ollama", dir: ollamaDir }],
        stagingDir: path.join(tmp, "staging-spoof"),
        relays: [relay.url],
        engineFactory: factory,
        seedStop: Promise.resolve(),
      },
      (s) => {
        out += s;
      },
    );
    expect(rc).toBe(0);
    const json = JSON.parse(out);
    expect(json.seedingCount).toBe(0);
    expect(seededDirs).toHaveLength(0);
    expect(json.results[0].status).toBe("error");
    expect(json.results[0].reason).toMatch(/sha256/i);
  });

  it("hot-adopts newly downloaded models during --watch without restarting", async () => {
    const body1 = "WATCH-MODEL-ONE-PAYLOAD-AAAA1111";
    const body2 = "WATCH-MODEL-TWO-PAYLOAD-BBBB2222222";

    await publishIndexedModel(relay.url, sk, "Lab/Watch-1", { "m1.gguf": body1 });
    await publishIndexedModel(relay.url, sk, "Lab/Watch-2", { "m2.gguf": body2 });

    const nasDir = path.join(tmp, "watch-nas");
    await mkdir(nasDir, { recursive: true });
    await writeFile(path.join(nasDir, "first.gguf"), body1, "utf8");

    const { factory, seededDirs } = makeFakeEngine();
    let stopResolve!: () => void;
    const seedStop = new Promise<void>((r) => {
      stopResolve = r;
    });

    let markReady!: () => void;
    const ready = new Promise<void>((resolve) => { markReady = resolve; });
    const chunks: string[] = [];
    const runPromise = runCrossSeed(
      {
        dirs: [nasDir],
        stagingDir: path.join(tmp, "staging-watch"),
        relays: [relay.url],
        watchIntervalMs: 120,
        onRescanReady: markReady,
        engineFactory: factory,
        seedStop,
      },
      (s) => {
        chunks.push(s);
        if (s.includes("watch-adopted")) {
          stopResolve();
        }
      },
    );

    // Synchronize with the actual watcher. A fixed sleep races the initial
    // relay query and can leave seeding active during test teardown.
    const failTimer = setTimeout(stopResolve, 4000);
    try {
      await Promise.race([ready, runPromise]);
      expect(seededDirs).toHaveLength(1);
      await writeFile(path.join(nasDir, "second.gguf"), body2, "utf8");
      expect(await runPromise).toBe(0);
    } finally {
      clearTimeout(failTimer);
      stopResolve();
      await runPromise;
    }
    expect(seededDirs).toHaveLength(2);
    expect(chunks.join("")).toContain("watch-adopted");
  });

  it("cross-seeds PirateFace PACKING_SPEC v1 multi-file (indexed .pad) and 1-file torrents without a .torrent file", async () => {
    // 1) Multi-file golden vector from PirateFace PACKING_SPEC.md §6
    const pfMulti = await createHybridTorrent({
      name: "golden",
      pieceLength: 256 * 1024,
      padStyle: "indexed",
      forceMultiFile: true,
      sha256: true,
      creationDate: null,
      files: [
        { path: "a/b", source: Buffer.alloc(16385, "x") },
        { path: "a.txt", source: Buffer.from("hello") },
      ],
    });
    expect(pfMulti.infoHashV1).toBe("d43217e5af66216a8e48ce8c10d05fd9d2aa1909");

    // Verify withIndexedPads rewrites a bare-pad torrent byte-identically without re-hashing
    const pfBare = await createHybridTorrent({
      name: "golden",
      pieceLength: 256 * 1024,
      padStyle: "bare",
      forceMultiFile: true,
      creationDate: null,
      files: [
        { path: "a/b", source: Buffer.alloc(16385, "x") },
        { path: "a.txt", source: Buffer.from("hello") },
      ],
    });
    const rewritten = withIndexedPads(pfBare.torrent);
    expect(infoBytesOf(rewritten).equals(pfMulti.infoBytes)).toBe(true);
    expect(infoHashesOf(rewritten)).toEqual({
      v1: "d43217e5af66216a8e48ce8c10d05fd9d2aa1909",
      v2: "d32a8c1e6387e894af6f1edea849b007500cd690e549a847f52abc1355b2df98",
    });

    // Write raw files to disk (no .torrent file!) and verify matchTorrent matches the kind-2003 event
    const multiDir = path.join(tmp, "pf-multi");
    await mkdir(path.join(multiDir, "a"), { recursive: true });
    await writeFile(path.join(multiDir, "a", "b"), Buffer.alloc(16385, "x"));
    await writeFile(path.join(multiDir, "a.txt"), Buffer.from("hello"));

    const multiEv = createModelEvent(
      {
        title: "golden",
        modelId: "PirateLab/golden",
        infoHashHex: pfMulti.infoHashV1,
        infoHashV2Hex: pfMulti.infoHashV2,
        trackers: ["udp://tracker.pirateface.co:6969/announce"],
        totalSize: pfMulti.totalLength,
        files: pfMulti.files.map((f) => ({
          name: f.path,
          size: f.length,
          sha256: f.sha256,
          piecesRoot: f.piecesRoot,
        })),
      },
      sk,
    );
    const parsedMulti = parseModelEvent(multiEv)!;
    const multiRes = await matchTorrent(multiDir, parsedMulti);
    expect(multiRes.match).not.toBeNull();
    expect(multiRes.match!.matchedBy).toBe("rebuild");
    expect(infoHashesOf(multiRes.match!.torrent)).toEqual({
      v1: pfMulti.infoHashV1,
      v2: pfMulti.infoHashV2,
    });

    // 2) Single-file PirateFace canonical torrent (always multi-file info.files, no pad)
    const soloBytes = Buffer.from("PIRATEFACE-SINGLE-FILE-GGUF-PAYLOAD");
    const pfSingle = await createHybridTorrent({
      name: "solo-model",
      pieceLength: pirateFacePieceLength(soloBytes.length),
      padStyle: "indexed",
      forceMultiFile: true,
      sha256: true,
      creationDate: null,
      files: [{ path: "solo.gguf", source: soloBytes }],
    });
    const singleDir = path.join(tmp, "pf-single");
    await mkdir(singleDir, { recursive: true });
    await writeFile(path.join(singleDir, "solo.gguf"), soloBytes);

    const singleEv = createModelEvent(
      {
        title: "solo-model",
        modelId: "PirateLab/solo-model",
        infoHashHex: pfSingle.infoHashV1,
        infoHashV2Hex: pfSingle.infoHashV2,
        trackers: ["udp://tracker.pirateface.co:6969/announce"],
        totalSize: pfSingle.totalLength,
        files: pfSingle.files.map((f) => ({
          name: f.path,
          size: f.length,
          sha256: f.sha256,
          piecesRoot: f.piecesRoot,
        })),
      },
      sk,
    );
    const parsedSingle = parseModelEvent(singleEv)!;
    const singleRes = await matchTorrent(singleDir, parsedSingle);
    expect(singleRes.match).not.toBeNull();
    expect(singleRes.match!.matchedBy).toBe("rebuild");
    expect(infoHashesOf(singleRes.match!.torrent)).toEqual({
      v1: pfSingle.infoHashV1,
      v2: pfSingle.infoHashV2,
    });

    // 3) Full end-to-end runCrossSeed from an arbitrary local dir (no .torrent file) against the relay
    const pool = new RelayPool([relay.url]);
    await pool.connect();
    await pool.publish(multiEv);
    await pool.close();

    const storeDir = path.join(tmp, "openagents-store");
    await mkdir(storeDir, { recursive: true });
    await writeFile(path.join(storeDir, "blob1.bin"), Buffer.alloc(16385, "x"));
    await writeFile(path.join(storeDir, "blob2.txt"), Buffer.from("hello"));

    const { factory, seededDirs } = makeFakeEngine();
    const out: string[] = [];
    const rc = await runCrossSeed(
      {
        dirs: [storeDir],
        stagingDir: path.join(tmp, "staging-pf"),
        relays: [relay.url],
        engineFactory: factory,
        seedStop: Promise.resolve(),
      },
      (s) => out.push(s),
    );
    expect(rc).toBe(0);
    expect(seededDirs).toHaveLength(1);
    expect(out.join("")).toContain(pfMulti.infoHashV1);
  });

  it("falls back to NTFS hardlinks on symlink EPERM, refreshes existing staged hardlinks, and surfaces actionable EXDEV hints", async () => {
    const body = "HARDLINK-FALLBACK-WEIGHTS-PAYLOAD-12345";
    const sha = sha256Hex(body);
    const storeDir = path.join(tmp, "win-store");
    const stagingRoot = path.join(tmp, "win-staging");
    await mkdir(storeDir, { recursive: true });
    const srcFile = path.join(storeDir, "weights.gguf");
    await writeFile(srcFile, body, "utf8");

    const ev = parseModelEvent(
      createModelEvent(
        {
          title: "WinFallback",
          modelId: "Lab/WinFallback",
          infoHashHex: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
          totalSize: Buffer.byteLength(body),
          files: [{ name: "sub/weights.gguf", size: Buffer.byteLength(body), sha256: sha }],
        },
        sk,
      ),
    )!;

    const byHash = new Map([
      [
        sha,
        {
          absPath: srcFile,
          size: Buffer.byteLength(body),
          sha256: sha,
          source: "custom" as const,
          fastHash: false,
        },
      ],
    ]);

    const epermSymlink = async () => {
      const err = new Error("EPERM: operation not permitted, symlink") as NodeJS.ErrnoException;
      err.code = "EPERM";
      throw err;
    };

    // 1. EPERM on symlink falls back cleanly to hardlink (nlink >= 2)
    const swarmDir = await stageCrossSeedSymlinks(stagingRoot, ev, byHash, {
      symlink: epermSymlink,
    });
    const stagedPath = path.join(swarmDir, "sub", "weights.gguf");
    const lst1 = await lstat(stagedPath);
    expect(lst1.isSymbolicLink()).toBe(false);
    expect(lst1.nlink).toBeGreaterThanOrEqual(2);

    // 2. Re-running stageCrossSeedSymlinks keeps/refreshes existing staged hardlink without throwing
    await expect(
      stageCrossSeedSymlinks(stagingRoot, ev, byHash, { symlink: epermSymlink }),
    ).resolves.toBe(swarmDir);

    // 3. Cross-drive EXDEV after symlink EPERM surfaces actionable --staging-dir / Developer Mode message
    const stagingCrossDrive = path.join(tmp, "win-staging-exdev");
    await expect(
      stageCrossSeedSymlinks(stagingCrossDrive, ev, byHash, {
        symlink: epermSymlink,
        link: async () => {
          const err = new Error("EXDEV: cross-device link not permitted") as NodeJS.ErrnoException;
          err.code = "EXDEV";
          throw err;
        },
      }),
    ).rejects.toThrow(/--staging-dir.*Developer Mode/i);
  });

  it("never deduplicates distinct same-size files onto dev:0 when st.ino === 0n (ReFS/exFAT/SMB)", async () => {
    const bodyA = "SAME-SIZE-FILE-ALPHA-1234567890";
    const bodyB = "SAME-SIZE-FILE-BRAVO-0987654321";
    expect(Buffer.byteLength(bodyA)).toBe(Buffer.byteLength(bodyB));
    const shaA = sha256Hex(bodyA);
    const shaB = sha256Hex(bodyB);

    const smbDir = path.join(tmp, "smb-share");
    await mkdir(smbDir, { recursive: true });
    await writeFile(path.join(smbDir, "shard-a.bin"), bodyA, "utf8");
    await writeFile(path.join(smbDir, "shard-b.bin"), bodyB, "utf8");

    const ev = parseModelEvent(
      createModelEvent(
        {
          title: "SmbModel",
          modelId: "Lab/SmbModel",
          infoHashHex: "b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3",
          totalSize: Buffer.byteLength(bodyA) * 2,
          files: [
            { name: "shard-a.bin", size: Buffer.byteLength(bodyA), sha256: shaA },
            { name: "shard-b.bin", size: Buffer.byteLength(bodyB), sha256: shaB },
          ],
        },
        sk,
      ),
    )!;

    const hashCache = new Map<string, string>();
    const zeroInoStat = async (p: string) => {
      const real = await stat(p, { bigint: true });
      return {
        isDirectory: () => real.isDirectory(),
        isFile: () => real.isFile(),
        size: real.size,
        dev: 42n,
        ino: 0n,
        mtimeMs: 1700000000000n,
      };
    };

    const { byHash, summary } = await scanLocalStoresForHashes(
      [{ kind: "custom", dir: smbDir }],
      [ev],
      undefined,
      hashCache,
      zeroInoStat,
    );
    expect(summary.filesHashed).toBe(2);
    expect(byHash.has(shaA)).toBe(true);
    expect(byHash.has(shaB)).toBe(true);
    expect(hashCache.size).toBe(2);
  });
});
