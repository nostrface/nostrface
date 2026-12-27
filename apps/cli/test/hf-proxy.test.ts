import { describe, it, expect, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { generateSecretKey } from "nostr-tools";
import { createModelEvent, parseModelEvent, type ParsedModelEvent } from "@nostrface/core/node";
import {
  parseByteRange,
  parseHfProxyPath,
  startHfProxyServer,
  type HfProxyHandle,
} from "../src/hf-proxy.js";

function sha256(buf: Buffer | string): string {
  return createHash("sha256").update(buf).digest("hex");
}

describe("nf serve / hf-proxy (HF_ENDPOINT)", () => {
  const handles: HfProxyHandle[] = [];
  const servers: Server[] = [];
  const tmpDirs: string[] = [];
  let prevAllowLoopback: string | undefined;

  afterEach(async () => {
    if (prevAllowLoopback === undefined) {
      delete process.env.NF_ALLOW_LOOPBACK_WEBSEEDS;
    } else {
      process.env.NF_ALLOW_LOOPBACK_WEBSEEDS = prevAllowLoopback;
    }
    prevAllowLoopback = undefined;
    for (const h of handles.splice(0)) await h.close();
    for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r()));
    for (const d of tmpDirs.splice(0)) await rm(d, { recursive: true, force: true });
  });

  it("parses Hugging Face Hub routes and byte ranges cleanly", () => {
    expect(parseHfProxyPath("/health")).toEqual({ kind: "health" });
    expect(parseHfProxyPath("/api/models/Qwen/Qwen2.5-7B")).toEqual({
      kind: "repo-info",
      repoType: "model",
      repoId: "Qwen/Qwen2.5-7B",
    });
    expect(parseHfProxyPath("/api/datasets/cais/mmlu/revision/abc1234")).toEqual({
      kind: "repo-info",
      repoType: "dataset",
      repoId: "cais/mmlu",
      revision: "abc1234",
    });
    expect(parseHfProxyPath("/api/models/org/repo/tree/main/sub/dir")).toEqual({
      kind: "tree",
      repoType: "model",
      repoId: "org/repo",
      revision: "main",
      subdir: "sub/dir",
    });
    expect(parseHfProxyPath("/Qwen/Qwen2.5-7B/resolve/main/weights/model.gguf")).toEqual({
      kind: "resolve",
      repoType: "model",
      repoId: "Qwen/Qwen2.5-7B",
      revision: "main",
      filePath: "weights/model.gguf",
    });
    expect(parseHfProxyPath("/datasets/cais/mmlu/resolve/main/dev/test.parquet")).toEqual({
      kind: "resolve",
      repoType: "dataset",
      repoId: "cais/mmlu",
      revision: "main",
      filePath: "dev/test.parquet",
    });
    // Reject traversal
    expect(parseHfProxyPath("/org/repo/resolve/main/..%2Fetc/passwd")).toBeNull();

    // Byte range parsing
    expect(parseByteRange("bytes=0-9", 100)).toEqual({ start: 0, end: 9 });
    expect(parseByteRange("bytes=90-", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=200-300", 100)).toBe("unsatisfiable");
  });

  it("serves /api/models, /tree, HEAD, GET, 206 Range, cache hits, tamper refusal, and upstream fallback", async () => {
    prevAllowLoopback = process.env.NF_ALLOW_LOOPBACK_WEBSEEDS;
    process.env.NF_ALLOW_LOOPBACK_WEBSEEDS = "1";
    const goodBytes = Buffer.from("0123456789abcdefghijklmnopqrstuvwxyz");
    const goodSha = sha256(goodBytes);
    const tamperedBytes = Buffer.from("EVIL TAMPERED WEIGHTS PAYLOAD!!!!");
    const expectedTamperSha = sha256("real weights that do not match");
    const cfgBytes = Buffer.from('{"model_type":"qwen2"}');
    const cfgSha = sha256(cfgBytes);

    let webseedHits = 0;
    const webseedServer = createServer((req, res) => {
      webseedHits++;
      if (req.url === "/good/weights/model.gguf") {
        res.writeHead(200, { "content-length": goodBytes.length });
        res.end(goodBytes);
        return;
      }
      if (req.url === "/good/config.json") {
        res.writeHead(200, { "content-length": cfgBytes.length });
        res.end(cfgBytes);
        return;
      }
      if (req.url === "/good/tampered.bin") {
        res.writeHead(200, { "content-length": tamperedBytes.length });
        res.end(tamperedBytes);
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
    await new Promise<void>((r) => webseedServer.listen(0, "127.0.0.1", r));
    servers.push(webseedServer);
    const wsPort = (webseedServer.address() as AddressInfo).port;

    const upstreamServer = createServer((req, res) => {
      if (req.url === "/api/models/unindexed/repo") {
        const body = JSON.stringify({ id: "unindexed/repo", sha: "up123" });
        res.writeHead(200, { "content-type": "application/json", "content-length": body.length });
        res.end(body);
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
    await new Promise<void>((r) => upstreamServer.listen(0, "127.0.0.1", r));
    servers.push(upstreamServer);
    const upPort = (upstreamServer.address() as AddressInfo).port;

    const sk = generateSecretKey();
    const rawEvent = createModelEvent(
      {
        title: "Test Qwen",
        modelId: "acme/test-qwen",
        type: "model",
        infoHashHex: "a".repeat(40),
        revision: "deadbeef1234567890abcdef1234567890abcdef",
        formats: ["gguf"],
        license: "apache-2.0",
        flatWebSeeds: [`http://127.0.0.1:${wsPort}/good/`],
        files: [
          { name: "config.json", size: cfgBytes.length, sha256: cfgSha },
          { name: "weights/model.gguf", size: goodBytes.length, sha256: goodSha },
          { name: "tampered.bin", size: tamperedBytes.length, sha256: expectedTamperSha },
        ],
      },
      sk,
    );
    const parsed = parseModelEvent(rawEvent) as ParsedModelEvent;

    const cacheDir = await mkdtemp(path.join(tmpdir(), "nf-hf-proxy-"));
    tmpDirs.push(cacheDir);

    const proxy = await startHfProxyServer({
      port: 0,
      relays: [],
      cacheDir,
      p2p: false,
      upstreamFallback: true,
      upstreamBase: `http://127.0.0.1:${upPort}`,
      loadEvents: async () => [parsed],
      log: () => {},
    });
    handles.push(proxy);

    // 1. /health
    const hRes = await fetch(`${proxy.url}/health`);
    expect(hRes.status).toBe(200);
    const health = (await hRes.json()) as { ok: boolean; indexedEvents: number };
    expect(health.ok).toBe(true);
    expect(health.indexedEvents).toBe(1);

    // 2. /api/models/{repo}
    const infoRes = await fetch(`${proxy.url}/api/models/acme/test-qwen`);
    expect(infoRes.status).toBe(200);
    const info = (await infoRes.json()) as {
      id: string;
      sha: string;
      siblings: { rfilename: string; lfs?: { sha256: string } }[];
    };
    expect(info.id).toBe("acme/test-qwen");
    expect(info.sha).toBe("deadbeef1234567890abcdef1234567890abcdef");
    expect(info.siblings.find((s) => s.rfilename === "weights/model.gguf")?.lfs?.sha256).toBe(goodSha);

    // 3. /api/models/{repo}/tree/main (shallow vs recursive)
    const shallowRes = await fetch(`${proxy.url}/api/models/acme/test-qwen/tree/main`);
    const shallow = (await shallowRes.json()) as { type: string; path: string }[];
    expect(shallow.some((e) => e.type === "directory" && e.path === "weights")).toBe(true);
    expect(shallow.some((e) => e.type === "file" && e.path === "config.json")).toBe(true);

    const recRes = await fetch(`${proxy.url}/api/models/acme/test-qwen/tree/main?recursive=true`);
    const rec = (await recRes.json()) as { type: string; path: string }[];
    expect(rec.some((e) => e.type === "file" && e.path === "weights/model.gguf")).toBe(true);

    // 4. HEAD returns metadata with ZERO webseed hits
    const hitsBeforeHead = webseedHits;
    const headRes = await fetch(`${proxy.url}/acme/test-qwen/resolve/main/weights/model.gguf`, {
      method: "HEAD",
    });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("content-length")).toBe(String(goodBytes.length));
    expect(headRes.headers.get("etag")).toBe(`"${goodSha}"`);
    expect(headRes.headers.get("x-repo-commit")).toBe("deadbeef1234567890abcdef1234567890abcdef");
    expect(webseedHits).toBe(hitsBeforeHead);

    // 5. GET downloads via webseed, verifies SHA-256, caches, and serves exact bytes
    const getRes = await fetch(`${proxy.url}/acme/test-qwen/resolve/main/weights/model.gguf`);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("x-nostrface-source")).toBe("http");
    expect(getRes.headers.get("x-nostrface-verified")).toBe("sha256");
    expect(Buffer.from(await getRes.arrayBuffer()).equals(goodBytes)).toBe(true);
    const hitsAfterFirstGet = webseedHits;

    // 6. Second GET with Range header serves 206 directly from verified cache (0 upstream hits)
    const rangeRes = await fetch(`${proxy.url}/acme/test-qwen/resolve/main/weights/model.gguf`, {
      headers: { range: "bytes=10-19" },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("x-nostrface-source")).toBe("cache");
    expect(rangeRes.headers.get("content-range")).toBe(`bytes 10-19/${goodBytes.length}`);
    expect(await rangeRes.text()).toBe("abcdefghij");
    expect(webseedHits).toBe(hitsAfterFirstGet);

    // 7. Tampered bytes MUST be rejected with 502 (trust boundary)
    const badRes = await fetch(`${proxy.url}/acme/test-qwen/resolve/main/tampered.bin`);
    expect(badRes.status).toBe(502);
    const badJson = (await badRes.json()) as { error: string; message: string };
    expect(badJson.error).toBe("DownloadVerificationError");
    expect(badJson.message).toContain("SHA-256 mismatch");

    // 8. Unindexed repo falls back cleanly to upstream HF
    const upRes = await fetch(`${proxy.url}/api/models/unindexed/repo`);
    expect(upRes.status).toBe(200);
    expect(upRes.headers.get("x-nostrface-source")).toBe("upstream-hf");
    expect(((await upRes.json()) as { id: string }).id).toBe("unindexed/repo");

    // 9. Strict --no-upstream mode returns 404 for unindexed repos
    const strictProxy = await startHfProxyServer({
      port: 0,
      relays: [],
      cacheDir,
      p2p: false,
      upstreamFallback: false,
      loadEvents: async () => [parsed],
      log: () => {},
    });
    handles.push(strictProxy);
    const missRes = await fetch(`${strictProxy.url}/api/models/unindexed/repo`);
    expect(missRes.status).toBe(404);
  });
});
