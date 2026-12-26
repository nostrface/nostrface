/**
 * Browser-safe core surface: WebCrypto digests, browser bencode parity with
 * the node version, and the event→magnet mapping used by the web client.
 */
import { describe, it, expect } from "vitest";
import { finalizeEvent, generateSecretKey, type Event, type EventTemplate } from "nostr-tools";
import { bencode as bencodeBrowser, BencodeDict, bytesToHex } from "../src/browser/bencode.js";
import { bencode as bencodeNode, BencodeDict as BencodeDictNode } from "../src/bencode.js";
import { sha256Hex, sha1Hex } from "../src/browser/crypto.js";
import { RelayPool, type RelaySocket } from "../src/browser/relay.js";
import {
  createInfoDict,
  computeInfoHashAsync,
  createMagnet,
  parseMagnet,
  buildTorrentAsync,
  hashBlobsPiecesAsync,
} from "../src/browser/magnet.js";
import { createModelEvent, parseModelEvent } from "../src/nip35.js";

const utf8 = new TextEncoder();

describe("browser bencode", () => {
  it("produces identical bytes to the node encoder", () => {
    const mkBrowser = () => {
      const dict = new BencodeDict();
      dict.set("name", "spam");
      dict.set("piece length", 524288);
      dict.set("pieces", new Uint8Array([1, 2, 3]));
      const nested = new BencodeDict();
      nested.set("path", ["a", "b.bin"]);
      nested.set("length", 10);
      dict.set("files", [nested]);
      return dict;
    };
    const mkNode = () => {
      const dict = new BencodeDictNode();
      dict.set("name", "spam");
      dict.set("piece length", 524288);
      dict.set("pieces", new Uint8Array([1, 2, 3]));
      const nested = new BencodeDictNode();
      nested.set("path", ["a", "b.bin"]);
      nested.set("length", 10);
      dict.set("files", [nested]);
      return dict;
    };
    expect(Array.from(bencodeBrowser(mkBrowser()))).toEqual(Array.from(bencodeNode(mkNode())));
    expect(Array.from(bencodeBrowser("spam"))).toEqual([52, 58, 115, 112, 97, 109]); // "4:spam"
  });
});

describe("WebCrypto digests", () => {
  it("sha256Hex matches the well-known empty-string digest", async () => {
    expect(await sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  it("sha1Hex matches the well-known empty-string digest", async () => {
    expect(await sha1Hex("")).toBe("da39a3ee5e6b4b0d3255bfef95601890afd80709");
  });
});

describe("event → magnet mapping", () => {
  const secretKey = generateSecretKey();

  it("maps a parsed kind-2003 event to a magnet with matching xt/dn/xl/ws", () => {
    const infoHashHex = "a".repeat(40);
    const event = createModelEvent(
      {
        title: "Llama-3-70B Q4_K_M",
        modelId: "meta-llama/Llama-3-70B",
        infoHashHex,
        license: "mit",
        quantization: "Q4_K_M",
        params: "70B",
        files: [
          { name: "shards/model-00001.bin", size: 4_000_000_000 },
          { name: "shards/model-00002.bin", size: 1_500_000_000 },
        ],
        webSeeds: ["https://cdn.example/seeds"],
        createdAt: 1_700_000_000,
      },
      secretKey,
    );

    const parsed = parseModelEvent(event);
    expect(parsed).not.toBeNull();
    expect(parsed!.modelId).toBe("meta-llama/Llama-3-70B");

    // The web client's mapping: x tag → magnet xt, title → dn, file sizes → xl,
    // webseed tags → ws.
    const magnet = createMagnet({
      infoHashHex: parsed!.infoHashHex,
      name: parsed!.title,
      webSeeds: parsed!.webSeeds,
      length: parsed!.files.reduce((s, f) => s + f.size, 0),
    });

    const round = parseMagnet(magnet);
    expect(round.infoHashHex).toBe(infoHashHex);
    expect(magnet).toContain("xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(magnet).toContain(`dn=${encodeURIComponent("Llama-3-70B Q4_K_M")}`);
    expect(round.name).toBe("Llama-3-70B Q4_K_M");
    expect(round.length).toBe(5_500_000_000);
    expect(round.webSeeds).toEqual(["https://cdn.example/seeds"]);
  });

  it("computeInfoHashAsync matches the node infohash over the same metainfo", async () => {
    const { computeInfoHash } = await import("../src/metainfo.js");
    const options = {
      name: "model.bin",
      files: [{ path: "model.bin", length: 1234 }],
      pieceLength: 524288,
      urlList: ["http://seed.local/model.bin"],
    };
    expect(await computeInfoHashAsync(options)).toBe(computeInfoHash(options));
  });

  it("buildTorrentAsync returns metainfo bytes + infohash + magnet consistently", async () => {
    const files = [{ path: "a.bin", length: 100 }];
    const { metainfo, infoHashHex, magnet } = await buildTorrentAsync({
      name: "a.bin",
      files,
      pieceLength: 64,
    });
    expect(metainfo.length).toBeGreaterThan(20);
    expect(infoHashHex).toMatch(/^[0-9a-f]{40}$/);
    expect(magnet).toBe(
      createMagnet({ infoHashHex, name: "a.bin", length: 100 }),
    );
    // bencoded dict starts with 'd' (0x64)
    expect(bytesToHex(metainfo).startsWith("64")).toBe(true);
    expect(createInfoDict({ name: "a.bin", files, pieceLength: 64 }).get("name")).toBe("a.bin");
  });

  it("hashBlobsPiecesAsync computes real BEP-3 SHA-1 pieces and keeps BEP-19 url-list out of info dict", async () => {
    const blobA = new Blob([utf8.encode("hello ")]);
    const blobB = new Blob([utf8.encode("open weights!")]);
    const pieces = await hashBlobsPiecesAsync([blobA, blobB], 8);
    // 19 bytes across 8-byte pieces => 3 pieces => 60 bytes of non-zero SHA-1 digests
    expect(pieces.byteLength).toBe(60);
    expect(pieces.some((b) => b !== 0)).toBe(true);

    const files = [
      { path: "part1.txt", length: 6 },
      { path: "part2.txt", length: 13 },
    ];
    const withoutWebSeed = await buildTorrentAsync({
      name: "demo",
      files,
      pieceLength: 8,
      pieces,
    });
    const withWebSeed = await buildTorrentAsync({
      name: "demo",
      files,
      pieceLength: 8,
      pieces,
      urlList: ["https://huggingface.co/org/demo/resolve/main/"],
    });
    // BEP-19 url-list lives on root metainfo dict, so infohash and info dict bytes stay identical
    expect(withWebSeed.infoHashHex).toBe(withoutWebSeed.infoHashHex);
    expect(createInfoDict({ name: "demo", files, pieceLength: 8, pieces, urlList: ["https://huggingface.co/org/demo/resolve/main/"] }).get("url-list")).toBeUndefined();
    expect(new TextDecoder("latin1").decode(withWebSeed.metainfo)).toContain("8:url-listl");
  });
});

describe("browser RelayPool.subscribe (live streaming)", () => {
  it("streams verified events before and after EOSE, ignores forged sigs, and sends CLOSE", async () => {
    const sk = generateSecretKey();
    const sent: string[] = [];
    let socket!: RelaySocket;

    const pool = new RelayPool(["wss://mock.relay"], {
      timeoutMs: 2000,
      socketFactory: () => {
        socket = {
          send(data: string) {
            sent.push(data);
          },
          close() {},
        };
        queueMicrotask(() => socket.onopen?.({}));
        return socket;
      },
    });

    await pool.connect();
    const received: Event[] = [];
    let eoseCount = 0;

    const sub = pool.subscribe(
      { kinds: [3], authors: ["a".repeat(64)] },
      {
        onEvent: (ev) => received.push(ev),
        onAllEose: () => {
          eoseCount += 1;
        },
      },
    );

    const req = JSON.parse(sent[0]);
    expect(req[0]).toBe("REQ");
    expect(req[1]).toBe(sub.subId);

    const ev1 = finalizeEvent({ kind: 3, created_at: 100, tags: [], content: "" } as EventTemplate, sk);
    const forged = JSON.parse(JSON.stringify({ ...ev1, content: "tampered" }));
    const ev2 = finalizeEvent({ kind: 3, created_at: 200, tags: [["p", "b".repeat(64)]], content: "" } as EventTemplate, sk);

    // History event + forged event + EOSE
    socket.onmessage?.({ data: JSON.stringify(["EVENT", sub.subId, ev1]) });
    socket.onmessage?.({ data: JSON.stringify(["EVENT", sub.subId, forged]) });
    socket.onmessage?.({ data: JSON.stringify(["EOSE", sub.subId]) });

    expect(received.map((e) => e.id)).toEqual([ev1.id]);
    expect(eoseCount).toBe(1);

    // Live update arriving AFTER EOSE must still be delivered (and duplicate ignored)
    socket.onmessage?.({ data: JSON.stringify(["EVENT", sub.subId, ev1]) });
    socket.onmessage?.({ data: JSON.stringify(["EVENT", sub.subId, ev2]) });
    expect(received.map((e) => e.id)).toEqual([ev1.id, ev2.id]);

    sub.close();
    expect(JSON.parse(sent[sent.length - 1])).toEqual(["CLOSE", sub.subId]);
    pool.close();
  });

  it("waits for healthy relays to connect even if another relay fails immediately", async () => {
    const pool = new RelayPool(["wss://dead.relay", "wss://good.relay"], {
      timeoutMs: 2000,
      socketFactory: (url) => {
        const sock: RelaySocket = {
          send() {},
          close() {},
        };
        if (url.includes("dead")) {
          queueMicrotask(() => sock.onerror?.(new Error("ECONNREFUSED")));
        } else {
          setTimeout(() => sock.onopen?.({}), 25);
        }
        return sock;
      },
    });

    await expect(pool.connect()).rejects.toThrow("ECONNREFUSED");
    expect(pool.connectedRelays).toEqual(["wss://good.relay"]);
    pool.close();
  });
});