import { afterEach, describe, expect, it, vi } from "vitest";
import { rm, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  DEFAULT_CATALOG_INDEX_URL,
  DEFAULT_STATS_URL,
  dirUsageBytes,
  parseDiskSize,
  parseStatsArchivesPayload,
  pickPledgeModels,
  runPledge,
  type StatsArchiveEntry,
} from "../src/pledge.js";
import { defaultPullDir, main } from "../src/cli.js";
import { makeFixtureDir } from "./helpers.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

describe("nf pledge", () => {
  it("parses human disk sizes cleanly", () => {
    expect(parseDiskSize("50G")).toBe(50 * 1024 ** 3);
    expect(parseDiskSize("200GB")).toBe(200 * 1024 ** 3);
    expect(parseDiskSize("1.5T")).toBe(Math.round(1.5 * 1024 ** 4));
    expect(parseDiskSize("512M")).toBe(512 * 1024 ** 2);
    expect(parseDiskSize("4096B")).toBe(4096);
    expect(() => parseDiskSize("nope")).toThrow(/invalid disk size/);
  });

  it("prioritizes active endangered swarms then high-leecher 0-seeder swarms within disk cap", () => {
    const GiB = 1024 ** 3;
    const archives: StatsArchiveEntry[] = [
      {
        modelId: "org/healthy-huge",
        infoHashHex: "1111111111111111111111111111111111111111",
        totalSize: 10 * GiB,
        seeders: 25,
        leechers: 100,
        hashesPublished: true,
      },
      {
        modelId: "org/endangered-hot",
        infoHashHex: "2222222222222222222222222222222222222222",
        totalSize: 15 * GiB,
        seeders: 1,
        leechers: 44,
        hashesPublished: true,
      },
      {
        modelId: "org/dead-hot",
        infoHashHex: "3333333333333333333333333333333333333333",
        totalSize: 12 * GiB,
        seeders: 0,
        leechers: 30,
        hashesPublished: true,
      },
      {
        modelId: "org/unverified-skip",
        infoHashHex: "4444444444444444444444444444444444444444",
        totalSize: 5 * GiB,
        seeders: 1,
        leechers: 99,
        hashesPublished: false,
      },
      {
        modelId: "org/already-seeded",
        infoHashHex: "5555555555555555555555555555555555555555",
        totalSize: 4 * GiB,
        seeders: 1,
        leechers: 80,
        hashesPublished: true,
      },
      {
        modelId: "org/too-big",
        infoHashHex: "6666666666666666666666666666666666666666",
        totalSize: 40 * GiB,
        seeders: 1,
        leechers: 60,
        hashesPublished: true,
      },
    ];

    const { picked, usedBytes } = pickPledgeModels(
      archives,
      30 * GiB,
      new Set(["org/already-seeded"]),
    );

    expect(picked.map((a) => a.modelId)).toEqual(["org/endangered-hot", "org/dead-hot"]);
    expect(usedBytes).toBe(27 * GiB);
  });

  it("deduplicates same-revision torrents and avoids false-rare rescue when sibling packing is well-seeded (#19)", () => {
    const GiB = 1024 ** 3;
    const rev = "56d4cbbb4d29f4355bab4b9a39ccb717a14ad5ad";
    const archives: StatsArchiveEntry[] = [
      // Re-packed v1.1 torrent with only 1 seeder — looks falsely rare on its own
      {
        modelId: "deepseek-ai/DeepSeek-R1",
        type: "model",
        revision: rev,
        infoHashHex: "ade4806cbece691fbbc097c564cc2e9df24d4d7b",
        totalSize: 20 * GiB,
        seeders: 1,
        leechers: 1,
        hashesPublished: true,
        createdAt: 2000,
      },
      // Older v1.0 torrent for the exact same commit with 16 seeders
      {
        modelId: "deepseek-ai/DeepSeek-R1",
        type: "model",
        revision: rev,
        infoHashHex: "31bc8e2dfef7e503b153851b98c48d3f14a3cd44",
        totalSize: 20 * GiB,
        seeders: 16,
        leechers: 17,
        hashesPublished: true,
        createdAt: 1000,
      },
      // Genuinely endangered model (2 seeders, no healthy sibling)
      {
        modelId: "org/truly-rare",
        type: "model",
        revision: "9999999999999999999999999999999999999999",
        infoHashHex: "7777777777777777777777777777777777777777",
        totalSize: 18 * GiB,
        seeders: 2,
        leechers: 5,
        hashesPublished: true,
        createdAt: 1500,
      },
    ];

    const { picked } = pickPledgeModels(archives, 25 * GiB);
    expect(picked).toHaveLength(1);
    expect(picked[0].modelId).toBe("org/truly-rare");
  });

  it("supports --dry-run planning against a mocked stats endpoint", async () => {
    const tmp = await makeFixtureDir("pledge");
    cleanups.push(() => rm(tmp, { recursive: true, force: true }));
    const modelDir = path.join(tmp, "seeded");
    const cfgPath = path.join(tmp, "seeder.json");
    await mkdir(modelDir, { recursive: true });
    await writeFile(path.join(modelDir, "existing.bin"), Buffer.alloc(1024));

    const GiB = 1024 ** 3;
    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          archives: [
            {
              modelId: "BAAI/bge-m3",
              infoHashHex: "dd37a285d8ac9b8be22ba8034ee25ba94fef8e5c",
              totalSize: 4 * GiB,
              seeders: 1,
              leechers: 12,
              hashesPublished: true,
            },
            {
              modelId: "Qwen/Qwen3-8B",
              infoHashHex: "71fc4a625b810000000000000000000000000000",
              totalSize: 16 * GiB,
              seeders: 2,
              leechers: 8,
              hashesPublished: true,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;

    let out = "";
    const code = await runPledge(
      {
        diskBudgetBytes: 10 * GiB,
        uploadLimitBytes: 5 * 1024 * 1024,
        dir: modelDir,
        configPath: cfgPath,
        relays: [],
        dryRun: true,
        yes: true,
        includeCrossSeed: false,
        fetchImpl: mockFetch,
      },
      (s) => {
        out += s;
      },
    );

    expect(code).toBe(0);
    const parsed = JSON.parse(out);
    expect(parsed.ok).toBe(true);
    expect(parsed.dryRun).toBe(true);
    expect(parsed.plannedDownloads).toHaveLength(1);
    expect(parsed.plannedDownloads[0].modelId).toBe("BAAI/bge-m3");
  });

  it("exits 0 immediately on `nf pledge --help` and `nf help pledge` with focused help", async () => {
    const chunks: string[] = [];
    const origWrite = process.stdout.write.bind(process.stdout);
    const spy = vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
      chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      return true;
    }) as typeof process.stdout.write);
    try {
      expect(await main(["--help"])).toBe(0);
      const topOut = chunks.join("");
      expect(topOut).toContain("NostrFace CLI (nf)");
      expect(topOut).toContain("Seed & Rescue:");
      for (const line of topOut.trimEnd().split("\n")) {
        expect(line.length).toBeLessThanOrEqual(80);
      }

      chunks.length = 0;
      expect(await main(["pledge", "--help"])).toBe(0);
      expect(chunks.join("")).toContain("nf pledge —");
      expect(chunks.join("")).toContain("--disk <size>");

      chunks.length = 0;
      expect(await main(["pledge", "-h"])).toBe(0);
      expect(chunks.join("")).toContain("nf pledge —");

      chunks.length = 0;
      expect(await main(["help", "pledge"])).toBe(0);
      expect(chunks.join("")).toContain("nf pledge —");
    } finally {
      spy.mockRestore();
      void origWrite;
    }
  });

  it("ignores orphaned .part files in disk usage quota and defaults `nf pull` dir to ./org/repo", async () => {
    const tmp = await makeFixtureDir("pledge-part");
    cleanups.push(() => rm(tmp, { recursive: true, force: true }));
    await mkdir(path.join(tmp, "mistral"), { recursive: true });
    await writeFile(path.join(tmp, "mistral", "config.json"), Buffer.alloc(1024));
    await writeFile(path.join(tmp, "mistral", "weights.safetensors.part"), Buffer.alloc(50_000));
    await writeFile(path.join(tmp, "mistral", "temp.incomplete"), Buffer.alloc(12_000));

    expect(await dirUsageBytes(tmp)).toBe(1024);
    expect(defaultPullDir("jondurbin/bagel-34b-v0.2")).toBe(path.join(".", "jondurbin", "bagel-34b-v0.2"));
    expect(defaultPullDir("cais/mmlu")).toBe(path.join(".", "cais", "mmlu"));
  });

  it("parses compact v2 catalog-index payloads and falls back from /api/catalog-index.json to /api/stats.json", async () => {
    const pk = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const GiB = 1024 ** 3;
    const compact = {
      v: 2,
      generatedAt: 1770000000,
      pubkeys: [pk],
      rows: [
        [
          "BAAI/bge-m3",
          null,
          0,
          "dd37a285d8ac9b8be22ba8034ee25ba94fef8e5c",
          null,
          null,
          4 * GiB,
          ["safetensors"],
          "mit",
          null,
          null,
          null,
          null,
          "main",
          0,
          0,
          1,
          12,
          null,
          1,
          12,
          50,
          1769999900,
          0,
          1769990000,
        ],
      ],
    };

    const parsed = parseStatsArchivesPayload(compact);
    expect(parsed).toEqual([
      {
        modelId: "BAAI/bge-m3",
        title: "BAAI/bge-m3",
        type: "model",
        infoHashHex: "dd37a285d8ac9b8be22ba8034ee25ba94fef8e5c",
        totalSize: 4 * GiB,
        seeders: 1,
        leechers: 12,
        hashesPublished: true,
        revision: "main",
        pubkey: pk,
      },
    ]);

    const tmp = await makeFixtureDir("pledge-v2-fallback");
    cleanups.push(() => rm(tmp, { recursive: true, force: true }));
    const requested: string[] = [];
    const mockFetch = (async (input: string | URL) => {
      const url = String(input);
      requested.push(url);
      if (url === DEFAULT_CATALOG_INDEX_URL) {
        return new Response("not found", { status: 404 });
      }
      return new Response(JSON.stringify(compact), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    let out = "";
    const code = await runPledge(
      {
        diskBudgetBytes: 10 * GiB,
        dir: path.join(tmp, "seeded"),
        configPath: path.join(tmp, "seeder.json"),
        relays: [],
        dryRun: true,
        yes: true,
        includeCrossSeed: false,
        fetchImpl: mockFetch,
      },
      (s) => {
        out += s;
      },
    );
    expect(code).toBe(0);
    expect(requested).toEqual([DEFAULT_CATALOG_INDEX_URL, DEFAULT_STATS_URL]);
    expect(JSON.parse(out).plannedDownloads[0].modelId).toBe("BAAI/bge-m3");
  });
});
