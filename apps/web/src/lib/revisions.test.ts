import { describe, expect, it } from "vitest";
import type { ParsedModelEvent } from "@nostrface/core";
import { buildRevisionHistory, findRevision } from "./revisions";

function fakeModel(overrides: {
  id: string;
  infoHashHex: string;
  revision?: string;
  createdAt: number;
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
    files: [],
    event: {
      id: overrides.id,
      pubkey: "a".repeat(64),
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
