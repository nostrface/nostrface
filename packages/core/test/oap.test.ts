import { createOapArchiveEvents } from "../src/oap-records.js";
import { describe, it, expect } from "vitest";
import { finalizeEvent, generateSecretKey, verifyEvent } from "nostr-tools";
import {
  OAP_LEGACY_MANIFEST_EVENT_KIND,
  OAP_LOCATION_EVENT_KIND,
  OAP_MANIFEST_EVENT_KIND,
  compareOapPathsComponentWise,
  computeOapTreeSha256,
  shouldExcludeOapPath,
} from "../src/oap.js";
import { buildModelTags, createModelEvent, parseModelEvent, MODEL_EVENT_KIND } from "../src/nip35.js";
import * as browserEntry from "../src/index.js";
import * as nodeEntry from "../src/node.js";

// Golden OAP v0.5 Canonical Packing v1.1 conformance vectors (suite 02-packing-v1.1)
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

const GOLDEN_3_LEAF_FILES = [
  {
    name: "a.txt",
    size: 9,
    sha256: "b3c3d22f7378b7f5de4f0be46a4f3b0e9c6f268c717937f89250dbe8b477033c",
  },
  {
    name: ".gitattributes",
    size: 50,
    sha256: "ee05350c7fda0af4da116020dd7b976d731de3beed4f5e717d5bcc95ead24550",
  },
  {
    name: "a/b",
    size: 22,
    sha256: "54594381c6a76ff45d5aeb03792fe3c7b0507d6495797e739aaa68f6665fd902",
  },
];

describe("OAP v0.5 tree identity & Kind 3420 / 33420 dual-emission", () => {
  it("matches the OAP v0.5 golden 2-leaf component-sorted Merkle root", () => {
    expect(compareOapPathsComponentWise("a/b", "a.txt")).toBeLessThan(0);
    expect(computeOapTreeSha256(GOLDEN_2_LEAF_FILES)).toBe(GOLDEN_2_LEAF_OAP_ID);
  });

  it("preserves .gitattributes, excludes v1.1 junk paths, and promotes odd leaves unchanged", () => {
    expect(shouldExcludeOapPath(".gitattributes")).toBe(false);
    expect(shouldExcludeOapPath(".pad/1-245759")).toBe(true);
    expect(shouldExcludeOapPath(".git/config")).toBe(true);
    expect(shouldExcludeOapPath("weights/model.gguf.part")).toBe(true);
    expect(shouldExcludeOapPath(".DS_Store")).toBe(true);

    // Excluded files are ignored without requiring sha256
    const withJunk = [
      ...GOLDEN_2_LEAF_FILES,
      { name: ".pad/1-245759", size: 245759 },
      { name: ".DS_Store", size: 6148 },
    ];
    expect(computeOapTreeSha256(withJunk)).toBe(GOLDEN_2_LEAF_OAP_ID);

    const id3 = computeOapTreeSha256(GOLDEN_3_LEAF_FILES);
    expect(id3).toBe(
      "oap:tree:sha256:730937e768d2918b7cd3f372cffecf1573597c2878599704b34711d280f7febf",
    );
  });

  it("returns null when any eligible file lacks sha256 or paths are invalid/duplicated", () => {
    expect(
      computeOapTreeSha256([
        ...GOLDEN_2_LEAF_FILES,
        { name: "README.md", size: 128 },
      ]),
    ).toBeNull();
    expect(
      computeOapTreeSha256([
        { name: "../escape.bin", size: 10, sha256: "a".repeat(64) },
      ]),
    ).toBeNull();
    expect(
      computeOapTreeSha256([
        GOLDEN_2_LEAF_FILES[0],
        GOLDEN_2_LEAF_FILES[0],
      ]),
    ).toBeNull();
  });

  it("emits additive ['i', 'oap:tree:sha256:<hex>'] in buildModelTags and synthesizes oapContentId on legacy kind:2003 events", () => {
    const sk = generateSecretKey();
    const v1 = "74315edc8eadb7c1473b4d10134190175f932a36";
    const v2 = "d0ec013e7d72f63c5e181f81e1d0defffdb2a0343fb1d72621c678af412d0815";

    const tags = buildModelTags({
      title: "unsloth/Qwen4-35B-A3B-GGUF",
      modelId: "unsloth/Qwen4-35B-A3B-GGUF",
      infoHashHex: v1,
      infoHashV2Hex: v2,
      files: GOLDEN_2_LEAF_FILES,
    });
    const iTags = tags.filter((t) => t[0] === "i").map((t) => t[1]);
    expect(iTags).toEqual([`btmh:1220${v2}`, GOLDEN_2_LEAF_OAP_ID]);

    const ev = createModelEvent(
      {
        title: "unsloth/Qwen4-35B-A3B-GGUF",
        modelId: "unsloth/Qwen4-35B-A3B-GGUF",
        infoHashHex: v1,
        infoHashV2Hex: v2,
        files: GOLDEN_2_LEAF_FILES,
      },
      sk,
    );
    const parsed = parseModelEvent(ev)!;
    expect(parsed.oapContentId).toBe(GOLDEN_2_LEAF_OAP_ID);

    // Legacy kind:2003 event without explicit ["i", "oap:..."] tag derives oapContentId automatically
    const legacy = finalizeEvent(
      {
        kind: MODEL_EVENT_KIND,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ["title", "Legacy Archive"],
          ["d", "org/legacy"],
          ["x", v1],
          ["file", "a.txt", "5"],
          ["sha256", "a.txt", GOLDEN_2_LEAF_FILES[0].sha256],
          ["file", "a/b", "16385"],
          ["sha256", "a/b", GOLDEN_2_LEAF_FILES[1].sha256],
        ],
        content: "",
      },
      sk,
    );
    expect(parseModelEvent(legacy)!.oapContentId).toBe(GOLDEN_2_LEAF_OAP_ID);

    // Compacted >440 KiB event with explicit oapContentId override preserves full-tree OAP ID
    const compacted = createModelEvent(
      {
        title: "org/compacted-dataset",
        modelId: "org/compacted-dataset",
        infoHashHex: v1,
        infoHashV2Hex: v2,
        totalSize: 16390,
        oapContentId: GOLDEN_2_LEAF_OAP_ID,
        files: [GOLDEN_2_LEAF_FILES[0]],
      },
      sk,
    );
    expect(parseModelEvent(compacted)!.oapContentId).toBeUndefined();
    expect(parseModelEvent(compacted)!.claimedOapContentId).toBe(GOLDEN_2_LEAF_OAP_ID);

    const falseId = "oap:tree:sha256:" + "1".repeat(64);
    const conflicting = finalizeEvent({
      kind: MODEL_EVENT_KIND, content: "", created_at: 1735689600,
      tags: [...legacy.tags, ["i", falseId]],
    }, sk);
    expect(parseModelEvent(conflicting)).toMatchObject({
      claimedOapContentId: falseId, oapContentId: GOLDEN_2_LEAF_OAP_ID,
    });

    // Legacy truncated kind:2003 event (declared size > sum of inline files, no explicit oap tag)
    // leaves oapContentId unresolved per oap.nostrface@0.1 §2.
    const legacyTruncated = finalizeEvent(
      {
        kind: MODEL_EVENT_KIND,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ["title", "Truncated Dataset"],
          ["d", "org/truncated"],
          ["x", v1],
          ["size", "16390"],
          ["file", "a.txt", "5"],
          ["sha256", "a.txt", GOLDEN_2_LEAF_FILES[0].sha256],
        ],
        content: "",
      },
      sk,
    );
    expect(parseModelEvent(legacyTruncated)!.oapContentId).toBeUndefined();
  });

  // These deterministic IDs were independently checked with oap-go VerifyGenesis,
  // VerifyManifest, VerifyLocation and VerifyDetachedTree.
  const archive = {
    files: GOLDEN_2_LEAF_FILES.slice(0, 1),
    contentId: computeOapTreeSha256(GOLDEN_2_LEAF_FILES.slice(0, 1))!,
    endpoints: [{ transport: "bittorrent" as const }],
    logicalItemId: "oap-item:ai:test/foo", title: "Test", createdAt: 1735689600,
  };
  it.each([
    [0, "03eaa8a57704721a254b011e23b1019c9a5167373483b2f067d7f1eec4bd6f73"],
    [9999, "d21e9ea6a69cdabdfda2942b8533c3a93dd9fd0876f9a978622e116eabacd5e1"],
  ] as const)("signs native records at inline limit %i", (inlineLimit, digest) => {
    const records = createOapArchiveEvents({
      ...archive, inlineLimit, treeBaseUrl: "https://example.org/trees",
    }, new Uint8Array(32).fill(1));
    const { keysetEvent, manifestEvent, locationEvent, detachedTree } = records;
    const pub = "oap-pub:blake3:2ad4b1613d80eef9c58efe5e5af3c0cd724b145392b1b17e563ebfa315e05166";
    for (const event of [keysetEvent, manifestEvent, locationEvent]) {
      expect(verifyEvent(event)).toBe(true);
      expect(JSON.parse(event.content).signatures[0].sig).toMatch(/^[0-9a-f]{128}$/);
      expect(event.tags).toContainEqual(["p_oap", pub]);
    }
    expect(keysetEvent.kind).toBe(OAP_MANIFEST_EVENT_KIND);
    expect(manifestEvent.kind).toBe(3420);
    expect(OAP_LEGACY_MANIFEST_EVENT_KIND).toBe(13420);
    expect(manifestEvent.tags).toContainEqual(["x", digest]);
    const manifest = JSON.parse(manifestEvent.content);
    expect(manifest.manifest_id).toBe("oap-manifest:blake3:" + digest);
    expect(locationEvent.kind).toBe(OAP_LOCATION_EVENT_KIND);
    expect(locationEvent.tags).toContainEqual(["d", archive.contentId + ":" + pub]);
    expect(locationEvent.tags).toContainEqual(["expiration", "1736294400"]);
    expect(JSON.parse(locationEvent.content).manifest_id).toBe(manifest.manifest_id);
    if (!inlineLimit) {
      expect(JSON.parse(detachedTree!.json).tree_object_id).toBe(manifest.content.tree_object_id);
      expect(manifest.metadata.extensions["org.nostrface.tree"].url).toBe(detachedTree!.url);
    } else {
      expect(manifest.content.entries).toHaveLength(1);
      expect(detachedTree).toBeUndefined();
    }
  });

  it("refuses a detached manifest without a retrieval URL", () => {
    expect(() => createOapArchiveEvents({ ...archive, inlineLimit: 0 }, generateSecretKey()))
      .toThrow(/public tree directory/);
  });

  it("exports OAP helpers from both browser and node entry points", () => {
    for (const mod of [browserEntry, nodeEntry] as Record<string, unknown>[]) {
      expect(typeof mod.computeOapTreeSha256).toBe("function");
      expect(typeof mod.createOapArchiveEvents).toBe("function");
    }
  });
});
