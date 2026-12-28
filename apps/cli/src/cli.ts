#!/usr/bin/env node
/**
 * OpenWeights CLI (PRD section 5.5) — agent/developer interface for the
 * Nostr-native open-weight model layer. Every command prints JSON.
 *
 * Usage:
 *   ow publish <dir> --id org/name [--type model|dataset | --dataset]
 *        [--title T] [--license L] [--arch A] [--quant Q] [--params P]
 *        [--relays ws://a,ws://b] [--nsec nsec1... | OW_NSEC env]
 *        [--webseed url]... [--flat-webseed url]... [--piece-length N]
 *        [--tracker url]... [--no-default-trackers] [--revision sha]
 *        [--upstream url] [--out dir]
 *   ow search <query> [--relay ws://a | --relays a,b]
 *   ow info <org/model> [--relay ws://a | --relays a,b]
 *   ow verify --event-file ev.json --dir ./downloads
 *   ow download <org/name> --dir ./models [--revision sha] [--author npub]...
 *        [--relay ws://a | --relays a,b] [--no-p2p] [--no-dht] [--tracker url]...
 *        [--peer-timeout 15s] [--stall-timeout 60s]
 *        [--seed [--seed-ratio N] [--seed-time 1h]]
 *   ow seed <dir> --id <org/name> [--torrent f.torrent] [--name N] [--piece-length N]
 *        [--revision sha] [--author npub]... [--tracker url]... [--no-dht]
 *        [--seed-ratio N] [--seed-time 1h] [--relay ...]
 *   ow scrape <org/name> | --all [--tracker url]... [--no-default-trackers]
 *        [--timeout 8s] [--publish --nsec nsec1...] [--relay ...]
 *   ow hf-import <org/name> [--dataset] [--revision rev] [--out dir]
 *   ow publish ... [--from-hf <org/name> [--dataset] [--no-hf-webseed]]
 *   ow comment <modelId> --content ... [--relay ws://a | --relays a,b]
 *   ow seed-status <modelId> [--seeding|--no-seeding] [--relay ...]
 *   ow report <modelId> --type spam|mislabeled|malware|scam|other [--relay ...]
 *   ow torznab --port 9117 --relay ws://a [--json]
 *
 * Env: OW_NSEC (nsec1... or hex), OW_RELAYS (comma-separated ws:// URLs),
 *      HF_TOKEN (gated/private HF repos; API + huggingface.co web seeds),
 *      OW_TRUSTED_AUTHORS (comma-separated npub/hex for ow download/seed/scrape),
 *      OW_ENGINE=none (disable the BitTorrent engine; web seeds only).
 */

import { runPublish } from "./publish.js";
import { runSearch } from "./search.js";
import { runInfo } from "./info.js";
import { runVerify } from "./verify.js";
import { runDownload } from "./download.js";
import { fetchHfRepo, type HfImport } from "./hf.js";
import { resolveTrackers, type ModelType } from "@nostrface/core/node";
import { runComment, runReport, runSeedStatus } from "./social.js";
import { runWot, type CliSocialGraphOptions } from "./social-graph.js";
import { runTorznabServer } from "./torznab.js";
import { runHfProxyServer } from "./hf-proxy.js";
import { runSeed } from "./seed.js";
import { runSeedHfCache } from "./seed-hf-cache.js";
import { runCrossSeed } from "./cross-seed.js";
import { defaultConfigPath, parseDiskSize, runPledge } from "./pledge.js";
import { runModel, type RuntimeChoice } from "./run.js";
import { runScrape } from "./scrape.js";
import { runImport, type ImportSource } from "./import.js";
import { runProfile } from "./profile.js";
import {
  runPatchApply,
  runPatchExport,
  runPatchInspect,
  runPatchList,
  runPatchPublish,
} from "./patch.js";
import type { SeedPolicy } from "./download.js";
import type { EngineKind, EngineOptions } from "./engine/types.js";
import { parseDuration } from "@nostrface/relay/scrape";
import { writeFile } from "node:fs/promises";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, flag, flagAll, hasFlag, relayList, type ParsedArgs } from "./args.js";
import { USAGE, commandHelp, hasHelpFlag } from "./usage.js";
import { CLI_VERSION } from "./version.js";

function wotOptions(args: ParsedArgs): CliSocialGraphOptions {
  const maxDistRaw = flag(args, "max-distance");
  let maxDistance: number | undefined;
  if (maxDistRaw !== undefined) {
    const n = Number(maxDistRaw);
    if (!Number.isInteger(n) || n < 0) {
      throw new Error("--max-distance must be a non-negative integer");
    }
    maxDistance = n;
  }
  return {
    root: flag(args, "root"),
    nsec: flag(args, "nsec") ?? envNsec(),
    maxDistance,
    includeOvermuted: hasFlag(args, "include-overmuted"),
    disabled: hasFlag(args, "no-wot"),
    sync: hasFlag(args, "sync-graph"),
    noPublicRelays: hasFlag(args, "no-public-relays"),
    cacheDir: flag(args, "graph-cache"),
    log: (s) => process.stderr.write(s),
  };
}

function trustedAuthors(args: ParsedArgs): string[] {
  return [
    ...flagAll(args, "author"),
    ...(process.env.NF_TRUSTED_AUTHORS ?? process.env.OW_TRUSTED_AUTHORS ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean),
  ];
}

function durationFlag(args: ParsedArgs, name: string): number | undefined {
  const v = flag(args, name);
  if (v === undefined) return undefined;
  if (v === "true") throw new Error(`--${name} needs a value (e.g. 30s, 15m, 1h)`);
  return parseDuration(v);
}

/** --seed / --seed-ratio N / --seed-time D → policy (undefined = no seeding). */
function seedPolicy(args: ParsedArgs, always = false): SeedPolicy | undefined {
  const ratioFlag = flag(args, "seed-ratio");
  const timeMs = durationFlag(args, "seed-time");
  if (!always && !hasFlag(args, "seed") && ratioFlag === undefined && timeMs === undefined) return undefined;
  const policy: SeedPolicy = {};
  if (ratioFlag !== undefined) {
    const r = Number(ratioFlag);
    if (!Number.isFinite(r) || r <= 0) throw new Error("--seed-ratio must be a positive number");
    policy.ratio = r;
  }
  if (timeMs !== undefined) policy.timeMs = timeMs;
  return policy;
}

function parseByteRate(raw: string, flagName: string): number {
  const m = raw.trim().match(/^(\d+(?:\.\d+)?)\s*(b|k|kb|kib|m|mb|mib|g|gb|gib)?(?:\/s)?$/i);
  if (!m) {
    throw new Error(`--${flagName} invalid rate "${raw}" (e.g. 500K, 10M, 10MB/s)`);
  }
  const n = Number(m[1]);
  const unit = (m[2] ?? "b").toLowerCase();
  const mult =
    unit === "k" || unit === "kb" || unit === "kib"
      ? 1024
      : unit === "m" || unit === "mb" || unit === "mib"
        ? 1024 * 1024
        : unit === "g" || unit === "gb" || unit === "gib"
          ? 1024 * 1024 * 1024
          : 1;
  const bytes = Math.round(n * mult);
  if (!Number.isFinite(bytes) || bytes <= 0) {
    throw new Error(`--${flagName} must be a positive byte rate`);
  }
  return bytes;
}

function engineOptions(args: ParsedArgs): EngineOptions {
  const opts: EngineOptions = { dht: !hasFlag(args, "no-dht") };
  const eng = flag(args, "engine");
  if (eng !== undefined) {
    const normalized = eng.trim().toLowerCase();
    if (normalized !== "webtorrent" && normalized !== "spill" && normalized !== "none") {
      throw new Error(`--engine must be one of webtorrent, spill, or none (got "${eng}")`);
    }
    opts.engine = normalized as EngineKind;
  }
  const spillSock = flag(args, "spill-socket");
  if (spillSock !== undefined) {
    if (spillSock === "true" || !spillSock.trim()) {
      throw new Error("--spill-socket needs a socket path");
    }
    opts.spillSocket = spillSock;
  }
  const up = flag(args, "upload-limit");
  if (up !== undefined) {
    if (up === "true") throw new Error("--upload-limit needs a value (e.g. 5M, 10MB, 500K)");
    opts.uploadLimit = parseByteRate(up, "upload-limit");
  }
  const down = flag(args, "download-limit");
  if (down !== undefined) {
    if (down === "true") throw new Error("--download-limit needs a value (e.g. 20M, 50MB)");
    opts.downloadLimit = parseByteRate(down, "download-limit");
  }
  const btPort = flag(args, "bt-port");
  if (btPort !== undefined) {
    const p = Number(btPort);
    if (!Number.isInteger(p) || p <= 0 || p > 65535) {
      throw new Error("--bt-port must be an integer between 1 and 65535");
    }
    opts.torrentPort = p;
  }
  const maxConns = flag(args, "max-conns");
  if (maxConns !== undefined) {
    const c = Number(maxConns);
    if (!Number.isInteger(c) || c < 1 || c > 500) {
      throw new Error("--max-conns must be an integer between 1 and 500");
    }
    opts.maxConns = c;
  }
  return opts;
}

export const DEFAULT_CLI_RELAYS = [
  "wss://relay.nostrface.co",
  "wss://relay2.nostrface.co",
  "wss://relay3.nostrface.co",
];

function envRelays(): string[] {
  const raw = process.env.NF_RELAYS ?? process.env.OW_RELAYS;
  if (raw === undefined) return [...DEFAULT_CLI_RELAYS];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function envNsec(): string | undefined {
  return process.env.NF_NSEC ?? process.env.OW_NSEC;
}

/** Default local output folder for `nf pull <org/name>` when `--dir` is omitted. */
export function defaultPullDir(modelId: string): string {
  const parts = modelId
    .split("/")
    .map((seg) => seg.trim().replace(/[^a-zA-Z0-9._-]+/g, "_"))
    .filter((seg) => seg.length > 0 && seg !== "." && seg !== "..");
  return parts.length > 0 ? path.join(".", ...parts) : ".";
}

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "--help" || cmd === "-h") {
    process.stdout.write(USAGE + "\n");
    return 0;
  }
  if (cmd === "--version" || cmd === "-V" || cmd === "version") {
    process.stdout.write(`nf-nodejs v${CLI_VERSION}\n`);
    return 0;
  }
  const args = parseArgs(rest);
  if (cmd === "help") {
    const sub = args.positional[0];
    const detail = sub ? commandHelp(sub) : undefined;
    process.stdout.write((detail ?? USAGE) + "\n");
    return 0;
  }
  if (hasHelpFlag(rest)) {
    process.stdout.write((commandHelp(cmd) ?? USAGE) + "\n");
    return 0;
  }

  switch (cmd) {
    case "publish": {
      const fromHf = flag(args, "from-hf");
      const dir = args.positional[0];
      if (!dir && !fromHf) throw new Error(USAGE);
      const modelId = flag(args, "id");
      const nsec = flag(args, "nsec") ?? envNsec();
      if (dir && !nsec) throw new Error("publish: --nsec nsec1... or NF_NSEC env is required");
      const typeFlag = flag(args, "type") ?? (hasFlag(args, "dataset") ? "dataset" : undefined);
      if (typeFlag !== undefined && typeFlag !== "model" && typeFlag !== "dataset") {
        throw new Error("publish: --type must be model or dataset");
      }
      // HF prefill path: metadata from huggingface.co/api/{models|datasets}/<id>
      let hf: HfImport | null = null;
      if (fromHf) {
        hf = await fetchHfRepo(fromHf, {
          type: typeFlag === "dataset" ? "dataset" : "model",
          revision: flag(args, "revision"),
        });
        if (!dir) {
          // no local dir yet: emit the prefill as machine-readable output
          const out = {
            ok: true,
            mode: "hf-prefill",
            prefill: {
              modelId: fromHf,
              title: hf.title,
              type: hf.type,
              revision: hf.revision,
              upstream: hf.upstream,
              webSeed: hf.webSeed,
              license: hf.license,
              architecture: hf.architecture,
              params: hf.params,
              formats: hf.formats,
            },
            files: hf.files,
            totalSize: hf.totalSize,
            next:
              "download the repo files (at revision " + (hf.revision ?? "main") + ") into a directory, then re-run: " +
              `ow publish <dir> --id ${fromHf} --from-hf ${fromHf}${hf.type === "dataset" ? " --dataset" : ""} [meta flags] --nsec ...`,
          };
          if (flag(args, "out")) {
            await writeFile(path.join(path.resolve(flag(args, "out")!), "hf-prefill.json"), JSON.stringify(out, null, 2));
          }
          process.stdout.write(JSON.stringify(out, null, 2) + "\n");
          return 0;
        }
      }
      const pieceLengthFlag = flag(args, "piece-length");
      const pieceLength = pieceLengthFlag !== undefined ? Number(pieceLengthFlag) : undefined;
      if (
        pieceLength !== undefined &&
        (!Number.isInteger(pieceLength) || pieceLength < 16384 || (pieceLength & (pieceLength - 1)) !== 0)
      ) {
        throw new Error("publish: --piece-length must be a power of two >= 16384 (BEP-52)");
      }
      const seeders = flag(args, "seeders");
      const leechers = flag(args, "leechers");
      if (seeders !== undefined && (!/^\d+$/.test(seeders) || seeders === "true")) {
        throw new Error("publish: --seeders must be a non-negative integer");
      }
      if (leechers !== undefined && (!/^\d+$/.test(leechers) || leechers === "true")) {
        throw new Error("publish: --leechers must be a non-negative integer");
      }
      const relays = relayList(args);
      const flatWebSeeds = flagAll(args, "flat-webseed");
      if (hf?.webSeed && !hasFlag(args, "no-hf-webseed")) flatWebSeeds.push(hf.webSeed);
      const upstreamFiles = hf
        ? new Map(hf.files.map((f) => [f.name, { sha256: f.sha256, gitOid: f.gitOid, size: f.size }]))
        : undefined;
      return await runPublish(
        {
          dir,
          modelId: modelId ?? fromHf ?? "",
          title: flag(args, "title") ?? hf?.title,
          type: (typeFlag as ModelType | undefined) ?? hf?.type,
          license: flag(args, "license") ?? hf?.license,
          architecture: flag(args, "arch") ?? hf?.architecture,
          quantization: flag(args, "quant"),
          params: flag(args, "params") ?? hf?.params,
          description: flag(args, "description"),
          relays: relays.length > 0 ? relays : envRelays(),
          nsec: nsec ?? "",
          webSeeds: flagAll(args, "webseed"),
          flatWebSeeds,
          ipfsCids: flagAll(args, "ipfs"),
          pieceLength,
          trackers: resolveTrackers({
            trackers: flagAll(args, "tracker"),
            noDefaultTrackers: hasFlag(args, "no-default-trackers"),
          }),
          revision: flag(args, "revision") ?? hf?.revision,
          upstream: flag(args, "upstream") ?? hf?.upstream,
          upstreamFiles,
          seeders: seeders !== undefined && seeders !== "true" ? Number(seeders) : undefined,
          leechers: leechers !== undefined && leechers !== "true" ? Number(leechers) : undefined,
          outDir: flag(args, "out"),
        },
        (s) => process.stdout.write(s),
      );
    }
    case "search": {
      const query = args.positional[0];
      if (!query) throw new Error(USAGE);
      const relays = relayList(args);
      return await runSearch(
        query,
        relays.length > 0 ? relays : envRelays(),
        (s) => process.stdout.write(s),
        {
          authors: trustedAuthors(args),
          wot: wotOptions(args),
        },
      );
    }
    case "info": {
      const modelId = args.positional[0];
      if (!modelId) throw new Error(USAGE);
      const relays = relayList(args);
      return await runInfo(
        modelId,
        relays.length > 0 ? relays : envRelays(),
        (s) => process.stdout.write(s),
        {
          revision: flag(args, "revision"),
          authors: trustedAuthors(args),
          wot: wotOptions(args),
        },
      );
    }
    case "verify": {
      const eventFile = flag(args, "event-file");
      const dir = flag(args, "dir") ?? ".";
      if (!eventFile) throw new Error("verify: --event-file ev.json is required");
      return await runVerify(eventFile, dir, (s) => process.stdout.write(s));
    }
    case "pull":
    case "download": {
      const modelId = args.positional[0];
      if (!modelId) throw new Error(USAGE);
      const dir = flag(args, "dir") ?? defaultPullDir(modelId);
      const relays = relayList(args);
      return await runDownload(
        {
          modelId,
          dir,
          relays: relays.length > 0 ? relays : envRelays(),
          revision: flag(args, "revision"),
          slice: flag(args, "slice"),
          authors: trustedAuthors(args),
          wot: wotOptions(args),
          p2p: !hasFlag(args, "no-p2p"),
          peerTimeoutMs: durationFlag(args, "peer-timeout"),
          stallTimeoutMs: durationFlag(args, "stall-timeout"),
          trackers: flagAll(args, "tracker"),
          seed: seedPolicy(args),
          engineOptions: engineOptions(args),
          log: (s) => process.stderr.write(s),
        },
        (s) => process.stdout.write(s),
      );
    }
    case "run": {
      const target = args.positional[0];
      if (!target) {
        throw new Error(
          "run: usage: nf run <org/name|infohash> [--runtime auto|llama-server|llama-cli|mlx-lm|vllm|ollama] [--file quant.gguf] [--port 8080] [--chat] [--dry-run]",
        );
      }
      const rt = (flag(args, "runtime") ?? "auto") as RuntimeChoice;
      const validRts = new Set(["auto", "llama-server", "llama-cli", "mlx-lm", "vllm", "ollama"]);
      if (!validRts.has(rt)) {
        throw new Error(`run: invalid --runtime "${rt}" (expected auto|llama-server|llama-cli|mlx-lm|vllm|ollama)`);
      }
      const portStr = flag(args, "port");
      const port = portStr !== undefined ? Number(portStr) : undefined;
      if (port !== undefined && (!Number.isInteger(port) || port <= 0 || port > 65535)) {
        throw new Error("run: --port must be an integer between 1 and 65535");
      }
      const relays = relayList(args);
      return await runModel(
        {
          target,
          dir: flag(args, "dir"),
          relays: relays.length > 0 ? relays : envRelays(),
          revision: flag(args, "revision"),
          authors: trustedAuthors(args),
          wot: wotOptions(args),
          runtime: rt,
          file: flag(args, "file"),
          host: flag(args, "host"),
          port,
          chat: hasFlag(args, "chat"),
          dryRun: hasFlag(args, "dry-run"),
          noP2p: hasFlag(args, "no-p2p"),
          trackers: flagAll(args, "tracker"),
          peerTimeoutMs: durationFlag(args, "peer-timeout"),
          stallTimeoutMs: durationFlag(args, "stall-timeout"),
          extraArgs: args.extra,
          engineOptions: engineOptions(args),
          log: (s) => process.stderr.write(s),
        },
        (s) => process.stdout.write(s),
      );
    }
    case "seed": {
      const dir = args.positional[0];
      const modelId = flag(args, "id");
      if (!dir || !modelId) throw new Error("seed: usage: ow seed <dir> --id <org/name>");
      const pl = flag(args, "piece-length");
      const pieceLength = pl !== undefined ? Number(pl) : undefined;
      if (pieceLength !== undefined && (!Number.isInteger(pieceLength) || pieceLength < 16384 || (pieceLength & (pieceLength - 1)) !== 0)) {
        throw new Error("seed: --piece-length must be a power of two >= 16384");
      }
      const relays = relayList(args);
      return await runSeed(
        {
          dir,
          modelId,
          relays: relays.length > 0 ? relays : envRelays(),
          revision: flag(args, "revision"),
          authors: trustedAuthors(args),
          wot: wotOptions(args),
          torrentPath: flag(args, "torrent"),
          name: flag(args, "name"),
          pieceLength,
          trackers: flagAll(args, "tracker"),
          policy: seedPolicy(args, true)!,
          engineOptions: engineOptions(args),
          log: (s) => process.stderr.write(s),
        },
        (s) => process.stdout.write(s),
      );
    }
    case "seed-hf-cache": {
      const cacheDir = args.positional[0] ?? flag(args, "cache-dir");
      const publish = hasFlag(args, "publish");
      const dryRun = hasFlag(args, "dry-run");
      const nsec = flag(args, "nsec") ?? envNsec();
      const typeFlag = flag(args, "type") ?? (hasFlag(args, "dataset") ? "dataset" : undefined);
      if (typeFlag !== undefined && typeFlag !== "model" && typeFlag !== "dataset") {
        throw new Error("seed-hf-cache: --type must be model or dataset");
      }
      const limitStr = flag(args, "limit");
      const limit = limitStr !== undefined ? Number(limitStr) : undefined;
      if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
        throw new Error("seed-hf-cache: --limit must be a positive integer");
      }
      const relays = relayList(args);
      return await runSeedHfCache(
        {
          cacheDir,
          relays: relays.length > 0 ? relays : envRelays(),
          publish,
          nsec,
          dryRun,
          filter: flag(args, "filter"),
          type: typeFlag,
          limit,
          authors: trustedAuthors(args),
          wot: wotOptions(args),
          trackers: flagAll(args, "tracker"),
          noDefaultTrackers: hasFlag(args, "no-default-trackers"),
          policy: seedPolicy(args, true),
          engineOptions: engineOptions(args),
          log: (s) => process.stderr.write(s),
        },
        (s) => process.stdout.write(s),
      );
    }
    case "pledge":
    case "auto-seed": {
      const relays = relayList(args);
      const diskRaw = flag(args, "disk") ?? process.env.NF_DISK_BUDGET;
      const diskBudgetBytes = diskRaw !== undefined ? parseDiskSize(diskRaw) : undefined;
      const upRaw = flag(args, "upload-limit") ?? process.env.NF_UPLOAD_LIMIT;
      const uploadLimitBytes = upRaw !== undefined ? parseByteRate(upRaw, "upload-limit") : undefined;
      const downRaw = flag(args, "download-limit") ?? process.env.NF_DOWNLOAD_LIMIT;
      const downloadLimitBytes =
        downRaw !== undefined ? parseByteRate(downRaw, "download-limit") : undefined;
      const btPortRaw = flag(args, "bt-port");
      const btPort = btPortRaw !== undefined ? Number(btPortRaw) : undefined;
      if (btPort !== undefined && (!Number.isInteger(btPort) || btPort <= 0 || btPort > 65535)) {
        throw new Error("pledge: --bt-port must be an integer between 1 and 65535");
      }
      const maxConnsRaw = flag(args, "max-conns");
      const maxConns = maxConnsRaw !== undefined ? Number(maxConnsRaw) : undefined;
      if (maxConns !== undefined && (!Number.isInteger(maxConns) || maxConns < 1 || maxConns > 500)) {
        throw new Error("pledge: --max-conns must be an integer between 1 and 500");
      }
      const startup = hasFlag(args, "no-startup")
        ? false
        : hasFlag(args, "startup")
          ? true
          : undefined;
      return await runPledge(
        {
          diskBudgetBytes,
          uploadLimitBytes,
          downloadLimitBytes,
          dir: flag(args, "dir"),
          btPort,
          maxConns,
          relays: relays.length > 0 ? relays : envRelays(),
          statsUrl: flag(args, "stats-url"),
          yes: hasFlag(args, "yes"),
          reconfigure: hasFlag(args, "reconfigure"),
          dryRun: hasFlag(args, "dry-run"),
          startup,
          includeCrossSeed: hasFlag(args, "no-cross-seed") ? false : undefined,
          uninstall: hasFlag(args, "uninstall"),
          wot: wotOptions(args),
          log: (s) => process.stderr.write(s),
        },
        (s) => process.stdout.write(s),
      );
    }
    case "cross-seed": {
      const dirs = [...args.positional, ...flagAll(args, "dir")];
      const auto = hasFlag(args, "auto");
      const dryRun = hasFlag(args, "dry-run");
      const typeFlag = flag(args, "type") ?? (hasFlag(args, "dataset") ? "dataset" : undefined);
      if (typeFlag !== undefined && typeFlag !== "model" && typeFlag !== "dataset") {
        throw new Error("cross-seed: --type must be model or dataset");
      }
      const limitStr = flag(args, "limit");
      const limit = limitStr !== undefined ? Number(limitStr) : undefined;
      if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
        throw new Error("cross-seed: --limit must be a positive integer");
      }
      let watchIntervalMs = durationFlag(args, "watch");
      if (watchIntervalMs === undefined && hasFlag(args, "daemon")) {
        watchIntervalMs = 30 * 60 * 1000; // 30m default for --daemon
      }
      const relays = relayList(args);
      return await runCrossSeed(
        {
          auto,
          dirs,
          stagingDir: flag(args, "staging-dir"),
          relays: relays.length > 0 ? relays : envRelays(),
          dryRun,
          filter: flag(args, "filter"),
          type: typeFlag,
          limit,
          authors: trustedAuthors(args),
          wot: wotOptions(args),
          trackers: flagAll(args, "tracker"),
          watchIntervalMs,
          policy: seedPolicy(args, true),
          engineOptions: engineOptions(args),
          log: (s) => process.stderr.write(s),
        },
        (s) => process.stdout.write(s),
      );
    }
    case "scrape": {
      const all = hasFlag(args, "all");
      const modelId = args.positional[0];
      if (!all && !modelId) throw new Error("scrape: usage: ow scrape <org/name> | --all");
      const publish = hasFlag(args, "publish");
      const nsec = flag(args, "nsec") ?? envNsec();
      if (publish && !nsec) throw new Error("scrape: --publish requires --nsec nsec1... or NF_NSEC env");
      const relays = relayList(args);
      return await runScrape(
        {
          modelId: all ? undefined : modelId,
          all,
          relays: relays.length > 0 ? relays : envRelays(),
          revision: flag(args, "revision"),
          authors: trustedAuthors(args),
          wot: wotOptions(args),
          trackers: flagAll(args, "tracker"),
          noDefaultTrackers: hasFlag(args, "no-default-trackers"),
          timeoutMs: durationFlag(args, "timeout"),
          publish,
          nsec,
        },
        (s) => process.stdout.write(s),
      );
    }
    case "import": {
      const source = args.positional[0] as ImportSource | undefined;
      if (source !== "openface" && source !== "pirateface" && source !== "6529") {
        throw new Error(
          "import: usage: nf import <openface|pirateface|6529> [org/name ...] [--limit N] [--type model|dataset] [--min-seeders N] [--with-health] [--scrape] [--dry-run] [--relays ws://...] [--nsec ...]",
        );
      }
      const typeFlag = flag(args, "type") ?? (hasFlag(args, "dataset") ? "dataset" : undefined);
      if (typeFlag !== undefined && typeFlag !== "model" && typeFlag !== "dataset") {
        throw new Error("import: --type must be model or dataset");
      }
      const limitFlag = flag(args, "limit") ?? flag(args, "top");
      const limit = limitFlag !== undefined ? Number(limitFlag) : undefined;
      if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
        throw new Error("import: --limit must be a positive integer");
      }
      const minSeedersFlag = flag(args, "min-seeders");
      const minSeeders = minSeedersFlag !== undefined ? Number(minSeedersFlag) : undefined;
      if (minSeeders !== undefined && (!Number.isInteger(minSeeders) || minSeeders < 0)) {
        throw new Error("import: --min-seeders must be a non-negative integer");
      }
      const relays = relayList(args);
      return await runImport(
        {
          source,
          repos: args.positional.slice(1),
          limit,
          type: typeFlag as ModelType | undefined,
          minSeeders,
          withHealth: hasFlag(args, "with-health"),
          scrape: hasFlag(args, "scrape"),
          scrapeTimeoutMs: durationFlag(args, "timeout"),
          dryRun: hasFlag(args, "dry-run"),
          force: hasFlag(args, "force"),
          file: flag(args, "file"),
          url: flag(args, "url"),
          relays: relays.length > 0 ? relays : envRelays(),
          nsec: flag(args, "nsec") ?? envNsec(),
        },
        (s) => process.stdout.write(s),
      );
    }
    case "hf-import": {
      const modelId = args.positional[0];
      if (!modelId) throw new Error(USAGE);
      const meta = await fetchHfRepo(modelId, {
        type: hasFlag(args, "dataset") ? "dataset" : "model",
        revision: flag(args, "revision"),
      });
      const out = { ok: true, ...meta };
      if (flag(args, "out")) {
        await writeFile(
          path.join(path.resolve(flag(args, "out")!), "hf-import.json"),
          JSON.stringify(out, null, 2),
        );
      }
      process.stdout.write(JSON.stringify(out, null, 2) + "\n");
      return 0;
    }
    case "comment": {
      const modelId = args.positional[0];
      if (!modelId) throw new Error(USAGE);
      const nsec = flag(args, "nsec") ?? envNsec();
      if (!nsec) throw new Error("comment: --nsec nsec1... or NF_NSEC env is required");
      const relays = relayList(args);
      return await runComment(
        {
          modelId,
          relays: relays.length > 0 ? relays : envRelays(),
          nsec,
          authors: trustedAuthors(args),
          wot: wotOptions(args),
          content: flag(args, "content") ?? "",
        },
        (s) => process.stdout.write(s),
      );
    }
    case "seed-status": {
      const modelId = args.positional[0];
      if (!modelId) throw new Error(USAGE);
      const nsec = flag(args, "nsec") ?? envNsec();
      if (!nsec) throw new Error("seed-status: --nsec nsec1... or NF_NSEC env is required");
      const relays = relayList(args);
      return await runSeedStatus(
        {
          modelId,
          relays: relays.length > 0 ? relays : envRelays(),
          nsec,
          authors: trustedAuthors(args),
          wot: wotOptions(args),
          seeding: flag(args, "seeding") !== "false" && args.flags.get("no-seeding") === undefined,
          slices: flagAll(args, "slice"),
          content: flag(args, "content"),
        },
        (s) => process.stdout.write(s),
      );
    }
    case "report": {
      const modelId = args.positional[0];
      if (!modelId) throw new Error(USAGE);
      const nsec = flag(args, "nsec") ?? envNsec();
      if (!nsec) throw new Error("report: --nsec nsec1... or NF_NSEC env is required");
      const relays = relayList(args);
      return await runReport(
        {
          modelId,
          relays: relays.length > 0 ? relays : envRelays(),
          nsec,
          authors: trustedAuthors(args),
          wot: wotOptions(args),
          type: flag(args, "type") ?? "",
          content: flag(args, "content"),
        },
        (s) => process.stdout.write(s),
      );
    }
    case "wot": {
      const action = args.positional[0] ?? "status";
      const target = args.positional[1];
      const relays = relayList(args);
      const wot = wotOptions(args);
      return await runWot(
        {
          action,
          target,
          relays: relays.length > 0 ? relays : envRelays(),
          root: wot.root,
          nsec: wot.nsec,
          maxDistance: wot.maxDistance,
          includeOvermuted: wot.includeOvermuted,
          publish: hasFlag(args, "publish"),
          noPublicRelays: wot.noPublicRelays,
          cacheDir: wot.cacheDir,
          log: wot.log,
        },
        (s) => process.stdout.write(s),
      );
    }
    case "torznab": {
      const port = Number(flag(args, "port") ?? 9117);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error("torznab: --port must be an integer 1-65535");
      }
      const relays = relayList(args);
      const effectiveRelays = relays.length > 0 ? relays : envRelays();
      if (effectiveRelays.length === 0) throw new Error("torznab: --relay ws://a or --relays a,b is required");
      const json = args.flags.get("json") !== undefined;
      const host = flag(args, "host") ?? "127.0.0.1";
      const handle = await runTorznabServer({
        port,
        host,
        relays: effectiveRelays,
        json,
        wot: wotOptions(args),
      });
      process.stdout.write(
        JSON.stringify({ ok: true, torznab: handle.url, relays: effectiveRelays, json, note: "Ctrl-C to stop" }) + "\n",
      );
      // keep the process alive; the http server holds the event loop
      return new Promise<number>(() => {});
    }
    case "serve":
    case "hf-proxy": {
      const port = Number(flag(args, "port") ?? 8765);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error("serve: --port must be an integer 0-65535");
      }
      const relays = relayList(args);
      const effectiveRelays = relays.length > 0 ? relays : envRelays();
      if (effectiveRelays.length === 0) throw new Error("serve: --relay ws://a or --relays a,b is required");
      const host = flag(args, "host") ?? "127.0.0.1";
      const engOpts = engineOptions(args);
      return await runHfProxyServer({
        port,
        host,
        relays: effectiveRelays,
        cacheDir: flag(args, "cache-dir") ?? flag(args, "dir"),
        authors: trustedAuthors(args),
        p2p: !hasFlag(args, "no-p2p"),
        peerTimeoutMs: durationFlag(args, "peer-timeout"),
        stallTimeoutMs: durationFlag(args, "stall-timeout"),
        upstreamFallback: !hasFlag(args, "no-upstream"),
        engineOptions: engOpts,
      });
    }
    case "patch": {
      const sub = args.positional[0];
      const relays = relayList(args);
      const effectiveRelays = relays.length > 0 ? relays : envRelays();
      if (sub === "inspect") {
        const target = args.positional[1];
        if (!target) throw new Error("patch inspect: usage: nf patch inspect <file.safetensors|file.zlib|event-id>");
        return await runPatchInspect({ target, relays: effectiveRelays });
      }
      if (sub === "list") {
        const limitRaw = flag(args, "limit");
        return await runPatchList({
          base: flag(args, "base"),
          limit: limitRaw ? Number(limitRaw) : undefined,
          relays: effectiveRelays,
        });
      }
      if (sub === "publish") {
        const file = args.positional[1];
        const baseModelId = flag(args, "base") ?? flag(args, "id");
        if (!file) {
          throw new Error("patch publish: usage: nf patch publish <file.safetensors|file.gguf|file.zlib> [--base <org/model>] [--title T] [--summary S] [--relays ...] [--nsec ...]");
        }
        let resolvedNsec = flag(args, "nsec") ?? envNsec();
        if (!resolvedNsec) {
          try {
            const raw = readFileSync(path.join(path.dirname(defaultConfigPath()), "nkey"), "utf8").trim();
            if (raw) resolvedNsec = raw;
          } catch {
            // no saved nkey
          }
        }
        return await runPatchPublish({
          file,
          baseModelId,
          title: flag(args, "title"),
          baseInfoHashHex: flag(args, "infohash") ?? flag(args, "x"),
          summary: flag(args, "summary") ?? flag(args, "content"),
          tags: flagAll(args, "tag"),
          dryRun: hasFlag(args, "dry-run"),
          relays: effectiveRelays,
          nsec: resolvedNsec,
        });
      }
      if (sub === "export") {
        const eventId = args.positional[1];
        const outPath = flag(args, "out") ?? flag(args, "o");
        if (!eventId || !outPath) {
          throw new Error("patch export: usage: nf patch export <event-id> --out <patch.safetensors> [--zlib]");
        }
        return await runPatchExport({
          eventId,
          outPath,
          zlib: hasFlag(args, "zlib"),
          relays: effectiveRelays,
        });
      }
      if (sub === "apply") {
        const target = args.positional[1];
        const modelPath = flag(args, "model") ?? flag(args, "dir");
        if (!target || !modelPath) {
          throw new Error("patch apply: usage: nf patch apply <file|event-id> --model <model.safetensors|dir> [--out patched.safetensors] [--dry-run]");
        }
        return await runPatchApply({
          target,
          modelPath,
          outPath: flag(args, "out") ?? flag(args, "o"),
          dryRun: hasFlag(args, "dry-run"),
          relays: effectiveRelays,
        });
      }
      throw new Error(
        "patch: usage: nf patch <inspect|list|publish|export|apply> ...",
      );
    }
    case "profile": {
      const relays = relayList(args);
      const effectiveRelays =
        relays.length > 0
          ? relays
          : [
              "wss://relay.nostrface.co",
              "wss://relay2.nostrface.co",
              "wss://relay3.nostrface.co",
            ];
      const result = await runProfile({
        nsec: flag(args, "nsec") ?? envNsec(),
        keyFile: flag(args, "key-file"),
        relays: effectiveRelays,
        show: hasFlag(args, "show"),
        name: flag(args, "name"),
        about: flag(args, "about"),
        lud16: flag(args, "lud16"),
        xmr: flag(args, "xmr") ?? flag(args, "monero"),
        website: flag(args, "website"),
        picture: flag(args, "picture"),
      });
      if (hasFlag(args, "json")) {
        process.stdout.write(JSON.stringify(result, null, 2) + "\n");
      } else {
        const lines = [
          `NostrFace Guardian Profile (${result.updated ? "updated" : "current"})`,
          `  npub:     ${result.npub}`,
          `  card:     ${result.profileUrl}`,
          `  name:     ${String(result.metadata.name ?? "(unset)")}`,
          `  lud16:    ${String(result.metadata.lud16 ?? "(unset)")}  (Lightning NIP-57 Zaps)`,
          `  xmr:      ${result.xmrNipA3 ?? String(result.metadata.monero ?? "(unset)")}  (Monero NKIP-0002 Xaps)`,
        ];
        if (result.keyPath) {
          lines.push(`  keyfile:  ${result.keyPath}${result.keyCreated ? " (created)" : ""}`);
        }
        if (result.published.kind0) {
          lines.push(
            `  kind:0:   ${result.published.kind0.eventId.slice(0, 16)}… (${result.published.kind0.acceptedBy.length} relays)`,
          );
        }
        if (result.published.kind10133) {
          lines.push(
            `  kind:10133: ${result.published.kind10133.eventId.slice(0, 16)}… (${result.published.kind10133.acceptedBy.length} relays, NIP-A3)`,
          );
        }
        process.stdout.write(lines.join("\n") + "\n");
      }
      return 0;
    }
    default:
      process.stderr.write(USAGE + "\n");
      return cmd ? 1 : 0;
  }
}

export function isDirectRunEntrypoint(
  metaUrl: string,
  argv1: string | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!argv1) return false;
  const isWin = platform === "win32";
  const pathImpl = isWin ? path.win32 : path;
  let selfPath: string;
  try {
    selfPath =
      platform === process.platform
        ? fileURLToPath(metaUrl)
        : fileURLToPath(metaUrl, { windows: isWin });
  } catch {
    return false;
  }
  if (platform === process.platform) {
    try {
      selfPath = realpathSync.native(selfPath);
    } catch {
      selfPath = pathImpl.resolve(selfPath);
    }
  } else {
    selfPath = pathImpl.resolve(selfPath);
  }
  let entryPath: string;
  if (platform === process.platform) {
    try {
      entryPath = realpathSync.native(argv1);
    } catch {
      entryPath = pathImpl.resolve(argv1);
    }
  } else {
    entryPath = pathImpl.resolve(argv1);
  }
  return isWin ? selfPath.toLowerCase() === entryPath.toLowerCase() : selfPath === entryPath;
}

const isDirectRun = isDirectRunEntrypoint(import.meta.url, process.argv[1]);

if (isDirectRun) {
  process.stdout.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EPIPE") process.exit(0);
    throw err;
  });
  main(process.argv.slice(2))
    .then((code) => {
      process.stdout.write("", () => process.exit(code));
    })
    .catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      process.stdout.write(JSON.stringify({ ok: false, error: message }) + "\n");
      process.stderr.write(message + "\n");
      process.stderr.write("", () => process.exit(1));
    });
}
