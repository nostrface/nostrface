import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import http from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { finalizeEvent, generateSecretKey, nip19 } from "nostr-tools";
import WebSocket from "ws";

import {
  RelayPool,
  createModelEvent,
  parseModelEvent,
} from "@nostrface/core/node";
import { startRelay } from "@nostrface/relay";
import { classifyIpScope, scrapeTracker } from "@nostrface/relay/scrape";

import { OFFICIAL_NOSTRFACE_PUBKEY, authHeadersFor, downloadFile, isSafeWebSeedUrl } from "../src/download.js";
import { CLI_VERSION } from "../src/version.js";
import { main as cliMain } from "../src/cli.js";
import { selectProxyEvent, startHfProxyServer } from "../src/hf-proxy.js";
import { runVerify } from "../src/verify.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) {
    try {
      await cleanups.pop()!();
    } catch {
      /* ignore */
    }
  }
});

const H_V1 = "11".repeat(20);
const H_SHA = "22".repeat(32);

describe("Wave 1 security hardening regression suite", () => {
  it("H-3: ignores NIP-09 deletion from a different pubkey; honors same-pubkey deletion", async () => {
    const relay = await startRelay(0, "127.0.0.1");
    cleanups.push(() => relay.close());

    const victimSk = generateSecretKey();
    const attackerSk = generateSecretKey();

    const modelEv = createModelEvent(
      {
        title: "Victim Model",
        modelId: "victim/model",
        infoHashHex: H_V1,
        files: [{ name: "weights.gguf", size: 1024, sha256: H_SHA }],
      },
      victimSk,
    );

    const pool = new RelayPool([relay.url]);
    cleanups.push(() => pool.close());
    await pool.connect();

    expect((await pool.publish(modelEv)).accepted).toBe(true);
    expect(relay.eventCount()).toBe(1);

    // Cross-author deletion attempt must NOT remove victim's event
    const attackerDel = finalizeEvent(
      {
        kind: 5,
        created_at: Math.floor(Date.now() / 1000),
        tags: [["e", modelEv.id]],
        content: "unauthorized deletion",
      },
      attackerSk,
    );
    await pool.publish(attackerDel);
    const afterAttack = await pool.query({ kinds: [2003], "#x": [H_V1] });
    expect(afterAttack).toHaveLength(1);
    expect(afterAttack[0].id).toBe(modelEv.id);

    // Author's own deletion MUST remove it
    const ownerDel = finalizeEvent(
      {
        kind: 5,
        created_at: Math.floor(Date.now() / 1000),
        tags: [["e", modelEv.id]],
        content: "owner deletion",
      },
      victimSk,
    );
    await pool.publish(ownerDel);
    const afterOwner = await pool.query({ kinds: [2003], "#x": [H_V1] });
    expect(afterOwner).toHaveLength(0);
  });

  it("H-4: malformed REQ filter does not crash relay and replayed event.id does not grow store", async () => {
    const relay = await startRelay(0, "127.0.0.1");
    cleanups.push(() => relay.close());

    const sk = generateSecretKey();
    const ev = createModelEvent(
      {
        title: "Stable Model",
        modelId: "acme/stable",
        infoHashHex: H_V1,
        files: [{ name: "weights.gguf", size: 64, sha256: H_SHA }],
      },
      sk,
    );

    // Send malformed ["REQ","bad",null] over raw WS and verify relay stays alive + replies CLOSED
    const ws = new WebSocket(relay.url);
    cleanups.push(() => ws.close());
    await new Promise<void>((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });

    const reply = await new Promise<unknown[]>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("timeout waiting for CLOSED")), 3000);
      ws.once("message", (data) => {
        clearTimeout(t);
        resolve(JSON.parse(data.toString()));
      });
      ws.send(JSON.stringify(["REQ", "bad", null]));
    });
    expect(reply[0]).toBe("CLOSED");
    expect(reply[1]).toBe("bad");

    // Replaying the exact same event 10 times must keep eventCount === 1
    const pool = new RelayPool([relay.url]);
    cleanups.push(() => pool.close());
    await pool.connect();
    for (let i = 0; i < 10; i++) {
      const r = await pool.publish(ev);
      expect(r.accepted).toBe(true);
    }
    expect(relay.eventCount()).toBe(1);
  });

  it("H-1 & H-2: rejects far-future timestamps and non-hex infohash x tags in core and relay", async () => {
    const relay = await startRelay(0, "127.0.0.1");
    cleanups.push(() => relay.close());
    const sk = generateSecretKey();

    // Non-hex path-traversal `x` tag
    const badHashEv = finalizeEvent(
      {
        kind: 2003,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ["title", "Bad Hash"],
          ["d", "evil/traversal"],
          ["x", "../../etc/passwd"],
          ["file", "weights.gguf", "10", H_SHA],
        ],
        content: "",
      },
      sk,
    );
    expect(parseModelEvent(badHashEv)).toBeNull();

    // Far-future created_at (year 2100)
    const futureEv = createModelEvent(
      {
        title: "Future Poison",
        modelId: "evil/future",
        infoHashHex: H_V1,
        files: [{ name: "weights.gguf", size: 10, sha256: H_SHA }],
        createdAt: 4102444800,
      },
      sk,
    );
    expect(parseModelEvent(futureEv)).toBeNull();

    const pool = new RelayPool([relay.url]);
    cleanups.push(() => pool.close());
    await pool.connect();
    expect((await pool.publish(badHashEv)).accepted).toBe(false);
    expect((await pool.publish(futureEv)).accepted).toBe(false);
    expect(relay.eventCount()).toBe(0);
  });

  it("M-1: HF_TOKEN is only attached to HTTPS huggingface.co/hf.co URLs without userinfo", () => {
    const prev = process.env.HF_TOKEN;
    process.env.HF_TOKEN = "hf_secret_test_token";
    try {
      expect(authHeadersFor("https://huggingface.co/org/model/resolve/main/a.gguf")).toEqual({
        authorization: "Bearer hf_secret_test_token",
      });
      expect(authHeadersFor("http://huggingface.co/org/model/resolve/main/a.gguf")).toEqual({});
      expect(authHeadersFor("https://huggingface.co:1@evil.example/a.gguf")).toEqual({});
      expect(authHeadersFor("https://evil.example/huggingface.co/a.gguf")).toEqual({});
    } finally {
      if (prev === undefined) delete process.env.HF_TOKEN;
      else process.env.HF_TOKEN = prev;
    }
  });

  it("M-2: tracker SSRF guard blocks metadata, RFC1918, and loopback targets by default", async () => {
    expect(classifyIpScope("169.254.169.254")).toBe("private");
    expect(classifyIpScope("10.0.0.1")).toBe("private");
    expect(classifyIpScope("192.168.1.1")).toBe("private");
    expect(classifyIpScope("127.0.0.1")).toBe("loopback");
    expect(classifyIpScope("::1")).toBe("loopback");
    expect(classifyIpScope("::ffff:127.0.0.1")).toBe("loopback");
    expect(classifyIpScope("1.1.1.1")).toBe("public");

    const meta = await scrapeTracker("http://169.254.169.254/announce", [H_V1], {
      timeoutMs: 1000,
    });
    expect(meta.ok).toBe(false);
    expect(meta.error).toMatch(/blocked/);

    const loop = await scrapeTracker("http://127.0.0.1:9999/announce", [H_V1], {
      timeoutMs: 1000,
    });
    expect(loop.ok).toBe(false);
    expect(loop.error).toMatch(/loopback/);
  });

  it("M-3: relay stats ignore untrusted kind:2005 seeders", async () => {
    const relay = await startRelay(0, "127.0.0.1");
    cleanups.push(() => relay.close());
    const sk = generateSecretKey();
    const attackerSk = generateSecretKey();

    const modelEv = createModelEvent(
      {
        title: "Healthy Check",
        modelId: "acme/health",
        infoHashHex: H_V1,
        files: [{ name: "a.gguf", size: 100, sha256: H_SHA }],
      },
      sk,
    );
    const fakeHealth = finalizeEvent(
      {
        kind: 2005,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ["x", H_V1],
          ["seeders", "999999"],
          ["leechers", "123"],
        ],
        content: "spoofed",
      },
      attackerSk,
    );

    const pool = new RelayPool([relay.url]);
    cleanups.push(() => pool.close());
    await pool.connect();
    await pool.publish(modelEv);
    await pool.publish(fakeHealth);

    const httpUrl = relay.url.replace(/^ws:/, "http:") + "/stats.json";
    const stats = (await (await fetch(httpUrl)).json()) as {
      archives: { infoHashHex: string; seeders: number }[];
    };
    const item = stats.archives.find((a) => a.infoHashHex === H_V1);
    expect(item).toBeDefined();
    expect(item!.seeders).toBe(0);
  });

  it("M-6 & L-4: hf-proxy refuses files without sha256, blocks cross-site Origin, and normalizes npub authors", async () => {
    const sk = generateSecretKey();
    const ev = parseModelEvent(
      createModelEvent(
        {
          title: "No Hash",
          modelId: "acme/nohash",
          infoHashHex: H_V1,
          files: [{ name: "weights.gguf", size: 12 }],
          webSeeds: ["https://example.invalid/ws/"],
        },
        sk,
      ),
    )!;

    // L-4: npub1... author matches hex event pubkey
    const npub = nip19.npubEncode(ev.event.pubkey);
    expect(selectProxyEvent([ev], "model", "acme/nohash", undefined, [npub])?.event.id).toBe(
      ev.event.id,
    );

    const cacheDir = await mkdtemp(path.join(os.tmpdir(), "nf-sec-proxy-"));
    cleanups.push(() => rm(cacheDir, { recursive: true, force: true }));

    const proxy = await startHfProxyServer({
      port: 0,
      host: "127.0.0.1",
      relays: [],
      cacheDir,
      p2p: false,
      upstreamFallback: false,
      loadEvents: async () => [ev],
    });
    cleanups.push(() => proxy.close());

    // Cross-site Origin rejected with 403
    const csrfRes = await fetch(`${proxy.url}/health`, {
      headers: { Origin: "https://evil.example" },
    });
    expect(csrfRes.status).toBe(403);

    // File with no published sha256 is refused (never served unverified)
    const fileRes = await fetch(`${proxy.url}/acme/nohash/resolve/main/weights.gguf`);
    expect(fileRes.ok).toBe(false);
    const body = (await fileRes.json()) as { error?: string; message?: string };
    expect(body.error).toBe("DownloadVerificationError");
    expect(body.message).toMatch(/SHA-256/i);
  });

  it("L-7: nf verify fails closed (exit 1) when published manifest omits sha256", async () => {
    const sk = generateSecretKey();

    const ev = createModelEvent(
      {
        title: "Unverified Manifest",
        modelId: "acme/unverified",
        infoHashHex: H_V1,
        files: [{ name: "weights.gguf", size: 5 }],
      },
      sk,
    );

    const dir = await mkdtemp(path.join(os.tmpdir(), "nf-sec-verify-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    await writeFile(path.join(dir, "weights.gguf"), "hello");
    const eventFile = path.join(dir, "event.json");
    await writeFile(eventFile, JSON.stringify(ev));

    let out = "";
    const code = await runVerify(eventFile, dir, (s) => {
      out += s;
    });
    expect(code).toBe(1);
    const parsed = JSON.parse(out);
    expect(parsed.ok).toBe(false);
    expect(parsed.summary.noHashPublished).toBe(1);
  });

  it("SEC-02 & SEC-04: selectProxyEvent prioritizes official pubkey and downloadFile never renames before SHA-256 passes", async () => {
    const strangerSk = generateSecretKey();
    const now = Math.floor(Date.now() / 1000);
    const strangerNewer = parseModelEvent(
      createModelEvent(
        {
          title: "Hijack Attempt",
          modelId: "acme/shared",
          infoHashHex: H_V1,
          files: [{ name: "weights.gguf", size: 5, sha256: H_SHA }],
          createdAt: now,
        },
        strangerSk,
      ),
    )!;
    // Clone parsed shape with OFFICIAL_NOSTRFACE_PUBKEY and older created_at
    const officialOlder = {
      ...strangerNewer,
      infoHashHex: "33".repeat(20),
      event: {
        ...strangerNewer.event,
        id: "44".repeat(32),
        pubkey: OFFICIAL_NOSTRFACE_PUBKEY,
        created_at: now - 3600,
      },
    };
    const chosen = selectProxyEvent([strangerNewer, officialOlder], "model", "acme/shared");
    expect(chosen?.event.pubkey).toBe(OFFICIAL_NOSTRFACE_PUBKEY);

    // downloadFile TOCTOU check: tampered payload MUST NOT appear at destPath
    const goodBytes = Buffer.from("verified-open-weights-payload");
    const goodSha = createHash("sha256").update(goodBytes).digest("hex");
    const srv = http.createServer((req, res) => {
      if (req.url === "/tampered.bin") {
        res.writeHead(200, { "Content-Length": String(goodBytes.length) });
        res.end(Buffer.from("TAMPERED-open-weights-payload"));
        return;
      }
      if (req.headers.range) {
        res.writeHead(416);
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Length": String(goodBytes.length) });
      res.end(goodBytes);
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => srv.close(() => resolve())));
    const port = (srv.address() as { port: number }).port;

    const dir = await mkdtemp(path.join(os.tmpdir(), "nf-sec-dl-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const badDest = path.join(dir, "tampered.bin");
    // By default, loopback webseeds are blocked (SSRF protection)
    await expect(
      downloadFile(`http://127.0.0.1:${port}/tampered.bin`, badDest, goodSha),
    ).rejects.toThrow(/Blocked unsafe webseed URL/);

    const badRes = await downloadFile(
      `http://127.0.0.1:${port}/tampered.bin`,
      badDest,
      goodSha,
      undefined,
      true,
    );
    expect(badRes.status).toBe("tampered");
    expect(existsSync(badDest)).toBe(false);
    expect(existsSync(`${badDest}.part`)).toBe(false);

    // Already-complete .part file with HTTP 416 verifies and promotes cleanly without crashing
    const resumeDest = path.join(dir, "complete.bin");
    await writeFile(`${resumeDest}.part`, goodBytes);
    const res = await downloadFile(
      `http://127.0.0.1:${port}/complete.bin`,
      resumeDest,
      goodSha,
      undefined,
      true,
    );
    expect(res.status).toBe("verified");
    expect(existsSync(resumeDest)).toBe(true);
    expect(existsSync(`${resumeDest}.part`)).toBe(false);
  });

  it("WebSeed SSRF guard blocks metadata, loopback, RFC1918, non-http(s), and userinfo URLs", () => {
    expect(isSafeWebSeedUrl("https://huggingface.co/org/model/resolve/main/a.gguf", false)).toBe(true);
    expect(isSafeWebSeedUrl("http://169.254.169.254/latest/meta-data/", false)).toBe(false);
    expect(isSafeWebSeedUrl("http://169.254.169.254/latest/meta-data/", true)).toBe(false);
    expect(isSafeWebSeedUrl("http://127.0.0.1:8080/secret", false)).toBe(false);
    expect(isSafeWebSeedUrl("http://127.0.0.1:8080/secret", true)).toBe(true);
    expect(isSafeWebSeedUrl("http://localhost:8080/secret", false)).toBe(false);
    expect(isSafeWebSeedUrl("http://10.0.0.1/internal", true)).toBe(false);
    expect(isSafeWebSeedUrl("http://192.168.1.5/nas", true)).toBe(false);
    expect(isSafeWebSeedUrl("http://[::ffff:169.254.169.254]/", true)).toBe(false);
    expect(isSafeWebSeedUrl("file:///etc/passwd", true)).toBe(false);
    expect(isSafeWebSeedUrl("https://user:pass@huggingface.co/a.gguf", true)).toBe(false);
  });

  it("nf --version / -V prints CLI_VERSION and exits 0", async () => {
    for (const flag of ["--version", "-V", "version"]) {
      let out = "";
      let err = "";
      const outSpy = vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
        out += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        return true;
      }) as typeof process.stdout.write);
      const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
        err += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        return true;
      }) as typeof process.stderr.write);
      try {
        const code = await cliMain([flag]);
        expect(code).toBe(0);
        expect(out.trim()).toBe(`nf-nodejs v${CLI_VERSION}`);
        expect(err).toBe("");
      } finally {
        outSpy.mockRestore();
        errSpy.mockRestore();
      }
    }
  });
});
