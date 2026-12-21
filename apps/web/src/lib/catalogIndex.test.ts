import { describe, expect, it } from "vitest";
import {
  normalizeCatalogPayload,
  rehydrateCompactCatalog,
  type CompactCatalogIndex,
} from "./feed";
import { idbCacheClear, idbCacheDelete, idbCacheGet, idbCacheSet } from "./idbCache";

describe("compact catalog-index v2 rehydration", () => {
  const sample: CompactCatalogIndex = {
    v: 2,
    generatedAt: 1770000000,
    totalArchives: 3,
    models: 2,
    datasets: 1,
    totalBytes: 123_456_789,
    seeders: 42,
    leechers: 5,
    endangered: 1,
    verifiedCount: 2,
    pubkeys: [
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    ],
    rows: [
      [
        "deepseek-ai/DeepSeek-V4.1-Flash-1214",
        null,
        0,
        "1111111111111111111111111111111111111111",
        "2222222222222222222222222222222222222222222222222222222222222222",
        "oap:tree:blake3:3333333333333333333333333333333333333333333333333333333333333333",
        100_000_000,
        ["safetensors"],
        "mit",
        "deepseek_v3",
        "fp8",
        "763B",
        null,
        "main",
        0,
        0,
        1,
        128,
        ["bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi"],
        30,
        2,
        99,
        1769999900,
        1,
        1769990000,
        7,
        4210,
        142.5,
      ],
      [
        "HuggingFaceFW/fineweb-edu",
        "FineWeb Edu",
        1,
        "4444444444444444444444444444444444444444",
        null,
        null,
        20_000_000,
        ["parquet"],
        "odc-by",
        null,
        null,
        null,
        null,
        "rev123",
        0,
        0,
        1,
        140,
        null,
        12,
        3,
        null,
        null,
        -1,
        1769980000,
      ],
      [
        "anon/magnet-native-model",
        "Magnet Native",
        0,
        "5555555555555555555555555555555555555555",
        null,
        null,
        3_456_789,
        ["gguf"],
        null,
        "llama",
        "Q4_K_M",
        "8B",
        "meta-llama/Llama-3-8B",
        null,
        null,
        -1,
        0,
        1,
        null,
        0,
        0,
        0,
        1769970000,
        1,
        1769970000,
      ],
      [
        "custom/upstream-weights",
        null,
        0,
        "6666666666666666666666666666666666666666",
        null,
        null,
        1024,
        ["safetensors"],
        "apache-2.0",
        null,
        null,
        null,
        null,
        null,
        "https://weights.example.org/custom",
        1,
        1,
        2,
        null,
        1,
        0,
        1,
        1769960000,
        0,
        1769960000,
      ],
    ],
  };

  it("rehydrates standard HF models, datasets, BitTorrent-Native, and custom upstreams losslessly", () => {
    const out = rehydrateCompactCatalog(sample);
    expect(out.generatedAt).toBe(1770000000);
    expect(out.archives).toHaveLength(4);

    // 0: standard HF model
    expect(out.archives[0]).toEqual({
      modelId: "deepseek-ai/DeepSeek-V4.1-Flash-1214",
      title: "deepseek-ai/DeepSeek-V4.1-Flash-1214",
      type: "model",
      infoHashHex: "1111111111111111111111111111111111111111",
      infoHashV2: "2222222222222222222222222222222222222222222222222222222222222222",
      oapContentId: "oap:tree:blake3:3333333333333333333333333333333333333333333333333333333333333333",
      totalSize: 100_000_000,
      formats: ["safetensors"],
      license: "mit",
      architecture: "deepseek_v3",
      quantization: "fp8",
      params: "763B",
      baseModel: null,
      revision: "main",
      upstream: "https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214",
      pubkey: sample.pubkeys[0],
      hashesPublished: true,
      filesCount: 128,
      ipfsCids: ["bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi"],
      seeders: 30,
      leechers: 2,
      likes: 7,
      hfLikes: 4210,
      trendingScore: 142.5,
      completed: 99,
      scrapedAt: 1769999900,
      healthPubkey: sample.pubkeys[1],
      createdAt: 1769990000,
    });

    // 1: standard HF dataset
    expect(out.archives[1].type).toBe("dataset");
    expect(out.archives[1].title).toBe("FineWeb Edu");
    expect(out.archives[1].upstream).toBe("https://huggingface.co/datasets/HuggingFaceFW/fineweb-edu");
    expect(out.archives[1].healthPubkey).toBeNull();
    expect(out.archives[1].ipfsCids).toBeUndefined();

    // 2: BitTorrent-Native (no upstream, no pubkey)
    expect(out.archives[2].upstream).toBeNull();
    expect(out.archives[2].pubkey).toBeUndefined();
    expect(out.archives[2].hashesPublished).toBe(false);
    expect(out.archives[2].baseModel).toBe("meta-llama/Llama-3-8B");

    // 3: Custom upstream URL
    expect(out.archives[3].upstream).toBe("https://weights.example.org/custom");
    expect(out.archives[3].pubkey).toBe(sample.pubkeys[1]);
    expect(out.archives[3].healthPubkey).toBe(sample.pubkeys[0]);
  });

  it("normalizes both compact v2 and legacy /stats.json payloads", () => {
    const fromCompact = normalizeCatalogPayload(sample);
    expect(fromCompact?.archives).toHaveLength(4);

    const legacy = { generatedAt: 123, archives: fromCompact!.archives.slice(0, 1) };
    const fromLegacy = normalizeCatalogPayload(legacy);
    expect(fromLegacy).toBe(legacy);

    expect(normalizeCatalogPayload(null)).toBeNull();
    expect(normalizeCatalogPayload({ v: 2, rows: [] })).toBeNull();
    expect(normalizeCatalogPayload({ archives: [] })).toBeNull();
  });
});

describe("idbCache graceful fallback without indexedDB", () => {
  it("resolves cleanly without throwing when indexedDB is unavailable", async () => {
    await expect(idbCacheSet("test", { ok: true })).resolves.toBeUndefined();
    await expect(idbCacheGet("test")).resolves.toBeNull();
    await expect(idbCacheDelete("test")).resolves.toBeUndefined();
    await expect(idbCacheClear()).resolves.toBeUndefined();
  });
});
