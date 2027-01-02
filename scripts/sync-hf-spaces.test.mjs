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
  assertAllowedHfRepo,
  assertPublicUrl,
  assertSpaceMeta,
  assertStaticSpaceMeta,
  buildSpaceSyncTargets,
  escapeJsControlBytes,
  extractStaticCrawlRefs,
  findSpaceRecipe,
  injectNostrFaceMirrorBar,
  injectReadonlySnapshotShim,
  isDynamicAppHtml,
  isPrivateOrReservedIp,
  isValidNsiteDTag,
  namedNsiteUrl,
  probeDockerStaticSpace,
  pubkeyHexToBase36,
  resolveSpaceHost,
  safeFetchManualRedirects,
  sha256Hex,
  suggestSpaceDTag,
  syncOneSpace,
  uploadBlobDeduped,
} from "./sync-hf-spaces.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const coreRequire = createRequire(path.join(__dirname, "../packages/core/package.json"));
const { generateSecretKey, getPublicKey, verifyEvent } = coreRequire("nostr-tools");

const HARNESS_HOST = "https://" + "harness-hub-harness-leaderboard.hf.space";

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

test("suggestSpaceDTag produces valid NIP-5A d-tags and honors curated recipes", () => {
  assert.equal(suggestSpaceDTag("OpenEvals/local-llm-leaderboard"), "local-llm-lb");
  assert.equal(suggestSpaceDTag("harness-hub/harness-leaderboard"), "harness-lb");
  const auto = suggestSpaceDTag("SomeOrg/Very-Long-Space-Name-For-Testing-2026");
  assert.equal(isValidNsiteDTag(auto), true);
  assert.ok(auto.length <= 13);
});

test("resolveSpaceHost enforces strict *.hf.space allowlist (SSRF guard)", () => {
  assert.equal(
    resolveSpaceHost({ repoId: "harness-hub/harness-leaderboard" }),
    HARNESS_HOST,
  );
  assert.throws(
    () => resolveSpaceHost({ repoId: "evil/test", spaceHost: "http://" + "127.0.0.1:8080" }),
    /Disallowed Space runtime host/,
  );
  assert.throws(
    () => resolveSpaceHost({ repoId: "evil/test", spaceHost: "https://" + "evil.test" }),
    /Disallowed Space runtime host/,
  );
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

test("syncOneSpace docker-snapshot maps repoAssets, follows JSON pointers, injects readonly shim, and signs kind:35128", async () => {
  const sk = generateSecretKey();
  const entry = findSpaceRecipe("harness-hub/harness-leaderboard");
  assert.ok(entry);
  assert.equal(entry.mode, "docker-snapshot");

  const uploadedBodies = new Map();
  let publishedEvent = null;

  const fakeFetch = async (url, init = {}) => {
    if (url === `${DEFAULT_HF_ORIGIN}/api/spaces/harness-hub/harness-leaderboard`) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          sdk: "docker",
          sha: "feedface9999",
          lastModified: "2026-12-23T11:10:00Z",
          cardData: { title: "Harness Leaderboard" },
        }),
      };
    }
    if (url === `${HARNESS_HOST}/api/latest`) {
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () =>
          Buffer.from(
            JSON.stringify({
              generated_at: "2026-12-23T12:36:01Z",
              rest: "/page-data/598f83ae6cda8b957671.json",
            }),
          ),
      };
    }
    if (url === `${HARNESS_HOST}/page-data/598f83ae6cda8b957671.json`) {
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => Buffer.from(JSON.stringify({ entries: [{ model: "demo", score: 91.2 }] })),
      };
    }
    if (url === `${HARNESS_HOST}/api/index`) {
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => Buffer.from(JSON.stringify({ count: 1 })),
      };
    }
    if (url.startsWith(`${DEFAULT_HF_ORIGIN}/api/spaces/harness-hub/harness-leaderboard/tree/`)) {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => [
          { type: "file", path: "Dockerfile", size: 400 },
          { type: "file", path: "space/static/board.html", size: 200 },
          { type: "file", path: "space/static/logos/openai.svg", size: 60 },
        ],
      };
    }
    if (url.endsWith("/space/static/board.html")) {
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => Buffer.from("<!doctype html><html><head></head><body><h1>Harness</h1></body></html>"),
      };
    }
    if (url.endsWith("/space/static/logos/openai.svg")) {
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => Buffer.from("<svg></svg>"),
      };
    }
    if (init.method === "HEAD" && url.startsWith(`${DEFAULT_BLOSSOM_SERVER}/`)) {
      return { ok: false, status: 404 };
    }
    if (init.method === "PUT" && url === `${DEFAULT_BLOSSOM_SERVER}/upload`) {
      const h = sha256Hex(init.body);
      uploadedBodies.set(h, init.body.toString("utf8"));
      return { ok: true, status: 200, text: async () => "{}" };
    }
    throw new Error(`Unexpected fetch: ${init.method || "GET"} ${url}`);
  };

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
  assert.equal(res.mode, "docker-snapshot");
  assert.equal(res.filesCount, 5);
  assert.equal(res.lastModified, "2026-12-23T12:36:01Z");
  assert.ok(publishedEvent);
  assert.equal(verifyEvent(publishedEvent), true);

  const paths = publishedEvent.tags.filter((t) => t[0] === "path").map((t) => t[1]);
  assert.ok(paths.includes("/index.html"));
  assert.ok(paths.includes("/logos/openai.svg"));
  assert.ok(paths.includes("/api/latest"));
  assert.ok(paths.includes("/page-data/598f83ae6cda8b957671.json"));
  assert.ok(paths.includes("/api/index"));
  assert.equal(
    publishedEvent.tags.find((t) => t[0] === "snapshot_mode")?.[1],
    "docker-readonly",
  );

  const indexTag = publishedEvent.tags.find((t) => t[0] === "path" && t[1] === "/index.html");
  const indexHtml = uploadedBodies.get(indexTag[2]);
  assert.ok(indexHtml.includes('id="nf-readonly-shim"'));
  assert.ok(indexHtml.includes('id="nf-mirror-bar"'));
  assert.ok(indexHtml.includes("Read-Only Snapshot"));

  const skipped = await syncOneSpace(entry, {
    hfOrigin: DEFAULT_HF_ORIGIN,
    blossomServer: DEFAULT_BLOSSOM_SERVER,
    sk,
    prevState: { lastModified: "2026-12-23T12:36:01Z", sha: "feedface9999" },
    fetchImpl: fakeFetch,
  });
  assert.equal(skipped.status, "unchanged");
});

test("injectNostrFaceMirrorBar and injectReadonlySnapshotShim are idempotent", () => {
  const raw = "<!doctype html><html><head></head><body><h1>Leaderboard</h1></body></html>";
  const shimmed = injectReadonlySnapshotShim(raw, {
    stubEndpoints: ["/api/visit"],
    disableSelectors: [".arena-vote"],
  });
  assert.ok(shimmed.includes('id="nf-readonly-shim"'));
  assert.ok(shimmed.includes('id="nf-readonly-style"'));
  assert.equal(injectReadonlySnapshotShim(shimmed, { stubEndpoints: ["/api/visit"] }), shimmed);

  const once = injectNostrFaceMirrorBar(shimmed, { repoId: "OpenEvals/local-llm-leaderboard" });
  assert.ok(once.includes('id="nf-mirror-bar"'));
  assert.ok(once.includes("nostrface.co/spaces"));
  assert.ok(once.includes("nostrface.co/trending"));
  assert.ok(once.includes("#39ff88"));
  assert.ok(once.includes("hf:OpenEvals/local-llm-leaderboard"));
  assert.equal(injectNostrFaceMirrorBar(once, { repoId: "OpenEvals/local-llm-leaderboard" }), once);
});

test("isDynamicAppHtml rejects Gradio/Streamlit/sleeping apps and accepts static HTML", () => {
  assert.equal(isDynamicAppHtml("<!doctype html><html><body><h1>Smol Playbook</h1></body></html>"), null);
  assert.match(
    isDynamicAppHtml("<!doctype html><html><body><gradio-app src='/'></gradio-app></body></html>") || "",
    /Gradio/,
  );
  assert.match(
    isDynamicAppHtml("<!doctype html><html><head><script src='/_stcore/static/js/main.js'></script></head><body></body></html>") || "",
    /Streamlit/,
  );
  assert.match(
    isDynamicAppHtml("<html><body>Your space is sleeping</body></html>") || "",
    /sleeping/,
  );
});

test("extractStaticCrawlRefs parses HTML, CSS, and JS ES imports while skipping templates & external URLs", () => {
  const html = `
    <!doctype html><html><head>
      <link rel="stylesheet" href="/_astro/index.css">
      <script type="module" src="/_astro/page.js"></script>
      <script src="https://cdn.jsdelivr.net/npm/d3@7/dist/d3.min.js"></script>
    </head><body>
      <img src="/_astro/hero.png" srcset="/_astro/hero.webp 1x, /_astro/hero@2x.webp 2x">
      <div data-config="{&#34;dataUrl&#34;:&#34;./data/doc-masking_loss.csv&#34;,&#34;alt&#34;:&quot;/data/zloss_evals.csv&quot;}"></div>
      <script>
        const p = "/data/aime25_perf.csv";
        const dyn = \`/data/\${model.logo}-logo.svg\`;
      </script>
    </body></html>`;
  const htmlRefs = extractStaticCrawlRefs(html, "/", "text/html");
  assert.ok(htmlRefs.includes("/_astro/index.css"));
  assert.ok(htmlRefs.includes("/_astro/page.js"));
  assert.ok(htmlRefs.includes("/_astro/hero.png"));
  assert.ok(htmlRefs.includes("/_astro/hero.webp"));
  assert.ok(htmlRefs.includes("/_astro/hero@2x.webp"));
  assert.ok(htmlRefs.includes("/data/aime25_perf.csv"));
  assert.ok(htmlRefs.includes("/data/doc-masking_loss.csv"));
  assert.ok(htmlRefs.includes("/data/zloss_evals.csv"));
  assert.ok(!htmlRefs.some((r) => r.includes("cdn.jsdelivr")));
  assert.ok(!htmlRefs.some((r) => r.includes("${")));

  const js = `
    import"./mermaid-zoom.BOvgh_Y0.js";
    import{_ as h}from"./preload-helper.CLcXU_4U.js";
    const deps=["_astro/mermaid.core.p8RhKO_W.js"];
    import("./lazy-chunk.js");
  `;
  const jsRefs = extractStaticCrawlRefs(js, "/_astro/page.js", "application/javascript");
  assert.ok(jsRefs.includes("/_astro/mermaid-zoom.BOvgh_Y0.js"));
  assert.ok(jsRefs.includes("/_astro/preload-helper.CLcXU_4U.js"));
  assert.ok(jsRefs.includes("/_astro/mermaid.core.p8RhKO_W.js"));
  assert.ok(jsRefs.includes("/_astro/lazy-chunk.js"));
});

test("syncOneSpace auto-crawls static-built sdk=docker Spaces and rejects Gradio docker Spaces", async () => {
  const sk = generateSecretKey();
  const host = "https://" + "huggingfacetb-smol-training-playbook.hf.space";
  const indexHtml =
    '<!doctype html><html><head><link rel="stylesheet" href="/_astro/app.css"><script type="module" src="/_astro/main.js"></script></head><body><h1>Smol Training Playbook</h1><img src="/thumb.png"><iframe src="/embeds/fake.html"></iframe><script>fetch("/data/loss.csv");fetch("/missing.js");</script></body></html>';
  const assets = new Map([
    [`${host}/`, { status: 200, ct: "text/html; charset=utf-8", body: indexHtml, lm: "Wed, 16 Dec 2026 10:32:22 GMT" }],
    [`${host}/_astro/app.css`, { status: 200, ct: "text/css", body: "body{background:url('../fonts/inter.woff2')}" }],
    [`${host}/fonts/inter.woff2`, { status: 200, ct: "font/woff2", body: "WOFF2DATA" }],
    [`${host}/_astro/main.js`, { status: 200, ct: "application/javascript", body: 'import "./chunk.js";console.log(1);' }],
    [`${host}/_astro/chunk.js`, { status: 200, ct: "application/javascript", body: "export const x=42;" }],
    [`${host}/thumb.png`, { status: 200, ct: "image/png", body: "PNGDATA" }],
    [`${host}/data/loss.csv`, { status: 200, ct: "text/csv", body: "step,loss\n1,2.3\n" }],
    // SPA HTML fallback for nonexistent JS or fake `.html` routes should be skipped cleanly!
    [`${host}/missing.js`, { status: 200, ct: "text/html; charset=utf-8", body: indexHtml }],
    [`${host}/embeds/fake.html`, { status: 200, ct: "text/html; charset=utf-8", body: indexHtml }],
  ]);

  const uploadedBodies = new Map();
  let publishedEvent = null;

  const fakeFetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    if (url === `${DEFAULT_HF_ORIGIN}/api/spaces/HuggingFaceTB/smol-training-playbook`) {
      return new Response(
        JSON.stringify({
          sdk: "docker",
          sha: "deadbeef1234",
          lastModified: "2026-12-16T10:32:22.000Z",
          cardData: { title: "The Smol Training Playbook" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url === `${DEFAULT_HF_ORIGIN}/api/spaces/org/gradio-docker`) {
      return new Response(
        JSON.stringify({ sdk: "docker", sha: "1111", lastModified: "2026-12-20T00:00:00Z" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url === "https://org-gradio-docker.hf.space/") {
      return new Response(
        "<!doctype html><html><body><gradio-app></gradio-app></body></html>",
        { status: 200, headers: { "content-type": "text/html" } },
      );
    }
    if (assets.has(url)) {
      const a = assets.get(url);
      const headers = { "content-type": a.ct };
      if (a.lm) headers["last-modified"] = a.lm;
      return new Response(a.body, { status: a.status, headers });
    }
    if (url.startsWith(`${DEFAULT_BLOSSOM_SERVER}/`) && method === "HEAD") {
      return new Response(null, { status: 404 });
    }
    if (url === `${DEFAULT_BLOSSOM_SERVER}/upload` && method === "PUT") {
      const buf = Buffer.from(init.body);
      uploadedBodies.set(sha256Hex(buf), buf.toString("utf8"));
      return new Response(JSON.stringify({ sha256: sha256Hex(buf) }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };

  assert.equal(
    assertSpaceMeta({ sdk: "docker", sha: "abc" }, "HuggingFaceTB/smol-training-playbook", "auto").resolvedMode,
    "docker-static-crawl",
  );

  const res = await syncOneSpace(
    { repoId: "HuggingFaceTB/smol-training-playbook", dTag: "smol-play", mode: "auto" },
    {
      hfOrigin: DEFAULT_HF_ORIGIN,
      blossomServer: DEFAULT_BLOSSOM_SERVER,
      sk,
      enforcePublicCaps: true,
      fetchImpl: fakeFetch,
      publishEvent: async (ev) => {
        publishedEvent = ev;
      },
    },
  );

  assert.equal(res.status, "synced");
  assert.equal(res.mode, "docker-static-crawl");
  assert.equal(res.filesCount, 7); // index.html + app.css + inter.woff2 + main.js + chunk.js + thumb.png + loss.csv (missing.js skipped!)
  assert.ok(publishedEvent && verifyEvent(publishedEvent));
  assert.equal(publishedEvent.tags.find((t) => t[0] === "snapshot_mode")?.[1], "docker-readonly");
  const paths = publishedEvent.tags.filter((t) => t[0] === "path").map((t) => t[1]);
  assert.ok(paths.includes("/index.html"));
  assert.ok(paths.includes("/_astro/chunk.js"));
  assert.ok(paths.includes("/fonts/inter.woff2"));
  assert.ok(!paths.includes("/missing.js"));

  await assert.rejects(
    () =>
      syncOneSpace(
        { repoId: "org/gradio-docker", dTag: "gradio-doc", mode: "auto" },
        { hfOrigin: DEFAULT_HF_ORIGIN, sk, fetchImpl: fakeFetch },
      ),
    /Gradio runtime requires a live Python backend/,
  );
  await assert.rejects(
    () => probeDockerStaticSpace("org/gradio-docker", fakeFetch),
    /Gradio runtime/,
  );
});

test("uploadBlobDeduped fails over to fallback Blossom server on 415 unsupported media type", async () => {
  const sk = generateSecretKey();
  const seenUrls = [];
  const fakeFetch = async (url, init = {}) => {
    seenUrls.push(`${(init.method || "GET").toUpperCase()} ${url}`);
    if (url.startsWith("https://blossom.primal.net/")) {
      if (init.method === "HEAD") return new Response(null, { status: 404 });
      return new Response("unsupported media type application/octet-stream", { status: 415 });
    }
    if (url.startsWith("https://cdn.hzrd149.com/")) {
      if (init.method === "HEAD") return new Response(null, { status: 404 });
      return new Response("{}", { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  const res = await uploadBlobDeduped({
    bytes: Buffer.from("PK\x03\x04jszip", "binary"),
    filePath: "_astro/jszip.min.js",
    blossomServer: "https://blossom.primal.net",
    fallbackServers: ["https://cdn.hzrd149.com"],
    sk,
    fetchImpl: fakeFetch,
  });
  assert.equal(res.uploaded, true);
  assert.equal(res.server, "https://cdn.hzrd149.com");
  assert.ok(seenUrls.includes("PUT https://blossom.primal.net/upload"));
  assert.ok(seenUrls.includes("PUT https://cdn.hzrd149.com/upload"));
});

test("escapeJsControlBytes escapes raw control chars in minified JS without changing runtime values", () => {
  const raw = Buffer.from('const a="\\0",b="\x01",z="PK\x03\x04";', "utf8");
  const clean = escapeJsControlBytes(raw);
  const str = clean.toString("utf8");
  assert.equal(str, 'const a="\\0",b="\\x01",z="PK\\x03\\x04";');
  assert.equal(new Function(`${str} return [b, z];`)().join("|"), "\x01|PK\x03\x04");
});

test("security IOC denylist & SSRF manual-redirect guard block attacker accounts and private/metadata IPs", async () => {
  assert.throws(() => assertAllowedHfRepo("introvoyz041/malicious-lora"), /IOC denylist/);
  assert.throws(() => assertAllowedHfRepo("reyaelora7976/evil-space"), /IOC denylist/);
  assert.throws(() => assertAllowedHfRepo("anyone/brandkit-site"), /IOC denylist/);
  assert.doesNotThrow(() => assertAllowedHfRepo("HuggingFaceTB/smol-training-playbook"));

  for (const ip of [
    "127.0.0.1",
    "10.0.0.1",
    "172.16.0.1",
    "192.168.1.5",
    "169.254.169.254",
    "::1",
    "fc00::1",
    "fe80::1",
    "::ffff:169.254.169.254",
  ]) {
    assert.equal(isPrivateOrReservedIp(ip), true, `expected ${ip} to be private/reserved`);
  }
  for (const ip of ["1.1.1.1", "8.8.8.8", "2606:4700::1111"]) {
    assert.equal(isPrivateOrReservedIp(ip), false, `expected ${ip} to be public`);
  }

  await assert.rejects(
    () =>
      assertPublicUrl("https://attacker.hf.space/", {
        checkDns: true,
        lookupImpl: async () => [{ address: "169.254.169.254", family: 4 }],
      }),
    /Blocked SSRF target/,
  );

  // Manual redirect guard must reject 302 -> metadata IP BEFORE issuing a 2nd fetch!
  let fetchCalls = 0;
  const evilRedirectFetch = async () => {
    fetchCalls++;
    return new Response(null, {
      status: 302,
      headers: { location: "http://169.254.169.254/latest/meta-data/" },
    });
  };
  await assert.rejects(
    () =>
      safeFetchManualRedirects(
        "https://evil-space.hf.space/",
        {},
        { allowedHostRe: /^https:\/\/[a-z0-9-]+\.hf\.space$/i, fetchImpl: evilRedirectFetch },
      ),
    /Disallowed protocol|Blocked/,
  );
  assert.equal(fetchCalls, 1, "must NOT follow redirect to internal metadata IP");
});

test("buildSpaceSyncTargets merges user-submitted Spaces from hf-spaces-state.json while skipping blocked IOCs", () => {
  const state = {
    "OpenEvals/local-llm-leaderboard": { sha: "203ff3c2" },
    "some-lab/new-eval-board": { dTag: "new-eval-lb", mode: "static", sha: "deadbeef" },
    "introvoyz041/malicious-space": { sha: "bad000" },
  };
  const targets = buildSpaceSyncTargets(state, STATIC_SPACE_ALLOWLIST);
  assert.equal(targets.length, STATIC_SPACE_ALLOWLIST.length + 1);
  const extra = targets.find((t) => t.repoId === "some-lab/new-eval-board");
  assert.ok(extra);
  assert.equal(extra.dTag, "new-eval-lb");
  assert.equal(extra.mode, "static");
  assert.equal(targets.some((t) => t.repoId.includes("introvoyz041")), false);
});
