import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_BLOSSOM_SERVER,
  DEFAULT_HF_ORIGIN,
  NAMED_NSITE_KIND,
  STATIC_SPACE_ALLOWLIST,
  assertStaticSpaceMeta,
  injectNostrFaceMirrorBar,
  isValidNsiteDTag,
  namedNsiteUrl,
  pubkeyHexToBase36,
  sha256Hex,
  syncOneSpace,
  uploadBlobDeduped,
} from "./sync-hf-spaces.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const coreRequire = createRequire(path.join(__dirname, "../packages/core/package.json"));
const { generateSecretKey, getPublicKey, verifyEvent } = coreRequire("nostr-tools");

test("NIP-5A d-tag validation enforces ^[a-z0-9-]{1,13}$ and no trailing hyphen", () => {
  assert.equal(isValidNsiteDTag("local-llm-lb"), true);
  assert.equal(isValidNsiteDTag("a"), true);
  assert.equal(isValidNsiteDTag("1234567890123"), true);
  assert.equal(isValidNsiteDTag("12345678901234"), false);
  assert.equal(isValidNsiteDTag("local-"), false);
  assert.equal(isValidNsiteDTag("LocalLLM"), false);
  assert.equal(isValidNsiteDTag("local_llm"), false);
  assert.equal(isValidNsiteDTag(""), false);
  for (const entry of STATIC_SPACE_ALLOWLIST) {
    assert.equal(isValidNsiteDTag(entry.dTag), true, `allowlist dTag ${entry.dTag} must be valid`);
  }
});

test("assertStaticSpaceMeta accepts sdk=static and rejects gradio/docker/private", () => {
  const ok = assertStaticSpaceMeta(
    { sdk: "static", sha: "abc123", lastModified: "2026-12-20T00:00:00Z" },
    "OpenEvals/local-llm-leaderboard",
  );
  assert.equal(ok.sdk, "static");

  assert.throws(
    () => assertStaticSpaceMeta({ sdk: "gradio", sha: "abc" }, "org/gradio-app"),
    /only sdk="static" is allowed/,
  );
  assert.throws(
    () => assertStaticSpaceMeta({ sdk: "docker", sha: "abc" }, "org/docker-app"),
    /only sdk="static" is allowed/,
  );
  assert.throws(
    () => assertStaticSpaceMeta({ sdk: "static", private: true }, "org/priv"),
    /private or gated/,
  );
});

test("pubkeyHexToBase36 produces 50-char zero-padded lowercase base36 and valid NIP-5A URL", () => {
  const pk = "0".repeat(63) + "f";
  const b36 = pubkeyHexToBase36(pk);
  assert.equal(b36.length, 50);
  assert.equal(b36, "0".repeat(49) + "f");
  const url = namedNsiteUrl(pk, "local-llm-lb");
  assert.equal(url, `https://${b36}local-llm-lb.nsite.lol/`);
  const label = new URL(url).hostname.split(".")[0];
  assert.ok(label.length <= 63, `DNS label ${label.length} must fit <= 63 chars`);
});

test("uploadBlobDeduped skips PUT when HEAD returns 200", async () => {
  const bytes = Buffer.from('{"ok":true}');
  const expectedHash = sha256Hex(bytes);
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, method: init?.method || "GET" });
    if (init?.method === "HEAD" && url.endsWith(`/${expectedHash}`)) {
      return { ok: true, status: 200 };
    }
    throw new Error("PUT should not have been called");
  };
  const sk = generateSecretKey();
  const res = await uploadBlobDeduped({
    bytes,
    filePath: "index.json",
    blossomServer: DEFAULT_BLOSSOM_SERVER,
    sk,
    fetchImpl: fakeFetch,
  });
  assert.equal(res.sha256, expectedHash);
  assert.equal(res.deduped, true);
  assert.equal(res.uploaded, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "HEAD");
});

test("syncOneSpace mirrors static Space, dedups Blossom, signs kind:35128, and skips unchanged", async () => {
  const sk = generateSecretKey();
  const pubkey = getPublicKey(sk);
  const filePayloads = {
    "index.html": Buffer.from("<html><body>Local LLM Leaderboard</body></html>"),
    "index.json": Buffer.from('[{"model":"Qwen/Qwen3-32B","local_index":78.4}]'),
    "results.json": Buffer.from('{"results":[]}'),
  };
  const alreadyUploadedHash = sha256Hex(filePayloads["results.json"]);
  let publishedEvent = null;

  const fakeFetch = async (url, init = {}) => {
    if (url === `${DEFAULT_HF_ORIGIN}/api/spaces/OpenEvals/local-llm-leaderboard`) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          sdk: "static",
          sha: "deadbeef1234",
          lastModified: "2026-12-21T12:00:00.000Z",
          cardData: { title: "Local LLM Leaderboard" },
        }),
      };
    }
    if (url.startsWith(`${DEFAULT_HF_ORIGIN}/api/spaces/OpenEvals/local-llm-leaderboard/tree/`)) {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => [
          { type: "file", path: "README.md", size: 100 },
          { type: "file", path: "index.html", size: filePayloads["index.html"].length },
          { type: "file", path: "index.json", size: filePayloads["index.json"].length },
          { type: "file", path: "results.json", size: filePayloads["results.json"].length },
        ],
      };
    }
    if (url.startsWith(`${DEFAULT_HF_ORIGIN}/spaces/OpenEvals/local-llm-leaderboard/resolve/`)) {
      const name = url.split("/").pop();
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => filePayloads[name],
      };
    }
    if (init.method === "HEAD" && url.startsWith(`${DEFAULT_BLOSSOM_SERVER}/`)) {
      const hash = url.split("/").pop();
      return { ok: hash === alreadyUploadedHash, status: hash === alreadyUploadedHash ? 200 : 404 };
    }
    if (init.method === "PUT" && url === `${DEFAULT_BLOSSOM_SERVER}/upload`) {
      assert.ok(String(init.headers?.Authorization || "").startsWith("Nostr "));
      return { ok: true, status: 200, text: async () => "{}" };
    }
    throw new Error(`Unexpected fetch: ${init.method || "GET"} ${url}`);
  };

  const entry = STATIC_SPACE_ALLOWLIST[0];
  const res = await syncOneSpace(entry, {
    hfOrigin: DEFAULT_HF_ORIGIN,
    blossomServer: DEFAULT_BLOSSOM_SERVER,
    sk,
    fetchImpl: fakeFetch,
    publishEvent: async (ev) => {
      publishedEvent = ev;
    },
  });

  assert.equal(res.status, "synced");
  assert.equal(res.filesCount, 3);
  assert.equal(res.uploadedCount, 2);
  assert.equal(res.dedupedCount, 1);
  assert.ok(publishedEvent);
  assert.equal(publishedEvent.kind, NAMED_NSITE_KIND);
  assert.equal(publishedEvent.pubkey, pubkey);
  assert.equal(verifyEvent(publishedEvent), true);

  const dTag = publishedEvent.tags.find((t) => t[0] === "d")?.[1];
  const sourceTag = publishedEvent.tags.find((t) => t[0] === "source")?.[1];
  const mirrorTag = publishedEvent.tags.find((t) => t[0] === "mirror")?.[1];
  assert.equal(dTag, "local-llm-lb");
  assert.equal(sourceTag, "hf:OpenEvals/local-llm-leaderboard");
  assert.equal(mirrorTag, "true");

  // Second run with matching lastModified + sha should skip
  const skipped = await syncOneSpace(entry, {
    hfOrigin: DEFAULT_HF_ORIGIN,
    blossomServer: DEFAULT_BLOSSOM_SERVER,
    sk,
    prevState: { lastModified: "2026-12-21T12:00:00.000Z", sha: "deadbeef1234" },
    fetchImpl: fakeFetch,
  });
  assert.equal(skipped.status, "unchanged");
});

test("injectNostrFaceMirrorBar injects NostrFace logo & backlinks once after <body>", () => {
  const raw = "<!doctype html><html><body><h1>Leaderboard</h1></body></html>";
  const once = injectNostrFaceMirrorBar(raw, { repoId: "OpenEvals/local-llm-leaderboard" });
  assert.ok(once.includes('id="nf-mirror-bar"'));
  assert.ok(once.includes("https://nostrface.co/spaces"));
  assert.ok(once.includes("https://nostrface.co/trending"));
  assert.ok(once.includes("#39ff88"));
  assert.ok(once.includes("hf:OpenEvals/local-llm-leaderboard"));
  // Idempotent on second pass
  assert.equal(injectNostrFaceMirrorBar(once, { repoId: "OpenEvals/local-llm-leaderboard" }), once);
});
