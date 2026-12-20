import { describe, expect, it } from "vitest";
import { generateSecretKey, getPublicKey } from "nostr-tools";
import * as nip19 from "nostr-tools/nip19";
import {
  createModelEvent,
  parseModelEvent,
  type ParsedModelEvent,
} from "@nostrface/core";
import {
  extractDeclaredLabPubkeys,
  rankModelPublishers,
  upstreamHfRepoOf,
} from "../src/lib/publishers";
import { buildCatalogIndex, mergeModelLists } from "../src/lib/feed";

const labSk = generateSecretKey();
const labPk = getPublicKey(labSk);
const labNpub = nip19.npubEncode(labPk);

const indexerSk = generateSecretKey();
const indexerPk = getPublicKey(indexerSk);
const indexerNpub = nip19.npubEncode(indexerPk);

const strangerSk = generateSecretKey();
const strangerPk = getPublicKey(strangerSk);
const strangerNpub = nip19.npubEncode(strangerPk);

function makeModel(opts: {
  sk: Uint8Array;
  modelId?: string;
  infoHashHex?: string;
  infoHashV2?: string;
  createdAt: number;
  withSha?: boolean;
}): ParsedModelEvent {
  const hash = opts.infoHashHex ?? "a".repeat(40);
  const ev = createModelEvent(
    {
      modelId: opts.modelId ?? "Qwen/Qwen4-35B-A3B",
      title: opts.modelId ?? "Qwen/Qwen4-35B-A3B",
      infoHashHex: hash,
      infoHashV2Hex: opts.infoHashV2,
      type: "model",
      files: [
        {
          name: "model-00001.safetensors",
          size: 4_000_000_000,
          sha256: opts.withSha === false ? undefined : "b".repeat(64),
        },
      ],
      trackers: ["udp://tracker.opentrackr.org:1337/announce"],
      createdAt: opts.createdAt,
    },
    opts.sk,
  );
  const parsed = parseModelEvent(ev);
  if (!parsed) throw new Error("failed to parse test model event");
  return parsed;
}

describe("extractDeclaredLabPubkeys", () => {
  it("parses YAML frontmatter nostr npub, hex pubkey, and multi-key lists", () => {
    const readme = [
      "---",
      "license: apache-2.0",
      `nostr: ${labNpub}`,
      "nostr_npubs:",
      `  - ${indexerNpub}`,
      `nostr_pubkey: ${strangerPk}`,
      "---",
      "# Model Card",
    ].join("\n");

    const keys = extractDeclaredLabPubkeys(readme);
    expect(keys).toEqual([labPk, indexerPk, strangerPk]);
  });

  it("parses invisible HTML comments and explicit nostr-pubkey lines", () => {
    const readme = [
      "# DeepSeek",
      `<!-- nostr: ${labNpub} -->`,
      `nostr-pubkey: ${indexerNpub}`,
    ].join("\n");

    expect(extractDeclaredLabPubkeys(readme)).toEqual([labPk, indexerPk]);
  });

  it("parses NostrFace README badge URLs with ?npub= in Markdown and HTML", () => {
    const readme = [
      "# Qwen4-35B-A3B",
      `[![Archived on NostrFace](https://nostrface.co/badge/models/Qwen/Qwen4-35B-A3B.svg?npub=${labNpub})](https://nostrface.co/Qwen/Qwen4-35B-A3B)`,
      `<img src="https://nostrface.co/badge/models/Qwen/Qwen4-35B-A3B.svg?style=flat&amp;pubkey=${indexerPk}" />`,
      // Non-NostrFace host must be ignored
      `![fake](https://evil.example/badge.svg?npub=${strangerNpub})`,
    ].join("\n");

    expect(extractDeclaredLabPubkeys(readme)).toEqual([labPk, indexerPk]);
  });

  it("ignores random npubs in prose and malformed tokens", () => {
    const readme = [
      "---",
      "license: mit",
      "nostr: npub1notavalidbech32keyatall",
      "---",
      `Thanks to ${strangerNpub} for testing our weights on Nostr!`,
      `Link: https://nostrface.co/p/${indexerNpub}`,
    ].join("\n");

    expect(extractDeclaredLabPubkeys(readme)).toEqual([]);
  });
});

describe("rankModelPublishers & co-signers", () => {
  it("ranks Official Lab > WoT Trusted > Unverified regardless of created_at", () => {
    const labEvent = makeModel({ sk: labSk, createdAt: 100 });
    const indexerEvent = makeModel({ sk: indexerSk, createdAt: 200 });
    const strangerEvent = makeModel({ sk: strangerSk, createdAt: 999 });

    const res = rankModelPublishers([strangerEvent, indexerEvent, labEvent], {
      labPubkeys: [labPk],
      isTrusted: (pk) => pk === indexerPk,
    });

    expect(res).not.toBeNull();
    expect(res!.primary.tier).toBe("official_lab");
    expect(res!.primary.labVerified).toBe(true);
    expect(res!.primary.model.event.pubkey).toBe(labPk);

    // Both indexer & stranger signed the exact same infohash -> co-signers in trust order
    expect(res!.coSigners.map((c) => c.model.event.pubkey)).toEqual([indexerPk, strangerPk]);
    expect(res!.coSigners[0].tier).toBe("trusted");
    expect(res!.coSigners[1].tier).toBe("unverified");
    expect(res!.otherEditions).toHaveLength(0);
  });

  it("prevents an untrusted newer event from hijacking a WoT-trusted publisher", () => {
    const indexerEvent = makeModel({ sk: indexerSk, createdAt: 100 });
    const hijackEvent = makeModel({ sk: strangerSk, createdAt: 500 });

    const res = rankModelPublishers([hijackEvent, indexerEvent], {
      labPubkeys: [],
      isTrusted: (pk) => pk === indexerPk,
    });

    expect(res!.primary.model.event.pubkey).toBe(indexerPk);
    expect(res!.primary.tier).toBe("trusted");
    expect(res!.coSigners).toHaveLength(1);
    expect(res!.coSigners[0].model.event.pubkey).toBe(strangerPk);
  });

  it("prefers the healthier live swarm when a publisher has multiple torrents for the same modelId", () => {
    const day0Swarm = makeModel({
      sk: indexerSk,
      modelId: "mistralai/NemoChonk-Nano-95B-A7B-Preview",
      infoHashHex: "2".repeat(40),
      createdAt: 100,
      withSha: false,
    });
    const newerRepack = makeModel({
      sk: indexerSk,
      modelId: "mistralai/NemoChonk-Nano-95B-A7B-Preview",
      infoHashHex: "9".repeat(40),
      createdAt: 200,
      withSha: true,
    });
    const seedMap: Record<string, number> = {
      ["2".repeat(40)]: 258,
      ["9".repeat(40)]: 1,
    };
    const res = rankModelPublishers([newerRepack, day0Swarm], {
      isTrusted: () => true,
      seedersOf: (m) => seedMap[m.infoHashHex] ?? 0,
    });
    expect(res!.primary.model.infoHashHex).toBe("2".repeat(40));
  });

  it("separates same-infohash co-signers from different-infohash editions", () => {
    const labEvent = makeModel({ sk: labSk, infoHashHex: "1".repeat(40), createdAt: 100 });
    const coSigner = makeModel({ sk: indexerSk, infoHashHex: "1".repeat(40), createdAt: 120 });
    const altEdition = makeModel({ sk: strangerSk, infoHashHex: "2".repeat(40), createdAt: 300 });

    const res = rankModelPublishers([altEdition, coSigner, labEvent], {
      labPubkeys: [labPk],
      isTrusted: (pk) => pk === indexerPk,
    });

    expect(res!.primary.model.event.pubkey).toBe(labPk);
    expect(res!.coSigners.map((c) => c.model.event.pubkey)).toEqual([indexerPk]);
    expect(res!.otherEditions.map((e) => e.model.event.pubkey)).toEqual([strangerPk]);
  });

  it("strips subset suffixes when resolving canonical upstream HF repo", () => {
    expect(
      upstreamHfRepoOf({
        modelId: "huihui-ai/Huihui-Qwen4-35B-A3B-abliterated-GGUF--Q8_K_XL",
        type: "model",
      }),
    ).toBe("huihui-ai/Huihui-Qwen4-35B-A3B-abliterated-GGUF");
  });
});

describe("mergeModelLists & buildCatalogIndex anti-hijack precedence", () => {
  it("never lets an untrusted newer event overwrite a WoT-trusted event for the same hash or modelId", () => {
    const trusted = makeModel({ sk: indexerSk, createdAt: 100 });
    const strangerNewer = makeModel({ sk: strangerSk, createdAt: 999 });
    const isTrusted = (pk: string) => pk === indexerPk;

    const merged = mergeModelLists([trusted], [strangerNewer], isTrusted);
    expect(merged).toHaveLength(1);
    expect(merged[0].event.pubkey).toBe(indexerPk);

    const mergedReverse = mergeModelLists([strangerNewer], [trusted], isTrusted);
    expect(mergedReverse).toHaveLength(1);
    expect(mergedReverse[0].event.pubkey).toBe(indexerPk);

    const catalog = buildCatalogIndex([strangerNewer, trusted], isTrusted);
    expect(catalog.byModelId.get("qwen/qwen4-35b-a3b")?.event.pubkey).toBe(indexerPk);
  });
});
