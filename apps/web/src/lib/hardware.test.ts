import { describe, expect, it } from "vitest";
import type { ParsedModelEvent } from "@nostrface/core";
import { fitsHardwareTier, minHardwareTierFor } from "./hardware";
import { archiveTrendingScore, trendingRankScore } from "./feed";

const GIB = 1024 ** 3;

function mkModel(sizeGiB: number, opts?: { type?: "model" | "dataset"; tags?: string[][] }): ParsedModelEvent {
  return {
    event: {
      id: "0".repeat(64),
      pubkey: "a".repeat(64),
      created_at: 1770000000,
      kind: 2003,
      tags: opts?.tags ?? [],
      content: "",
      sig: "",
    },
    title: "Test Model",
    modelId: "org/test",
    infoHashHex: "1".repeat(40),
    type: opts?.type ?? "model",
    formats: ["gguf"],
    totalSize: Math.round(sizeGiB * GIB),
    trackers: [],
    files: [],
    webSeeds: [],
    webSeedEntries: [],
    ipfsCids: [],
    categories: [],
    description: "",
  };
}

describe("hardware fit tiers", () => {
  it("matches cumulative consumer/workstation tiers and datacenter tier cleanly", () => {
    const m8g = mkModel(8);
    expect(minHardwareTierFor(m8g)?.id).toBe("16g");
    expect(fitsHardwareTier(m8g, "16g")).toBe(true);
    expect(fitsHardwareTier(m8g, "128g")).toBe(true);
    expect(fitsHardwareTier(m8g, "datacenter")).toBe(false);

    const m20g = mkModel(20);
    expect(minHardwareTierFor(m20g)?.id).toBe("32g");
    expect(fitsHardwareTier(m20g, "16g")).toBe(false);
    expect(fitsHardwareTier(m20g, "32g")).toBe(true);

    const m95g = mkModel(95);
    expect(minHardwareTierFor(m95g)?.id).toBe("128g");
    expect(fitsHardwareTier(m95g, "96g")).toBe(false);
    expect(fitsHardwareTier(m95g, "128g")).toBe(true);
    expect(fitsHardwareTier(m95g, "256g")).toBe(true);

    const m500g = mkModel(500);
    expect(minHardwareTierFor(m500g)?.id).toBe("datacenter");
    expect(fitsHardwareTier(m500g, "256g")).toBe(false);
    expect(fitsHardwareTier(m500g, "datacenter")).toBe(true);

    const ds = mkModel(5, { type: "dataset" });
    expect(minHardwareTierFor(ds)).toBeNull();
    expect(fitsHardwareTier(ds, "16g")).toBe(false);
  });

  it("uses measured OpenEvals memory & params fallback for multi-quant GGUF bundles", () => {
    const qwenMegaBundle: ParsedModelEvent = {
      ...mkModel(1000),
      modelId: "unsloth/Qwen4-35B-A3B-GGUF",
      params: "35B",
    };
    // With OpenEvals measured minMemoryGb (UD-IQ1_S = 16.7 GB VRAM), fits 24-32 GB rig instead of datacenter!
    expect(minHardwareTierFor(qwenMegaBundle, { minMemoryGb: 16.7 })?.id).toBe("32g");
    expect(fitsHardwareTier(qwenMegaBundle, "32g", { minMemoryGb: 16.7 })).toBe(true);
    expect(fitsHardwareTier(qwenMegaBundle, "16g", { minMemoryGb: 16.7 })).toBe(false);
    // Without OpenEvals, params-based Q4 estimate (~21.7 GiB) still puts 35B GGUF bundle in 24-32 GB
    expect(minHardwareTierFor(qwenMegaBundle)?.id).toBe("32g");

    // Exact quant single-model uses measured VRAM/Unified memory directly
    const nvfp4: ParsedModelEvent = {
      ...mkModel(16.4),
      modelId: "meta-models/Muse-Glimmer-1.5-30B-NVFP4",
      formats: ["safetensors"],
    };
    expect(minHardwareTierFor(nvfp4, { vramGb: 20.0, unifiedGb: 21.4, exactQuant: true })?.id).toBe("32g");
  });

  it("ranks trending archives by HF trendingScore, NostrFace likes, and swarm demand", () => {
    const hot = mkModel(20, { tags: [["ow_trending", "250"], ["ow_hf_likes", "1200"]] });
    const oldHuge = mkModel(20, { tags: [["ow_hf_likes", "15000"]] });
    expect(archiveTrendingScore(hot)).toBe(250);
    expect(trendingRankScore(hot, 5, 10, 1770000100)).toBeGreaterThan(
      trendingRankScore(oldHuge, 5, 10, 1770000100),
    );
  });
});
