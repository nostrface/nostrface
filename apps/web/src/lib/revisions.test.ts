import { describe, expect, it } from "vitest";
import type { ParsedModelEvent } from "@nostrface/core";
import { buildRevisionHistory, findRevision } from "./revisions";
import { rankModelPublishers } from "./publishers";

function fakeModel(overrides: {
  id: string;
  infoHashHex: string;
  revision?: string;
  createdAt: number;
  pubkey?: string;
}): ParsedModelEvent {
  return {
    modelId: "org/demo",
    title: "Demo",
    type: "model",
    infoHashHex: overrides.infoHashHex,
    revision: overrides.revision,
    totalSize: 1000,
    formats: ["gguf"],
    trackers: [],
    webSeeds: [],
    files: [{ path: "weights.parquet", size: 1000, sha256: "f".repeat(64) }],
    event: {
      id: overrides.id,
      pubkey: overrides.pubkey ?? "a".repeat(64),
      created_at: overrides.createdAt,
      kind: 2003,
      tags: [],
      content: "",
      sig: "b".repeat(128),
    },
  } as unknown as ParsedModelEvent;
}

describe("revisions", () => {
  it("groups by commit revision, orders newest-first, and marks Genesis & Latest", () => {
    const genesis = fakeModel({
      id: "e1",
      infoHashHex: "1111111111111111111111111111111111111111",
      revision: "aaaa1111bbbb2222",
      createdAt: 1000,
    });
    const dupGenesis = fakeModel({
      id: "e2",
      infoHashHex: "1111111111111111111111111111111111111111",
      revision: "aaaa1111bbbb2222",
      createdAt: 1100,
    });
    const latest = fakeModel({
      id: "e3",
      infoHashHex: "2222222222222222222222222222222222222222",
      revision: "cccc3333dddd4444",
      createdAt: 2000,
    });

    const history = buildRevisionHistory([genesis, dupGenesis, latest]);
    expect(history).toHaveLength(2);
    expect(history[0].key).toBe("cccc3333dddd4444");
    expect(history[0].isLatest).toBe(true);
    expect(history[0].isGenesis).toBe(false);
    expect(history[1].key).toBe("aaaa1111bbbb2222");
    expect(history[1].isGenesis).toBe(true);
    expect(history[1].isLatest).toBe(false);
    expect(history[1].firstSeenAt).toBe(1000);
    expect(history[1].model.event.id).toBe("e2");
  });

  it("keeps commit-pinned archives ahead of newer unpinned mirror imports", () => {
    const officialPinned = fakeModel({
      id: "e-pinned",
      infoHashHex: "723e00c21171ca1800199e2d10f8721e302e7c54",
      revision: "1a851ce62f70c4f3193689efd18176f191c09670",
      createdAt: 1000,
      pubkey: "a".repeat(64),
    });
    const unpinnedMirror = fakeModel({
      id: "e-unpinned",
      infoHashHex: "eead0bdaee31b703a45649811963d262b5017b40",
      revision: undefined,
      createdAt: 5000,
      pubkey: "c".repeat(64),
    });

    const history = buildRevisionHistory([unpinnedMirror, officialPinned], {
      isTrusted: () => true,
    });
    expect(history).toHaveLength(2);
    expect(history[0].key).toBe("1a851ce62f70c4f3193689efd18176f191c09670");
    expect(history[0].hasPinnedRevision).toBe(true);
    expect(history[0].isLatest).toBe(true);
    expect(history[0].isGenesis).toBe(true);
    expect(history[1].hasPinnedRevision).toBe(false);
    expect(history[1].isLatest).toBe(false);

    const ranked = rankModelPublishers([unpinnedMirror, officialPinned], {
      isTrusted: () => true,
    });
    expect(ranked?.primary.model.event.id).toBe("e-pinned");
  });

  it("prefers trusted publishers within the same revision key", () => {
    const trusted = fakeModel({
      id: "e-trusted",
      infoHashHex: "1111111111111111111111111111111111111111",
      revision: "1a851ce62f70c4f3193689efd18176f191c09670",
      createdAt: 1000,
      pubkey: "a".repeat(64),
    });
    const untrustedLater = fakeModel({
      id: "e-untrusted",
      infoHashHex: "1111111111111111111111111111111111111111",
      revision: "1a851ce62f70c4f3193689efd18176f191c09670",
      createdAt: 9000,
      pubkey: "d".repeat(64),
    });

    const history = buildRevisionHistory([trusted, untrustedLater], {
      isTrusted: (pk) => pk === "a".repeat(64),
    });
    expect(history).toHaveLength(1);
    expect(history[0].model.event.id).toBe("e-trusted");
  });

  it("resolves ?rev= by commit SHA prefix or infoHashHex prefix", () => {
    const rev1 = fakeModel({
      id: "e1",
      infoHashHex: "deadbeef00000000000000000000000000000001",
      revision: "1234567890abcdef",
      createdAt: 1000,
    });
    const history = buildRevisionHistory([rev1]);
    expect(findRevision(history, "12345678")?.model.event.id).toBe("e1");
    expect(findRevision(history, "deadbeef")?.model.event.id).toBe("e1");
    expect(findRevision(history, "ffffffff")).toBeNull();
  });
});
