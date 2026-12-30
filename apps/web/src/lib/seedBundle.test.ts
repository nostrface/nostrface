import { describe, expect, it } from "vitest";
import {
  allocateVolunteerSlice,
  buildVolunteerSetupZip,
  buildZipArchive,
  type VolunteerCandidate,
} from "./seedBundle";

function makeItem(i: number, overrides: Partial<VolunteerCandidate> = {}): VolunteerCandidate {
  const hash = i.toString(16).padStart(40, "a");
  return {
    infoHashHex: hash,
    modelId: `org/model-${i}`,
    title: `Model ${i}`,
    type: "model",
    totalSize: 5_000_000_000, // 5 GB
    seeders: 1,
    leechers: 0,
    createdAt: 1_700_000_000 + i,
    magnetUri: `magnet:?xt=urn:btih:${hash}&dn=model-${i}`,
    ...overrides,
  };
}

describe("allocateVolunteerSlice", () => {
  it("respects disk budget and computes category mix", () => {
    const items = [
      makeItem(1, { totalSize: 10_000_000_000, seeders: 1 }),
      makeItem(2, { totalSize: 8_000_000_000, seeders: 0 }),
      makeItem(3, { totalSize: 6_000_000_000, type: "dataset", seeders: 1 }),
      makeItem(4, { totalSize: 120_000_000_000, seeders: 1 }), // oversized for 25 GB
    ];
    const plan = allocateVolunteerSlice(items, {
      budgetBytes: 25_000_000_000,
      scope: "endangered",
      seed: 42,
    });
    expect(plan.used).toBeLessThanOrEqual(25_000_000_000);
    expect(plan.selected.length).toBe(3);
    expect(plan.oversizedFlagships).toBe(1);
    expect(plan.categories.reduce((s, c) => s + c.bytes, 0)).toBe(plan.used);
  });

  it("spreads slices across different seeds (anti-herd)", () => {
    const items = Array.from({ length: 40 }, (_, i) =>
      makeItem(i + 1, { totalSize: 5_000_000_000, seeders: 1 }),
    );
    const p1 = allocateVolunteerSlice(items, { budgetBytes: 25_000_000_000, scope: "endangered", seed: 101 });
    const p2 = allocateVolunteerSlice(items, { budgetBytes: 25_000_000_000, scope: "endangered", seed: 99999 });
    expect(p1.selected.length).toBe(5);
    expect(p2.selected.length).toBe(5);
    const overlap = p1.selected.filter((x) => p2.selectedHashes.has(x.infoHashHex)).length;
    expect(overlap).toBeLessThan(5);
  });
});

describe("buildZipArchive & buildVolunteerSetupZip", () => {
  it("produces a valid PKZIP archive with local headers, central dir, and EOCD", () => {
    const zip = buildZipArchive([
      { name: "hello.txt", content: "hello world" },
      { name: "run.sh", content: "#!/bin/sh\necho hi\n", executable: true },
    ]);
    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    expect(dv.getUint32(0, true)).toBe(0x04034b50); // local file header sig
    expect(dv.getUint32(zip.byteLength - 22, true)).toBe(0x06054b50); // EOCD sig
    expect(dv.getUint16(zip.byteLength - 12, true)).toBe(2); // total entries
  });

  it("allocates sparse partial-piece slices of oversized frontier models when enabled", () => {
    const items = [
      makeItem(1, { totalSize: 476_000_000_000, seeders: 1 }), // 476 GB flagship
      makeItem(2, { totalSize: 10_000_000_000, seeders: 1 }),
    ];
    const plan = allocateVolunteerSlice(items, {
      budgetBytes: 25_000_000_000,
      scope: "endangered",
      seed: 7,
      includePartialSlices: true,
    });
    expect(plan.pieceSliceCount).toBe(1);
    expect(plan.used).toBeLessThanOrEqual(25_000_000_000);
    const slice = plan.assignments.find((a) => a.mode === "piece-slice");
    expect(slice).toBeDefined();
    expect(slice!.assignedBytes).toBeGreaterThanOrEqual(4_000_000_000);
    expect(slice!.assignedBytes).toBeLessThan(25_000_000_000);
  });

  it("bundles README, volunteer.py, magnets.txt, pledge-plan.json, and launchers", () => {
    const items = [makeItem(1), makeItem(2)];
    const zip = buildVolunteerSetupZip({
      budgetLabel: "25 GB",
      cliArg: "25G",
      uploadCap: "5M",
      scope: "endangered",
      items,
      relays: ["wss://relay.nostrface.co"],
    });
    const text = new TextDecoder("latin1").decode(zip);
    expect(text).toContain("README.txt");
    expect(text).toContain("volunteer.py");
    expect(text).toContain("# /// script");
    expect(text).toContain("storage_mode_sparse");
    expect(text).toContain("magnets.txt");
    expect(text).toContain("pledge-plan.json");
    expect(text).toContain("start-seeding.sh");
    expect(text).toContain("start-seeding.ps1");
    expect(text).toContain(items[0].magnetUri);
  });
});
