import { describe, it, expect } from "vitest";
import { generateSecretKey, finalizeEvent, verifyEvent, type EventTemplate } from "nostr-tools";
import {
  createModelEvent,
  parseModelEvent,
  MODEL_EVENT_KIND,
  buildModelTags,
  ipfsGatewayUrls,
  isValidIpfsCid,
} from "../src/nip35.js";

const secretKey = generateSecretKey();

const input = {
  title: "Llama 3 70B Q4_K_M",
  modelId: "meta-llama/Llama-3-70B",
  infoHashHex: "a90f9d5c12e6c3b0d14e5f60718293a4b5c6d7e8",
  license: "meta-llama-3-community",
  architecture: "x86_64",
  quantization: "Q4_K_M",
  params: "70B",
  files: [
    { name: "llama-3-70b-q4.bin", size: 42529595392, sha256: "b".repeat(64) },
    { name: "README.md", size: 2048 },
  ],
  webSeeds: ["http://seed.example.com/llama-3-70b-q4.bin"],
  categories: ["language-model"],
  description: " Sovereign mirror of Llama-3-70B instruct, Q4_K_M GGUF.",
  createdAt: 1735689600,
};

describe("NIP-35 kind-2003 create/parse", () => {
  it("creates a signed kind-2003 event with all required tags", () => {
    const event = createModelEvent(input, secretKey);
    expect(event.kind).toBe(MODEL_EVENT_KIND);
    expect(event.created_at).toBe(1735689600);
    expect(verifyEvent(event)).toBe(true);

    const tagValues = (name: string) => event.tags.filter((t) => t[0] === name);
    expect(tagValues("t")[0][1]).toBe("Llama 3 70B Q4_K_M");
    expect(tagValues("d")[0][1]).toBe("meta-llama/Llama-3-70B");
    expect(tagValues("x")[0][1]).toBe(input.infoHashHex);
    expect(tagValues("license")[0][1]).toBe("meta-llama-3-community");
    expect(tagValues("architecture")[0][1]).toBe("x86_64");
    expect(tagValues("quantization")[0][1]).toBe("Q4_K_M");
    expect(tagValues("params")[0][1]).toBe("70B");
    expect(tagValues("file")).toHaveLength(2);
    expect(tagValues("file")[0]).toEqual(["file", "llama-3-70b-q4.bin", "42529595392"]);
    expect(tagValues("sha256")[0]).toEqual(["sha256", "llama-3-70b-q4.bin", "b".repeat(64)]);
    expect(tagValues("webseed")[0][1]).toBe("http://seed.example.com/llama-3-70b-q4.bin");
    expect(tagValues("category")[0][1]).toBe("language-model");
  });

  it("parses a valid event back into structured fields", () => {
    const event = createModelEvent(input, secretKey);
    const parsed = parseModelEvent(event);
    expect(parsed).not.toBeNull();
    expect(parsed!.title).toBe("Llama 3 70B Q4_K_M");
    expect(parsed!.modelId).toBe("meta-llama/Llama-3-70B");
    expect(parsed!.infoHashHex).toBe(input.infoHashHex);
    expect(parsed!.license).toBe("meta-llama-3-community");
    expect(parsed!.architecture).toBe("x86_64");
    expect(parsed!.quantization).toBe("Q4_K_M");
    expect(parsed!.params).toBe("70B");
    expect(parsed!.files).toHaveLength(2);
    expect(parsed!.files[0]).toEqual({
      name: "llama-3-70b-q4.bin",
      size: 42529595392,
      sha256: "b".repeat(64),
    });
    expect(parsed!.files[1]).toEqual({ name: "README.md", size: 2048 });
    expect(parsed!.webSeeds).toEqual(["http://seed.example.com/llama-3-70b-q4.bin"]);
    expect(parsed!.categories).toEqual(["language-model"]);
  });

  it("rejects events with a tampered signature (strict verification)", () => {
    const event = createModelEvent(input, secretKey);
    // nostr-tools marks signed events with an internal verifiedSymbol that
    // object spread copies; a JSON round-trip strips it so verifyEvent
    // actually recomputes the hash over the mutated fields.
    const tampered = JSON.parse(
      JSON.stringify({ ...event, content: event.content + " tampered" }),
    ) as typeof event;
    expect(verifyEvent(tampered)).toBe(false);
    expect(parseModelEvent(tampered)).toBeNull();
  });

  it("rejects wrong kind and missing required tags", () => {
    const wrongKind: EventTemplate = {
      kind: 1,
      created_at: 1735689600,
      tags: [],
      content: "hello",
    };
    const signedWrongKind = finalizeEvent(wrongKind, secretKey);
    expect(parseModelEvent(signedWrongKind)).toBeNull();

    const noX: EventTemplate = {
      kind: MODEL_EVENT_KIND,
      created_at: 1735689600,
      tags: [["t", "title-only"], ["d", "org/model"]],
      content: "",
    };
    const signedNoX = finalizeEvent(noX, secretKey);
    expect(parseModelEvent(signedNoX)).toBeNull();
  });

  it("buildModelTags rejects invalid infohashes", () => {
    expect(() =>
      buildModelTags({ ...input, infoHashHex: "not-a-hash" }),
    ).toThrow(/invalid infohash/);
  });

  it("round-trips optional IPFS CIDs and builds gateway fallback URLs", () => {
    const cid = "bafybeicmmuhtbhi6jntxg347rukzvlad7clu2w2xdn5pkwdtjnsjinsqva";
    const ev = createModelEvent({ ...input, ipfsCids: [cid, cid] }, secretKey);
    const parsed = parseModelEvent(ev)!;
    expect(parsed.ipfsCids).toEqual([cid]);
    expect(isValidIpfsCid(cid)).toBe(true);
    expect(isValidIpfsCid("not-a-cid")).toBe(false);
    expect(() => buildModelTags({ ...input, ipfsCids: ["not-a-cid"] })).toThrow(/invalid IPFS CID/);
    const urls = ipfsGatewayUrls(cid, "sub/model.gguf");
    expect(urls.length).toBeGreaterThanOrEqual(2);
    expect(urls[0]).toContain(`/ipfs/${cid}/sub/model.gguf`);
  });

  it("natively parses OpenFace v0.4.3 NIP-35 kind:2003 syndication events", () => {
    const v1 = "74315edc8eadb7c1473b4d10134190175f932a36";
    const v2 = "d0ec013e7d72f63c5e181f81e1d0defffdb2a0343fb1d72621c678af412d0815";
    const pr = "aa".repeat(32);
    const sha = "bb".repeat(32);
    const rev = "3ef64303abd0e81681d257437fc35d1ab0d49519";
    const ofEvent = finalizeEvent(
      {
        kind: MODEL_EVENT_KIND,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ["x", v1],
          ["btmh", "1220" + v2],
          ["title", "unsloth/Qwen4-35B-A3B-GGUF"],
          ["size", "123456"],
          ["d", `model:unsloth/Qwen4-35B-A3B-GGUF::${rev}`],
          ["openface_repo", "model", "unsloth/Qwen4-35B-A3B-GGUF", "", rev],
          ["tracker", "udp://tracker.opentrackr.org:1337/announce"],
          ["webseed", `https://openface.co/ws/model/unsloth/Qwen4-35B-A3B-GGUF/${rev}/`],
          ["webseed", `https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/${rev}/`],
          ["t", "openface"],
          ["t", "gguf"],
          ["file", "Qwen4-Q4_K_M.gguf", "123456", pr, sha],
        ],
        content: "OpenFace syndicated model",
      },
      secretKey,
    );

    const parsed = parseModelEvent(ofEvent);
    expect(parsed).not.toBeNull();
    expect(parsed!.modelId).toBe("unsloth/Qwen4-35B-A3B-GGUF");
    expect(parsed!.type).toBe("model");
    expect(parsed!.revision).toBe(rev);
    expect(parsed!.infoHashHex).toBe(v1);
    expect(parsed!.infoHashV2).toBe(v2);
    expect(parsed!.formats).toEqual(["gguf"]);
    expect(parsed!.upstream).toBe("https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF");
    expect(parsed!.files).toEqual([
      { name: "Qwen4-Q4_K_M.gguf", size: 123456, piecesRoot: pr, sha256: sha },
    ]);
    expect(parsed!.webSeedEntries).toEqual([
      { url: `https://openface.co/ws/model/unsloth/Qwen4-35B-A3B-GGUF/${rev}/`, flat: false },
      { url: `https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/${rev}/`, flat: true },
    ]);
  });

  it("rejects path-traversal d tags and strips traversal/non-http upstream URLs", () => {
    const sk = generateSecretKey();
    const badD = finalizeEvent(
      {
        kind: 2003,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ["title", "../etc"],
          ["d", "../etc"],
          ["x", "a".repeat(40)],
        ],
        content: "",
      },
      sk,
    );
    expect(parseModelEvent(badD)).toBeNull();

    const badUp = finalizeEvent(
      {
        kind: 2003,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ["title", "org/model"],
          ["d", "org/model"],
          ["x", "b".repeat(40)],
          ["upstream", "https://huggingface.co/../etc"],
        ],
        content: "",
      },
      sk,
    );
    const parsed = parseModelEvent(badUp);
    expect(parsed).not.toBeNull();
    expect(parsed!.upstream).toBeUndefined();
  });
});