import { describe, expect, it } from "vitest";
import { finalizeEvent, generateSecretKey, getPublicKey, type Event as NostrEvent } from "nostr-tools/pure";
import {
  NAMED_NSITE_KIND,
  PILOT_SPACES,
  bestEvalVariantForBudget,
  formatLocalIndexTooltip,
  isValidNsiteDTag,
  loadLocalLeaderboardIndex,
  matchLocalIndexScore,
  namedNsiteUrl,
  parseLocalLeaderboardIndex,
  parseSpaceEvent,
  pubkeyHexToBase36,
  resolveSpacesWithClaimHandoff,
  type ResolvedSpace,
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

  it("parses OpenEvals Index v0.3 automationBench (ab), hidden_rows quants, and guards minMemoryGb against damaged quants", () => {
    const v03 = parseLocalLeaderboardIndex(
      {
        rows: [
          {
            model: "DeepSeek-V4.1-Flash UD-Q2_K_XL (llama.cpp, max)",
            base_model: "DeepSeek-V4.1-Flash",
            deepswe: 78.6,
            tb21: 85.6,
            ab: 62.1,
            index: 75.43,
            rank: 3,
          },
          {
            model: "Muse-Glimmer-1.5-30B Ora 2.5bpw v2 (llama.cpp, xhigh)",
            base_model: "Muse-Glimmer-1.5-30B",
            deepswe: 71.0,
            tb21: 81.0,
            ab: 52.8,
            index: 68.27,
            rank: 10,
          },
          {
            model: "GLM-5.4 MXFP8 (API, max)",
            base_model: "GLM-5.4",
            deepswe: 60.0,
            tb21: 77.3,
            ab: 56.0,
            index: 64.43,
            rank: 15,
          },
        ],
        hidden_rows: [
          {
            model: "DeepSeek-V4.1-Flash FP8 (vLLM, max)",
            base_model: "DeepSeek-V4.1-Flash",
            deepswe: 79.1,
            tb21: 86.4,
            ab: 63.0,
            index: 76.17,
            hidden_level: "filter",
            hidden_label: "tied with a smaller quant",
            hidden_reason: "Tied with UD-Q2_K_XL",
          },
          {
            model: "DeepSeek-V4.1-Flash IQ1_XXS (llama.cpp, max)",
            base_model: "DeepSeek-V4.1-Flash",
            deepswe: 4.0,
            tb21: 12.0,
            ab: 5.0,
            index: 7.0,
            min_vram_gb: 9.5,
            hidden_level: "filter",
            hidden_label: "far below the Q2_K_XL",
            hidden_reason: "Lower-scoring smaller quant with signs of quantization damage",
          },
          {
            model: "Qwen4 ThinkingCap FP8 (vLLM, high)",
            base_model: "Qwen4-35B-A3B",
            deepswe: 51.2,
            tb21: 69.1,
            ab: 52.0,
            index: 57.43,
            hidden_level: "filter",
            hidden_label: "tied with a smaller quant",
          },
          {
            model: "GigaChat4-37B-A4B Q8_0 (llama.cpp)",
            index: 20.0,
            hidden_level: "removed",
          },
        ],
      },
      "nsite_blossom",
      {
        rows: [
          {
            model: "DeepSeek-V4.1-Flash UD-Q2_K_XL (llama.cpp, max)",
            base_model: "DeepSeek-V4.1-Flash",
            quant: "UD-Q2_K_XL",
            min_vram_gb: 24.5,
          },
        ],
      },
    );

    const dsBase = matchLocalIndexScore("deepseek-ai/DeepSeek-V4.1-Flash", v03);
    expect(dsBase?.localIndex).toBe(75.4); // ranked row stays headline base score
    expect(dsBase?.automationBench).toBe(62.1);
    expect(formatLocalIndexTooltip(dsBase!)).toContain("AB 62.1");
    // Damaged IQ1_XXS (9.5 GB) must NOT lower healthy minMemoryGb (24.5 GB)
    expect(dsBase?.minMemoryGb).toBe(24.5);

    // Exact FP8 quant lookup recovers its score from hidden_rows ("filter")
    const dsFp8 = matchLocalIndexScore("deepseek-ai/DeepSeek-V4.1-Flash-FP8", v03);
    expect(dsFp8?.localIndex).toBe(76.2);

    // Model present only in hidden_rows ("filter") is matched, while "removed" is excluded
    expect(matchLocalIndexScore("org/Qwen4-ThinkingCap-FP8", v03)?.localIndex).toBe(57.4);
    expect(matchLocalIndexScore("ai-sage/GigaChat4-37B-A4B", v03)).toBeNull();

    // Ora 2.5bpw v2 & MXFP8 quant suffixes strip cleanly to match base repos
    expect(matchLocalIndexScore("meta-models/Muse-Glimmer-1.5-30B", v03)?.localIndex).toBe(68.3);
    expect(matchLocalIndexScore("zai-org/GLM-5.4", v03)?.localIndex).toBe(64.4);
  });

  it("loads Blossom index.json & results.json first with SHA-256 verification and rejects tampered blobs", async () => {
    const idxPayload = JSON.stringify({
      rows: [{ model: "Qwen/Qwen3-8B", index: 61.2, deepswe: 55.0, tb21: 68.0, ab: 60.6 }],
    });
    const resPayload = JSON.stringify({
      rows: [{ model: "Qwen/Qwen3-8B", base_model: "Qwen3-8B", quant: "Q4_K_M", min_vram_gb: 6.4 }],
    });
    const shaHex = async (s: string) => {
      const buf = new TextEncoder().encode(s);
      const d = await crypto.subtle.digest("SHA-256", buf);
      return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
    };
    const idxSha = await shaHex(idxPayload);
    const resSha = await shaHex(resPayload);

    const mockSpace: ResolvedSpace = {
      key: "hf:openevals/local-llm-leaderboard",
      repoId: "OpenEvals/local-llm-leaderboard",
      org: "OpenEvals",
      dTag: "local-llm-lb",
      title: "Local LLM Leaderboard",
      description: PILOT_SPACES[0].description,
      status: "mirrored",
      activeEvent: null,
      mirrorFallback: null,
      nsiteUrl: "https://example.nsite.lol/",
      hfUrl: PILOT_SPACES[0].hfUrl,
      files: [
        { path: "/index.json", sha256: idxSha },
        { path: "/results.json", sha256: resSha },
      ],
      highlightFiles: ["index.json"],
      lastModified: "2027-01-01T22:34:04Z",
      servers: ["https://blossom.primal.net"],
    };

    const okMap = await loadLocalLeaderboardIndex(null, {
      skipCache: true,
      resolveSpaceImpl: async () => mockSpace,
      fetchImpl: (async (url: string | URL | Request) => {
        const u = String(url);
        if (u.endsWith(idxSha)) return new Response(idxPayload, { status: 200 });
        if (u.endsWith(resSha)) return new Response(resPayload, { status: 200 });
        return new Response("not found", { status: 404 });
      }) as typeof fetch,
    });
    const hit = matchLocalIndexScore("Qwen/Qwen3-8B", okMap);
    expect(hit?.source).toBe("nsite_blossom");
    expect(hit?.localIndex).toBe(61.2);
    expect(hit?.automationBench).toBe(60.6);

    // Tampered Blossom payload fails SHA-256 verification and safely falls back
    const tamperedMap = await loadLocalLeaderboardIndex(null, {
      skipCache: true,
      resolveSpaceImpl: async () => mockSpace,
      fetchImpl: (async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes("blossom.primal.net")) {
          return new Response(JSON.stringify({ rows: [{ model: "Qwen/Qwen3-8B", index: 99.9 }] }), { status: 200 });
        }
        return new Response("offline", { status: 503 });
      }) as typeof fetch,
    });
    expect(tamperedMap.size).toBe(0);
  });
});
