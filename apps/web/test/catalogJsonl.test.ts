import { describe, expect, it } from "vitest";
import {
  buildCatalogJsonlRows,
  isPickleFilePath,
  parseCatalogDedupeMode,
  verifyTorrentInfoHash,
  type CatalogArchiveInput,
} from "../src/lib/catalogJsonl";

const INDEXER_PUB = "abab7fb1838a7aa61cedb1398107651aba219b79c5835eb0c70b58a676d46742";
const OTHER_PUB = "1111111111111111111111111111111111111111111111111111111111111111";

const DEEPSEEK_V11: CatalogArchiveInput = {
  modelId: "deepseek-ai/DeepSeek-R1",
  type: "model",
  revision: "56d4cbbb4d29f4355bab4b9a39ccb717a14ad5ad",
  infoHashHex: "ade4806cbece691fbbc097c564cc2e9df24d4d7b",
  infoHashV2: "f28103f6a9a6c44815a0e81cf65ebcbb6c53cbda90f33ec7e4b559b4df1f78b8",
  oapContentId: "oap:tree:sha256:ebe189f2e4789abf81838632395dd54b6c260dbf48fbf59534c3200518b5857d",
  totalSize: 688604359114,
  filesCount: 173,
  formats: ["safetensors"],
  license: "MIT",
  hashesPublished: true,
  seeders: 1,
  leechers: 1,
  pubkey: INDEXER_PUB,
  createdAt: 1798179969,
};

const DEEPSEEK_V10: CatalogArchiveInput = {
  modelId: "deepseek-ai/DeepSeek-R1",
  type: "model",
  revision: "56d4cbbb4d29f4355bab4b9a39ccb717a14ad5ad",
  infoHashHex: "31bc8e2dfef7e503b153851b98c48d3f14a3cd44",
  infoHashV2: "d49d4c2a4351cb9198842e4665e0535d483cf5a09b0972c436809040f33d5233",
  oapContentId: "oap:tree:sha256:736c8e368c7b7938dc903178d713f564d28b4dbec1f082eb06c250d050c067a9",
  totalSize: 688604360633,
  filesCount: 174,
  formats: ["safetensors"],
  license: "mit",
  hashesPublished: true,
  seeders: 16,
  leechers: 17,
  pubkey: INDEXER_PUB,
  createdAt: 1797488954,
};

describe("/api/catalog.jsonl builder & same-revision deduplication (#19)", () => {
  it("enriches rows with normalized license, formats, revisionSeeders, and supersededBy", () => {
    const rows = buildCatalogJsonlRows([DEEPSEEK_V11, DEEPSEEK_V10], "none");
    expect(rows).toHaveLength(2);

    const v11 = rows.find((r) => r.btih === DEEPSEEK_V11.infoHashHex)!;
    const v10 = rows.find((r) => r.btih === DEEPSEEK_V10.infoHashHex)!;

    expect(v11.license).toBe("mit");
    expect(v11.formats).toEqual(["safetensors"]);
    expect(v11.hasPickle).toBe(false);
    expect(v11.hashesPublished).toBe(true);
    expect(v11.seeders).toBe(1);
    expect(v11.revisionSeeders).toBe(16);
    expect(v11.supersededBy).toBeNull();

    expect(v10.license).toBe("mit");
    expect(v10.seeders).toBe(16);
    expect(v10.revisionSeeders).toBe(16);
    expect(v10.supersededBy).toBe(DEEPSEEK_V11.infoHashHex);
  });

  it("never lets a different publisher mark an existing torrent as supersededBy", () => {
    const strangerRepack: CatalogArchiveInput = {
      ...DEEPSEEK_V11,
      pubkey: OTHER_PUB,
      createdAt: DEEPSEEK_V11.createdAt + 5000,
    };
    const rows = buildCatalogJsonlRows([strangerRepack, DEEPSEEK_V10], "none");
    const v10 = rows.find((r) => r.btih === DEEPSEEK_V10.infoHashHex)!;
    expect(v10.supersededBy).toBeNull();
    expect(v10.revisionSeeders).toBe(16);
  });

  it("?dedupe=swarm picks the healthiest live swarm per (type, modelId, revision) and prefers v1.1 on ties", () => {
    const tiedOld: CatalogArchiveInput = {
      ...DEEPSEEK_V10,
      modelId: "org/tied-rare",
      infoHashHex: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      seeders: 1,
      createdAt: 1000,
    };
    const tiedNew: CatalogArchiveInput = {
      ...DEEPSEEK_V11,
      modelId: "org/tied-rare",
      infoHashHex: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      seeders: 1,
      createdAt: 2000,
    };

    const rows = buildCatalogJsonlRows([DEEPSEEK_V11, DEEPSEEK_V10, tiedOld, tiedNew], "swarm");
    expect(rows).toHaveLength(2);

    const ds = rows.find((r) => r.modelId === "deepseek-ai/DeepSeek-R1")!;
    expect(ds.btih).toBe(DEEPSEEK_V10.infoHashHex); // 16 seeders > 1 seeder (prevents false-rare 689 GB download)
    expect(ds.seeders).toBe(16);

    const tied = rows.find((r) => r.modelId === "org/tied-rare")!;
    expect(tied.btih).toBe("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"); // Packing v1.1 wins tie
  });

  it("?canonical=1 picks the newest non-superseded BEP-52 manifest while preserving revisionSeeders", () => {
    const rows = buildCatalogJsonlRows([DEEPSEEK_V10, DEEPSEEK_V11], "canonical");
    expect(rows).toHaveLength(1);
    expect(rows[0].btih).toBe(DEEPSEEK_V11.infoHashHex);
    expect(rows[0].seeders).toBe(1);
    expect(rows[0].revisionSeeders).toBe(16);
    expect(rows[0].supersededBy).toBeNull();
  });

  it("parses query parameters for dedupe and canonical modes", () => {
    expect(parseCatalogDedupeMode(new URLSearchParams(""))).toBe("none");
    expect(parseCatalogDedupeMode(new URLSearchParams("dedupe=swarm"))).toBe("swarm");
    expect(parseCatalogDedupeMode(new URLSearchParams("canonical=1"))).toBe("canonical");
    expect(parseCatalogDedupeMode(new URLSearchParams("dedupe=canonical"))).toBe("canonical");
  });

  it("flags pickle & compressed pickle files (including bios_dev.pkl and .bin.gz) without flagging .npz or .safetensors", () => {
    expect(isPickleFilePath("bios_dev.pkl")).toBe(true);
    expect(isPickleFilePath("frontend/assets/en_pos.bin.gz")).toBe(true);
    expect(isPickleFilePath("pytorch_model.bin")).toBe(true);
    expect(isPickleFilePath("weights.ckpt")).toBe(true);
    expect(isPickleFilePath("model.pt")).toBe(true);
    expect(isPickleFilePath("edit/directions.npz")).toBe(false);
    expect(isPickleFilePath("model.safetensors")).toBe(false);

    const biasInBios: CatalogArchiveInput = {
      ...DEEPSEEK_V11,
      modelId: "LabHC/bias_in_bios",
      type: "dataset",
      infoHashHex: "a11ac6c41696d2c9e084a2b6d31999ff793cb832",
      formats: ["parquet"],
    };
    // Overlay from relay/archiver file inspection marks LabHC/bias_in_bios as hasPickle: true
    const rows = buildCatalogJsonlRows(
      [biasInBios],
      "none",
      new Set(["a11ac6c41696d2c9e084a2b6d31999ff793cb832"]),
    );
    expect(rows[0].hasPickle).toBe(true);

    // Direct relay hasPickle boolean takes precedence
    const direct = buildCatalogJsonlRows([{ ...biasInBios, hasPickle: true }], "none");
    expect(direct[0].hasPickle).toBe(true);
  });

  it("verifies raw bencoded .torrent info slices by SHA-1 btih and SHA-256 btmh", async () => {
    const announceUrl = "udp://tracker.opentrackr.org:1337/announce";
    const infoAscii = "d6:lengthi1024e4:name8:test.bin12:piece lengthi262144e6:pieces20:aaaaaaaaaaaaaaaaaaaae";
    const torrentAscii = `d8:announce${announceUrl.length}:${announceUrl}4:info${infoAscii}e`;
    const torrentBytes = new TextEncoder().encode(torrentAscii);
    const infoBytes = new TextEncoder().encode(infoAscii);

    const toHex = (ab: ArrayBuffer) =>
      Array.from(new Uint8Array(ab), (b) => b.toString(16).padStart(2, "0")).join("");
    const wantV1 = toHex(await crypto.subtle.digest("SHA-1", infoBytes));
    const wantV2 = toHex(await crypto.subtle.digest("SHA-256", infoBytes));

    const okV1 = await verifyTorrentInfoHash(torrentBytes, wantV1);
    expect(okV1).toEqual({ ok: true, btih: wantV1, btmh: wantV2 });

    const okV2 = await verifyTorrentInfoHash(torrentBytes, wantV2);
    expect(okV2).toEqual({ ok: true, btih: wantV1, btmh: wantV2 });

    const bad = await verifyTorrentInfoHash(torrentBytes, "0".repeat(40));
    expect(bad.ok).toBe(false);
  });
});
