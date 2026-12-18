/**
 * Sovereign NIP-28 Public Chatroom protocol & UI store (`kind: 42` channel messages).
 *
 * Design:
 * - Standard NIP-28 (`kind: 40` creation, `kind: 41` metadata, `kind: 42` message)
 *   so chatting on NostrFace never pollutes a user's personal `kind: 1` feed on
 *   microblog clients, while interoperating cleanly with NIP-01/NIP-28 relays.
 * - Deterministic 64-hex root channel IDs (`sha256("nostrface:nip28:channel:<slug>")`)
 *   so clearnet, Tor `.onion`, Nsite, and self-hosted relays converge on the exact
 *   same `#e` channel roots without any central bootstrap event.
 * - Automatic contextual rooms when viewing any model or dataset route
 *   (`/models/:org/:repo`, `/datasets/:org/:repo`, `/model/:hashOrOap`, `/:org/:repo`).
 * - Switchable isolated Anonymous burner `npub` (`loadOrCreateAnonChatKey` /
 *   `rotateAnonChatKey`) stored separately from `openweights:nsec` and NIP-07.
 * - Pure XSS-safe rich content tokenizer (`org/repo`, `oap:...`, inline `` `code` ``,
 *   and `https://` links) with zero `dangerouslySetInnerHTML`.
 */

import { useSyncExternalStore } from "react";
import {
  generateSecretKey,
  getEventHash,
  getPublicKey,
  type Event,
  type EventTemplate,
} from "nostr-tools";
import {
  isValidOapContentId,
  sha256BytesSync,
  verifySignedEvent,
} from "@nostrface/core";

export const NIP28_CHANNEL_CREATE_KIND = 40;
export const NIP28_CHANNEL_META_KIND = 41;
export const NIP28_CHANNEL_MESSAGE_KIND = 42;

/** Maximum user-entered chat message length in the UI composer. */
export const MAX_CHAT_MESSAGE_LENGTH = 560;
/** Maximum accepted wire length when parsing incoming `kind: 42` events. */
export const MAX_WIRE_CHAT_MESSAGE_LENGTH = 2000;

export const CHANNEL_SEED_PREFIX = "nostrface:nip28:channel:";

const CHAT_OPEN_STORAGE_KEY = "openweights:chatOpen";
const CHAT_LAST_READ_STORAGE_KEY = "openweights:chatLastRead:v1";
const CHAT_IDENTITY_MODE_STORAGE_KEY = "openweights:chatIdentityMode";
const CHAT_ANON_NSEC_STORAGE_KEY = "openweights:chatAnonNsec";

const HEX64_RE = /^[0-9a-f]{64}$/i;
const REPO_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

const RESERVED_TOP_ROUTES = new Set([
  "models",
  "datasets",
  "discover",
  "search",
  "model",
  "p",
  "swarm",
  "archive",
  "publish",
  "cli",
  "guides",
  "settings",
  "privacy",
  "terms",
  "donate",
  "donation",
  "api",
  "assets",
]);

const utf8Enc = new TextEncoder();

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function normalizeChannelSlug(slug: string): string {
  return slug.trim().toLowerCase();
}

/**
 * Deterministically derives a 64-char lowercase hex NIP-28 channel root ID
 * from a canonical slug (`sha256("nostrface:nip28:channel:<slug>")`).
 */
export function deriveChannelId(slug: string): string {
  const norm = normalizeChannelSlug(slug);
  if (!norm) {
    throw new Error("deriveChannelId: channel slug must not be empty");
  }
  return bytesToHex(sha256BytesSync(utf8Enc.encode(`${CHANNEL_SEED_PREFIX}${norm}`)));
}

export interface ChatChannelSpec {
  slug: string;
  channelId: string;
  labelKey?: string;
  fallbackLabel: string;
  topicKey: string;
  targetLabel?: string;
  isContextual: boolean;
}

export const BUILTIN_CHAT_CHANNELS: readonly ChatChannelSpec[] = [
  {
    slug: "general",
    channelId: deriveChannelId("general"),
    labelKey: "chat.channel.general",
    fallbackLabel: "#general",
    topicKey: "chat.topic.general",
    isContextual: false,
  },
  {
    slug: "models",
    channelId: deriveChannelId("models"),
    labelKey: "chat.channel.models",
    fallbackLabel: "#models",
    topicKey: "chat.topic.models",
    isContextual: false,
  },
  {
    slug: "swarm",
    channelId: deriveChannelId("swarm"),
    labelKey: "chat.channel.swarm",
    fallbackLabel: "#swarm",
    topicKey: "chat.topic.swarm",
    isContextual: false,
  },
] as const;

function safeDecodeSegment(seg: string): string | null {
  try {
    return decodeURIComponent(seg).trim();
  } catch {
    return null;
  }
}

/**
 * Inspects the active React Router pathname and returns a contextual archive
 * chat channel when the user is viewing a model or dataset detail route.
 */
export function resolveRouteChatChannel(pathname: string): ChatChannelSpec | null {
  if (!pathname || typeof pathname !== "string") return null;
  const rawParts = pathname
    .split("?")[0]
    .split("#")[0]
    .split("/")
    .filter(Boolean);
  if (rawParts.length < 2 || rawParts.length > 3) return null;

  const parts: string[] = [];
  for (const seg of rawParts) {
    const dec = safeDecodeSegment(seg);
    if (!dec) return null;
    parts.push(dec);
  }

  // `/models/:org/:repo` or `/datasets/:org/:repo`
  if (parts.length === 3) {
    const prefix = parts[0].toLowerCase();
    if (prefix !== "models" && prefix !== "datasets") return null;
    const [, org, repo] = parts;
    if (!REPO_SEGMENT_RE.test(org) || !REPO_SEGMENT_RE.test(repo)) return null;
    const target = `${org}/${repo}`;
    const slug = `repo:${target.toLowerCase()}`;
    return {
      slug,
      channelId: deriveChannelId(slug),
      fallbackLabel: target,
      targetLabel: target,
      topicKey: "chat.topic.contextual",
      isContextual: true,
    };
  }

  // `/model/:infohashOrOapId`
  if (parts[0].toLowerCase() === "model") {
    const id = parts[1].toLowerCase();
    if (isValidOapContentId(id)) {
      const hexTail = id.split(":").pop() ?? id;
      const label = `oap:${hexTail.slice(0, 8)}…`;
      const slug = `archive:${id}`;
      return {
        slug,
        channelId: deriveChannelId(slug),
        fallbackLabel: label,
        targetLabel: label,
        topicKey: "chat.topic.contextual",
        isContextual: true,
      };
    }
    if (/^[0-9a-f]{40,64}$/.test(id)) {
      const label = `#${id.slice(0, 10)}`;
      const slug = `archive:${id}`;
      return {
        slug,
        channelId: deriveChannelId(slug),
        fallbackLabel: label,
        targetLabel: label,
        topicKey: "chat.topic.contextual",
        isContextual: true,
      };
    }
    return null;
  }

  // `/:org/:repo`
  if (RESERVED_TOP_ROUTES.has(parts[0].toLowerCase())) return null;
  const [org, repo] = parts;
  if (!REPO_SEGMENT_RE.test(org) || !REPO_SEGMENT_RE.test(repo)) return null;
  if (/\.(?:json|html|xml|txt|js|css|png|svg|ico)$/i.test(repo)) return null;
  const target = `${org}/${repo}`;
  const slug = `repo:${target.toLowerCase()}`;
  return {
    slug,
    channelId: deriveChannelId(slug),
    fallbackLabel: target,
    targetLabel: target,
    topicKey: "chat.topic.contextual",
    isContextual: true,
  };
}

// ---------------------------------------------------------------------------
// NIP-28 Event Template Builders & Verified Parsers
// ---------------------------------------------------------------------------

export interface ChatMessageBuildInput {
  channelSlug: string;
  channelId?: string;
  content: string;
  relayHint?: string;
  replyToEventId?: string | null;
  replyToPubkey?: string | null;
  createdAt?: number;
}

export function buildChatMessageTemplate(input: ChatMessageBuildInput): EventTemplate {
  const slug = normalizeChannelSlug(input.channelSlug);
  if (!slug) {
    throw new Error("buildChatMessageTemplate: channelSlug is required");
  }
  const channelId = (input.channelId ?? deriveChannelId(slug)).trim().toLowerCase();
  if (!HEX64_RE.test(channelId)) {
    throw new Error(`buildChatMessageTemplate: invalid 64-hex channelId "${channelId}"`);
  }
  const trimmed = input.content.replace(/\r\n/g, "\n").trim();
  if (!trimmed) {
    throw new Error("buildChatMessageTemplate: message content must not be empty");
  }
  if (trimmed.length > MAX_CHAT_MESSAGE_LENGTH) {
    throw new Error(
      `buildChatMessageTemplate: message exceeds ${MAX_CHAT_MESSAGE_LENGTH} chars`,
    );
  }

  const relayHint = input.relayHint?.trim() ?? "";
  const tags: string[][] = [["e", channelId, relayHint, "root"]];

  const replyId = input.replyToEventId?.trim().toLowerCase() ?? "";
  if (replyId && HEX64_RE.test(replyId) && replyId !== channelId) {
    tags.push(["e", replyId, relayHint, "reply"]);
  }

  const replyPk = input.replyToPubkey?.trim().toLowerCase() ?? "";
  if (replyPk && HEX64_RE.test(replyPk)) {
    tags.push(["p", replyPk, relayHint]);
  }

  tags.push(["c", slug]);
  tags.push(["t", "nostrface"]);

  return {
    kind: NIP28_CHANNEL_MESSAGE_KIND,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
    tags,
    content: trimmed,
  };
}

export interface ParsedChatMessage {
  id: string;
  pubkey: string;
  createdAt: number;
  content: string;
  channelId: string;
  channelSlug: string | null;
  replyToId: string | null;
  replyToPubkey: string | null;
  event: Event;
}

/**
 * Verifies and parses a NIP-28 `kind: 42` channel message event.
 * Returns `null` if signature, kind, root channel tag, or content bounds fail.
 */
export function parseChatMessageEvent(
  event: Event | null | undefined,
  options: { skipSignatureVerification?: boolean } = {},
): ParsedChatMessage | null {
  if (!event || event.kind !== NIP28_CHANNEL_MESSAGE_KIND) return null;
  if (
    typeof event.id !== "string" ||
    !HEX64_RE.test(event.id) ||
    typeof event.pubkey !== "string" ||
    !HEX64_RE.test(event.pubkey) ||
    typeof event.created_at !== "number" ||
    !Number.isFinite(event.created_at) ||
    typeof event.content !== "string" ||
    !Array.isArray(event.tags)
  ) {
    return null;
  }
  const trimmed = event.content.trim();
  if (!trimmed || event.content.length > MAX_WIRE_CHAT_MESSAGE_LENGTH) {
    return null;
  }
  if (!options.skipSignatureVerification) {
    // Reconstruct plain NIP-01 object so nostr-tools' cached verifiedSymbol never short-circuits tampered clones.
    const plain: Event = {
      id: event.id,
      pubkey: event.pubkey,
      created_at: event.created_at,
      kind: event.kind,
      tags: event.tags,
      content: event.content,
      sig: event.sig,
    };
    if (getEventHash(plain) !== plain.id || !verifySignedEvent(plain)) {
      return null;
    }
  }

  const eTags = event.tags.filter(
    (t): t is string[] => Array.isArray(t) && t[0] === "e" && typeof t[1] === "string" && HEX64_RE.test(t[1]),
  );
  if (eTags.length === 0) return null;

  const rootTag = eTags.find((t) => t[3] === "root") ?? eTags[0];
  const channelId = rootTag[1].toLowerCase();

  let replyToId: string | null = null;
  const markedReply = eTags.find((t) => t[3] === "reply" && t[1].toLowerCase() !== channelId);
  if (markedReply) {
    replyToId = markedReply[1].toLowerCase();
  } else {
    const unmarkedReply = eTags.find((t) => t !== rootTag && t[1].toLowerCase() !== channelId);
    if (unmarkedReply) replyToId = unmarkedReply[1].toLowerCase();
  }

  const replyToPubkey =
    event.tags
      .find(
        (t): t is string[] =>
          Array.isArray(t) && t[0] === "p" && typeof t[1] === "string" && HEX64_RE.test(t[1]),
      )?.[1]
      .toLowerCase() ?? null;

  const rawSlug = event.tags.find((t) => Array.isArray(t) && t[0] === "c" && typeof t[1] === "string")?.[1];
  const channelSlug = rawSlug ? normalizeChannelSlug(rawSlug) || null : null;

  return {
    id: event.id.toLowerCase(),
    pubkey: event.pubkey.toLowerCase(),
    createdAt: event.created_at,
    content: trimmed,
    channelId,
    channelSlug,
    replyToId,
    replyToPubkey,
    event,
  };
}

/**
 * Builds a NIP-01 `kind: 0` profile metadata template preserving cached avatar/nip05
 * so chat users can set or update their public display handle inline.
 */
export function buildProfileNameTemplate(
  displayName: string,
  existing?: { picture?: string | null; nip05?: string | null } | null,
  createdAt?: number,
): EventTemplate {
  const clean = displayName.trim().replace(/\s+/g, " ").slice(0, 48);
  if (!clean) {
    throw new Error("buildProfileNameTemplate: display name must not be empty");
  }
  const payload: Record<string, string> = {
    name: clean,
    display_name: clean,
  };
  if (existing?.picture) payload.picture = existing.picture;
  if (existing?.nip05) payload.nip05 = existing.nip05;
  return {
    kind: 0,
    created_at: createdAt ?? Math.floor(Date.now() / 1000),
    tags: [],
    content: JSON.stringify(payload),
  };
}

// ---------------------------------------------------------------------------
// XSS-Safe Rich Content Tokenizer
// ---------------------------------------------------------------------------

export type ChatContentToken =
  | { type: "text"; value: string }
  | { type: "code"; value: string }
  | { type: "url"; value: string; href: string }
  | { type: "oap"; value: string; to: string }
  | { type: "repo"; value: string; to: string };

const RICH_TOKEN_MASTER_RE =
  /`([^`\n]{1,160})`|https:\/\/[^\s<>"'`]+|\boap:(?:tree|blob):(?:blake3|sha256|sha3-256):[0-9a-f]{64}\b|(?<![A-Za-z0-9_/:.-])([A-Za-z0-9][A-Za-z0-9._-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{1,63})(?![A-Za-z0-9_/:.-])/gi;

function pushText(out: ChatContentToken[], value: string): void {
  if (!value) return;
  const last = out[out.length - 1];
  if (last && last.type === "text") {
    last.value += value;
  } else {
    out.push({ type: "text", value });
  }
}

function sanitizeHttpsUrl(raw: string): { clean: string; trailing: string } | null {
  let clean = raw;
  let trailing = "";
  while (clean.length > 8 && /[.,;:!?)}\]]$/.test(clean)) {
    const ch = clean[clean.length - 1];
    // Preserve balanced closing parens in Wikipedia/Markdown-free URLs
    if (ch === ")") {
      const opens = (clean.match(/\(/g) ?? []).length;
      const closes = (clean.match(/\)/g) ?? []).length;
      if (closes <= opens) break;
    }
    trailing = ch + trailing;
    clean = clean.slice(0, -1);
  }
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== "https:" || !parsed.hostname) return null;
    return { clean, trailing };
  } catch {
    return null;
  }
}

function isLikelyModelRepoRef(candidate: string): boolean {
  const slash = candidate.indexOf("/");
  if (slash <= 0 || slash >= candidate.length - 1) return false;
  const org = candidate.slice(0, slash);
  const repo = candidate.slice(slash + 1);
  // Require at least one ASCII letter in both org and repo so fractions/dates ("3/12", "24/7") stay plain text.
  if (!/[A-Za-z]/.test(org) || !/[A-Za-z]/.test(repo)) return false;
  if (org.length < 2 || repo.length < 2) return false;
  if (RESERVED_TOP_ROUTES.has(org.toLowerCase())) return false;
  return true;
}

/**
 * Splits a plain-text chat message into typed tokens (`text`, `code`, `url`, `oap`, `repo`)
 * for safe React element rendering without HTML parsing.
 */
export function tokenizeChatContent(text: string): ChatContentToken[] {
  if (!text) return [];
  const out: ChatContentToken[] = [];
  let lastIndex = 0;
  RICH_TOKEN_MASTER_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = RICH_TOKEN_MASTER_RE.exec(text)) !== null) {
    const full = match[0];
    const start = match.index;
    if (start > lastIndex) {
      pushText(out, text.slice(lastIndex, start));
    }

    if (match[1] !== undefined) {
      out.push({ type: "code", value: match[1] });
    } else if (full.toLowerCase().startsWith("https://")) {
      const valid = sanitizeHttpsUrl(full);
      if (valid) {
        out.push({ type: "url", value: valid.clean, href: valid.clean });
        if (valid.trailing) pushText(out, valid.trailing);
      } else {
        pushText(out, full);
      }
    } else if (full.toLowerCase().startsWith("oap:")) {
      const lower = full.toLowerCase();
      if (isValidOapContentId(lower)) {
        out.push({ type: "oap", value: lower, to: `/model/${lower}` });
      } else {
        pushText(out, full);
      }
    } else if (match[2] !== undefined) {
      const repoRef = match[2];
      if (isLikelyModelRepoRef(repoRef)) {
        out.push({ type: "repo", value: repoRef, to: `/${repoRef}` });
      } else {
        pushText(out, full);
      }
    } else {
      pushText(out, full);
    }

    lastIndex = start + full.length;
  }

  if (lastIndex < text.length) {
    pushText(out, text.slice(lastIndex));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Shared TopNavBar <-> PublicChatWidget UI Store
// ---------------------------------------------------------------------------

export interface PublicChatUiState {
  isOpen: boolean;
  unreadCount: number;
  requestedChannelSlug: string | null;
}

function readInitialOpenState(): boolean {
  try {
    return globalThis.localStorage?.getItem(CHAT_OPEN_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

let uiState: PublicChatUiState = {
  isOpen: readInitialOpenState(),
  unreadCount: 0,
  requestedChannelSlug: null,
};

const uiListeners = new Set<() => void>();

function notifyUi(): void {
  for (const fn of [...uiListeners]) {
    try {
      fn();
    } catch {
      /* isolate listener errors */
    }
  }
}

function persistOpenState(isOpen: boolean): void {
  try {
    if (isOpen) globalThis.localStorage?.setItem(CHAT_OPEN_STORAGE_KEY, "1");
    else globalThis.localStorage?.removeItem(CHAT_OPEN_STORAGE_KEY);
  } catch {
    /* ignore storage errors */
  }
}

export function getPublicChatUiState(): PublicChatUiState {
  return uiState;
}

export function subscribePublicChatUi(listener: () => void): () => void {
  uiListeners.add(listener);
  return () => {
    uiListeners.delete(listener);
  };
}

export function usePublicChatUiState(): PublicChatUiState {
  return useSyncExternalStore(
    subscribePublicChatUi,
    getPublicChatUiState,
    getPublicChatUiState,
  );
}

export function openPublicChat(channelSlug?: string): void {
  persistOpenState(true);
  uiState = {
    ...uiState,
    isOpen: true,
    unreadCount: 0,
    requestedChannelSlug: channelSlug ? normalizeChannelSlug(channelSlug) : uiState.requestedChannelSlug,
  };
  notifyUi();
}

export function closePublicChat(): void {
  if (!uiState.isOpen) return;
  persistOpenState(false);
  uiState = {
    ...uiState,
    isOpen: false,
  };
  notifyUi();
}

export function togglePublicChat(): void {
  if (uiState.isOpen) closePublicChat();
  else openPublicChat();
}

export function clearRequestedChatChannel(): void {
  if (!uiState.requestedChannelSlug) return;
  uiState = { ...uiState, requestedChannelSlug: null };
  notifyUi();
}

export function setPublicChatUnreadCount(count: number): void {
  const next = Math.max(0, Math.floor(count));
  if (uiState.unreadCount === next) return;
  uiState = { ...uiState, unreadCount: next };
  notifyUi();
}

export function loadChatLastReadMap(): Record<string, number> {
  try {
    const raw = globalThis.localStorage?.getItem(CHAT_LAST_READ_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveChatLastRead(channelId: string, unixSec: number): Record<string, number> {
  const map = loadChatLastReadMap();
  const prev = map[channelId] ?? 0;
  const nextTs = Math.max(prev, Math.floor(unixSec));
  map[channelId] = nextTs;
  try {
    const entries = Object.entries(map)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 48);
    globalThis.localStorage?.setItem(
      CHAT_LAST_READ_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(entries)),
    );
  } catch {
    /* ignore storage errors */
  }
  return map;
}

// ---------------------------------------------------------------------------
// Isolated Anonymous Chat Identity (Unlinked Burner npub)
// ---------------------------------------------------------------------------

export type ChatIdentityMode = "primary" | "anon";

let memoryIdentityMode: ChatIdentityMode = "primary";
let memoryAnonSecretKey: Uint8Array | null = null;

function hexToBytes32(hex: string): Uint8Array | null {
  const clean = hex.trim().toLowerCase();
  if (!HEX64_RE.test(clean)) return null;
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function loadChatIdentityMode(): ChatIdentityMode {
  try {
    const raw = globalThis.localStorage?.getItem(CHAT_IDENTITY_MODE_STORAGE_KEY);
    if (raw === "anon") return "anon";
    if (raw === "primary") return "primary";
  } catch {
    /* fall back to in-memory mode */
  }
  return memoryIdentityMode;
}

export function saveChatIdentityMode(mode: ChatIdentityMode): ChatIdentityMode {
  const next: ChatIdentityMode = mode === "anon" ? "anon" : "primary";
  memoryIdentityMode = next;
  try {
    if (next === "anon") {
      globalThis.localStorage?.setItem(CHAT_IDENTITY_MODE_STORAGE_KEY, "anon");
    } else {
      globalThis.localStorage?.removeItem(CHAT_IDENTITY_MODE_STORAGE_KEY);
    }
  } catch {
    /* storage unavailable — keep in memory */
  }
  return next;
}

/**
 * Loads or creates an isolated burner keypair dedicated strictly to anonymous chat.
 * Never reads or overwrites the user's primary `openweights:nsec` key or NIP-07 signer.
 */
export function loadOrCreateAnonChatKey(): { secretKey: Uint8Array; pubkey: string } {
  try {
    const raw = globalThis.localStorage?.getItem(CHAT_ANON_NSEC_STORAGE_KEY);
    if (raw) {
      const parsed = hexToBytes32(raw);
      if (parsed) {
        memoryAnonSecretKey = parsed;
        return { secretKey: parsed, pubkey: getPublicKey(parsed).toLowerCase() };
      }
    }
  } catch {
    /* ignore storage errors */
  }
  if (memoryAnonSecretKey) {
    return {
      secretKey: memoryAnonSecretKey,
      pubkey: getPublicKey(memoryAnonSecretKey).toLowerCase(),
    };
  }
  return rotateAnonChatKey();
}

/**
 * Generates and persists a brand-new unlinkable anonymous chat keypair (`npub`).
 */
export function rotateAnonChatKey(): { secretKey: Uint8Array; pubkey: string } {
  const secretKey = generateSecretKey();
  memoryAnonSecretKey = secretKey;
  try {
    globalThis.localStorage?.setItem(CHAT_ANON_NSEC_STORAGE_KEY, bytesToHex(secretKey));
  } catch {
    /* storage unavailable — keep in memory */
  }
  return { secretKey, pubkey: getPublicKey(secretKey).toLowerCase() };
}

/** Test helper: resets in-memory chat UI & anonymous identity state cleanly. */
export function __resetPublicChatUiForTest(): void {
  try {
    globalThis.localStorage?.removeItem(CHAT_OPEN_STORAGE_KEY);
    globalThis.localStorage?.removeItem(CHAT_LAST_READ_STORAGE_KEY);
    globalThis.localStorage?.removeItem(CHAT_IDENTITY_MODE_STORAGE_KEY);
    globalThis.localStorage?.removeItem(CHAT_ANON_NSEC_STORAGE_KEY);
  } catch {
    /* ignore */
  }
  memoryIdentityMode = "primary";
  memoryAnonSecretKey = null;
  uiState = { isOpen: false, unreadCount: 0, requestedChannelSlug: null };
  notifyUi();
}
