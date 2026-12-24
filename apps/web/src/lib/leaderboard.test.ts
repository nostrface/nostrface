import { describe, expect, it } from "vitest";
import { classifyHealth, type ParsedModelEvent } from "@nostrface/core";
import {
  computeGuardianLeaderboard,
  OFFICIAL_INDEXER_PUBKEYS,
  rarityWeight,
  swarmRescuePoints,
} from "./leaderboard";
import type { ModelHealth } from "./health";

const INDEXER_PK = [...OFFICIAL_INDEXER_PUBKEYS][0];
const TESKE_PK = "60fe3cd100000000000000000000000000000000000000000000000000a6e978";
const RESCUER_PK = "17aff64d000000000000000000000000000000000000000000000000000d771c";
const POPULAR_PK = "9b5f1bb300000000000000000000000000000000000000000000000000ca1af9";

const NOW = 1_798_000_000;

function row(pubkey: string, sizeGb: number, seeders: number, ageDays = 2) {
  const m: ParsedModelEvent = {
    event: {
      id: `${pubkey.slice(0, 8)}-${sizeGb}-${seeders}-${ageDays}`,
      pubkey,
      created_at: NOW - ageDays * 86400,
      kind: 2003,
      tags: [],
      content: "",
      sig: "sig",
    },
    type: "model",
    infoHashHex: "a".repeat(40),
    modelId: "lab/model",
    title: "Model",
    files: [],
    totalSize: Math.round(sizeGb * 1_000_000_000),
    trackers: [],
    webSeeds: [],
    webSeedEntries: [],
    formats: [],
    ipfsCids: [],
    categories: [],
    description: "",
  };
  const health: ModelHealth = {
    seeders,
    leechers: 0,
    completed: 0,
    health: classifyHealth(seeders),
    source: "trusted",
    scrapedAt: NOW,
    reporter: INDEXER_PK,
    trackers: [],
  };
  return { m, health };
}

describe("Guardian leaderboard scoring", () => {
  it("applies rarity multipliers and zeroes dead swarms", () => {
    expect(rarityWeight(0)).toBe(0);
    expect(rarityWeight(1)).toBe(5);
    expect(rarityWeight(2)).toBe(3);
    expect(rarityWeight(3)).toBe(1.5);
    expect(rarityWeight(10)).toBe(0.5);
    expect(swarmRescuePoints(100e9, 0)).toBe(0);
    expect(swarmRescuePoints(100e9, 1)).toBeGreaterThan(swarmRescuePoints(100e9, 10));
  });

  it("separates the official indexer so community labs win Community #1", () => {
    const rows = [
      row(INDEXER_PK, 400_000, 5),
      row(TESKE_PK, 194, 1), // endangered sole seeder -> high rescue score
      row(POPULAR_PK, 500, 12), // big disk, saturated swarm -> lower rescue score
      row(RESCUER_PK, 25, 2, 45), // older than 30d
    ];

    const res30 = computeGuardianLeaderboard(rows, { tab: "rescuers", window: "30d", nowSec: NOW });
    expect(res30.indexer?.pubkey).toBe(INDEXER_PK);
    expect(res30.community[0]?.pubkey).toBe(TESKE_PK);
    expect(res30.community.some((c) => c.pubkey === RESCUER_PK)).toBe(false);

    const disk30 = computeGuardianLeaderboard(rows, { tab: "disk", window: "30d", nowSec: NOW });
    expect(disk30.community[0]?.pubkey).toBe(POPULAR_PK);

    const allRes = computeGuardianLeaderboard(rows, { tab: "rescuers", window: "all", nowSec: NOW });
    expect(allRes.community.some((c) => c.pubkey === RESCUER_PK)).toBe(true);
  });
});
