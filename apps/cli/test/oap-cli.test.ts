import { describe, expect, it } from "vitest";
import { generateSecretKey } from "nostr-tools";
import { createModelEvent, parseModelEvent } from "@nostrface/core/node";
import { filterEligibleEvents } from "../src/cross-seed.js";
import { selectModelEvent } from "../src/download.js";
import { nameCandidates } from "../src/seed.js";

const GOLDEN_2_LEAF_FILES = [
  {
    name: "a.txt",
    size: 5,
    sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
  },
  {
    name: "a/b",
    size: 16385,
    sha256: "39061532d423f2d385027b9d40fc07e2bedf7bf3151e8f8bdd5ff005cd5136d1",
  },
];
const GOLDEN_2_LEAF_OAP_ID =
  "oap:tree:sha256:af27def061b9446adbaf37af63fd72649c1fa5d07f0281c66899efd315445f6b";

describe("CLI OAP Content ID resolution & seeding guards", () => {
  it("selectModelEvent matches both canonical modelId and OAP v0.5 content ID", () => {
    const sk = generateSecretKey();
    const ev = createModelEvent(
      {
        title: "unsloth/Qwen4-35B-A3B-GGUF",
        modelId: "unsloth/Qwen4-35B-A3B-GGUF",
        infoHashHex: "74315edc8eadb7c1473b4d10134190175f932a36",
        infoHashV2Hex: "d0ec013e7d72f63c5e181f81e1d0defffdb2a0343fb1d72621c678af412d0815",
        revision: "3ef64303abd0e81681d257437fc35d1ab0d49519",
        files: GOLDEN_2_LEAF_FILES,
      },
      sk,
    );
    const parsed = parseModelEvent(ev)!;
    expect(parsed.oapContentId).toBe(GOLDEN_2_LEAF_OAP_ID);

    const byId = selectModelEvent([parsed], { modelId: "unsloth/Qwen4-35B-A3B-GGUF" });
    expect(byId.selected?.modelId).toBe("unsloth/Qwen4-35B-A3B-GGUF");

    const byOap = selectModelEvent([parsed], { modelId: GOLDEN_2_LEAF_OAP_ID.toUpperCase() });
    expect(byOap.selected?.modelId).toBe("unsloth/Qwen4-35B-A3B-GGUF");
    expect(byOap.selected?.oapContentId).toBe(GOLDEN_2_LEAF_OAP_ID);

    // seed nameCandidates never emits slash-containing BEP-52 info.name strings
    const names = nameCandidates("/tmp/qwen-dir", parsed);
    expect(names[0]).toBe("unsloth--Qwen4-35B-A3B-GGUF@3ef64303abd0");
    expect(names.every((n) => !n.includes("/"))).toBe(true);
  });

  it("cross-seed filterEligibleEvents matches OAP Content ID and skips truncated compacted events", () => {
    const sk = generateSecretKey();
    const fullEv = parseModelEvent(
      createModelEvent(
        {
          title: "unsloth/Qwen4-35B-A3B-GGUF",
          modelId: "unsloth/Qwen4-35B-A3B-GGUF",
          infoHashHex: "74315edc8eadb7c1473b4d10134190175f932a36",
          totalSize: 16390,
          files: GOLDEN_2_LEAF_FILES,
        },
        sk,
      ),
    )!;
    const compactedEv = parseModelEvent(
      createModelEvent(
        {
          title: "HuggingFaceFW/fineweb-huge",
          modelId: "HuggingFaceFW/fineweb-huge",
          infoHashHex: "1111111111111111111111111111111111111111",
          totalSize: 5_000_000_000, // full dataset > inline compacted files
          oapContentId: "oap:tree:sha256:" + "a".repeat(64),
          files: [GOLDEN_2_LEAF_FILES[0]],
        },
        sk,
      ),
    )!;

    expect(selectModelEvent([compactedEv], {
      modelId: compactedEv.claimedOapContentId!,
    }).selected).toBeNull();
    const allEligible = filterEligibleEvents([fullEv, compactedEv]);
    expect(allEligible).toHaveLength(1);
    expect(allEligible[0].modelId).toBe("unsloth/Qwen4-35B-A3B-GGUF");

    const filteredByOap = filterEligibleEvents([fullEv, compactedEv], {
      filter: GOLDEN_2_LEAF_OAP_ID,
    });
    expect(filteredByOap).toHaveLength(1);
    expect(filteredByOap[0].oapContentId).toBe(GOLDEN_2_LEAF_OAP_ID);
  });
});
