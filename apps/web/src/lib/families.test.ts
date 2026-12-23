import { describe, expect, it } from "vitest";
import { classifyHealth, type ParsedModelEvent } from "@nostrface/core";
import {
  canonicalOrgOf,
  classifyFamily,
  computeAtlasSummary,
  MAJOR_FAMILIES,
  matchIndependentLab,
  orgOf,
} from "./families";
import { getFamilyBotanicalSpec } from "../components/PandoraCanopy";
import { applyFacets, readFacetState, writeFacetState, type Row } from "./facets";
import type { ModelHealth } from "./health";

function makeModel(overrides: Partial<ParsedModelEvent> = {}): ParsedModelEvent {
  return {
    event: {
      id: "ev1",
      pubkey: "pk1",
      created_at: 1_700_000_000,
      kind: 2003,
      tags: [],
      content: "",
      sig: "sig",
    },
    type: "model",
    title: "Test Model",
    modelId: "org/test-model",
    infoHashHex: "a".repeat(40),
    files: [],
    totalSize: 1024 ** 3,
    trackers: [],
    webSeeds: [],
    webSeedEntries: [],
    ipfsCids: [],
    formats: ["gguf"],
    categories: [],
    description: "",
    ...overrides,
  };
}

function makeHealth(seeders: number, source: ModelHealth["source"] = "trusted"): ModelHealth {
  return {
    seeders,
    leechers: 0,
    source,
    health: source === "none" ? null : classifyHealth(seeders),
    completed: null,
    scrapedAt: 1_700_000_000,
    reporter: "pk-scraper",
    trackers: [],
  };
}

describe("families classifier", () => {
  it("classifies major model families across base models, fine-tunes, and quants", () => {
    expect(classifyFamily(makeModel({ modelId: "deepseek-ai/DeepSeek-R1" }))).toBe("deepseek");
    expect(classifyFamily(makeModel({ modelId: "unsloth/DeepSeek-V3-GGUF" }))).toBe("deepseek");
    expect(classifyFamily(makeModel({ modelId: "Qwen/Qwen2.5-Coder-32B-Instruct" }))).toBe("qwen");
    expect(classifyFamily(makeModel({ modelId: "bartowski/QwQ-32B-GGUF" }))).toBe("qwen");
    expect(classifyFamily(makeModel({ modelId: "meta-llama/Llama-3.3-70B-Instruct" }))).toBe("llama");
    expect(classifyFamily(makeModel({ modelId: "mistralai/Codestral-22B-v0.1" }))).toBe("mistral");
    expect(classifyFamily(makeModel({ modelId: "google/gemma-3-27b-it" }))).toBe("gemma");
    expect(classifyFamily(makeModel({ modelId: "THUDM/GLM-4-9B-Chat" }))).toBe("glm");
    expect(classifyFamily(makeModel({ modelId: "zai-org/GLM-5.4" }))).toBe("glm");
    expect(classifyFamily(makeModel({ modelId: "black-forest-labs/FLUX.1-dev" }))).toBe("flux");
    expect(classifyFamily(makeModel({ modelId: "microsoft/phi-4" }))).toBe("phi");
    expect(classifyFamily(makeModel({ modelId: "meta-models/Muse-Glimmer-1.5-30B" }))).toBe("muse");
    expect(classifyFamily(makeModel({ modelId: "nvidia/NVIDIA-Nemotron-Labs-Dory2.0-4B-BF16" }))).toBe("nemotron");
    expect(classifyFamily(makeModel({ modelId: "tencent/HunyuanVideo-I2V" }))).toBe("hunyuan");
    expect(classifyFamily(makeModel({ modelId: "MiniMaxAI/MiniMax-M1-80k" }))).toBe("minimax");
    expect(classifyFamily(makeModel({ modelId: "moonshotai/Kimi-Audio-7B" }))).toBe("kimi");
    expect(classifyFamily(makeModel({ modelId: "allenai/Olmo-3-1125-32B" }))).toBe("olmo");
    expect(classifyFamily(makeModel({ modelId: "HauhauCS/GPT-OSS-20B-Uncensored" }))).toBe("gpt-oss");
    expect(classifyFamily(makeModel({ modelId: "neurlang/ipa-whisper-medium" }))).toBe("whisper");
  });

  it("falls back to NIP-35 baseModel when modelId is an opaque merge name", () => {
    const merged = makeModel({
      modelId: "mia/Midnight-Miqu-70B",
      title: "Midnight Miqu 70B",
      baseModel: "mistralai/Mistral-Large-Instruct",
    });
    expect(classifyFamily(merged)).toBe("mistral");
  });

  it("normalizes org slugs and matches featured independent labs", () => {
    expect(orgOf("Unsloth/Qwen3-8B-GGUF")).toBe("unsloth");
    expect(canonicalOrgOf("Mia-AiLab/Qwen4-35B-A3B-EXL3-24GB")).toBe("mia");
    expect(matchIndependentLab(makeModel({ modelId: "Mia-AiLab/DeepSeek-V4.1-Flash-1214-EXL3-v3-2.9bpw" }))).toBe("mia");
    expect(canonicalOrgOf("huihui_ai/Qwen3-abliterated")).toBe("huihui-ai");
    expect(canonicalOrgOf("ggerganov/llama-models")).toBe("ggml-org");
    expect(matchIndependentLab(makeModel({ modelId: "bartowski/Llama-3.3-GGUF" }))).toBe("bartowski");
    expect(matchIndependentLab(makeModel({ modelId: "mlx-community/Qwen3-4B-4bit" }))).toBe("mlx-community");
    expect(matchIndependentLab(makeModel({ modelId: "unknown-org/custom" }))).toBeNull();
  });

  it("computes deduplicated live atlas telemetry and flagship selection", () => {
    const rows: Row[] = [
      {
        m: makeModel({
          modelId: "unsloth/DeepSeek-R1-GGUF",
          title: "DeepSeek R1 GGUF",
          infoHashHex: "1".repeat(40),
          totalSize: 20 * 1024 ** 3,
        }),
        health: makeHealth(12),
      },
      // Duplicate infohash should be deduplicated
      {
        m: makeModel({
          modelId: "unsloth/DeepSeek-R1-GGUF",
          title: "DeepSeek R1 GGUF",
          infoHashHex: "1".repeat(40),
          totalSize: 20 * 1024 ** 3,
        }),
        health: makeHealth(12),
      },
      {
        m: makeModel({
          modelId: "unsloth/Qwen2.5-7B-GGUF",
          title: "Qwen2.5 7B GGUF",
          infoHashHex: "2".repeat(40),
          totalSize: 5 * 1024 ** 3,
        }),
        health: makeHealth(2),
      },
    ];

    const summary = computeAtlasSummary(rows);
    expect(summary.totalArchives).toBe(2);
    expect(summary.totalModels).toBe(2);

    const ds = summary.families.find((f) => f.family.id === "deepseek")!;
    expect(ds.count).toBe(1);
    expect(ds.seeded).toBe(1);
    expect(ds.seededPct).toBe(100);

    const unsloth = summary.labs.find((l) => l.lab.id === "unsloth")!;
    expect(unsloth.count).toBe(2);
    expect(unsloth.flagship?.title).toBe("DeepSeek R1 GGUF");
    expect(unsloth.healthScorePct).toBe(50);
  });
});

describe("facets family & org integration", () => {
  it("parses, serializes, and filters composable family and org query params", () => {
    const params = new URLSearchParams("type=model&family=qwen&org=unsloth");
    const state = readFacetState(params);
    expect(state.family).toEqual(["qwen"]);
    expect(state.org).toEqual(["unsloth"]);
    expect(writeFacetState(state).toString()).toBe("type=model&family=qwen&org=unsloth");

    const rows: Row[] = [
      {
        m: makeModel({ modelId: "unsloth/Qwen2.5-7B-GGUF", infoHashHex: "1".repeat(40) }),
        health: makeHealth(10),
      },
      {
        m: makeModel({ modelId: "bartowski/Qwen2.5-7B-GGUF", infoHashHex: "2".repeat(40) }),
        health: makeHealth(10),
      },
      {
        m: makeModel({ modelId: "unsloth/DeepSeek-R1-GGUF", infoHashHex: "3".repeat(40) }),
        health: makeHealth(10),
      },
    ];

    const filtered = applyFacets(rows, state);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].m.modelId).toBe("unsloth/Qwen2.5-7B-GGUF");

    const miaRows: Row[] = [
      {
        m: makeModel({ modelId: "Mia-AiLab/Qwen4-35B-A3B-EXL3-24GB", infoHashHex: "4".repeat(40) }),
        health: makeHealth(4),
      },
    ];
    expect(applyFacets(miaRows, readFacetState(new URLSearchParams("org=mia")))).toHaveLength(1);
    expect(applyFacets(miaRows, readFacetState(new URLSearchParams("org=Mia-AiLab")))).toHaveLength(1);
  });
});

describe("PandoraCanopy forestSpecies parity", () => {
  it("maps every major family to its exact 3D Model Forest species & Pandora pigment", () => {
    const byId = Object.fromEntries(
      MAJOR_FAMILIES.map((f) => [f.id, getFamilyBotanicalSpec(f.forestQuery)]),
    );
    expect(byId.qwen.form).toBe("cedar");
    expect(byId.qwen.pigmentHex).toBe("#41fff2");
    expect(byId.llama.form).toBe("acacia");
    expect(byId.llama.pigmentHex).toBe("#94deff");
    expect(byId.deepseek.form).toBe("willow");
    expect(byId.deepseek.pigmentHex).toBe("#9791ff");
    expect(byId.gemma.form).toBe("cherry");
    expect(byId.gemma.pigmentHex).toBe("#ff80ee");
    expect(byId.mistral.form).toBe("poplar");
    expect(byId.mistral.pigmentHex).toBe("#9fffbe");
    expect(byId.phi.form).toBe("palm");
    expect(byId.phi.pigmentHex).toBe("#41baff");
    expect(byId["gpt-oss"].form).toBe("oak");
    expect(byId["gpt-oss"].pigmentHex).toBe("#cf78ff");
    for (const fam of MAJOR_FAMILIES) {
      expect(byId[fam.id].pigmentHex).toMatch(/^#[0-9a-f]{6}$/);
      expect(byId[fam.id].daylightHex).toMatch(/^#[0-9a-f]{6}$/);
      expect(byId[fam.id].daylightShadowHex).toMatch(/^#[0-9a-f]{6}$/);
      expect(byId[fam.id].speciesLabel.length).toBeGreaterThan(2);
    }
  });
});
