/**
 * nf pledge [--disk 50G] [--upload-limit 5M] [--dir <path>] [--bt-port 51413]
 *           [--max-conns 40] [--yes] [--reconfigure] [--dry-run]
 *           [--startup | --no-startup] [--no-cross-seed] [--uninstall]
 *           [--stats-url https://nostrface.co/api/stats.json] [--relay ws://...]
 *
 * Autopilot community seeder wizard:
 *   1. First run (interactive TTY, unless --yes): guides the user through safe
 *      defaults (disk cap, upload cap, existing cache cross-seeding, start on
 *      boot via macOS LaunchAgent or Linux systemd user service) and persists
 *      ~/.config/nostrface/seeder.json.
 *   2. Queries live swarm health to greedily pick the highest-impact endangered
 *      (1–2 seeder) and high-leecher 0-seeder SHA-256 verified models that fit
 *      inside the remaining disk budget.
 *   3. Pulls chosen models sequentially via pinned HTTPS WebSeeds (with SHA-256
 *      verification + Byzantine mirror failover, never draining the 1–2 seeders
 *      we're trying to rescue).
 *   4. Hands the pledged directory + any local HF/Ollama/LM Studio stores straight
 *      into a single rate-limited `nf cross-seed --daemon` BitTorrent engine.
 */

import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, statfs, unlink, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";

import { runDownload } from "./download.js";
import { CLI_USER_AGENT } from "./version.js";
import { runCrossSeed, discoverDefaultModelDirs } from "./cross-seed.js";
import type { EngineFactory, EngineOptions } from "./engine/index.js";
import {
  loadCliSocialGraph,
  type CliSocialGraph,
  type CliSocialGraphOptions,
} from "./social-graph.js";

const execFileAsync = promisify(execFile);

export const DEFAULT_STATS_URL = "https://nostrface.co/api/stats.json";
export const DEFAULT_CATALOG_INDEX_URL = "https://nostrface.co/api/catalog-index.json";
export const DEFAULT_DISK_BUDGET_BYTES = 50 * 1024 * 1024 * 1024; // 50 GiB
export const DEFAULT_UPLOAD_LIMIT_BYTES = 5 * 1024 * 1024; // 5 MiB/s
export const DEFAULT_BT_PORT = 51413;
export const DEFAULT_MAX_CONNS = 40;

export interface PledgeConfig {
  diskBudgetBytes: number;
  uploadLimitBytes: number;
  downloadLimitBytes?: number;
  dir: string;
  btPort: number;
  maxConns: number;
  includeCrossSeed: boolean;
  autoStart: boolean;
  relays: string[];
}

export interface StatsArchiveEntry {
  modelId: string;
  title?: string;
  type?: "model" | "dataset";
  infoHashHex: string;
  infoHashV2?: string | null;
  totalSize: number;
  seeders: number;
  leechers: number;
  hashesPublished?: boolean;
  revision?: string | null;
  pubkey?: string;
  createdAt?: number;
}

export interface PledgeInput {
  diskBudgetBytes?: number;
  uploadLimitBytes?: number;
  downloadLimitBytes?: number;
  dir?: string;
  btPort?: number;
  maxConns?: number;
  relays: string[];
  statsUrl?: string;
  yes?: boolean;
  reconfigure?: boolean;
  dryRun?: boolean;
  startup?: boolean; // explicit true/false from --startup / --no-startup
  includeCrossSeed?: boolean;
  uninstall?: boolean;
  wot?: CliSocialGraphOptions;
  socialGraph?: CliSocialGraph | null;
  configPath?: string;
  fetchImpl?: typeof fetch;
  engineFactory?: EngineFactory;
  log?: (s: string) => void;
  /** test hook: stop seeding once resolved */
  seedStop?: Promise<void>;
}

/** Parse human disk sizes like `50G`, `200GB`, `1.5T`, `500M` into bytes. */
export function parseDiskSize(raw: string): number {
  const m = raw.trim().match(/^(\d+(?:\.\d+)?)\s*(b|k|kb|kib|m|mb|mib|g|gb|gib|t|tb|tib)?$/i);
  if (!m) throw new Error(`invalid disk size "${raw}" (e.g. 20G, 50GB, 500G, 1T)`);
  const n = Number(m[1]);
  const u = (m[2] ?? "g").toLowerCase();
  const mult =
    u === "b"
      ? 1
      : u === "k" || u === "kb" || u === "kib"
        ? 1024
        : u === "m" || u === "mb" || u === "mib"
          ? 1024 ** 2
          : u === "t" || u === "tb" || u === "tib"
            ? 1024 ** 4
            : 1024 ** 3;
  const bytes = Math.round(n * mult);
  if (!Number.isFinite(bytes) || bytes < 0) throw new Error(`invalid disk size "${raw}"`);
  return bytes;
}

export function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let v = bytes;
  let i = -1;
  do {
    v /= 1024;
    i++;
  } while (v >= 1024 && i < units.length - 1);
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

export function defaultConfigPath(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  const base = xdg && xdg.trim() ? xdg : path.join(os.homedir(), ".config");
  return path.join(base, "nostrface", "seeder.json");
}

export function defaultPledgeDir(): string {
  // Inside our official Docker image, /data is the mounted volume
  if (existsSync("/data") && process.env.HOME === "/home/node") {
    return "/data/models";
  }
  return path.join(os.homedir(), ".local", "share", "nostrface", "seeded");
}

const PARTIAL_SUFFIXES = [".part", ".tmp", ".incomplete", ".downloading"];

function isPartialFile(name: string): boolean {
  const low = name.toLowerCase();
  return PARTIAL_SUFFIXES.some((s) => low.endsWith(s));
}

/** Recursively sum completed file bytes inside a directory (ignores symlinks and in-flight/orphaned .part files). */
export async function dirUsageBytes(dir: string): Promise<number> {
  if (!existsSync(dir)) return 0;
  let total = 0;
  async function walk(d: string): Promise<void> {
    let ents;
    try {
      ents = await readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of ents) {
      if (ent.isSymbolicLink()) continue;
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) {
        await walk(p);
      } else if (ent.isFile() && !isPartialFile(ent.name)) {
        try {
          total += (await stat(p)).size;
        } catch {
          /* ignore */
        }
      }
    }
  }
  await walk(dir);
  return total;
}

/** Check whether a folder has at least one completed file and zero partial/incomplete files. */
async function isCompletedModelFolder(dir: string): Promise<boolean> {
  let hasFile = false;
  async function walk(d: string): Promise<boolean> {
    let ents;
    try {
      ents = await readdir(d, { withFileTypes: true });
    } catch {
      return true;
    }
    for (const ent of ents) {
      if (ent.isSymbolicLink()) continue;
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) {
        if (!(await walk(p))) return false;
      } else if (ent.isFile()) {
        if (isPartialFile(ent.name)) return false;
        hasFile = true;
      }
    }
    return true;
  }
  const clean = await walk(dir);
  return clean && hasFile;
}

/** Remove orphaned .part/.tmp/.incomplete files inside a folder after a failed download. */
async function removePartialFiles(dir: string): Promise<number> {
  if (!existsSync(dir)) return 0;
  let removed = 0;
  async function walk(d: string): Promise<void> {
    let ents;
    try {
      ents = await readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of ents) {
      if (ent.isSymbolicLink()) continue;
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) {
        await walk(p);
      } else if (ent.isFile() && isPartialFile(ent.name)) {
        await unlink(p).catch(() => {});
        removed += 1;
      }
    }
  }
  await walk(dir);
  return removed;
}

async function freeDiskBytes(dir: string): Promise<number | null> {
  let probe = path.resolve(dir);
  while (!existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  try {
    const fsStats = await statfs(probe);
    return Number(fsStats.bavail) * Number(fsStats.bsize);
  } catch {
    return null;
  }
}

export function safeModelFolder(modelId: string): string {
  return modelId.replace(/[^a-zA-Z0-9._-]+/g, "__").replace(/^_+|_+$/g, "") || "model";
}

/**
 * Greedily select the highest-impact endangered / high-leecher SHA-256 verified
 * archives that fit inside `budgetBytes` (skipping models already present on disk).
 */
export function pickPledgeModels(
  archives: StatsArchiveEntry[],
  budgetBytes: number,
  alreadySeededIds: Set<string> = new Set(),
  socialGraph: CliSocialGraph | null = null,
): { picked: StatsArchiveEntry[]; usedBytes: number; filteredOut?: number } {
  if (budgetBytes <= 0) return { picked: [], usedBytes: 0 };

  const revGroupOf = (a: StatsArchiveEntry): string => {
    const kind = a.type === "dataset" ? "dataset" : "model";
    const id = a.modelId.trim().toLowerCase();
    const rev = (a.revision ?? "").trim().toLowerCase();
    if (rev && rev !== "main" && rev !== "master") {
      return `${kind}:${id}@${rev}`;
    }
    return `${kind}:${id}#${a.infoHashHex.trim().toLowerCase()}`;
  };

  // Pre-compute max live seeders per (type, modelId, revision) so a re-packed
  // v1.1 torrent with 1 seeder isn't misclassified as endangered when its
  // sibling v1.0 torrent for the exact same commit already has 16+ seeders.
  const revisionSeeders = new Map<string, number>();
  const seededRevisions = new Set<string>();
  for (const a of archives) {
    if (!a.modelId || !a.infoHashHex) continue;
    if (socialGraph && a.pubkey && socialGraph.shouldHideAuthor(a.pubkey)) continue;
    const revKey = revGroupOf(a);
    const s = Math.max(0, Number(a.seeders) || 0);
    if (s > (revisionSeeders.get(revKey) ?? 0)) {
      revisionSeeders.set(revKey, s);
    }
    if (
      alreadySeededIds.has(a.modelId.toLowerCase()) ||
      alreadySeededIds.has(a.infoHashHex.toLowerCase())
    ) {
      seededRevisions.add(revKey);
    }
  }

  const seenBtih = new Set<string>();
  const bestByRevision = new Map<string, StatsArchiveEntry>();
  let filteredOut = 0;
  for (const a of archives) {
    if (!a.modelId || !a.infoHashHex) continue;
    if (a.hashesPublished === false) continue;
    if (!Number.isFinite(a.totalSize) || a.totalSize < 50 * 1024 * 1024) continue; // skip tiny stubs (<50 MiB)
    if (a.totalSize > budgetBytes) continue;
    if (socialGraph && a.pubkey && socialGraph.shouldHideAuthor(a.pubkey)) {
      filteredOut += 1;
      continue;
    }
    const key = a.infoHashHex.toLowerCase();
    if (seenBtih.has(key)) continue;
    seenBtih.add(key);
    const revKey = revGroupOf(a);
    if (
      seededRevisions.has(revKey) ||
      alreadySeededIds.has(a.modelId.toLowerCase()) ||
      alreadySeededIds.has(key)
    ) {
      continue;
    }
    const prev = bestByRevision.get(revKey);
    if (!prev) {
      bestByRevision.set(revKey, a);
      continue;
    }
    // Prefer the healthiest active swarm for this revision; on ties prefer BEP-52 v2 then newest createdAt
    const takeCur =
      a.seeders !== prev.seeders
        ? a.seeders > prev.seeders
        : Boolean(a.infoHashV2) !== Boolean(prev.infoHashV2)
          ? Boolean(a.infoHashV2)
          : (a.createdAt ?? 0) > (prev.createdAt ?? 0);
    if (takeCur) {
      bestByRevision.set(revKey, a);
    }
  }

  const eligible = Array.from(bestByRevision.values());
  const effSeeders = (a: StatsArchiveEntry): number =>
    Math.max(a.seeders, revisionSeeders.get(revGroupOf(a)) ?? a.seeders);

  const tierOf = (a: StatsArchiveEntry): number => {
    const s = effSeeders(a);
    if (s >= 1 && s <= 2) return 0; // Active endangered swarm (highest rescue priority)
    if (s === 0 && a.leechers >= 2) return 1; // Dead swarm with active waiting leechers
    if (s === 0) return 2; // WebSeed-only archive awaiting first P2P seeder
    if (s <= 5) return 3; // Vulnerable swarm
    return 4;
  };

  eligible.sort((a, b) => {
    const ta = tierOf(a);
    const tb = tierOf(b);
    if (ta !== tb) return ta - tb;
    if (b.leechers !== a.leechers) return b.leechers - a.leechers;
    const sa = effSeeders(a);
    const sb = effSeeders(b);
    if (sa !== sb) return sa - sb;
    return a.totalSize - b.totalSize;
  });

  const picked: StatsArchiveEntry[] = [];
  let usedBytes = 0;
  for (const a of eligible) {
    if (usedBytes + a.totalSize <= budgetBytes) {
      picked.push(a);
      usedBytes += a.totalSize;
    }
  }
  return { picked, usedBytes, ...(filteredOut > 0 ? { filteredOut } : {}) };
}

/**
 * Parse either compact v2 (`/catalog-index.json`) or legacy v1 (`/stats.json`)
 * catalog payloads into `StatsArchiveEntry[]`.
 */
export function parseStatsArchivesPayload(body: unknown): StatsArchiveEntry[] {
  if (!body || typeof body !== "object") return [];
  const doc = body as {
    v?: unknown;
    pubkeys?: unknown;
    rows?: unknown;
    archives?: StatsArchiveEntry[];
    topArchives?: StatsArchiveEntry[];
  };
  if (doc.v === 2 && Array.isArray(doc.rows)) {
    const pubkeys = Array.isArray(doc.pubkeys) ? doc.pubkeys : [];
    const out: StatsArchiveEntry[] = [];
    for (const row of doc.rows) {
      if (!Array.isArray(row) || row.length < 21) continue;
      const modelId = typeof row[0] === "string" ? row[0] : "";
      const infoHashHex = typeof row[3] === "string" ? row[3] : "";
      if (!modelId || !infoHashHex) continue;
      const pkIdx = typeof row[15] === "number" ? row[15] : -1;
      const pk = pkIdx >= 0 && typeof pubkeys[pkIdx] === "string" ? (pubkeys[pkIdx] as string) : undefined;
      out.push({
        modelId,
        title: typeof row[1] === "string" ? row[1] : modelId,
        type: row[2] === 1 ? "dataset" : "model",
        infoHashHex,
        totalSize: typeof row[6] === "number" ? row[6] : 0,
        seeders: typeof row[19] === "number" ? row[19] : 0,
        leechers: typeof row[20] === "number" ? row[20] : 0,
        hashesPublished: row[16] === 1,
        revision: typeof row[13] === "string" ? row[13] : null,
        ...(pk ? { pubkey: pk } : {}),
      });
    }
    return out;
  }
  return Array.isArray(doc.archives) && doc.archives.length > 0
    ? doc.archives
    : Array.isArray(doc.topArchives)
      ? doc.topArchives
      : [];
}

async function fetchStatsArchives(
  statsUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<StatsArchiveEntry[]> {
  const candidates =
    statsUrl === DEFAULT_STATS_URL ? [DEFAULT_CATALOG_INDEX_URL, DEFAULT_STATS_URL] : [statsUrl];
  let lastErr: unknown;
  for (const url of candidates) {
    try {
      const res = await fetchImpl(url, {
        headers: { accept: "application/json", "user-agent": CLI_USER_AGENT },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status} fetching ${url}`);
        continue;
      }
      const body = (await res.json()) as unknown;
      const entries = parseStatsArchivesPayload(body);
      if (entries.length > 0 || url === candidates[candidates.length - 1]) {
        return entries;
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`failed fetching ${statsUrl}`);
}

export function expandTilde(rawPath: string, home: string = os.homedir()): string {
  return rawPath.replace(/^~(?=[\\/]|$)/, home);
}

export function resolveNfBinary(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
  exists: (p: string) => boolean = existsSync,
): string {
  if (platform === "win32") {
    const pWin = path.win32;
    const localAppData = env.LOCALAPPDATA?.trim() || pWin.join(home, "AppData", "Local");
    const winCandidates = [
      pWin.join(localAppData, "Programs", "nostrface", "bin", "nf.exe"),
      pWin.join(home, ".local", "bin", "nf.exe"),
      pWin.join(home, ".local", "bin", "nf.cmd"),
    ];
    for (const c of winCandidates) {
      if (exists(c)) return c;
    }
    return process.argv[1] || "nf.exe";
  }
  const localBin = path.join(home, ".local", "bin", "nf");
  if (exists(localBin)) return localBin;
  if (exists("/usr/local/bin/nf")) return "/usr/local/bin/nf";
  return process.argv[1] || "nf";
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Generate & install a low-priority boot autostart service (macOS LaunchAgent or Linux systemd user unit). */
export async function installAutostart(
  cfg: PledgeConfig,
  log?: (s: string) => void,
): Promise<{ installed: boolean; platform: string; path?: string; note?: string }> {
  const platform = process.platform;
  const nfBin = resolveNfBinary();
  const useNodeWrapper = /\.[cm]?js$/i.test(nfBin);
  const args = [
    ...(useNodeWrapper ? [process.execPath, nfBin] : [nfBin]),
    "pledge",
    "--yes",
    "--no-startup",
    "--dir",
    cfg.dir,
    "--disk",
    String(cfg.diskBudgetBytes) + "B",
    "--upload-limit",
    String(cfg.uploadLimitBytes) + "B",
    "--bt-port",
    String(cfg.btPort),
    "--max-conns",
    String(cfg.maxConns),
    ...(cfg.includeCrossSeed ? [] : ["--no-cross-seed"]),
  ];

  if (platform === "darwin") {
    const plistDir = path.join(os.homedir(), "Library", "LaunchAgents");
    const logDir = path.join(os.homedir(), "Library", "Logs");
    await mkdir(plistDir, { recursive: true });
    await mkdir(logDir, { recursive: true });
    const plistPath = path.join(plistDir, "co.nostrface.seeder.plist");
    const logPath = path.join(logDir, "nostrface-seeder.log");
    const plist = [
      `<?xml version="1.0" encoding="UTF-8"?>`,
      `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
      `<plist version="1.0">`,
      `<dict>`,
      `  <key>Label</key><string>co.nostrface.seeder</string>`,
      `  <key>ProgramArguments</key>`,
      `  <array>`,
      ...args.map((a) => `    <string>${xmlEscape(a)}</string>`),
      `  </array>`,
      `  <key>EnvironmentVariables</key>`,
      `  <dict>`,
      `    <key>PATH</key><string>${xmlEscape(process.env.PATH ?? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin")}</string>`,
      `  </dict>`,
      `  <key>RunAtLoad</key><true/>`,
      `  <key>KeepAlive</key><true/>`,
      `  <key>LowPriorityIO</key><true/>`,
      `  <key>Nice</key><integer>15</integer>`,
      `  <key>StandardOutPath</key><string>${xmlEscape(logPath)}</string>`,
      `  <key>StandardErrorPath</key><string>${xmlEscape(logPath)}</string>`,
      `</dict>`,
      `</plist>`,
      "",
    ].join("\n");
    await writeFile(plistPath, plist, "utf8");
    const uid = typeof process.getuid === "function" ? process.getuid() : 501;
    try {
      await execFileAsync("launchctl", ["bootout", `gui/${uid}/co.nostrface.seeder`]).catch(() => {});
      await execFileAsync("launchctl", ["bootstrap", `gui/${uid}`, plistPath]);
      log?.(`pledge: installed macOS LaunchAgent (${plistPath}) — logs at ${logPath}\n`);
      return { installed: true, platform, path: plistPath };
    } catch {
      log?.(`pledge: wrote LaunchAgent (${plistPath}); load with: launchctl load -w "${plistPath}"\n`);
      return {
        installed: true,
        platform,
        path: plistPath,
        note: `Run: launchctl load -w "${plistPath}"`,
      };
    }
  }

  if (platform === "linux") {
    const unitDir = path.join(os.homedir(), ".config", "systemd", "user");
    await mkdir(unitDir, { recursive: true });
    const unitPath = path.join(unitDir, "nostrface-seeder.service");
    const execStart = args.map((a) => (/[\s"'\\]/.test(a) ? JSON.stringify(a) : a)).join(" ");
    const unit = [
      "[Unit]",
      "Description=NostrFace Autopilot Open-Weight Seeder (nf pledge)",
      "After=network-online.target",
      "Wants=network-online.target",
      "",
      "[Service]",
      "Type=simple",
      `ExecStart=${execStart}`,
      "Restart=always",
      "RestartSec=20",
      "Nice=15",
      "IOSchedulingClass=idle",
      "",
      "[Install]",
      "WantedBy=default.target",
      "",
    ].join("\n");
    await writeFile(unitPath, unit, "utf8");
    try {
      await execFileAsync("systemctl", ["--user", "daemon-reload"]);
      await execFileAsync("systemctl", ["--user", "enable", "nostrface-seeder.service"]);
      log?.(`pledge: enabled systemd user unit (${unitPath})\n`);
      return {
        installed: true,
        platform,
        path: unitPath,
        note: "For headless servers, run `loginctl enable-linger $USER` so it starts on boot without login.",
      };
    } catch {
      log?.(`pledge: wrote systemd user unit (${unitPath}); enable with: systemctl --user enable --now nostrface-seeder.service\n`);
      return {
        installed: true,
        platform,
        path: unitPath,
        note: "Enable with: systemctl --user enable --now nostrface-seeder.service",
      };
    }
  }

  return {
    installed: false,
    platform,
    note: `Automatic boot setup not supported on ${platform}; run \`nf pledge --yes\` from your task scheduler.`,
  };
}

export async function uninstallAutostart(configPath: string): Promise<{ removed: string[] }> {
  const removed: string[] = [];
  if (process.platform === "darwin") {
    const plistPath = path.join(os.homedir(), "Library", "LaunchAgents", "co.nostrface.seeder.plist");
    if (existsSync(plistPath)) {
      const uid = typeof process.getuid === "function" ? process.getuid() : 501;
      await execFileAsync("launchctl", ["bootout", `gui/${uid}/co.nostrface.seeder`]).catch(() => {});
      await unlink(plistPath).catch(() => {});
      removed.push(plistPath);
    }
  } else if (process.platform === "linux") {
    const unitPath = path.join(os.homedir(), ".config", "systemd", "user", "nostrface-seeder.service");
    if (existsSync(unitPath)) {
      await execFileAsync("systemctl", ["--user", "disable", "--now", "nostrface-seeder.service"]).catch(() => {});
      await unlink(unitPath).catch(() => {});
      await execFileAsync("systemctl", ["--user", "daemon-reload"]).catch(() => {});
      removed.push(unitPath);
    }
  }
  if (existsSync(configPath)) {
    await unlink(configPath).catch(() => {});
    removed.push(configPath);
  }
  return { removed };
}

async function loadSavedConfig(configPath: string): Promise<Partial<PledgeConfig> | null> {
  if (!existsSync(configPath)) return null;
  try {
    return JSON.parse(await readFile(configPath, "utf8")) as Partial<PledgeConfig>;
  } catch {
    return null;
  }
}

async function runFirstRunWizard(
  defaults: PledgeConfig,
  freeBytes: number | null,
  localStoresCount: number,
): Promise<PledgeConfig> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const w = (s: string) => process.stderr.write(s);
  try {
    w("\n");
    w("┌─────────────────────────────────────────────────────────────┐\n");
    w("│  NostrFace Autopilot Seeder — First-Run Setup (nf pledge)   │\n");
    w("│  Zero accounts · Zero telemetry · SHA-256 verified weights  │\n");
    w("└─────────────────────────────────────────────────────────────┘\n");
    if (freeBytes !== null) {
      w(`  Available disk space: ${fmtSize(freeBytes)}\n`);
    }
    if (localStoresCount > 0) {
      w(`  Detected ${localStoresCount} existing local model store(s) (HF / Ollama / LM Studio) for 0-disk cross-seeding.\n`);
    } else {
      w("  No local HF / Ollama / LM Studio caches found — nf will automatically rescue endangered swarms up to your disk cap.\n");
    }
    w("  Press Enter to accept any default in [brackets].\n\n");

    const defaultDiskLabel = `${Math.max(5, Math.round(defaults.diskBudgetBytes / 1024 ** 3))}G`;
    const diskAns = (await rl.question(`  1. Max disk space to pledge [${defaultDiskLabel}]: `)).trim();
    const diskBudgetBytes = diskAns ? parseDiskSize(diskAns) : defaults.diskBudgetBytes;

    const defaultUpLabel = `${Math.max(1, Math.round(defaults.uploadLimitBytes / 1024 ** 2))}M`;
    const upAns = (
      await rl.question(`  2. Max upload speed cap so your internet stays fast [${defaultUpLabel}]: `)
    ).trim();
    let uploadLimitBytes = defaults.uploadLimitBytes;
    if (upAns) {
      const m = upAns.match(/^(\d+(?:\.\d+)?)\s*(k|kb|m|mb|g|gb)?(?:\/s)?$/i);
      if (m) {
        const u = (m[2] ?? "m").toLowerCase();
        const mult = u.startsWith("k") ? 1024 : u.startsWith("g") ? 1024 ** 3 : 1024 ** 2;
        uploadLimitBytes = Math.max(64 * 1024, Math.round(Number(m[1]) * mult));
      }
    }

    const dirAns = (await rl.question(`  3. Directory to store seeded models [${defaults.dir}]: `)).trim();
    const dir = dirAns ? path.resolve(expandTilde(dirAns)) : defaults.dir;

    let autoStart = false;
    if (process.platform === "darwin" || process.platform === "linux") {
      const bootAns = (
        await rl.question(
          `  4. Auto-start silently in background on boot (${process.platform === "darwin" ? "macOS LaunchAgent" : "systemd user service"})? [Y/n]: `,
        )
      ).trim();
      autoStart = bootAns === "" || /^y(es)?$/i.test(bootAns);
    }

    w("\n");
    return {
      ...defaults,
      diskBudgetBytes,
      uploadLimitBytes,
      dir,
      autoStart,
    };
  } finally {
    rl.close();
  }
}

export async function runPledge(
  input: PledgeInput,
  write: (s: string) => void = (s) => process.stdout.write(s),
): Promise<number> {
  const configPath = input.configPath ?? defaultConfigPath();

  if (input.uninstall) {
    const res = await uninstallAutostart(configPath);
    write(JSON.stringify({ ok: true, uninstalled: true, removed: res.removed }, null, 2) + "\n");
    return 0;
  }

  const saved = await loadSavedConfig(configPath);
  const baseDir = input.dir ? path.resolve(expandTilde(input.dir)) : saved?.dir ?? defaultPledgeDir();
  const freeBytes = await freeDiskBytes(baseDir);

  // Suggest 50 GiB by default, or cap safely to ~40% of free space on smaller disks
  const suggestedDisk =
    freeBytes !== null && freeBytes < 120 * 1024 ** 3
      ? Math.max(5 * 1024 ** 3, Math.floor((freeBytes * 0.4) / 1024 ** 3) * 1024 ** 3)
      : DEFAULT_DISK_BUDGET_BYTES;

  let cfg: PledgeConfig = {
    diskBudgetBytes: input.diskBudgetBytes ?? saved?.diskBudgetBytes ?? suggestedDisk,
    uploadLimitBytes: input.uploadLimitBytes ?? saved?.uploadLimitBytes ?? DEFAULT_UPLOAD_LIMIT_BYTES,
    downloadLimitBytes: input.downloadLimitBytes ?? saved?.downloadLimitBytes,
    dir: baseDir,
    btPort: input.btPort ?? saved?.btPort ?? DEFAULT_BT_PORT,
    maxConns: input.maxConns ?? saved?.maxConns ?? DEFAULT_MAX_CONNS,
    includeCrossSeed: input.includeCrossSeed ?? saved?.includeCrossSeed ?? true,
    autoStart: input.startup ?? saved?.autoStart ?? false,
    relays: input.relays.length > 0 ? input.relays : saved?.relays ?? [],
  };

  const isInteractive = Boolean(process.stdin.isTTY && process.stderr.isTTY);
  const shouldPrompt =
    isInteractive &&
    !input.yes &&
    !input.dryRun &&
    (input.reconfigure || (!saved && input.diskBudgetBytes === undefined));

  const localStores = cfg.includeCrossSeed ? discoverDefaultModelDirs() : [];

  if (shouldPrompt) {
    cfg = await runFirstRunWizard(cfg, freeBytes, localStores.length);
  }

  // Persist config unless dry-run
  if (!input.dryRun) {
    await mkdir(path.dirname(configPath), { recursive: true });
    await writeFile(configPath, JSON.stringify(cfg, null, 2) + "\n", "utf8");
    await mkdir(cfg.dir, { recursive: true });
  }

  let startupResult: { installed: boolean; platform: string; path?: string; note?: string } | undefined;
  if (cfg.autoStart && !input.dryRun && input.startup !== false) {
    startupResult = await installAutostart(cfg, input.log);
  }

  // Check current disk usage inside cfg.dir and compute remaining budget
  const usedBytes = await dirUsageBytes(cfg.dir);
  const remainingBudget = Math.max(0, cfg.diskBudgetBytes - usedBytes);

  // Discover completed folders already downloaded inside cfg.dir (folders with orphaned .part files are NOT treated as complete)
  const alreadyFolders = new Set<string>();
  if (existsSync(cfg.dir)) {
    try {
      for (const ent of await readdir(cfg.dir, { withFileTypes: true })) {
        if (ent.isDirectory() && (await isCompletedModelFolder(path.join(cfg.dir, ent.name)))) {
          alreadyFolders.add(ent.name.toLowerCase());
        }
      }
    } catch {
      /* ignore */
    }
  }

  const statsUrl = input.statsUrl ?? DEFAULT_STATS_URL;
  input.log?.(
    `pledge: budget=${fmtSize(cfg.diskBudgetBytes)} (used=${fmtSize(usedBytes)}, remaining=${fmtSize(remainingBudget)}) · upload-cap=${fmtSize(cfg.uploadLimitBytes)}/s · dir=${cfg.dir}\n`,
  );

  let archives: StatsArchiveEntry[] = [];
  try {
    archives = await fetchStatsArchives(statsUrl, input.fetchImpl);
  } catch (err) {
    input.log?.(
      `pledge: warn: could not fetch ${statsUrl} (${err instanceof Error ? err.message : String(err)}); will still cross-seed local files\n`,
    );
  }

  const alreadyIds = new Set<string>();
  for (const a of archives) {
    if (alreadyFolders.has(safeModelFolder(a.modelId).toLowerCase())) {
      alreadyIds.add(a.modelId.toLowerCase());
    }
  }

  const socialGraph =
    input.socialGraph !== undefined
      ? input.socialGraph
      : await loadCliSocialGraph({ relays: cfg.relays, log: input.log, ...input.wot });

  const plan = pickPledgeModels(archives, remainingBudget, alreadyIds, socialGraph);

  if (input.dryRun) {
    write(
      JSON.stringify(
        {
          ok: true,
          dryRun: true,
          configPath,
          config: {
            ...cfg,
            diskBudgetHuman: fmtSize(cfg.diskBudgetBytes),
            uploadLimitHuman: `${fmtSize(cfg.uploadLimitBytes)}/s`,
          },
          localStoresDetected: localStores.length,
          usedBytes,
          remainingBudget,
          plannedDownloads: plan.picked.map((a) => ({
            modelId: a.modelId,
            size: a.totalSize,
            sizeHuman: fmtSize(a.totalSize),
            seeders: a.seeders,
            leechers: a.leechers,
            infoHash: a.infoHashHex,
          })),
          plannedBytes: plan.usedBytes,
        },
        null,
        2,
      ) + "\n",
    );
    return 0;
  }

  // Start unified rate-limited BitTorrent seeder daemon immediately (so port 51413
  // opens right away for existing caches & already-downloaded models, and adopts each
  // newly verified rescue model as soon as it lands instead of waiting for the full batch).
  const engineOptions: EngineOptions = {
    dht: true,
    torrentPort: cfg.btPort,
    maxConns: cfg.maxConns,
    uploadLimit: cfg.uploadLimitBytes,
    downloadLimit: cfg.downloadLimitBytes,
  };

  let stopRequested = false;
  const onStop = () => {
    stopRequested = true;
  };
  process.on("SIGINT", onStop);
  process.on("SIGTERM", onStop);
  input.seedStop?.then(onStop, onStop);

  const rescanHolder: { fn: (() => Promise<void>) | null; pending: boolean } = {
    fn: null,
    pending: false,
  };

  const crossSeedPromise = runCrossSeed(
    {
      auto: cfg.includeCrossSeed,
      dirs: [cfg.dir],
      relays: cfg.relays,
      socialGraph,
      wot: input.wot,
      watchIntervalMs: 30 * 60_000,
      engineOptions,
      engineFactory: input.engineFactory,
      log: input.log,
      seedStop: input.seedStop,
      onRescanReady: (fn) => {
        rescanHolder.fn = fn;
        if (rescanHolder.pending) {
          rescanHolder.pending = false;
          void fn();
        }
      },
    },
    write,
  );

  // Pull selected endangered models sequentially via pinned HTTPS WebSeeds (SHA-256 verified)
  // and immediately trigger the running seeder daemon to adopt each verified model.
  const pulled: { modelId: string; ok: boolean; bytes: number }[] = [];
  for (const item of plan.picked) {
    if (stopRequested) break;
    const dest = path.join(cfg.dir, safeModelFolder(item.modelId));
    input.log?.(
      `pledge: rescuing ${item.modelId} (${fmtSize(item.totalSize)}, S:${item.seeders} L:${item.leechers}) → ${dest}\n`,
    );
    let downloadOut = "";
    try {
      const code = await runDownload(
        {
          modelId: item.modelId,
          dir: dest,
          relays: cfg.relays,
          revision: item.revision ?? undefined,
          socialGraph,
          p2p: false, // use pinned WebSeeds with SHA-256 + Byzantine failover so we don't drain the 1–2 seeders we're rescuing
          log: input.log,
        },
        (s) => {
          downloadOut += s;
        },
      );
      pulled.push({ modelId: item.modelId, ok: code === 0, bytes: code === 0 ? item.totalSize : 0 });
      if (code === 0) {
        input.log?.(`pledge: verified ${item.modelId} — adopting into live seeder now\n`);
        if (rescanHolder.fn) {
          await rescanHolder.fn();
        } else {
          rescanHolder.pending = true;
        }
      } else {
        await removePartialFiles(dest);
        input.log?.(`pledge: warn: ${item.modelId} did not fully verify; cleaned partials and skipping\n`);
      }
    } catch (err) {
      await removePartialFiles(dest);
      pulled.push({ modelId: item.modelId, ok: false, bytes: 0 });
      input.log?.(
        `pledge: warn: failed pulling ${item.modelId} (${err instanceof Error ? err.message : String(err)}); continuing\n`,
      );
    }
    void downloadOut;
  }

  write(
    JSON.stringify(
      {
        ok: true,
        mode: "pledge",
        configPath,
        dir: cfg.dir,
        diskBudget: fmtSize(cfg.diskBudgetBytes),
        uploadLimit: `${fmtSize(cfg.uploadLimitBytes)}/s`,
        btPort: cfg.btPort,
        ...(startupResult ? { startup: startupResult } : {}),
        pulled,
      },
      null,
      2,
    ) + "\n",
  );

  try {
    return await crossSeedPromise;
  } finally {
    process.off("SIGINT", onStop);
    process.off("SIGTERM", onStop);
  }
}
