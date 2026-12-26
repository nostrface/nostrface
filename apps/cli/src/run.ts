/**
 * nf run <org/model|infohash> [--dir <cacheDir>] [--revision sha] [--author npub]...
 *        [--runtime auto|llama-server|llama-cli|mlx-lm|vllm|ollama]
 *        [--file <subpath.gguf>] [--host 127.0.0.1] [--port 8080] [--chat]
 *        [--no-p2p] [--no-dht] [--dry-run] [--relay ws://...] [-- <runtime args>]
 *
 * End-to-end local inference launcher with cryptographic pre-load verification:
 *   1. Resolves the Ed25519-signed kind-2003 manifest (by org/model or infohash).
 *   2. Pulls weights into local disk cache (~/.local/share/nostrface/models/<infohash>)
 *      if not already cached.
 *   3. ALWAYS re-verifies every file on disk via SHA-256 against the publisher's
 *      signed manifest BEFORE loading into any runtime — refusing tampered bytes.
 *   4. Auto-detects installed local inference runtimes (llama-server / llama-cli
 *      for GGUF, mlx_lm.server for MLX, vllm for safetensors, or ollama) and boots
 *      inference locally with zero cloud dependency.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { RelayPool, parseModelEvent, type ParsedModelEvent } from "@nostrface/core/node";
import {
  OFFICIAL_NOSTRFACE_PUBKEY,
  normalizePubkey,
  resolveModelEvent,
  runDownload,
  verifyAgainstEvent,
  type DownloadFileResult,
} from "./download.js";
import {
  filterAndRankModelsBySocialGraph,
  loadCliSocialGraph,
  type CliSocialGraph,
  type CliSocialGraphOptions,
} from "./social-graph.js";
import type { EngineFactory, EngineOptions } from "./engine/index.js";
import { safeJoin } from "./engine/store.js";

export type RuntimeName = "llama-server" | "llama-cli" | "mlx-lm" | "vllm" | "ollama";
export type RuntimeChoice = "auto" | RuntimeName;

export interface RunInput {
  target: string;
  relays: string[];
  dir?: string;
  revision?: string;
  authors?: string[];
  wot?: CliSocialGraphOptions;
  socialGraph?: CliSocialGraph | null;
  runtime?: RuntimeChoice;
  file?: string;
  host?: string;
  port?: number;
  chat?: boolean;
  dryRun?: boolean;
  noP2p?: boolean;
  trackers?: string[];
  peerTimeoutMs?: number;
  stallTimeoutMs?: number;
  extraArgs?: string[];
  engineOptions?: EngineOptions;
  engineFactory?: EngineFactory;
  log?: (s: string) => void;
  /** test hooks */
  whichFn?: (bin: string) => boolean;
  spawnFn?: (cmd: string, args: string[], cwd: string) => Promise<number>;
}

export interface RuntimePlan {
  runtime: RuntimeName;
  bin: string;
  args: string[];
  entrypoint: string;
  endpoint?: string;
  ollamaModelName?: string;
  ollamaModelfilePath?: string;
}

/** Default local model cache directory (`~/.local/share/nostrface/models/<infohash>`). */
export function defaultModelCacheDir(infoHashHex: string): string {
  const xdgData = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return path.join(xdgData, "nostrface", "models", infoHashHex.toLowerCase());
}

/**
 * Resolve full executable path on Windows via `where.exe` (preferring `.exe`/`.com`
 * over `.cmd`/`.bat` or extensionless POSIX shims, and probing
 * `%LOCALAPPDATA%\Programs\Ollama\ollama.exe` when `ollama` is not in `PATH`).
 */
export function resolveWin32Executable(
  bin: string,
  opts: {
    env?: NodeJS.ProcessEnv;
    whereFn?: (bin: string) => string[];
    existsFn?: (p: string) => boolean;
  } = {},
): string | null {
  const env = opts.env ?? process.env;
  const exists = opts.existsFn ?? existsSync;
  const hits: string[] = [];

  if (opts.whereFn) {
    hits.push(...opts.whereFn(bin));
  } else {
    const res = spawnSync("where.exe", [bin], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (res.status === 0 && typeof res.stdout === "string") {
      for (const line of res.stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed && exists(trimmed)) hits.push(trimmed);
      }
    }
  }

  if (hits.length > 0) {
    const nativeExe = hits.find((p) => /\.(exe|com)$/i.test(p));
    if (nativeExe) return nativeExe;
    const batchWrapper = hits.find((p) => /\.(cmd|bat)$/i.test(p));
    if (batchWrapper) return batchWrapper;
    return hits[0];
  }

  if (bin.toLowerCase() === "ollama") {
    const localAppData =
      env.LOCALAPPDATA?.trim() ||
      (env.USERPROFILE?.trim() ? path.win32.join(env.USERPROFILE.trim(), "AppData", "Local") : "");
    if (localAppData) {
      const ollamaDefault = path.win32.join(localAppData, "Programs", "Ollama", "ollama.exe");
      if (exists(ollamaDefault)) return ollamaDefault;
    }
  }

  return null;
}

/** Check if an executable exists in PATH (or standard Windows install location). */
export function defaultWhich(bin: string): boolean {
  if (process.platform === "win32") {
    return resolveWin32Executable(bin) !== null;
  }
  const res = spawnSync("which", [bin], { stdio: "ignore" });
  return res.status === 0;
}

const GGUF_PREF_RE = [
  /q4_k_m/i,
  /iq4_nl/i,
  /iq4_xs/i,
  /q5_k_m/i,
  /q6_k/i,
  /q8_0/i,
  /q4_0/i,
];

/** Pick the best GGUF file from a model's file list (skipping mmproj helpers & preferring first split). */
export function pickGgufFile(
  files: { name: string; size: number }[],
  explicit?: string,
): string | null {
  const ggufs = files.filter((f) => f.name.toLowerCase().endsWith(".gguf"));
  if (ggufs.length === 0) return null;

  if (explicit) {
    const clean = explicit.trim().toLowerCase();
    const exact = ggufs.find(
      (f) => f.name.toLowerCase() === clean || path.basename(f.name).toLowerCase() === clean,
    );
    if (exact) return exact.name;
    const partial = ggufs.find((f) => f.name.toLowerCase().includes(clean));
    if (partial) return partial.name;
    throw new Error(`run: --file "${explicit}" not found among GGUF files: ${ggufs.map((g) => g.name).join(", ")}`);
  }

  // Filter out multimodal projector files unless they are the only GGUF
  const primary = ggufs.filter((f) => !/mmproj/i.test(path.basename(f.name)));
  const pool = primary.length > 0 ? primary : ggufs;

  // For split GGUFs (e.g. model-00001-of-00004.gguf), always pick shard 00001
  const firstSplits = pool.filter((f) => /-00001-of-\d+\.gguf$/i.test(f.name));
  const candidates = firstSplits.length > 0 ? firstSplits : pool;

  for (const re of GGUF_PREF_RE) {
    const hit = candidates.find((f) => re.test(f.name));
    if (hit) return hit.name;
  }
  return [...candidates].sort((a, b) => b.size - a.size)[0].name;
}

function isMlxRepo(ev: ParsedModelEvent): boolean {
  if (ev.formats.some((f) => f.toLowerCase() === "mlx")) return true;
  if (/\bmlx\b/i.test(ev.modelId) || /\bmlx\b/i.test(ev.title)) return true;
  return false;
}

/** Plan which local inference runtime + argv to launch for a verified model directory. */
export function planRuntime(
  ev: ParsedModelEvent,
  modelDir: string,
  opts: {
    runtime?: RuntimeChoice;
    file?: string;
    host?: string;
    port?: number;
    chat?: boolean;
    extraArgs?: string[];
    whichFn?: (bin: string) => boolean;
    resolveBinFn?: (bin: string) => string | null;
    platform?: NodeJS.Platform;
  } = {},
): { plan: RuntimePlan | null; kind: "gguf" | "mlx" | "safetensors" | "unknown"; installHints: string[] } {
  const platform = opts.platform ?? process.platform;
  const resolveBin = (bin: string): string | null => {
    if (opts.resolveBinFn) return opts.resolveBinFn(bin);
    if (opts.whichFn) return opts.whichFn(bin) ? bin : null;
    if (platform === "win32") return resolveWin32Executable(bin);
    return defaultWhich(bin) ? bin : null;
  };
  const has = (bin: string): boolean => resolveBin(bin) !== null;
  const binPath = (bin: string): string => resolveBin(bin) ?? bin;
  const host = opts.host ?? "127.0.0.1";
  const port = opts.port ?? 8080;
  const extra = opts.extraArgs ?? [];
  const wanted = opts.runtime ?? "auto";

  const ggufRel = pickGgufFile(ev.files, opts.file);
  const hasSafetensors = ev.files.some((f) => f.name.toLowerCase().endsWith(".safetensors"));
  const mlx = isMlxRepo(ev);

  const kind: "gguf" | "mlx" | "safetensors" | "unknown" = ggufRel
    ? "gguf"
    : mlx
      ? "mlx"
      : hasSafetensors
        ? "safetensors"
        : "unknown";

  const makeGgufPlan = (rt: "llama-server" | "llama-cli" | "ollama"): RuntimePlan | null => {
    if (!ggufRel) return null;
    const ggufAbs = safeJoin(modelDir, ggufRel);
    if (!ggufAbs) throw new Error(`run: unsafe GGUF path in event: ${ggufRel}`);
    if (rt === "llama-server") {
      return {
        runtime: "llama-server",
        bin: binPath("llama-server"),
        args: ["-m", ggufAbs, "--host", host, "--port", String(port), ...extra],
        entrypoint: ggufAbs,
        endpoint: `http://${host}:${port}/v1`,
      };
    }
    if (rt === "llama-cli") {
      return {
        runtime: "llama-cli",
        bin: binPath("llama-cli"),
        args: ["-m", ggufAbs, "-cnv", ...extra],
        entrypoint: ggufAbs,
      };
    }
    const slug = `nf-${ev.modelId.toLowerCase().replace(/[^a-z0-9._-]+/g, "-")}-${ev.infoHashHex.slice(0, 8)}`;
    return {
      runtime: "ollama",
      bin: binPath("ollama"),
      args: ["run", slug, ...extra],
      entrypoint: ggufAbs,
      ollamaModelName: slug,
      ollamaModelfilePath: path.join(modelDir, ".Modelfile.nostrface"),
    };
  };

  const makeMlxPlan = (): RuntimePlan => ({
    runtime: "mlx-lm",
    bin: binPath("mlx_lm.server"),
    args: ["--model", modelDir, "--host", host, "--port", String(port), ...extra],
    entrypoint: modelDir,
    endpoint: `http://${host}:${port}/v1`,
  });

  const makeVllmPlan = (): RuntimePlan => ({
    runtime: "vllm",
    bin: binPath("vllm"),
    args: ["serve", modelDir, "--host", host, "--port", String(port), ...extra],
    entrypoint: modelDir,
    endpoint: `http://${host}:${port}/v1`,
  });

  if (wanted !== "auto") {
    if (wanted === "llama-server" || wanted === "llama-cli" || wanted === "ollama") {
      if (!ggufRel) {
        throw new Error(`run: --runtime ${wanted} requires a GGUF model, but ${ev.modelId} has no .gguf files`);
      }
      if (!has(wanted)) {
        throw new Error(`run: requested runtime "${wanted}" was not found in PATH`);
      }
      return { plan: makeGgufPlan(wanted), kind, installHints: [] };
    }
    if (wanted === "mlx-lm") {
      if (!has("mlx_lm.server")) throw new Error(`run: requested runtime "mlx_lm.server" was not found in PATH`);
      return { plan: makeMlxPlan(), kind, installHints: [] };
    }
    if (wanted === "vllm") {
      if (!has("vllm")) throw new Error(`run: requested runtime "vllm" was not found in PATH`);
      return { plan: makeVllmPlan(), kind, installHints: [] };
    }
  }

  // Auto-detect best installed runtime for the model's format
  if (kind === "gguf") {
    const order: ("llama-server" | "llama-cli" | "ollama")[] = opts.chat
      ? ["llama-cli", "ollama", "llama-server"]
      : ["llama-server", "llama-cli", "ollama"];
    for (const rt of order) {
      if (has(rt)) return { plan: makeGgufPlan(rt), kind, installHints: [] };
    }
    return {
      plan: null,
      kind,
      installHints:
        platform === "win32"
          ? [
              "winget install ggml.llamacpp   # provides llama-server & llama-cli",
              "winget install Ollama.Ollama   # alternative GGUF runtime (https://ollama.com/download)",
            ]
          : [
              "brew install llama.cpp   # provides llama-server & llama-cli",
              "https://ollama.com/download   # alternative GGUF runtime",
            ],
    };
  }

  if (kind === "mlx") {
    if (has("mlx_lm.server")) return { plan: makeMlxPlan(), kind, installHints: [] };
    return {
      plan: null,
      kind,
      installHints: ["pip install mlx-lm   # provides mlx_lm.server (Apple Silicon)"],
    };
  }

  if (kind === "safetensors") {
    if (has("vllm")) return { plan: makeVllmPlan(), kind, installHints: [] };
    if (platform === "darwin" && has("mlx_lm.server")) {
      return { plan: makeMlxPlan(), kind, installHints: [] };
    }
    return {
      plan: null,
      kind,
      installHints:
        platform === "win32"
          ? [
              "pip install vllm   # OpenAI-compatible server for safetensors (WSL2/CUDA)",
              "winget install ggml.llamacpp   # or run a GGUF quantization natively on Windows",
            ]
          : [
              "pip install vllm   # OpenAI-compatible server for safetensors (Linux/CUDA)",
              "pip install mlx-lm   # Apple Silicon server for safetensors/MLX",
            ],
    };
  }

  return {
    plan: null,
    kind,
    installHints: ["No GGUF, MLX, or safetensors weights detected in this archive."],
  };
}

/** Resolve by `org/model` or directly by 40/64-char hex infohash. */
async function resolveRunTarget(input: RunInput): Promise<{
  model: ParsedModelEvent | null;
  socialGraph: CliSocialGraph | null;
}> {
  const clean = input.target.trim();
  const hasExplicitAuthors = Boolean(input.authors && input.authors.length > 0);
  const socialGraph =
    input.socialGraph !== undefined
      ? input.socialGraph
      : hasExplicitAuthors
        ? null
        : await loadCliSocialGraph({
            relays: input.relays,
            log: input.log,
            ...input.wot,
          });
  const authorSet = hasExplicitAuthors
    ? new Set(input.authors!.map(normalizePubkey))
    : null;
  if (/^[0-9a-f]{40,64}$/i.test(clean)) {
    const want = clean.toLowerCase();
    const pool = new RelayPool(input.relays, { timeoutMs: 8000 });
    await pool.connect();
    const rankCandidates = (list: ParsedModelEvent[]): ParsedModelEvent[] => {
      const allowed = authorSet
        ? list.filter((p) => authorSet.has(p.event.pubkey.toLowerCase()))
        : filterAndRankModelsBySocialGraph(list, socialGraph);
      if (authorSet || socialGraph) return allowed;
      return [...allowed].sort((a, b) => {
        const aOff = a.event.pubkey.toLowerCase() === OFFICIAL_NOSTRFACE_PUBKEY ? 1 : 0;
        const bOff = b.event.pubkey.toLowerCase() === OFFICIAL_NOSTRFACE_PUBKEY ? 1 : 0;
        if (aOff !== bOff) return bOff - aOff;
        return b.event.created_at - a.event.created_at;
      });
    };
    try {
      const events = await pool.query({ kinds: [2003], "#x": [want] });
      const parsed = rankCandidates(
        events
          .map((e) => parseModelEvent(e))
          .filter((p): p is ParsedModelEvent => p !== null),
      );
      if (parsed.length > 0) {
        return { model: parsed[0], socialGraph };
      }
      // Also allow matching v2 infohash
      const fallback = await pool.query({ kinds: [2003], limit: 1000 });
      const hits = rankCandidates(
        fallback
          .map((e) => parseModelEvent(e))
          .filter(
            (p): p is ParsedModelEvent =>
              p !== null &&
              (p.infoHashHex.toLowerCase() === want || p.infoHashV2?.toLowerCase() === want),
          ),
      );
      return { model: hits[0] ?? null, socialGraph };
    } finally {
      pool.close();
    }
  }
  const { selected } = await resolveModelEvent({
    modelId: clean,
    relays: input.relays,
    revision: input.revision,
    authors: input.authors,
    socialGraph,
    log: input.log,
  });
  return { model: selected, socialGraph };
}

function allFilesVerified(checks: DownloadFileResult[]): boolean {
  return checks.length > 0 && checks.every((c) => c.status === "verified");
}

function escapeWin32CmdToken(token: string): string {
  if (/[\0\r\n]/.test(token)) {
    throw new Error("Refusing unsafe control characters in Windows command argument");
  }
  let s = token.replace(/(\\*)"/g, '$1$1\\"');
  if (s.length === 0 || /[ \t"&()<>^|;,]/.test(s)) {
    s = `"${s.replace(/(\\*)$/, "$1$1")}"`;
  }
  return s.replace(/([()%!^"<>&|])/g, "^$1");
}

/**
 * Prepare spawn target & argv on Windows. Direct `.exe`/`.com` binaries spawn
 * without a shell; `.cmd`/`.bat` wrappers are invoked via `cmd.exe /d /s /c`
 * with metacharacter escaping so Node 22+ does not throw `EINVAL` (CVE-2024-27980).
 */
export function buildWin32SpawnInvocation(
  cmd: string,
  args: string[],
  comspec = process.env.ComSpec || "cmd.exe",
): { file: string; args: string[]; windowsVerbatimArguments: boolean } {
  if (/[\0\r\n]/.test(cmd) || args.some((a) => /[\0\r\n]/.test(a))) {
    throw new Error("Refusing unsafe control characters in Windows command invocation");
  }
  if (/\.(cmd|bat)$/i.test(cmd)) {
    const joined = [cmd, ...args].map(escapeWin32CmdToken).join(" ");
    return {
      file: comspec,
      args: ["/d", "/s", "/c", `"${joined}"`],
      windowsVerbatimArguments: true,
    };
  }
  return { file: cmd, args, windowsVerbatimArguments: false };
}

function defaultSpawn(cmd: string, args: string[], cwd: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const inv =
      process.platform === "win32"
        ? buildWin32SpawnInvocation(cmd, args)
        : { file: cmd, args, windowsVerbatimArguments: false };
    const child = spawn(inv.file, inv.args, {
      cwd,
      stdio: "inherit",
      ...(inv.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
    const onSig = (sig: NodeJS.Signals) => {
      try {
        child.kill(sig);
      } catch {
        /* already exited */
      }
    };
    process.on("SIGINT", onSig);
    process.on("SIGTERM", onSig);
    child.on("error", (err) => {
      process.off("SIGINT", onSig);
      process.off("SIGTERM", onSig);
      reject(err);
    });
    child.on("exit", (code, signal) => {
      process.off("SIGINT", onSig);
      process.off("SIGTERM", onSig);
      resolve(code ?? (signal ? 130 : 0));
    });
  });
}

export async function runModel(
  input: RunInput,
  write: (s: string) => void = (s) => process.stdout.write(s),
): Promise<number> {
  const { model: ev, socialGraph } = await resolveRunTarget(input);
  if (!ev) {
    write(
      JSON.stringify(
        {
          ok: false,
          error: `model not found on configured relays: ${input.target}`,
          relays: input.relays,
        },
        null,
        2,
      ) + "\n",
    );
    return 1;
  }

  if (ev.type === "dataset") {
    write(
      JSON.stringify(
        {
          ok: false,
          error: `${ev.modelId} is a dataset, not a runnable model — use \`nf pull ${ev.modelId}\``,
        },
        null,
        2,
      ) + "\n",
    );
    return 1;
  }

  const modelDir = path.resolve(input.dir ?? defaultModelCacheDir(ev.infoHashHex));
  const { plan, kind, installHints } = planRuntime(ev, modelDir, {
    runtime: input.runtime,
    file: input.file,
    host: input.host,
    port: input.port,
    chat: input.chat,
    extraArgs: input.extraArgs,
    whichFn: input.whichFn,
  });

  // Check local disk cache first via strict SHA-256 verification
  input.log?.(`run: checking local cache ${modelDir} (SHA-256)…\n`);
  let checks = await verifyAgainstEvent(ev.files, modelDir);
  let cached = allFilesVerified(checks);
  const tamperedBeforePull = checks.filter((c) => c.status === "tampered");

  // Hard security gate: if cached files are tampered on disk, NEVER silently run them!
  if (tamperedBeforePull.length > 0) {
    write(
      JSON.stringify(
        {
          ok: false,
          verified: false,
          error: "SHA-256 verification failed on cached weights before load — refusing to execute tampered files",
          modelId: ev.modelId,
          infoHash: ev.infoHashHex,
          modelDir,
          tampered: tamperedBeforePull,
        },
        null,
        2,
      ) + "\n",
    );
    return 1;
  }

  if (input.dryRun) {
    write(
      JSON.stringify(
        {
          ok: true,
          dryRun: true,
          modelId: ev.modelId,
          infoHash: ev.infoHashHex,
          modelDir,
          cached,
          verified: cached,
          formatKind: kind,
          runtime: plan?.runtime ?? null,
          command: plan ? [plan.bin, ...plan.args] : null,
          endpoint: plan?.endpoint ?? null,
          installHints,
        },
        null,
        2,
      ) + "\n",
    );
    return 0;
  }

  // Pull missing weights via BitTorrent v1+v2 + HTTP WebSeeds
  if (!cached) {
    await mkdir(modelDir, { recursive: true });
    input.log?.(`run: pulling ${ev.modelId} into ${modelDir}…\n`);
    let dlOut = "";
    const dlRc = await runDownload(
      {
        modelId: ev.modelId,
        dir: modelDir,
        relays: input.relays,
        revision: ev.revision ?? input.revision,
        authors: input.authors,
        socialGraph,
        p2p: !input.noP2p,
        trackers: input.trackers,
        peerTimeoutMs: input.peerTimeoutMs,
        stallTimeoutMs: input.stallTimeoutMs,
        engineOptions: input.engineOptions,
        engineFactory: input.engineFactory,
        log: input.log,
      },
      (s) => {
        dlOut += s;
      },
    );
    if (dlRc !== 0) {
      write(
        JSON.stringify(
          {
            ok: false,
            error: "failed to pull verified weights before load",
            modelId: ev.modelId,
            modelDir,
            downloadOutput: dlOut.trim() || undefined,
          },
          null,
          2,
        ) + "\n",
      );
      return dlRc;
    }

    // Re-verify every single file on disk after pull before launching runtime
    checks = await verifyAgainstEvent(ev.files, modelDir);
    if (!allFilesVerified(checks)) {
      write(
        JSON.stringify(
          {
            ok: false,
            verified: false,
            error: "SHA-256 verification failed after pull — refusing to load unverified weights",
            modelId: ev.modelId,
            modelDir,
            files: checks,
          },
          null,
          2,
        ) + "\n",
      );
      return 1;
    }
  }

  if (!plan) {
    write(
      JSON.stringify(
        {
          ok: false,
          verified: true,
          cached,
          modelId: ev.modelId,
          infoHash: ev.infoHashHex,
          modelDir,
          formatKind: kind,
          error: `weights are SHA-256 verified on disk, but no local ${kind} runtime was found in PATH`,
          installHints,
        },
        null,
        2,
      ) + "\n",
    );
    return 1;
  }

  // If using Ollama, write a Modelfile pointing directly to the verified local GGUF and register it
  const runner = input.spawnFn ?? defaultSpawn;
  if (plan.runtime === "ollama" && plan.ollamaModelfilePath && plan.ollamaModelName) {
    if (/[\r\n\0]/.test(plan.entrypoint)) {
      throw new Error("Refusing unsafe entrypoint path containing control characters for Ollama Modelfile");
    }
    const quotedEntrypoint = `"${plan.entrypoint.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    await writeFile(plan.ollamaModelfilePath, `FROM ${quotedEntrypoint}\n`, "utf8");
    input.log?.(`run: registering verified GGUF in ollama as ${plan.ollamaModelName}…\n`);
    const createRc = await runner(
      plan.bin,
      ["create", plan.ollamaModelName, "-f", plan.ollamaModelfilePath],
      modelDir,
    );
    if (createRc !== 0) {
      write(
        JSON.stringify(
          {
            ok: false,
            verified: true,
            error: `ollama create exited with code ${createRc}`,
            modelId: ev.modelId,
            modelDir,
          },
          null,
          2,
        ) + "\n",
      );
      return createRc;
    }
  }

  write(
    JSON.stringify(
      {
        ok: true,
        verified: true,
        cached,
        modelId: ev.modelId,
        infoHash: ev.infoHashHex,
        modelDir,
        runtime: plan.runtime,
        entrypoint: plan.entrypoint,
        endpoint: plan.endpoint ?? null,
        command: [plan.bin, ...plan.args],
      },
      null,
      2,
    ) + "\n",
  );

  input.log?.(`run: launching ${plan.bin} (${plan.endpoint ?? "interactive"})…\n`);
  return await runner(plan.bin, plan.args, modelDir);
}
