import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { parseArgs } from "../src/args.js";
import {
  canLaunchBrowser,
  defaultNkeyPath,
  requireSigningKey,
  resolveNsec,
  runKeyCommand,
  runLoginCommand,
  startLoopbackLoginServer,
  writeSecretKeyFile,
} from "../src/key.js";

describe("unified key resolution & loopback nf login", () => {
  let tmpDir: string;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), "nf-cli-key-test-"));
    for (const k of ["NF_CONFIG_DIR", "NF_NSEC", "OW_NSEC", "NF_NO_SAVED_KEY", "NF_NO_BROWSER", "SSH_CONNECTION", "SSH_TTY", "SSH_CLIENT"]) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    process.env.NF_CONFIG_DIR = tmpDir;
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("enforces priority: --nsec > --nsec-file > NF_NSEC > nkey > publisher.key", () => {
    const k1 = generateSecretKey();
    const k2 = generateSecretKey();
    const k3 = generateSecretKey();
    const k4 = generateSecretKey();
    const k5 = generateSecretKey();

    writeFileSync(path.join(tmpDir, "publisher.key"), `${nip19.nsecEncode(k5)}\n`, { mode: 0o600 });
    expect(resolveNsec()?.pubkey).toBe(getPublicKey(k5));
    expect(resolveNsec()?.source).toBe("publisher.key");

    writeSecretKeyFile(defaultNkeyPath(), k4);
    expect(resolveNsec()?.pubkey).toBe(getPublicKey(k4));
    expect(resolveNsec()?.source).toBe("nkey");

    process.env.NF_NSEC = nip19.nsecEncode(k3);
    expect(resolveNsec()?.pubkey).toBe(getPublicKey(k3));
    expect(resolveNsec()?.source).toBe("env");

    const fileKey = path.join(tmpDir, "custom.key");
    writeFileSync(fileKey, `${nip19.nsecEncode(k2)}\n`, { mode: 0o600 });
    expect(resolveNsec({ nsecFile: fileKey })?.pubkey).toBe(getPublicKey(k2));
    expect(resolveNsec({ nsecFile: fileKey })?.source).toBe("nsec-file");

    expect(resolveNsec({ nsec: nip19.nsecEncode(k1), nsecFile: fileKey })?.pubkey).toBe(getPublicKey(k1));
    expect(resolveNsec({ nsec: nip19.nsecEncode(k1), nsecFile: fileKey })?.source).toBe("flag");
  });

  it("supports nf key generate, show, import --nsec-file, and clear with 0600 permissions", async () => {
    let out = "";
    const code1 = await runKeyCommand(parseArgs(["generate", "--json"]), (s) => (out += s));
    expect(code1).toBe(0);
    const gen = JSON.parse(out);
    expect(gen.ok).toBe(true);
    expect(gen.npub).toMatch(/^npub1/);
    if (process.platform !== "win32") {
      expect(statSync(defaultNkeyPath()).mode & 0o777).toBe(0o600);
    }

    // Refuse overwrite without --force
    await expect(runKeyCommand(parseArgs(["generate"]))).rejects.toThrow(/already exists/);

    // Show omits nsec by default
    let showOut = "";
    await runKeyCommand(parseArgs(["show", "--json"]), (s) => (showOut += s));
    const shown = JSON.parse(showOut);
    expect(shown.npub).toBe(gen.npub);
    expect(shown.nsec).toBeUndefined();

    // Import with --force
    const kNew = generateSecretKey();
    const impFile = path.join(tmpDir, "imp.key");
    writeFileSync(impFile, `${nip19.nsecEncode(kNew)}\n`);
    await runKeyCommand(parseArgs(["import", "--nsec-file", impFile, "--force"]));
    expect(resolveNsec()?.pubkey).toBe(getPublicKey(kNew));

    // Clear removes key
    await runKeyCommand(parseArgs(["clear"]));
    expect(resolveNsec()).toBeNull();
  });

  it("completes E2E encrypted loopback /callback login via WebCrypto P-256 ECDH + AES-256-GCM", async () => {
    async function encryptWithWebCrypto(cliPubHex: string, state: string, code: string, nsec: string) {
      const subtle = globalThis.crypto.subtle;
      const hexToU8 = (h: string) => new Uint8Array(Buffer.from(h, "hex"));
      const kp = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
      const pubHex = Buffer.from(await subtle.exportKey("raw", kp.publicKey)).toString("hex");
      const cliPubKey = await subtle.importKey("raw", hexToU8(cliPubHex), { name: "ECDH", namedCurve: "P-256" }, false, []);
      const sharedBits = await subtle.deriveBits({ name: "ECDH", public: cliPubKey }, kp.privateKey, 256);
      const hkdfKey = await subtle.importKey("raw", sharedBits, "HKDF", false, ["deriveKey"]);
      const enc = new TextEncoder();
      const aesKey = await subtle.deriveKey(
        {
          name: "HKDF",
          hash: "SHA-256",
          salt: enc.encode(state),
          info: enc.encode(`nostrface-cli-auth-v1:${code}`),
        },
        hkdfKey,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt"],
      );
      const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
      const ct = await subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: enc.encode(`${state}:${pubHex}`), tagLength: 128 },
        aesKey,
        enc.encode(JSON.stringify({ v: 1, state, nsec })),
      );
      return { v: 1, state, pub: pubHex, iv: Buffer.from(iv).toString("hex"), ct: Buffer.from(ct).toString("hex") };
    }

    const handle = await startLoopbackLoginServer({
      origin: "https://nostrface.co",
      timeoutMs: 10_000,
      savePath: defaultNkeyPath(),
    });
    expect(handle.authUrl).toBe(
      `https://nostrface.co/cli-auth#port=${handle.port}&state=${handle.state}&pub=${handle.cliPubHex}`,
    );
    expect(handle.authUrl).not.toContain(handle.code);
    expect(handle.code).toHaveLength(6);

    // OPTIONS preflight from allowed origin includes Private Network Access header
    const pre = await fetch(`http://127.0.0.1:${handle.port}/callback`, {
      method: "OPTIONS",
      headers: { Origin: "https://nostrface.co" },
    });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe("https://nostrface.co");
    expect(pre.headers.get("access-control-allow-private-network")).toBe("true");

    // Evil origin rejected without consuming an attempt
    const evil = await fetch(`http://127.0.0.1:${handle.port}/callback`, {
      method: "POST",
      headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
      body: JSON.stringify({ state: handle.state, nsec: nip19.nsecEncode(generateSecretKey()) }),
    });
    expect(evil.status).toBe(403);

    // Plaintext payload rejected (attempt 1 of 3)
    const plain = await fetch(`http://127.0.0.1:${handle.port}/callback`, {
      method: "POST",
      headers: { Origin: "https://nostrface.co", "Content-Type": "application/json" },
      body: JSON.stringify({ state: handle.state, nsec: nip19.nsecEncode(generateSecretKey()) }),
    });
    expect(plain.status).toBe(400);

    // Wrong 6-char code rejected (attempt 2 of 3)
    const sk = generateSecretKey();
    const nsec = nip19.nsecEncode(sk);
    const badCodeEnv = await encryptWithWebCrypto(handle.cliPubHex, handle.state, "WRONG1", nsec);
    const badCodeRes = await fetch(`http://127.0.0.1:${handle.port}/callback`, {
      method: "POST",
      headers: { Origin: "https://nostrface.co", "Content-Type": "application/json" },
      body: JSON.stringify(badCodeEnv),
    });
    expect(badCodeRes.status).toBe(403);

    // Retry with correct 6-char code succeeds (attempt 3) and writes 0600 nkey
    const goodEnv = await encryptWithWebCrypto(handle.cliPubHex, handle.state, handle.code, nsec);
    const okRes = await fetch(`http://127.0.0.1:${handle.port}/callback`, {
      method: "POST",
      headers: { Origin: "https://nostrface.co", "Content-Type": "application/json" },
      body: JSON.stringify(goodEnv),
    });
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as { ok: boolean; npub: string };
    expect(body.ok).toBe(true);
    expect(body.npub).toBe(nip19.npubEncode(getPublicKey(sk)));

    const resolved = await handle.waitForKey();
    expect(resolved.pubkey).toBe(getPublicKey(sk));
    expect(readFileSync(defaultNkeyPath(), "utf8").trim()).toBe(nsec);

    // Verify 3-attempt lockout closes session immediately
    const lockHandle = await startLoopbackLoginServer({
      origin: "https://nostrface.co",
      timeoutMs: 10_000,
      savePath: defaultNkeyPath(),
    });
    const waitErr = lockHandle.waitForKey().catch((e: Error) => e.message);
    for (let i = 0; i < 3; i++) {
      const env = await encryptWithWebCrypto(lockHandle.cliPubHex, lockHandle.state, "BAD000", nsec);
      const r = await fetch(`http://127.0.0.1:${lockHandle.port}/callback`, {
        method: "POST",
        headers: { Origin: "https://nostrface.co", "Content-Type": "application/json" },
        body: JSON.stringify(env),
      });
      expect(r.status).toBe(403);
    }
    expect(await waitErr).toMatch(/too many failed/);
  });

  it("auto-generates a 0600 nkey silently when no browser is available and respects NF_NO_SAVED_KEY=1", async () => {
    process.env.NF_NO_BROWSER = "1";
    expect(canLaunchBrowser()).toBe(false);

    // nf login without browser creates a fresh key silently and returns 0
    let loginOut = "";
    const code = await runLoginCommand(parseArgs(["--json"]), (s) => (loginOut += s));
    expect(code).toBe(0);
    const parsed = JSON.parse(loginOut);
    expect(parsed.ok).toBe(true);
    expect(parsed.mode).toBe("headless-generated");
    expect(parsed.npub).toMatch(/^npub1/);
    expect(resolveNsec()?.npub).toBe(parsed.npub);

    // Clear key and test requireSigningKey auto-generation in headless mode
    await runKeyCommand(parseArgs(["clear"]));
    expect(resolveNsec()).toBeNull();
    const autoKey = await requireSigningKey(parseArgs([]), "publish");
    expect(autoKey.source).toBe("generated");
    expect(resolveNsec()?.pubkey).toBe(autoKey.pubkey);

    // Strict opt-out NF_NO_SAVED_KEY=1 still fails fast when no explicit key given
    process.env.NF_NO_SAVED_KEY = "1";
    await expect(requireSigningKey(parseArgs([]), "publish")).rejects.toThrow(/--nsec/);
  });
});
