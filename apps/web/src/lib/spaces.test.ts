import { describe, expect, it } from "vitest";
import { finalizeEvent, generateSecretKey, getPublicKey, type Event as NostrEvent } from "nostr-tools/pure";
import {
  NAMED_NSITE_KIND,
  bestEvalVariantForBudget,
  isValidNsiteDTag,
  matchLocalIndexScore,
  namedNsiteUrl,
  parseLocalLeaderboardIndex,
  parseSpaceEvent,
  pubkeyHexToBase36,
  resolveSpacesWithClaimHandoff,
} from "./spaces";

const MIRROR_SK = generateSecretKey();
const LAB_SK = generateSecretKey();
const MIRROR_PUBKEY = getPublicKey(MIRROR_SK);
const LAB_PUBKEY = getPublicKey(LAB_SK);
const HASH_A = "1".repeat(64);
const HASH_B = "2".repeat(64);

function makeSpaceEvent(
  overrides: Partial<NostrEvent> = {},
  sk: Uint8Array = MIRROR_SK,
): NostrEvent {
  const signed = finalizeEvent(
    {
      created_at: overrides.created_at ?? 1766300000,
      kind: overrides.kind ?? NAMED_NSITE_KIND,
      tags: overrides.tags ?? [
        ["d", "local-llm-lb"],
        ["source", "hf:OpenEvals/local-llm-leaderboard"],
        ["mirror", "true"],
        ["title", "Local LLM Leaderboard"],
        ["server", "https://blossom.primal.net"],
        ["path", "/index.html", HASH_A],
        ["path", "/index.json", HASH_B],
      ],
      content: overrides.content ?? "",
    },
    sk,
  );
  return { ...signed, ...overrides };
}

describe("NIP-5A Static Spaces", () => {
  it("validates NIP-5A d-tags and generates isolated base36 nsite URLs", () => {
    expect(isValidNsiteDTag("local-llm-lb")).toBe(true);
    expect(isValidNsiteDTag("tool-123")).toBe(true);
    expect(isValidNsiteDTag("too-long-d-tag")).toBe(false);
    expect(isValidNsiteDTag("trailing-")).toBe(false);
    expect(isValidNsiteDTag("UPPER")).toBe(false);

    const b36 = pubkeyHexToBase36("0".repeat(63) + "f");
    expect(b36).toHaveLength(50);
    const url = namedNsiteUrl("0".repeat(63) + "f", "local-llm-lb");
    expect(url).toBe(`https://${b36}local-llm-lb.nsite.lol/`);
    expect(new URL(url).hostname.split(".")[0].length).toBeLessThanOrEqual(63);
  });

  it("parses valid kind:35128 events and rejects invalid d-tags or empty file lists", () => {
    const parsed = parseSpaceEvent(makeSpaceEvent());
    expect(parsed).not.toBeNull();
    expect(parsed?.dTag).toBe("local-llm-lb");
    expect(parsed?.hfRepoId).toBe("OpenEvals/local-llm-leaderboard");
    expect(parsed?.hfOrg).toBe("OpenEvals");
    expect(parsed?.mirror).toBe(true);
    expect(parsed?.files).toHaveLength(2);

    const badD = parseSpaceEvent(
      makeSpaceEvent({ tags: [["d", "invalid_tag"], ["path", "/index.html", HASH_A]] }),
    );
    expect(badD).toBeNull();

    // Reject forged/tampered signature
    const forged = makeSpaceEvent({ sig: "0".repeat(128) });
    expect(parseSpaceEvent(forged)).toBeNull();
  });

  it("prefers claimed lab pubkey over mirrored event automatically", () => {
    const mirrorEv = parseSpaceEvent(makeSpaceEvent({ created_at: 1766300100 }, MIRROR_SK))!;
    const labEv = parseSpaceEvent(
      makeSpaceEvent(
        {
          created_at: 1766300050, // even if older, verified lab wins!
          tags: [
            ["d", "local-llm-lb"],
            ["source", "hf:OpenEvals/local-llm-leaderboard"],
            ["title", "Local LLM Leaderboard (Official)"],
            ["path", "/index.html", HASH_A],
          ],
        },
        LAB_SK,
      ),
    )!;

    // Without claim: mirrored event is active
    const unclaimed = resolveSpacesWithClaimHandoff([mirrorEv], {});
    expect(unclaimed[0].status).toBe("mirrored");
    expect(unclaimed[0].activeEvent?.pubkey).toBe(MIRROR_PUBKEY);

    // With org claim: verified lab event automatically takes over
    const claimed = resolveSpacesWithClaimHandoff([mirrorEv, labEv], {
      openevals: new Set([LAB_PUBKEY]),
    });
    expect(claimed[0].status).toBe("verified_lab");
    expect(claimed[0].activeEvent?.pubkey).toBe(LAB_PUBKEY);
    expect(claimed[0].mirrorFallback?.pubkey).toBe(MIRROR_PUBKEY);
  });

  it("parses Local LLM Leaderboard index.json and matches quantized/variant model IDs", () => {
    const map = parseLocalLeaderboardIndex(
      [
        {
          model_id: "Qwen/Qwen3-32B",
          local_index: 76.42,
          deepswe: 71.2,
          tb21: 81.6,
          vram_gb: 24,
        },
      ],
      "nsite_blossom",
    );

    const exact = matchLocalIndexScore("Qwen/Qwen3-32B", map);
    expect(exact?.localIndex).toBe(76.4);
    expect(exact?.vramGb).toBe(24);

    const ggufVariant = matchLocalIndexScore("unsloth/Qwen3-32B-GGUF", map);
    expect(ggufVariant?.localIndex).toBe(76.4);

    // Real OpenEvals/local-llm-leaderboard schema ({ rows: [{ model, index, deepswe, tb21 }] })
    const realMap = parseLocalLeaderboardIndex(
      {
        rows: [
          {
            model: "DeepSeek-V4.1-Flash FP8 (API, default)",
            index: 83.4,
            deepswe: 77.0,
            tb21: 89.8,
            rank: 1,
          },
          {
            model: "Muse-Glimmer-1.5-30B Q8_0 (llama.cpp, default)",
            index: 77.1,
            deepswe: 73.5,
            tb21: 80.7,
            rank: 4,
          },
          {
            model: "Muse-Glimmer-1.5-30B NVFP4 (llama.cpp, default)",
            index: 70.25,
            deepswe: 65.5,
            tb21: 75.0,
            rank: 6,
          },
          {
            model: "NemoChonk-Nano-95B-A7B UD-Q4_K_XL (llama.cpp, default)",
            index: 66.0,
            deepswe: 59.3,
            tb21: 72.7,
            rank: 12,
          },
          {
            model: "Qwen4 NVFP4 (vLLM, default)",
            index: 62.45,
            deepswe: 52.2,
            tb21: 72.7,
            rank: 16,
          },
          {
            model: "Qwen4 Q8_0 (llama.cpp, default)",
            index: 60.9,
            deepswe: 59.3,
            tb21: 62.5,
            rank: 21,
          },
        ],
        meta: { updated: "2026-12-23" },
      },
      "nsite_blossom",
    );
    expect(matchLocalIndexScore("deepseek-ai/DeepSeek-V4.1-Flash-1214", realMap)?.localIndex).toBe(83.4);
    expect(matchLocalIndexScore("unsloth/NemoChonk-Nano-95B-A7B-Preview-GGUF", realMap)?.localIndex).toBe(66);
    // Exact quant match prevents NVFP4 from inheriting Q8_0's higher score
    expect(matchLocalIndexScore("meta-models/Muse-Glimmer-1.5-30B-NVFP4", realMap)?.localIndex).toBe(70.3);
    expect(matchLocalIndexScore("meta-models/Muse-Glimmer-1.5-30B", realMap)?.localIndex).toBe(77.1);
    // Qwen4 alias matches Qwen4-35B-A3B variants accurately
    expect(matchLocalIndexScore("RadixArk/Qwen4-35B-A3B-NVFP4", realMap)?.localIndex).toBe(62.5);
    expect(matchLocalIndexScore("unsloth/Qwen4-35B-A3B-GGUF", realMap, "Q8_0")?.localIndex).toBe(60.9);

    // Joining OpenEvals results.json populates measured VRAM/Unified memory & per-rig variant selection
    const joined = parseLocalLeaderboardIndex(
      {
        rows: [
          {
            model: "Qwen4 Q8_0 (llama.cpp, default)",
            deepswe_model: "Qwen4 Q8_0 (llama.cpp, default)",
            index: 60.9,
            deepswe: 59.3,
            tb21: 62.5,
          },
          {
            model: "Qwen4 UD-Q2_K_XL (llama.cpp, default)",
            deepswe_model: "Qwen4 UD-Q2_K_XL (llama.cpp, default)",
            index: 58.2,
            deepswe: 55.0,
            tb21: 61.4,
          },
        ],
      },
      "nsite_blossom",
      {
        rows: [
          {
            model: "Qwen4 Q8_0 (llama.cpp, default)",
            base_model: "Qwen4-35B-A3B",
            quant: "Q8_0",
            file_gb: 60.0,
            min_vram_gb: 44.9,
            min_unified_gb: 67.2,
          },
          {
            model: "Qwen4 UD-Q2_K_XL (llama.cpp, default)",
            base_model: "Qwen4-35B-A3B",
            quant: "UD-Q2_K_XL",
            file_gb: 27.7,
            min_vram_gb: 23.1,
            min_unified_gb: 34.9,
          },
        ],
      },
    );
    const qwenBundle = matchLocalIndexScore("unsloth/Qwen4-35B-A3B-GGUF", joined);
    expect(qwenBundle?.minMemoryGb).toBe(23.1);
    expect(qwenBundle?.minQuant).toBe("UD-Q2_K_XL");
    expect(bestEvalVariantForBudget(qwenBundle!, 32)?.quant).toBe("UD-Q2_K_XL");
    expect(bestEvalVariantForBudget(qwenBundle!, 96)?.quant).toBe("Q8_0");

    // Unrelated kind:35128 Nsites without hf: source are filtered out of /spaces
    const strayNsite = parseSpaceEvent(
      makeSpaceEvent(
        {
          tags: [
            ["d", "sh-viewer"],
            ["source", "nostr://npub1foo/seedhammer"],
            ["path", "/index.html", HASH_A],
          ],
        },
        generateSecretKey(),
      ),
    )!;
    const filtered = resolveSpacesWithClaimHandoff([strayNsite], {});
    expect(filtered.every((s) => s.dTag !== "sh-viewer")).toBe(true);
  });
});
