import { afterEach, describe, expect, it } from "vitest";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools";
import { loadOrCreateLocalKey } from "@nostrface/core";
import { DEFAULT_RELAYS } from "./store";
import {
  BUILTIN_CHAT_CHANNELS,
  NIP28_CHANNEL_MESSAGE_KIND,
  __resetPublicChatUiForTest,
  buildChatMessageTemplate,
  buildProfileNameTemplate,
  closePublicChat,
  deriveChannelId,
  getPublicChatUiState,
  loadChatIdentityMode,
  loadOrCreateAnonChatKey,
  openPublicChat,
  parseChatMessageEvent,
  resolveRouteChatChannel,
  rotateAnonChatKey,
  saveChatIdentityMode,
  setPublicChatUnreadCount,
  togglePublicChat,
  tokenizeChatContent,
} from "./publicChat";

afterEach(() => {
  __resetPublicChatUiForTest();
});

describe("NIP-28 deterministic channel IDs & route context", () => {
  it("derives stable 64-hex channel IDs independent of case/whitespace", () => {
    const a = deriveChannelId("general");
    const b = deriveChannelId("  GENERAL ");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(b).toBe(a);
    expect(deriveChannelId("models")).not.toBe(a);
    expect(BUILTIN_CHAT_CHANNELS.map((c) => c.slug)).toEqual(["general", "models", "swarm"]);
  });

  it("detects contextual archive rooms on model and dataset routes", () => {
    const r1 = resolveRouteChatChannel("/models/Qwen/Qwen3-8B-GGUF");
    expect(r1).toMatchObject({
      slug: "repo:qwen/qwen3-8b-gguf",
      fallbackLabel: "Qwen/Qwen3-8B-GGUF",
      isContextual: true,
    });

    const r2 = resolveRouteChatChannel("/Qwen/Qwen3-8B-GGUF");
    expect(r2?.channelId).toBe(r1?.channelId);

    const r3 = resolveRouteChatChannel("/datasets/HuggingFaceFW/fineweb-edu");
    expect(r3?.slug).toBe("repo:huggingfacefw/fineweb-edu");

    const infohash = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4";
    const r4 = resolveRouteChatChannel(`/model/${infohash}`);
    expect(r4).toMatchObject({
      slug: `archive:${infohash}`,
      fallbackLabel: "#a1b2c3d4e5",
      isContextual: true,
    });

    const oapId =
      "oap:tree:sha256:6b86b273ff34fce19d6b804eff5a3f5747ada4eaa22f1d49c01e52ddb7875b4b";
    const r5 = resolveRouteChatChannel(`/model/${encodeURIComponent(oapId)}`);
    expect(r5).toMatchObject({
      slug: `archive:${oapId}`,
      fallbackLabel: "oap:6b86b273…",
      isContextual: true,
    });
  });

  it("returns null on global navigation routes", () => {
    expect(resolveRouteChatChannel("/")).toBeNull();
    expect(resolveRouteChatChannel("/discover")).toBeNull();
    expect(resolveRouteChatChannel("/discover/3d")).toBeNull();
    expect(resolveRouteChatChannel("/swarm/3d")).toBeNull();
    expect(resolveRouteChatChannel("/guides/pull-first-model")).toBeNull();
    expect(resolveRouteChatChannel("/p/npub1test")).toBeNull();
  });
});

describe("NIP-28 kind:42 event building & strict verification", () => {
  it("builds, signs, and parses a kind:42 channel message with reply threading", () => {
    const sk = generateSecretKey();
    const pk = getPublicKey(sk);
    const parentId = "f".repeat(64);
    const parentAuthor = "e".repeat(64);

    const tpl = buildChatMessageTemplate({
      channelSlug: "swarm",
      content: "  Seeding Qwen/Qwen3-8B-GGUF on 10Gbps!  ",
      relayHint: DEFAULT_RELAYS[0],
      replyToEventId: parentId,
      replyToPubkey: parentAuthor,
      createdAt: 1_760_000_000,
    });

    expect(tpl.kind).toBe(NIP28_CHANNEL_MESSAGE_KIND);
    const signed = finalizeEvent(tpl, sk);
    const parsed = parseChatMessageEvent(signed);

    expect(parsed).not.toBeNull();
    expect(parsed?.pubkey).toBe(pk);
    expect(parsed?.channelId).toBe(deriveChannelId("swarm"));
    expect(parsed?.channelSlug).toBe("swarm");
    expect(parsed?.replyToId).toBe(parentId);
    expect(parsed?.replyToPubkey).toBe(parentAuthor);
    expect(parsed?.content).toBe("Seeding Qwen/Qwen3-8B-GGUF on 10Gbps!");
  });

  it("rejects tampered signatures, missing root tags, and empty messages", () => {
    const sk = generateSecretKey();
    const signed = finalizeEvent(
      buildChatMessageTemplate({
        channelSlug: "general",
        content: "hello nostrface",
      }),
      sk,
    );

    // Tampered content invalidates Schnorr signature
    expect(parseChatMessageEvent({ ...signed, content: "tampered" })).toBeNull();

    // Missing e-tag
    const noETag = finalizeEvent(
      {
        kind: 42,
        created_at: 1_760_000_000,
        tags: [["t", "nostrface"]],
        content: "orphan message",
      },
      sk,
    );
    expect(parseChatMessageEvent(noETag)).toBeNull();

    // Empty message rejected by builder
    expect(() =>
      buildChatMessageTemplate({ channelSlug: "general", content: "   " }),
    ).toThrow(/empty/);
  });

  it("builds a kind:0 profile handle template preserving nip05", () => {
    const tpl = buildProfileNameTemplate("XBToshi", {
      nip05: "_@openarchiveprotocol.org",
    });
    expect(tpl.kind).toBe(0);
    expect(JSON.parse(tpl.content)).toEqual({
      name: "XBToshi",
      display_name: "XBToshi",
      nip05: "_@openarchiveprotocol.org",
    });
  });
});

describe("Isolated anonymous chat identity (burner npub)", () => {
  it("isolates the anonymous chat key from the primary local key and supports rotation", () => {
    expect(loadChatIdentityMode()).toBe("primary");
    saveChatIdentityMode("anon");
    expect(loadChatIdentityMode()).toBe("anon");

    const primary = loadOrCreateLocalKey();
    const anon1 = loadOrCreateAnonChatKey();
    const anon1Reloaded = loadOrCreateAnonChatKey();

    expect(anon1.pubkey).toMatch(/^[0-9a-f]{64}$/);
    expect(anon1.pubkey).not.toBe(primary.pubkey.toLowerCase());
    expect(anon1Reloaded.pubkey).toBe(anon1.pubkey);

    const anon2 = rotateAnonChatKey();
    expect(anon2.pubkey).toMatch(/^[0-9a-f]{64}$/);
    expect(anon2.pubkey).not.toBe(anon1.pubkey);
    expect(anon2.pubkey).not.toBe(primary.pubkey.toLowerCase());
    expect(loadOrCreateAnonChatKey().pubkey).toBe(anon2.pubkey);
  });
});

describe("XSS-safe rich message tokenizer", () => {
  it("tokenizes inline code, https URLs, OAP Content IDs, and org/repo slugs safely", () => {
    const oap =
      "oap:tree:sha256:6b86b273ff34fce19d6b804eff5a3f5747ada4eaa22f1d49c01e52ddb7875b4b";
    const ghUrl = "https://github.com/nostrface/nostrface";
    const tokens = tokenizeChatContent(
      `Run \`nf pull Qwen/Qwen3-8B\` for deepseek-ai/DeepSeek-R1 (${oap}) at ${ghUrl}! Score 24/7 <script>alert(1)</script>`,
    );

    expect(tokens).toEqual([
      { type: "text", value: "Run " },
      { type: "code", value: "nf pull Qwen/Qwen3-8B" },
      { type: "text", value: " for " },
      { type: "repo", value: "deepseek-ai/DeepSeek-R1", to: "/deepseek-ai/DeepSeek-R1" },
      { type: "text", value: " (" },
      { type: "oap", value: oap, to: `/model/${oap}` },
      { type: "text", value: ") at " },
      { type: "url", value: ghUrl, href: ghUrl },
      { type: "text", value: "! Score 24/7 <script>alert(1)</script>" },
    ]);
  });
});

describe("Public chat UI state store", () => {
  it("tracks open/close toggles and clears unread badge when opened", () => {
    expect(getPublicChatUiState().isOpen).toBe(false);
    setPublicChatUnreadCount(4);
    expect(getPublicChatUiState().unreadCount).toBe(4);

    openPublicChat("swarm");
    expect(getPublicChatUiState()).toEqual({
      isOpen: true,
      unreadCount: 0,
      requestedChannelSlug: "swarm",
    });

    togglePublicChat();
    expect(getPublicChatUiState().isOpen).toBe(false);
    closePublicChat();
    expect(getPublicChatUiState().isOpen).toBe(false);
  });
});
