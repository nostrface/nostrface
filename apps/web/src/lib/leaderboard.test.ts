import { describe, expect, it } from "vitest";
import { classifyHealth, type ParsedModelEvent, type ParsedSeedingStatus } from "@nostrface/core";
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

function row(
  pubkey: string,
  sizeGb: number,
  seeders: number,
  ageDays = 2,
  infoHashHex = `${pubkey.slice(0, 8)}${String(Math.round(sizeGb)).padStart(8, "0")}${"a".repeat(24)}`.slice(0, 40),
) {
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
    infoHashHex,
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

  it("blocks duplicate kind:2003 farming and credits kind:2005 seed-status guardians up to tracker seeder slots", () => {
    const sharedHash = "f".repeat(40);
    const deadHash = "0".repeat(40);
    const rows = [
      row(INDEXER_PK, 100, 2, 5, sharedHash),
      row(TESKE_PK, 100, 2, 4, sharedHash),
      row(TESKE_PK, 100, 2, 3, sharedHash), // self-duplicate
      row(POPULAR_PK, 100, 2, 1, sharedHash), // later copycat re-publish
      row(INDEXER_PK, 80, 0, 2, deadHash), // 0 tracker seeders
    ];

    const mkStatus = (pubkey: string, infoHashHex: string, createdAt: number): ParsedSeedingStatus => ({
      event: {
        id: `${pubkey.slice(0, 8)}-${infoHashHex.slice(0, 8)}`,
        pubkey,
        created_at: createdAt,
        kind: 2005,
        tags: [["x", infoHashHex], ["t", "lab/model"]],
        content: "",
        sig: "sig",
      },
      infoHashHex,
      modelId: "lab/model",
      note: "",
      slices: [],
    });

    const GUARDIAN_A = "aa11000000000000000000000000000000000000000000000000000000000001";
    const GUARDIAN_B = "bb22000000000000000000000000000000000000000000000000000000000002";
    const FAKE_SEEDER = "cc33000000000000000000000000000000000000000000000000000000000003";

    const res = computeGuardianLeaderboard(rows, {
      tab: "rescuers",
      window: "30d",
      nowSec: NOW,
      seedingStatuses: [
        mkStatus(RESCUER_PK, sharedHash, NOW - 3600), // slot 1
        mkStatus(GUARDIAN_A, sharedHash, NOW - 1800), // slot 2 (swarm has seeders=2)
        mkStatus(GUARDIAN_B, sharedHash, NOW - 900), // exceeds seeders=2 cap -> not credited
        mkStatus(FAKE_SEEDER, deadHash, NOW - 600), // dead swarm (seeders=0) -> not credited
      ],
    });

    const teske = res.community.find((c) => c.pubkey === TESKE_PK);
    expect(teske?.archives).toBe(1); // duplicate kind:2003 collapsed to 1
    expect(res.community.find((c) => c.pubkey === POPULAR_PK)).toBeUndefined(); // copycat blocked
    expect(res.community.find((c) => c.pubkey === RESCUER_PK)?.rescueScore).toBeGreaterThan(0);
    expect(res.community.find((c) => c.pubkey === GUARDIAN_A)?.rescueScore).toBeGreaterThan(0);
    expect(res.community.find((c) => c.pubkey === GUARDIAN_B)).toBeUndefined();
    expect(res.community.find((c) => c.pubkey === FAKE_SEEDER)).toBeUndefined();
  });
});
