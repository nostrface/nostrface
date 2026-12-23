import { describe, expect, it } from "vitest";
import type { Event as NostrEvent } from "nostr-tools";
import {
  NAMED_NSITE_KIND,
  isValidNsiteDTag,
  matchLocalIndexScore,
  namedNsiteUrl,
  parseLocalLeaderboardIndex,
  parseSpaceEvent,
  pubkeyHexToBase36,
  resolveSpacesWithClaimHandoff,
} from "./spaces";

const MIRROR_PUBKEY = "a".repeat(64);
const LAB_PUBKEY = "b".repeat(64);
const HASH_A = "1".repeat(64);
const HASH_B = "2".repeat(64);

function makeSpaceEvent(overrides: Partial<NostrEvent> = {}): NostrEvent {
  return {
    id: "e".repeat(64),
    pubkey: MIRROR_PUBKEY,
    created_at: 1766300000,
    kind: NAMED_NSITE_KIND,
    tags: [
      ["d", "local-llm-lb"],
      ["source", "hf:OpenEvals/local-llm-leaderboard"],
      ["mirror", "true"],
      ["title", "Local LLM Leaderboard"],
      ["server", "https://blossom.primal.net"],
      ["path", "/index.html", HASH_A],
      ["path", "/index.json", HASH_B],
    ],
    content: "",
    sig: "0".repeat(128),
    ...overrides,
  };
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
  });

  it("prefers claimed lab pubkey over mirrored event automatically", () => {
    const mirrorEv = parseSpaceEvent(makeSpaceEvent({ created_at: 1766300100 }))!;
    const labEv = parseSpaceEvent(
      makeSpaceEvent({
        id: "f".repeat(64),
        pubkey: LAB_PUBKEY,
        created_at: 1766300050, // even if older, verified lab wins!
        tags: [
          ["d", "local-llm-lb"],
          ["source", "hf:OpenEvals/local-llm-leaderboard"],
          ["title", "Local LLM Leaderboard (Official)"],
          ["path", "/index.html", HASH_A],
        ],
      }),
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
            model: "DeepSeek-V4.1-Flash UD-Q2_K_XL (llama.cpp, default)",
            index: 82.65,
            deepswe: 82.3,
            tb21: 83.0,
            rank: 2,
          },
          {
            model: "NemoChonk-Nano-95B-A7B UD-Q4_K_XL (llama.cpp, default)",
            index: 66.0,
            deepswe: 59.3,
            tb21: 72.7,
            rank: 12,
          },
        ],
        meta: { updated: "2026-12-23" },
      },
      "nsite_blossom",
    );
    expect(matchLocalIndexScore("deepseek-ai/DeepSeek-V4.1-Flash-1214", realMap)?.localIndex).toBe(83.4);
    expect(matchLocalIndexScore("unsloth/NemoChonk-Nano-95B-A7B-Preview-GGUF", realMap)?.localIndex).toBe(66);
  });
});
