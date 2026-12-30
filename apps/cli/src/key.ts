/**
 * Unified Nostr secret key (`nsec`) resolution, saved key management (`nf key`),
 * and loopback-only OAuth-style browser handoff (`nf login`).
 *
 * Resolution priority:
 *   1. --nsec <nsec1...|hex>
 *   2. --nsec-file <path>
 *   3. NF_NSEC / OW_NSEC environment variable
 *   4. Saved ~/.config/nostrface/nkey (or $NF_CONFIG_DIR/nkey)
 *   5. Legacy ~/.config/nostrface/publisher.key (read-only fallback)
 */

import { spawn, spawnSync } from "node:child_process";
import { createDecipheriv, createECDH, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  closeSync,
  constants as fsConstants,
} from "node:fs";
import http from "node:http";
import path from "node:path";
import readline from "node:readline";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { flag, hasFlag, type ParsedArgs } from "./args.js";
import { decodeSecretKey } from "./nsec.js";
import { defaultConfigPath } from "./pledge.js";

export type KeySource = "flag" | "nsec-file" | "env" | "nkey" | "publisher.key" | "generated" | "login" | "import";

export interface ResolvedKey {
  secret: Uint8Array;
  nsec: string;
  pubkey: string;
  npub: string;
  source: KeySource;
  path: string | null;
}

export function defaultConfigDir(): string {
  const envDir = process.env.NF_CONFIG_DIR?.trim();
  if (envDir) return envDir;
  return path.dirname(defaultConfigPath());
}

export function defaultNkeyPath(): string {
  return path.join(defaultConfigDir(), "nkey");
}

export function defaultLegacyPublisherKeyPath(): string {
  return path.join(defaultConfigDir(), "publisher.key");
}

function makeResolved(secret: Uint8Array, source: KeySource, keyPath: string | null): ResolvedKey {
  const pubkey = getPublicKey(secret);
  return {
    secret,
    nsec: nip19.nsecEncode(secret),
    pubkey,
    npub: nip19.npubEncode(pubkey),
    source,
    path: keyPath,
  };
}

/** Write a secret key atomically with 0600 permissions and O_NOFOLLOW when supported. */
export function writeSecretKeyFile(filePath: string, secret: Uint8Array): string {
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const encoded = `${nip19.nsecEncode(secret)}\n`;
  const tmp = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  const openFlags =
    fsConstants.O_WRONLY |
    fsConstants.O_CREAT |
    fsConstants.O_EXCL |
    (fsConstants.O_NOFOLLOW ?? 0);
  const fd = openSync(tmp, openFlags, 0o600);
  try {
    writeFileSync(fd, encoded, "utf8");
  } finally {
    closeSync(fd);
  }
  try {
    chmodSync(tmp, 0o600);
  } catch {
    /* non-posix */
  }
  renameSync(tmp, filePath);
  return filePath;
}

function envNsecValue(): string | undefined {
  if (process.env.NF_NSEC !== undefined) return process.env.NF_NSEC.trim() || undefined;
  if (process.env.OW_NSEC !== undefined) return process.env.OW_NSEC.trim() || undefined;
  return undefined;
}

/** Resolve a signing key using the unified priority chain without creating one. */
export function resolveNsec(opts: {
  nsec?: string;
  nsecFile?: string;
} = {}): ResolvedKey | null {
  const flagRaw = opts.nsec?.trim();
  if (flagRaw) {
    return makeResolved(decodeSecretKey(flagRaw), "flag", null);
  }

  const fileFlag = opts.nsecFile?.trim();
  if (fileFlag) {
    const resolvedPath = path.resolve(fileFlag);
    const raw = readFileSync(resolvedPath, "utf8").trim();
    if (!raw) throw new Error(`key: --nsec-file ${resolvedPath} is empty`);
    return makeResolved(decodeSecretKey(raw), "nsec-file", resolvedPath);
  }

  const envVal = envNsecValue();
  if (envVal) {
    return makeResolved(decodeSecretKey(envVal), "env", null);
  }

  if (process.env.NF_NO_SAVED_KEY === "1") return null;

  const nkeyPath = defaultNkeyPath();
  if (existsSync(nkeyPath)) {
    const raw = readFileSync(nkeyPath, "utf8").trim();
    if (raw) return makeResolved(decodeSecretKey(raw), "nkey", nkeyPath);
  }

  const legacyPath = defaultLegacyPublisherKeyPath();
  if (existsSync(legacyPath)) {
    const raw = readFileSync(legacyPath, "utf8").trim();
    if (raw) return makeResolved(decodeSecretKey(raw), "publisher.key", legacyPath);
  }

  return null;
}

function isAllowedCallbackOrigin(origin: string | undefined, configuredOrigin: string): boolean {
  if (!origin) return false;
  const trimmed = origin.trim().replace(/\/+$/, "");
  if (trimmed === configuredOrigin.replace(/\/+$/, "")) return true;
  if (
    trimmed === "https://nostrface.co" ||
    trimmed === "https://nostrface.cx" ||
    trimmed === "https://nostrface.codeberg.page"
  ) {
    return true;
  }
  return /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/.test(trimmed);
}

function generateConfirmationCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(6);
  let out = "";
  for (let i = 0; i < 6; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

function formatCode(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)}-${code.slice(3)}` : code;
}

function commandInPath(cmd: string): boolean {
  const probe = process.platform === "win32" ? "where" : "which";
  try {
    const res = spawnSync(probe, [cmd], { stdio: "ignore" });
    return res.status === 0;
  } catch {
    return false;
  }
}

/**
 * Returns true when a local desktop browser can plausibly be launched on this
 * machine (not SSH, not headless Linux without DISPLAY/WAYLAND_DISPLAY).
 */
export function canLaunchBrowser(): boolean {
  const override = process.env.NF_NO_BROWSER?.trim().toLowerCase();
  if (override === "1" || override === "true") return false;
  if (process.env.SSH_CONNECTION || process.env.SSH_TTY || process.env.SSH_CLIENT) {
    return false;
  }
  if (process.platform === "darwin" || process.platform === "win32") {
    return true;
  }
  if (process.env.WSL_DISTRO_NAME && (commandInPath("wslview") || commandInPath("cmd.exe"))) {
    return true;
  }
  if (
    (process.env.DISPLAY?.trim() || process.env.WAYLAND_DISPLAY?.trim()) &&
    (commandInPath("xdg-open") || commandInPath("gio") || commandInPath("sensible-browser"))
  ) {
    return true;
  }
  return false;
}

function generateAndSaveHeadlessKey(reason: string): ResolvedKey {
  const sk = generateSecretKey();
  const dest = writeSecretKeyFile(defaultNkeyPath(), sk);
  const res = makeResolved(sk, "generated", dest);
  process.stderr.write(
    [
      `${reason} — generated a new key automatically:`,
      `  npub:  ${res.npub}`,
      `  saved: ${dest} (chmod 600)`,
      "  note:  Keep this file safely backed up (`nf key show --reveal` to view nsec, `nf key import` to replace).",
      "",
    ].join("\n"),
  );
  return res;
}

function openBrowserBestEffort(url: string): void {
  try {
    if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
  } catch {
    /* headless / no browser */
  }
}

export interface LoopbackServerHandle {
  port: number;
  state: string;
  code: string;
  cliPubHex: string;
  authUrl: string;
  waitForKey: () => Promise<ResolvedKey>;
  close: () => void;
}

const MAX_LOGIN_ATTEMPTS = 3;

export function startLoopbackLoginServer(opts: {
  origin?: string;
  timeoutMs?: number;
  savePath?: string;
} = {}): Promise<LoopbackServerHandle> {
  const rawOrigin = (opts.origin || "https://nostrface.co").trim().replace(/\/+$/, "");
  if (
    !/^https:\/\/[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(rawOrigin) &&
    !/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/.test(rawOrigin)
  ) {
    return Promise.reject(new Error(`login: invalid --origin "${rawOrigin}" (expected https://... or http://127.0.0.1:...)`));
  }

  const state = randomBytes(16).toString("hex");
  const code = generateConfirmationCode();
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const cliPubHex = ecdh.getPublicKey(undefined, "uncompressed").toString("hex");
  const timeoutMs = opts.timeoutMs ?? 180_000;
  const savePath = opts.savePath ?? defaultNkeyPath();

  let resolveWait!: (k: ResolvedKey) => void;
  let rejectWait!: (err: Error) => void;
  let settled = false;
  let failedAttempts = 0;

  const waitPromise = new Promise<ResolvedKey>((res, rej) => {
    resolveWait = res;
    rejectWait = rej;
  });

  const server = http.createServer((req, res) => {
    const reqOrigin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    const originOk = isAllowedCallbackOrigin(reqOrigin, rawOrigin);
    const corsHeaders: Record<string, string> = originOk && reqOrigin
      ? {
          "Access-Control-Allow-Origin": reqOrigin,
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
          "Access-Control-Allow-Private-Network": "true",
          Vary: "Origin",
        }
      : { Vary: "Origin" };

    if (req.url !== "/callback") {
      res.writeHead(404, { "Content-Type": "application/json", ...corsHeaders });
      res.end(JSON.stringify({ ok: false, error: "not found" }));
      return;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(originOk ? 204 : 403, corsHeaders);
      res.end();
      return;
    }

    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "application/json", ...corsHeaders });
      res.end(JSON.stringify({ ok: false, error: "method not allowed" }));
      return;
    }

    if (!originOk) {
      res.writeHead(403, { "Content-Type": "application/json", ...corsHeaders });
      res.end(JSON.stringify({ ok: false, error: "disallowed origin" }));
      return;
    }

    const recordFailure = (status: number, error: string): void => {
      failedAttempts++;
      if (failedAttempts >= MAX_LOGIN_ATTEMPTS) {
        res.writeHead(403, { "Content-Type": "application/json", ...corsHeaders });
        res.end(JSON.stringify({ ok: false, error: "too many failed attempts; session closed" }));
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          server.close();
          rejectWait(new Error("login: too many failed verification attempts; session closed"));
        }
        return;
      }
      const remaining = MAX_LOGIN_ATTEMPTS - failedAttempts;
      res.writeHead(status, { "Content-Type": "application/json", ...corsHeaders });
      res.end(
        JSON.stringify({
          ok: false,
          error: `${error} (${remaining} ${remaining === 1 ? "attempt" : "attempts"} left)`,
        }),
      );
    };

    const chunks: Buffer[] = [];
    let total = 0;
    let aborted = false;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > 4096) {
        aborted = true;
        res.writeHead(413, { "Content-Type": "application/json", ...corsHeaders });
        res.end(JSON.stringify({ ok: false, error: "payload too large" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (aborted) return;
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          v?: unknown;
          state?: unknown;
          pub?: unknown;
          iv?: unknown;
          ct?: unknown;
        };
        if (body.v !== 1) {
          recordFailure(400, "encrypted v1 payload required");
          return;
        }
        const gotState = typeof body.state === "string" ? body.state.trim().toLowerCase() : "";
        const expectedBuf = Buffer.from(state, "utf8");
        const gotBuf = Buffer.from(gotState, "utf8");
        if (expectedBuf.length !== gotBuf.length || !timingSafeEqual(expectedBuf, gotBuf)) {
          recordFailure(403, "invalid state token");
          return;
        }
        const pubHex = typeof body.pub === "string" ? body.pub.trim().toLowerCase() : "";
        const ivHex = typeof body.iv === "string" ? body.iv.trim().toLowerCase() : "";
        const ctHex = typeof body.ct === "string" ? body.ct.trim().toLowerCase() : "";
        if (!/^04[0-9a-f]{128}$/.test(pubHex) || !/^[0-9a-f]{24}$/.test(ivHex) || !/^[0-9a-f]{34,}$/.test(ctHex) || ctHex.length % 2 !== 0) {
          recordFailure(400, "malformed encrypted payload");
          return;
        }

        const sharedSecret = ecdh.computeSecret(Buffer.from(pubHex, "hex"));
        const aesKey = Buffer.from(
          hkdfSync(
            "sha256",
            sharedSecret,
            Buffer.from(state, "utf8"),
            Buffer.from(`nostrface-cli-auth-v1:${code}`, "utf8"),
            32,
          ),
        );
        const ctBuf = Buffer.from(ctHex, "hex");
        const ciphertext = ctBuf.subarray(0, ctBuf.length - 16);
        const authTag = ctBuf.subarray(ctBuf.length - 16);
        const decipher = createDecipheriv("aes-256-gcm", aesKey, Buffer.from(ivHex, "hex"));
        decipher.setAAD(Buffer.from(`${state}:${pubHex}`, "utf8"));
        decipher.setAuthTag(authTag);

        let plainText: string;
        try {
          plainText = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
        } catch {
          recordFailure(403, "invalid verification code or encrypted payload");
          return;
        }

        const inner = JSON.parse(plainText) as { v?: unknown; state?: unknown; nsec?: unknown };
        const innerState = typeof inner.state === "string" ? inner.state.trim().toLowerCase() : "";
        const innerBuf = Buffer.from(innerState, "utf8");
        if (inner.v !== 1 || innerBuf.length !== expectedBuf.length || !timingSafeEqual(expectedBuf, innerBuf)) {
          recordFailure(403, "inner state mismatch");
          return;
        }
        if (typeof inner.nsec !== "string" || !inner.nsec.trim()) {
          recordFailure(400, "missing nsec in payload");
          return;
        }

        const secret = decodeSecretKey(inner.nsec);
        writeSecretKeyFile(savePath, secret);
        const resolved = makeResolved(secret, "login", savePath);
        res.writeHead(200, { "Content-Type": "application/json", ...corsHeaders });
        res.end(JSON.stringify({ ok: true, npub: resolved.npub }));
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          server.close();
          resolveWait(resolved);
        }
      } catch (err) {
        recordFailure(400, err instanceof Error ? err.message : "invalid request");
      }
    });
  });

  const timer = setTimeout(() => {
    if (!settled) {
      settled = true;
      server.close();
      rejectWait(new Error("login: timed out waiting for browser authorization"));
    }
  }, timeoutMs);
  timer.unref?.();

  return new Promise((resolve, reject) => {
    server.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        clearTimeout(timer);
        server.close();
        reject(new Error("login: failed to determine loopback port"));
        return;
      }
      const authUrl = `${rawOrigin}/cli-auth#port=${addr.port}&state=${state}&pub=${cliPubHex}`;
      resolve({
        port: addr.port,
        state,
        code,
        cliPubHex,
        authUrl,
        waitForKey: () => waitPromise,
        close: () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            server.close();
            rejectWait(new Error("login: cancelled"));
          }
        },
      });
    });
  });
}

function promptLine(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stderr,
    });
    rl.question(question, (ans) => {
      rl.close();
      resolve(ans.trim());
    });
  });
}

export async function runLoginCommand(
  args: ParsedArgs,
  write: (s: string) => void = (s) => process.stdout.write(s),
): Promise<number> {
  const origin = flag(args, "origin") ?? "https://nostrface.co";
  const noOpen = hasFlag(args, "no-open");

  if (!noOpen && !canLaunchBrowser()) {
    const existing = resolveNsec({ nsec: flag(args, "nsec"), nsecFile: flag(args, "nsec-file") });
    if (existing) {
      if (hasFlag(args, "json")) {
        write(
          JSON.stringify(
            {
              ok: true,
              mode: "headless-existing",
              npub: existing.npub,
              pubkey: existing.pubkey,
              path: existing.path,
            },
            null,
            2,
          ) + "\n",
        );
      } else {
        write(
          `No local browser detected; using existing Nostr key:\n` +
            `  npub:  ${existing.npub}\n` +
            `  saved: ${existing.path ?? existing.source}\n` +
            `  tip:   Run \`nf login --no-open\` to link a browser key manually, or \`nf key import\` to replace it.\n`,
        );
      }
      return 0;
    }
    const created = generateAndSaveHeadlessKey("No local browser detected");
    if (hasFlag(args, "json")) {
      write(
        JSON.stringify(
          {
            ok: true,
            mode: "headless-generated",
            npub: created.npub,
            pubkey: created.pubkey,
            path: created.path,
          },
          null,
          2,
        ) + "\n",
      );
    } else {
      write(
        `✓ Created local Nostr key: ${created.npub}\n` +
          `  saved: ${created.path} (chmod 600)\n` +
          `  note:  Keep this file safely backed up (\`nf key show --reveal\` to view nsec, \`nf key import\` to replace).\n`,
      );
    }
    return 0;
  }

  const handle = await startLoopbackLoginServer({ origin });
  process.stderr.write(
    [
      `NostrFace CLI Login (encrypted loopback 127.0.0.1:${handle.port})`,
      `  Verification code: ${formatCode(handle.code)}   (type this into your browser — never sent in URL)`,
      `  Open in browser:   ${handle.authUrl}`,
      `Waiting for browser approval (Ctrl+C to cancel)…`,
      "",
    ].join("\n"),
  );
  if (!noOpen) openBrowserBestEffort(handle.authUrl);

  const resolved = await handle.waitForKey();
  if (hasFlag(args, "json")) {
    write(
      JSON.stringify(
        { ok: true, npub: resolved.npub, pubkey: resolved.pubkey, path: resolved.path },
        null,
        2,
      ) + "\n",
    );
  } else {
    write(`✓ Linked CLI to ${resolved.npub}\n  saved: ${resolved.path} (chmod 600)\n`);
  }
  return 0;
}

/**
 * Resolve a signing key for a command. If missing in an interactive TTY (and not
 * --json / --dry-run), guides the user through a 1-step key setup and proceeds.
 */
export async function requireSigningKey(
  args: ParsedArgs,
  cmdName: string,
  allowInteractive = true,
): Promise<ResolvedKey> {
  const found = resolveNsec({
    nsec: flag(args, "nsec"),
    nsecFile: flag(args, "nsec-file"),
  });
  if (found) return found;

  if (process.env.NF_NO_SAVED_KEY === "1") {
    throw new Error(
      `${cmdName}: --nsec nsec1..., --nsec-file, or NF_NSEC env is required (or run 'nf login' / 'nf key generate')`,
    );
  }

  const isTty = Boolean(process.stdin.isTTY && process.stderr.isTTY);
  const browserOk = canLaunchBrowser();
  if (allowInteractive && isTty && browserOk && !hasFlag(args, "json") && !hasFlag(args, "dry-run")) {
    process.stderr.write(
      [
        `No Nostr signing key configured (${defaultNkeyPath()}).`,
        "  [1] Link browser key from nostrface.co (opens browser)",
        "  [2] Generate a fresh local key now",
        "  [3] Paste an existing nsec1... key",
        "  [q] Cancel",
        "",
      ].join("\n"),
    );
    const choice = (await promptLine("Choose [1/2/3/q]: ")).toLowerCase();
    if (choice === "1") {
      const handle = await startLoopbackLoginServer();
      process.stderr.write(
        `  Verification code: ${formatCode(handle.code)} (type this into your browser)\n` +
          `  Open: ${handle.authUrl}\n`,
      );
      openBrowserBestEffort(handle.authUrl);
      const linked = await handle.waitForKey();
      process.stderr.write(`✓ Linked ${linked.npub} (${linked.path})\n`);
      return linked;
    }
    if (choice === "2") {
      const sk = generateSecretKey();
      const dest = writeSecretKeyFile(defaultNkeyPath(), sk);
      const res = makeResolved(sk, "generated", dest);
      process.stderr.write(
        `✓ Generated ${res.npub}\n` +
          `  saved: ${dest} (chmod 600)\n` +
          "  note:  Keep this file safely backed up (`nf key show --reveal` to view nsec).\n",
      );
      return res;
    }
    if (choice === "3") {
      const raw = await promptLine("Paste nsec1... (or 64-hex): ");
      const sk = decodeSecretKey(raw);
      const dest = writeSecretKeyFile(defaultNkeyPath(), sk);
      const res = makeResolved(sk, "import", dest);
      process.stderr.write(`✓ Saved ${res.npub} (${dest}, chmod 600)\n`);
      return res;
    }
    throw new Error(
      `${cmdName}: cancelled — pass --nsec, --nsec-file, NF_NSEC, or run 'nf login' / 'nf key generate'`,
    );
  }

  // Headless / SSH / no-browser / non-interactive fallback: silently create a
  // local 0600 nkey and remind the user on stderr where it lives & to back it up.
  if (!hasFlag(args, "dry-run")) {
    return generateAndSaveHeadlessKey(
      browserOk
        ? "No Nostr signing key found"
        : "No Nostr signing key found and no local browser detected",
    );
  }

  throw new Error(
    `${cmdName}: --nsec nsec1..., --nsec-file, or NF_NSEC env is required (or run 'nf login' / 'nf key generate')`,
  );
}

export async function runKeyCommand(
  args: ParsedArgs,
  write: (s: string) => void = (s) => process.stdout.write(s),
): Promise<number> {
  const sub = (args.positional[0] ?? "show").toLowerCase();

  if (sub === "login") {
    return await runLoginCommand(args, write);
  }

  if (sub === "show" || sub === "whoami" || sub === "path") {
    const resolved = resolveNsec({
      nsec: flag(args, "nsec"),
      nsecFile: flag(args, "nsec-file"),
    });
    if (!resolved) {
      if (hasFlag(args, "json")) {
        write(JSON.stringify({ ok: false, configured: false, defaultPath: defaultNkeyPath() }, null, 2) + "\n");
      } else {
        write(
          `No Nostr key configured (default path: ${defaultNkeyPath()}).\n` +
            "Run `nf login` to link your browser key, `nf key generate`, or `nf key import`.\n",
        );
      }
      return 1;
    }
    const reveal = hasFlag(args, "reveal");
    if (hasFlag(args, "json")) {
      write(
        JSON.stringify(
          {
            ok: true,
            configured: true,
            npub: resolved.npub,
            pubkey: resolved.pubkey,
            source: resolved.source,
            path: resolved.path,
            ...(reveal ? { nsec: resolved.nsec } : {}),
          },
          null,
          2,
        ) + "\n",
      );
    } else {
      const lines = [
        `npub:   ${resolved.npub}`,
        `pubkey: ${resolved.pubkey}`,
        `source: ${resolved.source}${resolved.path ? ` (${resolved.path})` : ""}`,
      ];
      if (reveal) lines.push(`nsec:   ${resolved.nsec}`);
      write(lines.join("\n") + "\n");
    }
    return 0;
  }

  if (sub === "generate" || sub === "gen") {
    const dest = defaultNkeyPath();
    if (existsSync(dest) && !hasFlag(args, "force")) {
      throw new Error(`key generate: ${dest} already exists (pass --force to overwrite)`);
    }
    const sk = generateSecretKey();
    writeSecretKeyFile(dest, sk);
    const res = makeResolved(sk, "generated", dest);
    if (hasFlag(args, "json")) {
      write(JSON.stringify({ ok: true, npub: res.npub, pubkey: res.pubkey, path: dest }, null, 2) + "\n");
    } else {
      write(`✓ Generated new Nostr key: ${res.npub}\n  saved: ${dest} (chmod 600)\n`);
    }
    return 0;
  }

  if (sub === "import" || sub === "set") {
    const dest = defaultNkeyPath();
    if (existsSync(dest) && !hasFlag(args, "force")) {
      throw new Error(`key import: ${dest} already exists (pass --force to overwrite)`);
    }
    let raw = flag(args, "nsec")?.trim() ?? "";
    const fileFlag = flag(args, "nsec-file")?.trim();
    if (!raw && fileFlag) {
      raw = readFileSync(path.resolve(fileFlag), "utf8").trim();
    }
    if (!raw) {
      if (process.stdin.isTTY) {
        raw = await promptLine("Paste nsec1... (or 64-hex): ");
      } else {
        raw = readFileSync(0, "utf8").trim();
      }
    }
    if (!raw) throw new Error("key import: no nsec provided (use --nsec-file, stdin, or interactive prompt)");
    const sk = decodeSecretKey(raw);
    writeSecretKeyFile(dest, sk);
    const res = makeResolved(sk, "import", dest);
    if (hasFlag(args, "json")) {
      write(JSON.stringify({ ok: true, npub: res.npub, pubkey: res.pubkey, path: dest }, null, 2) + "\n");
    } else {
      write(`✓ Saved Nostr key: ${res.npub}\n  saved: ${dest} (chmod 600)\n`);
    }
    return 0;
  }

  if (sub === "clear" || sub === "rm" || sub === "delete") {
    const dest = defaultNkeyPath();
    let removed = false;
    if (existsSync(dest)) {
      unlinkSync(dest);
      removed = true;
    }
    if (hasFlag(args, "json")) {
      write(JSON.stringify({ ok: true, removed, path: dest }, null, 2) + "\n");
    } else {
      write(removed ? `Removed ${dest}\n` : `No key file found at ${dest}\n`);
    }
    return 0;
  }

  throw new Error("key: usage: nf key <show|login|generate|import|clear>");
}
