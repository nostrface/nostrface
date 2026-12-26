/**
 * Tests for SpillEngine (Unix socket RPC adapter for the native Rust spill daemon).
 *
 * All tests run offline against an in-process mock Unix domain socket server
 * (no external spill binary or public network required).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { generateSecretKey, nip19 } from "nostr-tools";
import { createHybridTorrent } from "@nostrface/core/node";

import { loadEngine } from "../src/engine/index.js";
import {
  MIN_SPILL_VERSION,
  createSpillEngine,
  isVersionAtLeast,
  parseSemver,
  parseTorrentMeta,
  resolveSpillSocket,
} from "../src/engine/spill.js";
import { runDownload } from "../src/download.js";
import { runPublish } from "../src/publish.js";
import { makeFixtureDir, startTestRelay, writeModelDir } from "./helpers.js";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
  vi.unstubAllEnvs();
});

interface MockReply {
  code: number;
  data: unknown;
  error: string | null;
}

type MockHandler = (req: Record<string, unknown>) => Promise<MockReply> | MockReply;

async function startMockSpill(handler: MockHandler): Promise<{
  socketPath: string;
  requests: Record<string, unknown>[];
  close: () => Promise<void>;
}> {
  const tmpDir = await makeFixtureDir("spill-sock");
  const socketPath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\nf-spill-${randomUUID()}`
      : path.join(tmpDir, "spill.sock");
  const requests: Record<string, unknown>[] = [];

  const server = net.createServer((conn) => {
    let buf = "";
    conn.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      let nl = buf.indexOf("\n");
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) {
          const req = JSON.parse(line) as Record<string, unknown>;
          requests.push(req);
          Promise.resolve(handler(req))
            .then((reply) => {
              conn.write(JSON.stringify(reply) + "\n");
            })
            .catch((err) => {
              conn.write(
                JSON.stringify({
                  code: 1,
                  data: null,
                  error: err instanceof Error ? err.message : String(err),
                }) + "\n",
              );
            });
        }
        nl = buf.indexOf("\n");
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => resolve());
  });

  const close = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(tmpDir, { recursive: true, force: true });
  };
  cleanups.push(close);
  return { socketPath, requests, close };
}

function ok(data: unknown): MockReply {
  return { code: 0, data, error: null };
}

function errReply(code: number, error: string): MockReply {
  return { code, data: null, error };
}

describe("spill socket & version helpers", () => {
  it("resolves explicit > SPILL_SOCKET > platform default (win32 pipe / darwin / XDG_RUNTIME_DIR / state)", () => {
    vi.stubEnv("SPILL_SOCKET", "/env/spill.sock");
    vi.stubEnv("XDG_RUNTIME_DIR", "/run/user/1000");

    expect(resolveSpillSocket("/explicit/spill.sock")).toBe(path.resolve("/explicit/spill.sock"));
    expect(resolveSpillSocket("\\\\.\\pipe\\custom-spill", "win32")).toBe("\\\\.\\pipe\\custom-spill");
    expect(resolveSpillSocket()).toBe(path.resolve("/env/spill.sock"));

    vi.stubEnv("SPILL_SOCKET", "");
    expect(resolveSpillSocket(undefined, "win32")).toBe("\\\\.\\pipe\\nostrface-spill");
    expect(resolveSpillSocket(undefined, "darwin")).toBe(
      path.join(os.homedir(), "Library", "Application Support", "spill", "spill.sock"),
    );
    expect(resolveSpillSocket(undefined, "linux")).toBe(path.join("/run/user/1000", "spill.sock"));

    if (process.platform === "win32") {
      expect(resolveSpillSocket()).toBe("\\\\.\\pipe\\nostrface-spill");
    } else if (process.platform === "darwin") {
      expect(resolveSpillSocket()).toBe(
        path.join(os.homedir(), "Library", "Application Support", "spill", "spill.sock"),
      );
    } else {
      expect(resolveSpillSocket()).toBe(path.join("/run/user/1000", "spill.sock"));
      vi.stubEnv("XDG_RUNTIME_DIR", "");
      expect(resolveSpillSocket()).toBe(
        path.join(os.homedir(), ".local", "state", "spill", "spill.sock"),
      );
    }
  });

  it("compares semantic versions accurately", () => {
    expect(parseSemver("0.8.5")).toEqual([0, 8, 5]);
    expect(parseSemver("v0.8.4-rc1")).toEqual([0, 8, 4]);
    expect(parseSemver("not-a-version")).toBeNull();
    expect(isVersionAtLeast("0.8.3", MIN_SPILL_VERSION)).toBe(false);
    expect(isVersionAtLeast("0.8.4", MIN_SPILL_VERSION)).toBe(true);
    expect(isVersionAtLeast("0.8.5", MIN_SPILL_VERSION)).toBe(true);
    expect(isVersionAtLeast("1.0.0", MIN_SPILL_VERSION)).toBe(true);
  });
});

describe("loadEngine with spill", () => {
  it("loads SpillEngine via NF_ENGINE=spill and exposes v2 transport capability", async () => {
    const mock = await startMockSpill((req) => {
      if (req.op === "health") {
        return ok({
          version: "0.8.5",
          pid: 1234,
          running: 0,
          network: { utp_enabled: true, dht_enabled: true, lsd: { enabled: false } },
        });
      }
      return errReply(2, `unexpected op ${String(req.op)}`);
    });

    vi.stubEnv("NF_ENGINE", "spill");
    vi.stubEnv("SPILL_SOCKET", mock.socketPath);

    const loaded = await loadEngine();
    expect(loaded.error).toBeUndefined();
    expect(loaded.engine?.name).toBe("spill");
    expect(loaded.engine?.supportsV2).toBe(true);
    expect(loaded.engine?.transports).toEqual(["tcp", "utp", "dht", "trackers", "v2"]);
    await loaded.engine?.destroy();
  });

  it("rejects spill daemons older than MIN_SPILL_VERSION", async () => {
    const mock = await startMockSpill(() => ok({ version: "0.8.2", pid: 1, running: 0 }));
    const loaded = await loadEngine({ engine: "spill", spillSocket: mock.socketPath });
    expect(loaded.engine).toBeNull();
    expect(loaded.error).toMatch(/too old.*0\.8\.4/);
  });

  it("returns actionable error when spill socket does not exist", async () => {
    const missingSocket =
      process.platform === "win32"
        ? `\\\\.\\pipe\\nonexistent-spill-${randomUUID()}`
        : path.join(os.tmpdir(), "nonexistent-spill-" + Date.now() + ".sock");
    const loaded = await loadEngine({
      engine: "spill",
      spillSocket: missingSocket,
    });
    expect(loaded.engine).toBeNull();
    expect(loaded.error).toMatch(/cannot reach spill daemon.*spill serve/);
  });

  it("rejects unknown engine names cleanly", async () => {
    vi.stubEnv("NF_ENGINE", "bogus");
    const loaded = await loadEngine();
    expect(loaded.engine).toBeNull();
    expect(loaded.error).toMatch(/unknown torrent engine/);
  });
});

describe("SpillEngine fetch & seed", () => {
  it("fetch applies selectFiles via file_priorities, exports metainfo, and moves files flat", async () => {
    const srcDir = await makeFixtureDir("spill-src");
    cleanups.push(() => rm(srcDir, { recursive: true, force: true }));
    await writeModelDir(srcDir);
    const hybrid = await createHybridTorrent({
      name: "demo-model",
      pieceLength: 16384,
      files: ["config.json", "model.gguf", "sub/notes.txt"].map((p) => ({
        path: p,
        source: path.join(srcDir, p),
      })),
    });

    let stageDir = "";
    let getCalls = 0;
    let prioritiesSet: string[] | null = null;

    const mock = await startMockSpill(async (req) => {
      switch (req.op) {
        case "health":
          return ok({ version: "0.8.5", pid: 1, running: 0, network: { utp_enabled: true, dht_enabled: true } });
        case "add": {
          stageDir = String(req.output_dir);
          // Materialize selected file inside spill's <output_dir>/<torrent.name>/ layout
          const dest = path.join(stageDir, "demo-model", "config.json");
          await mkdir(path.dirname(dest), { recursive: true });
          await writeFile(dest, await readFile(path.join(srcDir, "config.json")));
          return ok({ id: hybrid.infoHashV1 });
        }
        case "get": {
          getCalls++;
          if (getCalls === 1) {
            return ok({
              id: hybrid.infoHashV1,
              state: "metadata",
              metadata_ready: false,
              completed: false,
              verified_bytes: 0,
              total_bytes: null,
            });
          }
          const completed = prioritiesSet !== null;
          return ok({
            id: hybrid.infoHashV1,
            name: "demo-model",
            state: completed ? "seeding" : "downloading",
            metadata_ready: true,
            completed,
            v1: hybrid.infoHashV1,
            v2: hybrid.infoHashV2,
            wanted_bytes: 27,
            wanted_verified_bytes: completed ? 27 : 0,
            transfer: { active_peers: 1, download_bytes_per_second: 1024, upload_bytes_per_second: 0 },
          });
        }
        case "files":
          return ok({
            id: hybrid.infoHashV1,
            files: [
              {
                index: 0,
                path: "config.json",
                final_path: path.join(stageDir, "demo-model", "config.json"),
                padding: false,
                length: 27,
              },
              {
                index: 1,
                path: ".pad/16357",
                final_path: null,
                padding: true,
                length: 16357,
              },
              {
                index: 2,
                path: "model.gguf",
                final_path: path.join(stageDir, "demo-model", "model.gguf"),
                padding: false,
                length: 40000,
              },
            ],
          });
        case "set": {
          const vals = req.values as { file_priorities?: string[] };
          prioritiesSet = vals.file_priorities ?? null;
          return ok(vals);
        }
        case "export":
          return ok({
            id: hybrid.infoHashV1,
            name: "demo-model",
            metainfo: Buffer.from(hybrid.torrent).toString("base64"),
          });
        case "remove":
          return ok({ removed: req.id, delete_payload: false, deleted_payload: false });
        default:
          return errReply(2, `unexpected op ${String(req.op)}`);
      }
    });

    const dlDir = await makeFixtureDir("spill-dl");
    cleanups.push(() => rm(dlDir, { recursive: true, force: true }));

    const engine = await createSpillEngine({ spillSocket: mock.socketPath, dht: false });
    const res = await engine.fetch({
      magnet: hybrid.magnet,
      dir: dlDir,
      selectFiles: ["config.json"],
      announce: ["http://127.0.0.1:9999/announce"],
      metadataTimeoutMs: 5000,
      stallTimeoutMs: 5000,
    });

    expect(res.complete).toBe(true);
    expect(res.infoHash).toBe(hybrid.infoHashV1);
    expect(res.torrent).toEqual(Buffer.from(hybrid.torrent));
    expect(res.files.map((f) => f.path)).toEqual(["config.json", "model.gguf"]);
    expect(prioritiesSet).toEqual(["normal", "skip", "skip"]);

    // Verify dual-xt magnet + announce tracker + announce_all_tiers were sent to spill.
    const addReq = mock.requests.find((r) => r.op === "add")!;
    expect(String(addReq.magnet)).toContain(`xt=urn:btih:${hybrid.infoHashV1}`);
    expect(String(addReq.magnet)).toContain(`xt=urn:btmh:1220${hybrid.infoHashV2}`);
    expect(String(addReq.magnet)).toContain(encodeURIComponent("http://127.0.0.1:9999/announce"));
    expect((addReq.settings as Record<string, unknown>).announce_all_tiers).toBe(true);

    // Selected file landed flat at <dlDir>/config.json with zero staging leftovers.
    expect(await readdir(dlDir)).toEqual(["config.json"]);
    expect(await readFile(path.join(dlDir, "config.json"))).toEqual(
      await readFile(path.join(srcDir, "config.json")),
    );
    expect(mock.requests.some((r) => r.op === "remove" && r.delete_payload === false)).toBe(true);
    await engine.destroy();
  });

  it("fetch with seed:true hardlinks files into target dir and keeps target clean", async () => {
    const srcDir = await makeFixtureDir("spill-seed-src");
    cleanups.push(() => rm(srcDir, { recursive: true, force: true }));
    await writeFile(path.join(srcDir, "weights.bin"), Buffer.alloc(1024, 0x42));
    const hybrid = await createHybridTorrent({
      name: "weights.bin",
      pieceLength: 16384,
      files: [{ path: "weights.bin", source: path.join(srcDir, "weights.bin") }],
    });

    let stageDir = "";
    const mock = await startMockSpill(async (req) => {
      switch (req.op) {
        case "health":
          return ok({ version: "0.8.5", pid: 1, running: 0 });
        case "add": {
          stageDir = String(req.output_dir);
          await writeFile(path.join(stageDir, "weights.bin"), Buffer.alloc(1024, 0x42));
          return ok({ id: hybrid.infoHashV1 });
        }
        case "get":
          return ok({
            id: hybrid.infoHashV1,
            name: "weights.bin",
            state: "seeding",
            metadata_ready: true,
            completed: true,
            v1: hybrid.infoHashV1,
            v2: hybrid.infoHashV2,
            wanted_bytes: 1024,
            wanted_verified_bytes: 1024,
            transfer: { active_peers: 2, uploaded_bytes: 2048, upload_bytes_per_second: 512 },
          });
        case "files":
          return ok({
            id: hybrid.infoHashV1,
            files: [
              {
                index: 0,
                path: "weights.bin",
                final_path: path.join(stageDir, "weights.bin"),
                padding: false,
                length: 1024,
              },
            ],
          });
        case "export":
          return ok({
            id: hybrid.infoHashV1,
            name: "weights.bin",
            metainfo: Buffer.from(hybrid.torrent).toString("base64"),
          });
        case "remove":
          return ok({ removed: req.id, delete_payload: false, deleted_payload: false });
        default:
          return errReply(2, `unexpected op ${String(req.op)}`);
      }
    });

    const dlDir = await makeFixtureDir("spill-dl-seed");
    cleanups.push(() => rm(dlDir, { recursive: true, force: true }));

    const engine = await createSpillEngine({ spillSocket: mock.socketPath });
    const res = await engine.fetch({
      magnet: hybrid.magnet,
      dir: dlDir,
      seed: true,
    });

    expect(res.complete).toBe(true);
    expect(res.session).toBeDefined();
    expect(res.session!.stats().uploaded).toBe(2048);
    expect(await readdir(dlDir)).toEqual(["weights.bin"]);

    // Hardlink shares the exact same inode as spill's staged file (zero extra disk bytes).
    const stTarget = await stat(path.join(dlDir, "weights.bin"), { bigint: true });
    const stStage = await stat(path.join(stageDir, "weights.bin"), { bigint: true });
    expect(stTarget.ino).toBe(stStage.ino);

    await res.session!.stop();
    expect(mock.requests.some((r) => r.op === "remove" && r.delete_payload === false)).toBe(true);
    // Target file survives staging cleanup untouched.
    expect((await readFile(path.join(dlDir, "weights.bin"))).length).toBe(1024);
    await expect(stat(stageDir)).rejects.toThrow();
    await engine.destroy();
  });

  it("seed stages leaf symlinks when dir basename differs from torrent name and rejects missing files before add", async () => {
    const srcDir = await makeFixtureDir("custom-folder-name");
    cleanups.push(() => rm(srcDir, { recursive: true, force: true }));
    await writeModelDir(srcDir);
    const hybrid = await createHybridTorrent({
      name: "canonical-model-name",
      pieceLength: 16384,
      trackers: ["http://127.0.0.1:7000/announce"],
      files: ["config.json", "model.gguf", "sub/notes.txt"].map((p) => ({
        path: p,
        source: path.join(srcDir, p),
      })),
    });

    const meta = parseTorrentMeta(Buffer.from(hybrid.torrent));
    expect(meta.name).toBe("canonical-model-name");
    expect(meta.isMultiFile).toBe(true);
    expect(meta.files.map((f) => f.path)).toEqual(["config.json", "model.gguf", "sub/notes.txt"]);

    let stagedOutputDir = "";
    let sawLeafLink = false;
    const mock = await startMockSpill(async (req) => {
      switch (req.op) {
        case "health":
          return ok({ version: "0.8.5", pid: 1, running: 0 });
        case "add": {
          stagedOutputDir = String(req.output_dir);
          const linkPath = path.join(stagedOutputDir, "canonical-model-name", "sub", "notes.txt");
          const lst = await lstat(linkPath);
          sawLeafLink = lst.isSymbolicLink() || lst.nlink >= 2;
          return ok({ id: hybrid.infoHashV1 });
        }
        case "get":
          return ok({
            id: hybrid.infoHashV1,
            name: "canonical-model-name",
            state: "seeding",
            metadata_ready: true,
            completed: true,
            v1: hybrid.infoHashV1,
            v2: hybrid.infoHashV2,
            wanted_bytes: hybrid.totalLength,
            wanted_verified_bytes: hybrid.totalLength,
          });
        case "remove":
          return ok({ removed: req.id, delete_payload: false, deleted_payload: false });
        default:
          return errReply(2, `unexpected op ${String(req.op)}`);
      }
    });

    const engine = await createSpillEngine({ spillSocket: mock.socketPath });

    // Missing-file directory fails fast without touching spill.
    const emptyDir = await makeFixtureDir("empty-seed");
    cleanups.push(() => rm(emptyDir, { recursive: true, force: true }));
    const incomplete = await engine.seed({
      torrent: Buffer.from(hybrid.torrent),
      dir: emptyDir,
    });
    expect(incomplete.complete).toBe(false);
    expect(incomplete.missingPieces).toBeGreaterThan(0);
    expect(mock.requests.some((r) => r.op === "add")).toBe(false);

    // Complete directory stages leaf symlinks and seeds cleanly.
    const session = await engine.seed({
      torrent: Buffer.from(hybrid.torrent),
      dir: srcDir,
      announce: ["http://127.0.0.1:7001/announce"],
    });
    expect(session.complete).toBe(true);
    expect(session.missingPieces).toBe(0);
    expect(sawLeafLink).toBe(true);

    const addReq = mock.requests.find((r) => r.op === "add")!;
    expect((addReq.settings as Record<string, unknown>).tracker_tiers).toEqual([
      ["http://127.0.0.1:7000/announce"],
      ["http://127.0.0.1:7001/announce"],
    ]);

    await session.stop();
    await expect(stat(stagedOutputDir)).rejects.toThrow();
    await engine.destroy();
  });

  it("seed attaches to pre-existing spill torrent without removing it on stop", async () => {
    const srcDir = await makeFixtureDir("existing-seed");
    cleanups.push(() => rm(srcDir, { recursive: true, force: true }));
    await writeFile(path.join(srcDir, "file.bin"), Buffer.alloc(512, 0x11));
    const hybrid = await createHybridTorrent({
      name: "file.bin",
      pieceLength: 16384,
      files: [{ path: "file.bin", source: path.join(srcDir, "file.bin") }],
    });

    const mock = await startMockSpill((req) => {
      if (req.op === "health") return ok({ version: "0.8.5", pid: 1, running: 1 });
      if (req.op === "add") return errReply(2, "torrent already exists");
      if (req.op === "get") {
        return ok({
          id: hybrid.infoHashV1,
          state: "seeding",
          completed: true,
          metadata_ready: true,
          v1: hybrid.infoHashV1,
          wanted_bytes: 512,
          wanted_verified_bytes: 512,
        });
      }
      return errReply(2, `unexpected op ${String(req.op)}`);
    });

    const engine = await createSpillEngine({ spillSocket: mock.socketPath });
    const session = await engine.seed({ torrent: Buffer.from(hybrid.torrent), dir: srcDir });
    expect(session.complete).toBe(true);
    await session.stop();
    expect(mock.requests.some((r) => r.op === "remove")).toBe(false);
    await engine.destroy();
  });

  it("runDownload passes dual-xt BEP-52 hybrid magnet to spill and verifies SHA-256", async () => {
    const relay = await startTestRelay();
    cleanups.push(relay.close);

    const srcDir = await makeFixtureDir("dl-pub-src");
    cleanups.push(() => rm(srcDir, { recursive: true, force: true }));
    await writeModelDir(srcDir);

    const pubOut: string[] = [];
    const pubCode = await runPublish(
      {
        dir: srcDir,
        modelId: "org/spill-demo",
        relays: [relay.url],
        nsec: nip19.nsecEncode(generateSecretKey()),
        webSeeds: [],
        trackers: ["http://127.0.0.1:8888/announce"],
        pieceLength: 16384,
      },
      (s) => void pubOut.push(s),
    );
    expect(pubCode).toBe(0);
    const published = JSON.parse(pubOut.join(""));

    let stageDir = "";
    const mock = await startMockSpill(async (req) => {
      switch (req.op) {
        case "health":
          return ok({ version: "0.8.5", pid: 1, running: 0, network: { utp_enabled: true, dht_enabled: false } });
        case "add": {
          stageDir = String(req.output_dir);
          for (const rel of ["config.json", "model.gguf", "sub/notes.txt"]) {
            const dst = path.join(stageDir, "spill-demo", rel);
            await mkdir(path.dirname(dst), { recursive: true });
            await writeFile(dst, await readFile(path.join(srcDir, rel)));
          }
          return ok({ id: published.infoHash });
        }
        case "get":
          return ok({
            id: published.infoHash,
            name: "spill-demo",
            state: "seeding",
            metadata_ready: true,
            completed: true,
            v1: published.infoHash,
            v2: published.infoHashV2,
            wanted_bytes: 100,
            wanted_verified_bytes: 100,
          });
        case "files":
          return ok({
            id: published.infoHash,
            files: ["config.json", "model.gguf", "sub/notes.txt"].map((rel, index) => ({
              index,
              path: rel,
              final_path: path.join(stageDir, "spill-demo", rel),
              padding: false,
              length: 10,
            })),
          });
        case "export":
          return errReply(2, "no export needed");
        case "remove":
          return ok({ removed: req.id, delete_payload: false, deleted_payload: false });
        default:
          return errReply(2, `unexpected op ${String(req.op)}`);
      }
    });

    const dlDir = await makeFixtureDir("dl-spill-out");
    cleanups.push(() => rm(dlDir, { recursive: true, force: true }));

    const dlOut: string[] = [];
    const dlCode = await runDownload(
      {
        modelId: "org/spill-demo",
        dir: dlDir,
        relays: [relay.url],
        engineOptions: { engine: "spill", spillSocket: mock.socketPath, dht: false },
      },
      (s) => void dlOut.push(s),
    );
    expect(dlCode).toBe(0);
    const result = JSON.parse(dlOut.join(""));
    expect(result.ok).toBe(true);
    expect(result.p2p.engine).toBe("spill");
    expect(result.p2p.complete).toBe(true);
    expect(result.results.every((f: { status: string }) => f.status === "verified")).toBe(true);

    const addReq = mock.requests.find((r) => r.op === "add")!;
    expect(String(addReq.magnet)).toContain(`xt=urn:btih:${published.infoHash}`);
    expect(String(addReq.magnet)).toContain(`xt=urn:btmh:1220${published.infoHashV2}`);
  });

  it("fetch cleans up torrent and staging dir on metadata-timeout and daemon errors", async () => {
    let mode: "timeout" | "error" = "timeout";
    const stageDirs: string[] = [];
    const mock = await startMockSpill((req) => {
      if (req.op === "health") return ok({ version: "0.8.5", pid: 1, running: 0 });
      if (req.op === "add") {
        stageDirs.push(String(req.output_dir));
        return ok({ id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" });
      }
      if (req.op === "get") {
        if (mode === "timeout") {
          return ok({
            id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            state: "metadata",
            metadata_ready: false,
            completed: false,
          });
        }
        return ok({
          id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          state: "paused",
          metadata_ready: false,
          completed: false,
          last_error: "simulated disk error",
        });
      }
      if (req.op === "remove") {
        return ok({ removed: req.id, delete_payload: false, deleted_payload: false });
      }
      return errReply(2, `unexpected op ${String(req.op)}`);
    });

    const dlDir = await makeFixtureDir("spill-err-dl");
    cleanups.push(() => rm(dlDir, { recursive: true, force: true }));
    const engine = await createSpillEngine({ spillSocket: mock.socketPath });

    const r1 = await engine.fetch({
      magnet: "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      dir: dlDir,
      metadataTimeoutMs: 50,
    });
    expect(r1.complete).toBe(false);
    expect(r1.reason).toBe("metadata-timeout");

    mode = "error";
    const r2 = await engine.fetch({
      magnet: "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      dir: dlDir,
      metadataTimeoutMs: 5000,
    });
    expect(r2.complete).toBe(false);
    expect(r2.reason).toBe("error");
    expect(r2.error).toBe("simulated disk error");

    expect(mock.requests.filter((r) => r.op === "remove").length).toBe(2);
    for (const d of stageDirs) {
      await expect(stat(d)).rejects.toThrow();
    }
    await engine.destroy();
  });
});
