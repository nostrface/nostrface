import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { generateSecretKey, nip19 } from "nostr-tools";
import { RelayPool, parseModelEvent } from "@nostrface/core/node";
import { startRelay, type RelayHandle } from "@nostrface/relay";
import {
  discoverPirateFaceRepos,
  extractPirateFaceHomeRepos,
  extractPirateFaceLineageRepos,
  parse6529Manifest,
  parseOpenFaceEntry,
  parsePirateFaceEntry,
  runImport,
} from "../src/import.js";

const V1_A = "8769dd0762a03e1ad00ab02ada85c5aac4fbed06";
const V2_A = "df16a6f6c86995cec23795cce56ae1e801439e794f25721c714a0f11b61935e1";
const V1_B = "3fdb7c55d295cd09e09d6abdea5c72399a0d7d03";
const V2_B = "c722b41fa00280e656ac0b2b5aac34a51f1fe89fd0d1d88903db3565d5284d59";
const V1_PF = "3dd9dc8f1b2f36548e114a7b6af76d68f7082735";
const V2_PF = "674c5072538cbc0b7d0bf6851590c7ce3bfe531e3a19faf257db0b0f836bdf3e";
const SHA_A = "bd56193d84137a3d74d99a527bcf8804b10e65cf1f46f25ea0b43132688432bc";
const SHA_B = "62f03257e737aed263f55c6abf87c7bb0028a44a6bdd2a26eb1279eb42c1d1e9";

const OPENFACE_MODEL = {
  manifest: {
    schema_version: "openface.manifest.v1",
    repo_id: "Qwen/Qwen2.5-7B-Instruct-GGUF",
    repo_type: "model",
    revision: "4de83c75b119a35a7f09bd15f824cf4543de45f3",
    upstream_url: "https://huggingface.co/Qwen/Qwen2.5-7B-Instruct-GGUF",
    license: "apache-2.0",
    tier: 0,
    tags: ["gguf", "qwen", "text-generation", "license:apache-2.0"],
    total_size_bytes: 4_700_000_000,
    piece_length: 4_194_304,
    infohash_v1: V1_A,
    infohash_v2: V2_A,
    webseeds: [
      "https://openface.co/ws/model/Qwen/Qwen2.5-7B-Instruct-GGUF/4de83c75b119a35a7f09bd15f824cf4543de45f3/",
      "https://huggingface.co/Qwen/Qwen2.5-7B-Instruct-GGUF/resolve/4de83c75b119a35a7f09bd15f824cf4543de45f3/",
    ],
    trackers: [
      "udp://tracker.openface.co:6969/announce",
      "udp://tracker.opentrackr.org:1337/announce",
    ],
    files: [
      {
        path: "qwen2.5-7b-instruct-q4_k_m.gguf",
        size_bytes: 4_700_000_000,
        sha256: SHA_A,
        pieces_root: SHA_A,
      },
    ],
  },
  seeder_count: 14,
  tracker_leechers: 3,
  verified_witnesses: 2,
};

const OPENFACE_DATASET = {
  manifest: {
    schema_version: "openface.manifest.v1",
    repo_id: "allenai/ai2_arc",
    repo_type: "dataset",
    revision: "210d026faf9955653af8916fad021475a3f00453",
    upstream_url: "https://huggingface.co/datasets/allenai/ai2_arc",
    license: "cc-by-sa-4.0",
    tier: 2,
    tags: ["format:parquet", "modality:text"],
    total_size_bytes: 1_222_570,
    infohash_v1: V1_B,
    infohash_v2: V2_B,
    webseeds: [
      "https://huggingface.co/datasets/allenai/ai2_arc/resolve/210d026faf9955653af8916fad021475a3f00453/",
    ],
    trackers: ["udp://tracker.openface.co:6969/announce"],
    files: [
      {
        path: "ARC-Challenge/train.parquet",
        size_bytes: 1_222_570,
        sha256: SHA_B,
        pieces_root: SHA_B,
      },
    ],
  },
  seeder_count: 1,
  tracker_leechers: 0,
  verified_witnesses: 1,
};

const PF_TORRENT = {
  repoId: "meta-llama/Llama-3.1-8B-Instruct",
  revision: "812cb77ca40eb6223e4d603ef39e588da4e298ed",
  seeders: 19,
  leechers: 4,
  hf: true,
  infohash: V1_PF,
  magnet:
    `magnet:?xt=urn:btih:${V1_PF}&xt=urn:btmh:1220${V2_PF}` +
    `&tr=${encodeURIComponent("udp://tracker.pirateface.co:6969/announce")}` +
    `&tr=${encodeURIComponent("http://tracker.pirateface.co:6969/announce")}`,
  files: [
    { path: "model.safetensors", sha256: SHA_A },
    { path: "config.json", sha256: SHA_B },
  ],
};

const PF_DETAIL = {
  model: {
    id: "meta-llama/Llama-3.1-8B-Instruct",
    name: "Llama-3.1-8B-Instruct",
    license: "llama3.1",
    format: "safetensors",
    params: 8_030_000_000,
    files: [
      { path: "model.safetensors", size: 16_000_000_000, sha256: SHA_A },
      { path: "config.json", size: 2048, sha256: null },
    ],
  },
};

describe("ow import (OpenFace + PirateFace)", () => {
  const relays: RelayHandle[] = [];
  const tmpDirs: string[] = [];

  afterEach(async () => {
    for (const r of relays.splice(0)) await r.close();
    for (const d of tmpDirs.splice(0)) await rm(d, { recursive: true, force: true });
  });

  it("parses OpenFace model & dataset manifests with BEP-19 vs flat webseeds", () => {
    const model = parseOpenFaceEntry(OPENFACE_MODEL)!;
    expect(model).not.toBeNull();
    expect(model.input.modelId).toBe("Qwen/Qwen2.5-7B-Instruct-GGUF");
    expect(model.input.type).toBe("model");
    expect(model.input.infoHashHex).toBe(V1_A);
    expect(model.input.infoHashV2Hex).toBe(V2_A);
    expect(model.input.architecture).toBe("qwen");
    expect(model.input.quantization).toBe("Q4_K_M");
    expect(model.input.params).toBe("7B");
    expect(model.input.formats).toEqual(["gguf"]);
    expect(model.input.webSeeds).toEqual([
      "https://openface.co/ws/model/Qwen/Qwen2.5-7B-Instruct-GGUF/4de83c75b119a35a7f09bd15f824cf4543de45f3/",
    ]);
    expect(model.input.flatWebSeeds).toEqual([
      "https://huggingface.co/Qwen/Qwen2.5-7B-Instruct-GGUF/resolve/4de83c75b119a35a7f09bd15f824cf4543de45f3/",
    ]);
    expect(model.upstreamSeeders).toBe(14);

    const ds = parseOpenFaceEntry(OPENFACE_DATASET)!;
    expect(ds.input.type).toBe("dataset");
    expect(ds.input.formats).toEqual(["parquet"]);
    expect(ds.input.architecture).toBeUndefined();
    expect(ds.input.flatWebSeeds?.[0]).toContain("/datasets/allenai/ai2_arc/resolve/");

    expect(parseOpenFaceEntry({ manifest: { repo_id: "bad/hash", infohash_v1: "nope" } })).toBeNull();
  });

  it("extracts PirateFace home repos and merges torrent + detail payloads", () => {
    const ids = extractPirateFaceHomeRepos({
      spotlights: [{ repoId: "a/one" }],
      makers: [{ id: "b/two" }, { id: "a/one" }],
      needsSeeders: [{ repoId: "c/three" }],
    });
    expect(ids).toEqual(["a/one", "b/two", "c/three"]);

    const rec = parsePirateFaceEntry("meta-llama/Llama-3.1-8B-Instruct", PF_TORRENT, PF_DETAIL)!;
    expect(rec).not.toBeNull();
    expect(rec.input.infoHashHex).toBe(V1_PF);
    expect(rec.input.infoHashV2Hex).toBe(V2_PF);
    expect(rec.input.trackers).toEqual([
      "udp://tracker.pirateface.co:6969/announce",
      "http://tracker.pirateface.co:6969/announce",
    ]);
    expect(rec.input.files.find((f) => f.name === "config.json")).toEqual({
      name: "config.json",
      size: 2048,
      sha256: SHA_B,
    });
    expect(rec.input.flatWebSeeds).toEqual([
      "https://huggingface.co/meta-llama/Llama-3.1-8B-Instruct/resolve/812cb77ca40eb6223e4d603ef39e588da4e298ed/",
    ]);
    expect(rec.input.architecture).toBe("llama");
    expect(rec.input.params).toBe("8.03B");
    expect(rec.upstreamSeeders).toBe(19);
  });

  it("publishes OpenFace JSONL to a local relay, deduplicates, and supports --dry-run", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ow-import-"));
    tmpDirs.push(dir);
    const jsonlPath = path.join(dir, "catalog.jsonl");
    await writeFile(
      jsonlPath,
      [JSON.stringify(OPENFACE_MODEL), JSON.stringify(OPENFACE_DATASET)].join("\n") + "\n",
    );

    // Dry run needs no nsec or relays
    let dryOut = "";
    const dryCode = await runImport(
      { source: "openface", file: jsonlPath, minSeeders: 5, dryRun: true, relays: [] },
      (s) => {
        dryOut += s;
      },
    );
    expect(dryCode).toBe(0);
    const dryJson = JSON.parse(dryOut);
    expect(dryJson.selected).toBe(1);
    expect(dryJson.items[0].modelId).toBe("Qwen/Qwen2.5-7B-Instruct-GGUF");

    // Live publish into local relay
    const relay = await startRelay(0);
    relays.push(relay);
    const nsec = nip19.nsecEncode(generateSecretKey());

    let out1 = "";
    const code1 = await runImport(
      {
        source: "openface",
        file: jsonlPath,
        withHealth: true,
        relays: [relay.url],
        nsec,
      },
      (s) => {
        out1 += s;
      },
    );
    expect(code1).toBe(0);
    const j1 = JSON.parse(out1);
    expect(j1.published).toBe(2);
    expect(j1.skippedExisting).toBe(0);

    // Verify stored events round-trip through parseModelEvent
    const pool = new RelayPool([relay.url]);
    await pool.connect();
    const events = await pool.query({ kinds: [2003] });
    pool.close();
    expect(events.length).toBe(2);
    const parsedModel = events
      .map(parseModelEvent)
      .find((p) => p?.infoHashHex === V1_A)!;
    expect(parsedModel.infoHashV2).toBe(V2_A);
    expect(parsedModel.trackers).toContain("udp://tracker.openface.co:6969/announce");
    expect(parsedModel.webSeedEntries.some((w) => !w.flat && w.url.includes("openface.co/ws"))).toBe(true);
    expect(parsedModel.webSeedEntries.some((w) => w.flat && w.url.includes("huggingface.co"))).toBe(true);
    expect(parsedModel.event.tags).toContainEqual(["seeders", "14"]);
    expect(parsedModel.event.tags).toContainEqual(["leechers", "3"]);

    // Second run deduplicates
    let out2 = "";
    await runImport(
      { source: "openface", file: jsonlPath, relays: [relay.url], nsec },
      (s) => {
        out2 += s;
      },
    );
    const j2 = JSON.parse(out2);
    expect(j2.published).toBe(0);
    expect(j2.skippedExisting).toBe(2);
  });

  it("imports PirateFace via mocked HTTP endpoints and publishes signed kind-2003", async () => {
    const relay = await startRelay(0);
    relays.push(relay);
    const nsec = nip19.nsecEncode(generateSecretKey());

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/home")) {
        return new Response(
          JSON.stringify({ spotlights: [{ repoId: "meta-llama/Llama-3.1-8B-Instruct" }] }),
          { status: 200 },
        );
      }
      if (url.includes("/api/torrents?repos=")) {
        return new Response(
          JSON.stringify({ torrents: { "meta-llama/Llama-3.1-8B-Instruct": PF_TORRENT } }),
          { status: 200 },
        );
      }
      if (url.includes("/api/models/meta-llama/Llama-3.1-8B-Instruct/detail")) {
        return new Response(JSON.stringify(PF_DETAIL), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    let out = "";
    const code = await runImport(
      {
        source: "pirateface",
        limit: 5,
        withHealth: true,
        relays: [relay.url],
        nsec,
        fetchImpl: fakeFetch,
      },
      (s) => {
        out += s;
      },
    );
    expect(code).toBe(0);
    const j = JSON.parse(out);
    expect(j.published).toBe(1);
    expect(j.items[0].infoHashV1).toBe(V1_PF);
  });

  it("extracts PirateFace BEP-19 webseeds, respects torrent-only quant files, and discovers activity + author-uploads", async () => {
    // 1. Multi-quant GGUF torrent should only include the torrent's packed files (not every file in detail)
    //    and should preserve PirateFace BEP-19 webseed from magnet ws=
    const pfGgufTorrent = {
      repoId: "unsloth/Qwen3.8-27B-GGUF",
      revision: "4ca720788d1e01f1bff70c033e0d0028fd02e502",
      seeders: 33,
      leechers: 2,
      hf: true,
      infohash: V1_A,
      magnet:
        `magnet:?xt=urn:btih:${V1_A}` +
        `&tr=${encodeURIComponent("udp://tracker.pirateface.co:6969/announce")}` +
        `&ws=${encodeURIComponent("https://pirateface.co/api/ws/unsloth/Qwen3.8-27B-GGUF/4ca720788d1e01f1bff70c033e0d0028fd02e502/")}`,
      files: [{ path: "Qwen3.8-27B-UD-Q8_K_XL.gguf", sha256: SHA_A }],
    };
    const pfGgufDetail = {
      model: {
        id: "unsloth/Qwen3.8-27B-GGUF",
        name: "Qwen3.8-27B-GGUF",
        license: "apache-2.0",
        files: [
          { path: "Qwen3.8-27B-UD-Q8_K_XL.gguf", size: 30_000_000_000, sha256: SHA_A },
          { path: "Qwen3.8-27B-UD-Q4_K_M.gguf", size: 17_000_000_000, sha256: SHA_B },
        ],
      },
    };
    const rec = parsePirateFaceEntry("unsloth/Qwen3.8-27B-GGUF", pfGgufTorrent, pfGgufDetail)!;
    expect(rec.input.files).toEqual([
      { name: "Qwen3.8-27B-UD-Q8_K_XL.gguf", size: 30_000_000_000, sha256: SHA_A },
    ]);
    expect(rec.input.totalSize).toBe(30_000_000_000);
    expect(rec.input.webSeeds).toEqual([
      "https://pirateface.co/api/ws/unsloth/Qwen3.8-27B-GGUF/4ca720788d1e01f1bff70c033e0d0028fd02e502/",
    ]);
    expect(rec.input.flatWebSeeds).toEqual([
      "https://huggingface.co/unsloth/Qwen3.8-27B-GGUF/resolve/4ca720788d1e01f1bff70c033e0d0028fd02e502/",
    ]);
    expect(rec.input.quantization).toBe("Q8_K_XL");

    // 2. Multi-source discovery: /api/home + /api/torrents/author-uploads + /api/models/lineage/browse + /api/activity
    expect(
      extractPirateFaceLineageRepos([
        {
          roots: ["Qwen/Qwen3.8-27B"],
          originals: [{ root: { repoId: "Qwen/Qwen3.8-27B" }, derivatives: [{ id: "unsloth/Qwen3.8-27B-GGUF" }] }],
        },
      ]),
    ).toEqual(["Qwen/Qwen3.8-27B", "unsloth/Qwen3.8-27B-GGUF"]);

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/home")) {
        return new Response(JSON.stringify({ spotlights: [{ repoId: "org/home-model" }] }), { status: 200 });
      }
      if (url.endsWith("/api/torrents/author-uploads")) {
        return new Response(JSON.stringify({ repoIds: ["org/author-model"] }), { status: 200 });
      }
      if (url.endsWith("/api/models/lineage/browse")) {
        return new Response(JSON.stringify([{ roots: ["org/lineage-model"] }]), { status: 200 });
      }
      if (url.includes("/api/activity?")) {
        return new Response(
          JSON.stringify([
            { id: "community:1", kind: "community", repo: "org/community-drop-1", at: "2026-12-21T12:00:00Z" },
            { id: "community:2", kind: "community", repo: "org/author-model", at: "2026-12-21T11:59:00Z" },
          ]),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    };
    const discovered = await discoverPirateFaceRepos({ targetCount: 20, fetchImpl: mockFetch });
    expect(discovered).toEqual([
      "org/home-model",
      "org/author-model",
      "org/lineage-model",
      "org/community-drop-1",
    ]);
  });

  it("enriches existing kind-2003 relay events with 6529-ai IPFS CIDs", async () => {
    const relay = await startRelay(0);
    relays.push(relay);
    const sk = generateSecretKey();
    const nsec = nip19.nsecEncode(sk);

    // Seed a kind-2003 event matching a 6529 pin by repo+revision
    const tmp = await mkdtemp(path.join(tmpdir(), "ow-imp-6529-"));
    tmpDirs.push(tmp);
    const jsonlPath = path.join(tmp, "catalog.jsonl");
    await writeFile(jsonlPath, JSON.stringify(OPENFACE_MODEL) + "\n", "utf8");
    await runImport({ source: "openface", file: jsonlPath, relays: [relay.url], nsec }, () => {});

    const CID = "bafybeicmmuhtbhi6jntxg347rukzvlad7clu2w2xdn5pkwdtjnsjinsqva";
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/index.json")) {
        return new Response(
          JSON.stringify({
            models: [{ name: "qwen2.5-7b-gguf", filesCid: CID, totalBytes: 4_683_075_360 }],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/manifests/qwen2.5-7b-gguf.json")) {
        return new Response(
          JSON.stringify({
            name: "qwen2.5-7b-gguf",
            files: [
              {
                path: "qwen2.5-7b-instruct-q4_k_m.gguf",
                bytes: 4_700_000_000,
                role: "weights",
                sha256: SHA_A,
                source: {
                  host: "huggingface.co",
                  repo: "Qwen/Qwen2.5-7B-Instruct-GGUF",
                  revision: "4de83c75b119a35a7f09bd15f824cf4543de45f3",
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    };

    let out = "";
    const code = await runImport(
      {
        source: "6529",
        relays: [relay.url],
        nsec,
        fetchImpl: fakeFetch,
      },
      (s) => {
        out += s;
      },
    );
    expect(code).toBe(0);
    const j = JSON.parse(out);
    expect(j.matched).toBe(1);
    expect(j.published).toBe(1);
    expect(j.items[0].ipfsCid).toBe(CID);

    const pool = new RelayPool([relay.url]);
    await pool.connect();
    const events = await pool.query({ kinds: [2003], "#x": [V1_A] });
    pool.close();
    const newest = events
      .map(parseModelEvent)
      .filter((p): p is NonNullable<typeof p> => p !== null)
      .sort((a, b) => b.event.created_at - a.event.created_at)[0];
    expect(newest.ipfsCids).toEqual([CID]);

    // Non-weight files (e.g. 11 MB tokenizer.json shared across fine-tunes) must NOT enter
    // fileSha256s or hijack hfRepo/hfRevision when weights were locally converted without a source.
    const parsedPin = parse6529Manifest("tok-test", CID, {
      files: [
        {
          path: "tokenizer.json",
          bytes: 11_422_654,
          role: "tokenizer",
          sha256: SHA_B,
          source: { host: "huggingface.co", repo: "Qwen/Qwen3-8B-Base", revision: "deadbeef" },
        },
        { path: "model-00001.safetensors", bytes: 4_000_000_000, role: "weights", sha256: SHA_A },
      ],
    });
    expect(parsedPin?.fileSha256s).toEqual([SHA_A]);
    expect(parsedPin?.hfRepo).toBeUndefined();
    expect(parsedPin?.hfRevision).toBeUndefined();
  });
});
