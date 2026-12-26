import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import {
  createMetainfo,
  computeInfoHash,
  createInfoDict,
  createMagnet,
  parseMagnet,
  buildTorrent,
} from "../src/metainfo.js";
import { bencode, BencodeDict } from "../src/bencode.js";

const twoFileOptions = {
  name: "llama-3-70b-q4",
  pieceLength: 1024 * 256,
  files: [
    { path: "llama-3-70b-q4/part-1.bin", length: 1000 },
    { path: "llama-3-70b-q4/part-2.bin", length: 2000 },
  ],
  urlList: ["http://seed.example.com/files/"],
};

describe("BEP-3 metainfo", () => {
  it("produces a deterministic 40-hex-char v1 infohash", () => {
    const h1 = computeInfoHash(twoFileOptions);
    const h2 = computeInfoHash(twoFileOptions);
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{40}$/);
  });

  it("infohash equals SHA-1 of the bencoded info dict (recomputed independently)", () => {
    const hash = computeInfoHash(twoFileOptions);
    const manual = createHash("sha1")
      .update(bencode(createInfoDict(twoFileOptions)))
      .digest("hex");
    expect(hash).toBe(manual);
    // sanity: different options → different hash
    const other = computeInfoHash({ ...twoFileOptions, name: "other" });
    expect(other).not.toBe(hash);
    expect(hash).toMatch(/^[0-9a-f]{40}$/);
  });

  it("single-file torrents use `length` and multi-file use `files`", () => {
    const single = createMetainfo({
      name: "model.bin",
      pieceLength: 512,
      files: [{ path: "model.bin", length: 42 }],
    });
    const singleStr = single.toString("utf8");
    expect(singleStr).toContain("6:lengthi42e");
    expect(singleStr).not.toContain("5:files");
    const multi = createMetainfo(twoFileOptions);
    const multiStr = multi.toString("utf8");
    expect(multiStr).toContain("5:files");
    // per-file lengths are present inside the files list
    expect(multiStr).toContain("d6:lengthi1000e4:path");
  });

  it("web seeds (BEP-19 url-list) land in the metainfo", () => {
    const meta = createMetainfo(twoFileOptions).toString("utf8");
    expect(meta).toContain("8:url-list");
    expect(meta).toContain("seed.example.com");
  });

  it("rejects Windows backslashes, drive colons, and traversal segments in file paths and torrent name", () => {
    expect(() =>
      createInfoDict({
        name: "bad\\name",
        pieceLength: 16384,
        files: [{ path: "ok.bin", length: 10 }],
      }),
    ).toThrow(/invalid name/);
    expect(() =>
      createInfoDict({
        name: "C:evil",
        pieceLength: 16384,
        files: [{ path: "ok.bin", length: 10 }],
      }),
    ).toThrow(/invalid name/);
    expect(() =>
      createInfoDict({
        name: "valid-model",
        pieceLength: 16384,
        files: [{ path: "sub\\weights.gguf", length: 10 }],
      }),
    ).toThrow(/invalid file path/);
    expect(() =>
      createInfoDict({
        name: "valid-model",
        pieceLength: 16384,
        files: [{ path: "weights.gguf:ads", length: 10 }],
      }),
    ).toThrow(/invalid file path/);
    expect(() =>
      createInfoDict({
        name: "valid-model",
        pieceLength: 16384,
        files: [{ path: "../escape.bin", length: 10 }],
      }),
    ).toThrow(/invalid file path/);
  });
});

describe("magnet URIs", () => {
  it("build and parse round-trip all fields", () => {
    const infoHash = "a90f9d5c12e6c3b0d14e5f60718293a4b5c6d7e8";
    const magnet = createMagnet({
      infoHashHex: infoHash,
      name: "llama 3 70b q4",
      trackers: ["udp://tracker.opentrackr.org:1337/announce"],
      webSeeds: ["http://seed.example.com/a", "http://seed.example.com/b"],
      length: 3000,
    });
    expect(magnet.startsWith("magnet:?xt=urn:btih:")).toBe(true);
    const parsed = parseMagnet(magnet);
    expect(parsed.infoHashHex).toBe(infoHash);
    expect(parsed.name).toBe("llama 3 70b q4");
    expect(parsed.trackers).toEqual(["udp://tracker.opentrackr.org:1337/announce"]);
    expect(parsed.webSeeds).toEqual([
      "http://seed.example.com/a",
      "http://seed.example.com/b",
    ]);
    expect(parsed.length).toBe(3000);
  });

  it("buildTorrent yields metainfo whose infohash matches the magnet", () => {
    const { metainfo, infoHashHex, magnet } = buildTorrent(twoFileOptions);
    expect(metainfo.length).toBeGreaterThan(0);
    expect(parseMagnet(magnet).infoHashHex).toBe(infoHashHex);
    expect(parseMagnet(magnet).webSeeds).toEqual(["http://seed.example.com/files/"]);
  });

  it("rejects malformed magnets", () => {
    expect(() => parseMagnet("http://example.com")).toThrow(/not a magnet/);
    expect(() => parseMagnet("magnet:?xt=urn:btih:zzzz")).toThrow(/xt|infohash/);
    expect(() => createMagnet({ infoHashHex: "nope" })).toThrow(/invalid v1 infohash/);
  });
});

describe("bencode determinism (infohash stability)", () => {
  it("same info dict → same bytes regardless of insertion order", () => {
    const a = bencode(
      (() => {
        const d = new BencodeDict();
        d.set("b", 2);
        d.set("a", 1);
        return d;
      })(),
    );
    const b = bencode(
      (() => {
        const d = new BencodeDict();
        d.set("a", 1);
        d.set("b", 2);
        return d;
      })(),
    );
    expect(a.equals(b)).toBe(true);
  });
});