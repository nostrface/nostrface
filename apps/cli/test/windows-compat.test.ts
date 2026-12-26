import { createHash } from "node:crypto";
import http from "node:http";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { generateSecretKey } from "nostr-tools";

import {
  RelayPool,
  createModelEvent,
  parseModelEvent,
} from "@nostrface/core/node";
import { startRelay } from "@nostrface/relay";

import { isDirectRunEntrypoint } from "../src/cli.js";
import { runDownload, safeJoin as safeJoinDownload } from "../src/download.js";
import { safeJoin as safeJoinStore } from "../src/engine/store.js";
import type { EngineFactory, TorrentEngine } from "../src/engine/types.js";
import { formatHfEndpointUsage } from "../src/hf-proxy.js";
import { runPatchApply } from "../src/patch.js";
import { expandTilde, resolveNfBinary } from "../src/pledge.js";
import { fallbackPublishRootName, isSkippedFileName, walkFiles } from "../src/publish.js";
import {
  buildWin32SpawnInvocation,
  planRuntime,
  resolveWin32Executable,
} from "../src/run.js";
import { renameWithWin32Retry } from "../src/social-graph.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    try {
      await cleanups.pop()!();
    } catch {
      /* ignore */
    }
  }
});

function buildMinimalPatchSafetensors(): Uint8Array {
  const scales = new Uint8Array(12);
  const sdv = new DataView(scales.buffer);
  sdv.setFloat32(0, 0.5, true);
  sdv.setFloat32(4, 1.0, true);
  sdv.setFloat32(8, 1.0, true);
  const u = new Uint8Array([(9 << 4) | 9, (9 << 4) | 9]);
  const v = new Uint8Array([(9 << 4) | 9]);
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

describe("Windows compatibility & path hardening regressions", () => {
  it("C1: safeJoin blocks cross-drive C:evil.dll, backslashes, NTFS ADS, reserved devices, trailing dots/spaces, and traversal", () => {
    const base = path.resolve(os.tmpdir(), "nf-safejoin-root");

    const blocked = [
      "",
      "C:evil.dll",
      "D:\\evil",
      "sub\\evil.gguf",
      "weights.gguf:ads",
      "sub/weights.gguf:$DATA",
      "CON.gguf",
      "con",
      "prn.txt",
      "AUX",
      "nul",
      "COM1.safetensors",
      "com9",
      "LPT1",
      "lpt9.bin",
      "sub/CON.gguf",
      "trailing.",
      "sub/trailing.",
      "trailing ",
      "sub/trailing ",
      "../escape",
      "sub/../../escape",
      ".",
      "..",
      "/abs/path.gguf",
      "dir/",
      "a//b",
      "bad?.gguf",
      "bad*star.gguf",
      "bad<lt>.gguf",
      'bad"quote.gguf',
      "bad|pipe.gguf",
      "bad\0nul.gguf",
    ];

    for (const bad of blocked) {
      expect(safeJoinStore(base, bad), `store safeJoin should reject ${JSON.stringify(bad)}`).toBeNull();
      expect(safeJoinDownload(base, bad), `download safeJoin should reject ${JSON.stringify(bad)}`).toBeNull();
    }

    // Legitimate nested model paths continue to resolve properly
    expect(safeJoinStore(base, "weights.gguf")).toBe(path.join(base, "weights.gguf"));
    expect(safeJoinDownload(base, "sub/dir/model-00001-of-00002.safetensors")).toBe(
      path.join(base, "sub", "dir", "model-00001-of-00002.safetensors"),
    );
    // Names merely starting with "con" (e.g. "config.json") must NOT be rejected!
    expect(safeJoinStore(base, "config.json")).toBe(path.join(base, "config.json"));
    expect(safeJoinStore(base, "auxiliary/compass.bin")).toBe(
      path.join(base, "auxiliary", "compass.bin"),
    );
  });

  it("C1: nf patch apply rejects unsafe shard paths in model.safetensors.index.json", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "nf-patch-safejoin-"));
    cleanups.push(() => rm(tmp, { recursive: true, force: true }));

    const patchFile = path.join(tmp, "patch.safetensors");
    await writeFile(patchFile, buildMinimalPatchSafetensors());

    const modelDir = path.join(tmp, "model-dir");
    await mkdir(modelDir, { recursive: true });

    for (const maliciousShard of ["../escape.safetensors", "C:evil.dll", "CON.safetensors"]) {
      await writeFile(
        path.join(modelDir, "model.safetensors.index.json"),
        JSON.stringify({
          weight_map: {
            "model.layers.0.proj.weight": maliciousShard,
          },
        }),
        "utf8",
      );
      await expect(
        runPatchApply({ target: patchFile, modelPath: modelDir, relays: [] }, () => {}),
      ).rejects.toThrow(/unsafe shard path/);
    }
  });

  it("H1: isDirectRunEntrypoint handles Windows lowercase drive letters (c:\\ vs C:\\) and #/?/% in paths", async () => {
    expect(
      isDirectRunEntrypoint(
        "file:///C:/Users/Alice/build%231/apps/cli/dist/cli.js",
        "c:\\Users\\Alice\\build#1\\apps\\cli\\dist\\cli.js",
        "win32",
      ),
    ).toBe(true);

    expect(
      isDirectRunEntrypoint(
        "file:///C:/Users/Alice/space%20%25dir/cli.js",
        "c:\\users\\alice\\space %dir\\cli.js",
        "win32",
      ),
    ).toBe(true);

    expect(
      isDirectRunEntrypoint(
        "file:///C:/Users/Alice/cli.js",
        "D:\\Users\\Alice\\cli.js",
        "win32",
      ),
    ).toBe(false);

    expect(isDirectRunEntrypoint("file:///C:/Users/Alice/cli.js", undefined, "win32")).toBe(false);

    // Real filesystem test with '#' in directory name + realpathSync.native
    const tmp = await mkdtemp(path.join(os.tmpdir(), "nf-entry-"));
    cleanups.push(() => rm(tmp, { recursive: true, force: true }));
    const hashDir = path.join(tmp, "release#v1");
    await mkdir(hashDir, { recursive: true });
    const entryFile = path.join(hashDir, "entry.js");
    await writeFile(entryFile, "// test\n", "utf8");
    const entryUrl = pathToFileURL(entryFile).href;
    expect(isDirectRunEntrypoint(entryUrl, entryFile)).toBe(true);

    // If symlinks are permitted on this runner, verify symlinked bin -> real entry resolves true
    const linkFile = path.join(tmp, "nf-bin-link.js");
    try {
      await symlink(entryFile, linkFile);
      expect(isDirectRunEntrypoint(entryUrl, linkFile)).toBe(true);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EPERM") throw err;
    }
  });

  it("H3: Windows runtime discovery prefers .exe, probes LocalAppData Ollama, wraps .cmd/.bat safely, and emits winget hints", () => {
    // 1. Prefer .exe over extensionless POSIX shim and .cmd wrapper
    const exeHit = resolveWin32Executable("llama-server", {
      whereFn: () => [
        "C:\\Users\\dev\\scoop\\shims\\llama-server",
        "C:\\Users\\dev\\scoop\\shims\\llama-server.cmd",
        "C:\\Users\\dev\\scoop\\shims\\llama-server.exe",
      ],
      existsFn: () => true,
    });
    expect(exeHit).toBe("C:\\Users\\dev\\scoop\\shims\\llama-server.exe");

    // 2. Fall back to .cmd when no .exe exists
    const cmdHit = resolveWin32Executable("vllm", {
      whereFn: () => ["C:\\npm\\vllm", "C:\\npm\\vllm.cmd"],
      existsFn: () => true,
    });
    expect(cmdHit).toBe("C:\\npm\\vllm.cmd");

    // 3. Probe %LOCALAPPDATA%\Programs\Ollama\ollama.exe when ollama is absent from PATH
    const expectedOllama = "C:\\Users\\Alice\\AppData\\Local\\Programs\\Ollama\\ollama.exe";
    const ollamaHit = resolveWin32Executable("ollama", {
      env: { LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local" },
      whereFn: () => [],
      existsFn: (p) => p === expectedOllama,
    });
    expect(ollamaHit).toBe(expectedOllama);

    // 4. Direct .exe spawns without shell; .cmd/.bat invokes cmd.exe /d /s /c with verbatim quoting
    const direct = buildWin32SpawnInvocation(expectedOllama, ["run", "qwen3"], "C:\\Windows\\System32\\cmd.exe");
    expect(direct).toEqual({
      file: expectedOllama,
      args: ["run", "qwen3"],
      windowsVerbatimArguments: false,
    });

    const wrapped = buildWin32SpawnInvocation(
      "C:\\Program Files\\npm\\vllm.cmd",
      ["serve", "C:\\My Models\\qwen#1", "--port", "8080"],
      "C:\\Windows\\System32\\cmd.exe",
    );
    expect(wrapped.file).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(wrapped.windowsVerbatimArguments).toBe(true);
    expect(wrapped.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(wrapped.args[3]).toContain("vllm.cmd");

    // Reject newline / NUL injection in .cmd arguments
    expect(() => buildWin32SpawnInvocation("C:\\npm\\vllm.cmd", ["serve\ncalc.exe"])).toThrow(
      /control characters/,
    );

    // 5. Windows install hints use winget
    const sk = generateSecretKey();
    const ev = parseModelEvent(
      createModelEvent(
        {
          title: "Mini GGUF",
          modelId: "Lab/Mini-GGUF",
          infoHashHex: "11".repeat(20),
          files: [{ name: "model-Q4_K_M.gguf", size: 1024, sha256: "22".repeat(32) }],
        },
        sk,
      ),
    )!;
    const planned = planRuntime(ev, os.tmpdir(), {
      platform: "win32",
      whichFn: () => false,
    });
    expect(planned.plan).toBeNull();
    expect(planned.installHints.join("\n")).toContain("winget install ggml.llamacpp");
    expect(planned.installHints.join("\n")).toContain("winget install Ollama.Ollama");
  });

  it("H4: runDownload stops open P2P session BEFORE WebSeed fallback writes/renames files", async () => {
    const relay = await startRelay(0, "127.0.0.1");
    cleanups.push(() => relay.close());

    const payload = Buffer.from("VERIFIED-WEBSEED-FALLBACK-BYTES-12345");
    const sha = createHash("sha256").update(payload).digest("hex");

    const eventsOrder: string[] = [];
    const srv = http.createServer((_req, res) => {
      eventsOrder.push("webseed-http-fetch");
      res.writeHead(200, { "content-length": payload.length });
      res.end(payload);
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    cleanups.push(() => new Promise<void>((r) => srv.close(() => r())));
    const wsPort = (srv.address() as { port: number }).port;

    const sk = generateSecretKey();
    const ev = createModelEvent(
      {
        title: "FallbackLockTest",
        modelId: "Lab/FallbackLockTest",
        infoHashHex: "aa".repeat(20),
        flatWebSeeds: [`http://127.0.0.1:${wsPort}/`],
        files: [{ name: "weights.gguf", size: payload.length, sha256: sha }],
      },
      sk,
    );
    const pool = new RelayPool([relay.url]);
    await pool.connect();
    await pool.publish(ev);
    pool.close();

    const dlDir = await mkdtemp(path.join(os.tmpdir(), "nf-h4-lock-"));
    cleanups.push(() => rm(dlDir, { recursive: true, force: true }));

    const fakeEngineFactory: EngineFactory = async () => {
      const eng: TorrentEngine = {
        name: "fake-p2p-lock-engine",
        transports: ["tcp"],
        async fetch({ dir }) {
          // Simulate partial/corrupt bytes written by OwChunkStore while holding an active session
          await writeFile(path.join(dir, "weights.gguf"), "CORRUPT-PARTIAL-P2P-BYTES");
          return {
            infoHash: "aa".repeat(20),
            complete: false,
            reason: "stall-timeout",
            files: [{ path: "weights.gguf", length: payload.length }],
            stats: {
              downloaded: 10,
              total: payload.length,
              progress: 0.2,
              uploaded: 0,
              peers: 1,
              downloadSpeed: 0,
              uploadSpeed: 0,
            },
            session: {
              infoHash: "aa".repeat(20),
              stats: () => ({
                downloaded: 10,
                total: payload.length,
                progress: 0.2,
                uploaded: 0,
                peers: 0,
                downloadSpeed: 0,
                uploadSpeed: 0,
              }),
              async stop() {
                eventsOrder.push("p2p-session-stopped");
              },
            },
          };
        },
        async seed() {
          eventsOrder.push("post-verify-reseed");
          return {
            infoHash: "aa".repeat(20),
            complete: true,
            missingPieces: 0,
            stats: () => ({
              downloaded: payload.length,
              total: payload.length,
              progress: 1,
              uploaded: 0,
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

    let out = "";
    const rc = await runDownload(
      {
        modelId: "Lab/FallbackLockTest",
        dir: dlDir,
        relays: [relay.url],
        seed: {},
        seedStop: Promise.resolve(),
        engineOptions: { engine: "webtorrent" },
        engineFactory: fakeEngineFactory,
      },
      (s) => {
        out += s;
      },
    );
    expect(rc).toBe(0);
    expect(out).toContain('"status": "verified"');
    const stopIdx = eventsOrder.indexOf("p2p-session-stopped");
    const fetchIdx = eventsOrder.indexOf("webseed-http-fetch");
    expect(stopIdx).toBeGreaterThanOrEqual(0);
    expect(fetchIdx).toBeGreaterThan(stopIdx);
  });

  it("M2, M3, L1 & L2: publish OS junk skip, drive-root fallback, tilde/nf.exe pledge helpers, PowerShell HF_ENDPOINT, and win32 rename retry", async () => {
    // M2: case-insensitive SKIP_FILES + drive root fallback
    expect(isSkippedFileName("desktop.ini")).toBe(true);
    expect(isSkippedFileName("DESKTOP.INI")).toBe(true);
    expect(isSkippedFileName("thumbs.db")).toBe(true);
    expect(isSkippedFileName("THUMBS.DB")).toBe(true);
    expect(isSkippedFileName(".ds_store")).toBe(true);
    expect(isSkippedFileName(".GitAttributes")).toBe(true);
    expect(isSkippedFileName("model.safetensors")).toBe(false);

    expect(fallbackPublishRootName("D:\\", "Qwen/Qwen3-8B")).toBe("Qwen3-8B");
    expect(fallbackPublishRootName("/", "org/my-dataset")).toBe("my-dataset");

    const pubDir = await mkdtemp(path.join(os.tmpdir(), "nf-m2-walk-"));
    cleanups.push(() => rm(pubDir, { recursive: true, force: true }));
    await writeFile(path.join(pubDir, "DESKTOP.INI"), "[.ShellClassInfo]\n");
    await writeFile(path.join(pubDir, "thumbs.db"), "junk");
    await writeFile(path.join(pubDir, "weights.gguf"), "real-weights");
    const walked = await walkFiles(pubDir);
    expect(walked.map((e) => e.rel)).toEqual(["weights.gguf"]);

    // M3: expandTilde supports both ~/ and ~\ on Windows, plus resolveNfBinary win32 lookup
    expect(expandTilde("~\\nostrface\\seeded", "C:\\Users\\Alice")).toBe(
      "C:\\Users\\Alice\\nostrface\\seeded",
    );
    expect(expandTilde("~/nostrface/seeded", "/home/alice")).toBe("/home/alice/nostrface/seeded");
    expect(expandTilde("~", "C:\\Users\\Alice")).toBe("C:\\Users\\Alice");
    expect(expandTilde("~other/dir", "/home/alice")).toBe("~other/dir");

    const winAppBin = "C:\\Users\\Alice\\AppData\\Local\\Programs\\nostrface\\bin\\nf.exe";
    const winHomeBin = "C:\\Users\\Alice\\.local\\bin\\nf.exe";
    expect(
      resolveNfBinary(
        "win32",
        { LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local" },
        "C:\\Users\\Alice",
        (p) => p === winAppBin || p === winHomeBin,
      ),
    ).toBe(winAppBin);
    expect(
      resolveNfBinary(
        "win32",
        { LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local" },
        "C:\\Users\\Alice",
        (p) => p === winHomeBin,
      ),
    ).toBe(winHomeBin);

    // L1: PowerShell vs POSIX HF_ENDPOINT usage string
    expect(formatHfEndpointUsage("http://127.0.0.1:8765", "win32")).toBe(
      '$env:HF_ENDPOINT="http://127.0.0.1:8765"',
    );
    expect(formatHfEndpointUsage("http://127.0.0.1:8765", "linux")).toBe(
      "export HF_ENDPOINT=http://127.0.0.1:8765",
    );

    // L2: win32 atomic rename retry backoff on EPERM / EACCES / EBUSY
    let attempts = 0;
    await renameWithWin32Retry("a.tmp", "a.bin", "win32", async () => {
      attempts++;
      if (attempts < 3) {
        const err = new Error("EPERM") as NodeJS.ErrnoException;
        err.code = attempts === 1 ? "EPERM" : "EBUSY";
        throw err;
      }
    });
    expect(attempts).toBe(3);

    // Non-win32 fails immediately without retry backoff
    let posixAttempts = 0;
    await expect(
      renameWithWin32Retry("a.tmp", "a.bin", "linux", async () => {
        posixAttempts++;
        const err = new Error("EPERM") as NodeJS.ErrnoException;
        err.code = "EPERM";
        throw err;
      }),
    ).rejects.toThrow("EPERM");
    expect(posixAttempts).toBe(1);
  });
});
