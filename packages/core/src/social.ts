/**
 * Social & coordination events (PRD §5.4) + trust classification (PRD §6):
 *
 *  - kind 2004  comments on a model event (`e` root = kind-2003 event id,
 *                optional `a` model address, `p` publisher, content = text)
 *  - kind 2005  "I'm seeding this" status (`x` infohash, `t` modelId)
 *  - kind 1984  NIP-56 report (`type` tag, `e` reported event, `p` target,
 *                `x` infohash)
 *  - kind 10000 mute list (`p` tags) — parse/build for local filtering
 *  - verifySignedEvent (browser-safe nostr-tools verifyEvent) and
 *    classifyTrust (verified / followed / low-trust)
 *
 * Browser-safe: nostr-tools verifyEvent/finalizeEvent run on pure-JS
 * secp256k1 in the browser, no node built-ins.
 */

import {
  finalizeEvent,
  verifyEvent,
  type Event,
  type EventTemplate,
} from "nostr-tools";

export const DELETION_EVENT_KIND = 5;
export const REACTION_EVENT_KIND = 7;
export const COMMENT_EVENT_KIND = 2004;
export const SEEDING_STATUS_KIND = 2005;
export const REPORT_EVENT_KIND = 1984;
export const MUTE_LIST_KIND = 10000;

/** Strict browser-safe signature check (nostr-tools verifyEvent). */
export function verifySignedEvent(event: Event | null | undefined): boolean {
  if (!event) return false;
  try {
    return verifyEvent(event);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// kind 2004 — comments
// ---------------------------------------------------------------------------

export interface CommentInput {
  /** id of the kind-2003 model event this comment replies to */
  rootEventId: string;
  /** optional relay hint for the root event */
  rootRelayHint?: string;
  /** model address (e.g. "org/model") → `a` tag */
  modelAddress?: string;
  /** publisher of the root event → `p` tag */
  publisherPubkey?: string;
  /** comment text */
  content: string;
  createdAt?: number;
}

export function buildCommentTags(input: CommentInput): string[][] {
  if (!/^[0-9a-f]{64}$/i.test(input.rootEventId)) {
    throw new Error(`buildCommentTags: invalid root event id "${input.rootEventId}"`);
  }
  const tags: string[][] = [
    ["e", input.rootEventId.toLowerCase(), input.rootRelayHint ?? "", "root"],
  ];
  if (input.modelAddress) tags.push(["a", input.modelAddress]);
  if (input.publisherPubkey) {
    tags.push(["p", input.publisherPubkey.toLowerCase()]);
  }
  return tags;
}

/** Create and sign a kind-2004 comment. */
export function createCommentEvent(
  input: CommentInput,
  secretKey: Uint8Array,
): Event {
  const template: EventTemplate = {
    kind: COMMENT_EVENT_KIND,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
    tags: buildCommentTags(input),
    content: input.content,
  };
  return finalizeEvent(template, secretKey);
}

export interface ParsedCommentEvent {
  event: Event;
  rootEventId: string;
  modelAddress?: string;
  publisherPubkey?: string;
  content: string;
}

/** Verify signature (strict) and extract comment fields; null on bad input. */
export function parseCommentEvent(event: Event): ParsedCommentEvent | null {
  if (!event || event.kind !== COMMENT_EVENT_KIND) return null;
  if (!verifySignedEvent(event)) return null;
  const root = event.tags.find((t) => t[0] === "e")?.[1];
  const content = event.content.trim();
  if (!root || !content) return null;
  return {
    event,
    rootEventId: root.toLowerCase(),
    modelAddress: event.tags.find((t) => t[0] === "a")?.[1],
    publisherPubkey: event.tags.find((t) => t[0] === "p")?.[1]?.toLowerCase(),
    content: event.content,
  };
}

// ---------------------------------------------------------------------------
// kind 2005 — "I'm seeding this" status
// ---------------------------------------------------------------------------

export interface SeedingStatusInput {
  infoHashHex: string;
  modelId: string;
  /** optional free-form note (e.g. client/version) */
  note?: string;
  /** optional BEP-47/52 slice IDs (e.g. ["s00", "s03"]) when partial-slice seeding; omit/empty for full archive */
  slices?: string[];
  createdAt?: number;
}

export function buildSeedingStatusTags(input: SeedingStatusInput): string[][] {
  const infoHashHex = input.infoHashHex.toLowerCase();
  if (!/^[0-9a-f]{40,64}$/.test(infoHashHex)) {
    throw new Error(`buildSeedingStatusTags: invalid infohash "${input.infoHashHex}"`);
  }
  const tags: string[][] = [
    ["x", infoHashHex],
    ["t", input.modelId],
  ];
  const seenSlices = new Set<string>();
  for (const raw of input.slices ?? []) {
    const m = raw.trim().match(/^s?(\d+)$/i);
    if (!m) continue;
    const norm = `s${String(Number(m[1])).padStart(2, "0")}`;
    if (seenSlices.has(norm)) continue;
    seenSlices.add(norm);
    tags.push(["slice", norm]);
  }
  return tags;
}

export function createSeedingStatusEvent(
  input: SeedingStatusInput,
  secretKey: Uint8Array,
): Event {
  const template: EventTemplate = {
    kind: SEEDING_STATUS_KIND,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
    tags: buildSeedingStatusTags(input),
    content: input.note ?? "",
  };
  return finalizeEvent(template, secretKey);
}

export interface ParsedSeedingStatus {
  event: Event;
  infoHashHex: string;
  modelId: string;
  note: string;
  /** BEP-47/52 slice IDs announced by a partial seeder (empty ⇒ full archive seeder). */
  slices: string[];
}

export function parseSeedingStatusEvent(event: Event): ParsedSeedingStatus | null {
  if (!event || event.kind !== SEEDING_STATUS_KIND) return null;
  if (!verifySignedEvent(event)) return null;
  const infoHashHex = event.tags.find((t) => t[0] === "x")?.[1];
  const modelId = event.tags.find((t) => t[0] === "t")?.[1];
  if (!infoHashHex || !modelId) return null;
  const slices: string[] = [];
  const seenSlices = new Set<string>();
  for (const t of event.tags) {
    if (t[0] !== "slice" || !t[1]) continue;
    const m = t[1].trim().match(/^s?(\d+)$/i);
    if (!m) continue;
    const norm = `s${String(Number(m[1])).padStart(2, "0")}`;
    if (!seenSlices.has(norm)) {
      seenSlices.add(norm);
      slices.push(norm);
    }
  }
  return {
    event,
    infoHashHex: infoHashHex.toLowerCase(),
    modelId,
    note: event.content,
    slices,
  };
}

// ---------------------------------------------------------------------------
// kind 1984 — NIP-56 reports
// ---------------------------------------------------------------------------

/** NIP-56 standard report types (free-form values also allowed). */
export const REPORT_TYPES = [
  "spam",
  "nudity",
  "illegal",
  "doxxing",
  "impersonation",
  "other",
] as const;

export interface ReportInput {
  /** NIP-56 report type, e.g. "spam" */
  reportType: string;
  /** id of the reported event */
  eventId: string;
  /** pubkey being reported */
  targetPubkey: string;
  /** infohash of the reported model (optional) */
  infoHashHex?: string;
  relayHint?: string;
  createdAt?: number;
}

export function buildReportTags(input: ReportInput): string[][] {
  if (!/^[0-9a-f]{64}$/i.test(input.eventId)) {
    throw new Error(`buildReportTags: invalid event id "${input.eventId}"`);
  }
  if (!/^[0-9a-f]{64}$/i.test(input.targetPubkey)) {
    throw new Error(`buildReportTags: invalid target pubkey "${input.targetPubkey}"`);
  }
  const tags: string[][] = [
    ["type", input.reportType],
    ["e", input.eventId.toLowerCase(), input.relayHint ?? "", "report"],
    ["p", input.targetPubkey.toLowerCase()],
  ];
  if (input.infoHashHex) {
    if (!/^[0-9a-f]{40,64}$/.test(input.infoHashHex.toLowerCase())) {
      throw new Error(`buildReportTags: invalid infohash "${input.infoHashHex}"`);
    }
    tags.push(["x", input.infoHashHex.toLowerCase()]);
  }
  return tags;
}

export function createReportEvent(
  input: ReportInput,
  secretKey: Uint8Array,
): Event {
  const template: EventTemplate = {
    kind: REPORT_EVENT_KIND,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
    tags: buildReportTags(input),
    content: "",
  };
  return finalizeEvent(template, secretKey);
}

export interface ParsedReport {
  event: Event;
  reportType: string;
  reportedEventId: string;
  targetPubkey: string;
  infoHashHex?: string;
}

export function parseReportEvent(event: Event): ParsedReport | null {
  if (!event || event.kind !== REPORT_EVENT_KIND) return null;
  if (!verifySignedEvent(event)) return null;
  const reportType = event.tags.find((t) => t[0] === "type")?.[1];
  const reportedEventId = event.tags.find((t) => t[0] === "e")?.[1];
  const targetPubkey = event.tags.find((t) => t[0] === "p")?.[1];
  if (!reportType || !reportedEventId || !targetPubkey) return null;
  return {
    event,
    reportType,
    reportedEventId: reportedEventId.toLowerCase(),
    targetPubkey: targetPubkey.toLowerCase(),
    infoHashHex: event.tags.find((t) => t[0] === "x")?.[1]?.toLowerCase(),
  };
}

// ---------------------------------------------------------------------------
// kind 10000 — mute list
// ---------------------------------------------------------------------------

export function buildMuteListTags(pubkeys: string[]): string[][] {
  const out: string[][] = [];
  const seen = new Set<string>();
  for (const p of pubkeys) {
    const hex = p.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(hex) || seen.has(hex)) continue;
    seen.add(hex);
    out.push(["p", hex]);
  }
  return out;
}

/** Create and sign a kind-10000 mute list. */
export function createMuteListEvent(
  pubkeys: string[],
  secretKey: Uint8Array,
  createdAt?: number,
): Event {
  return finalizeEvent(
    {
      kind: MUTE_LIST_KIND,
      created_at: createdAt ?? Math.floor(Date.now() / 1000),
      tags: buildMuteListTags(pubkeys),
      content: "",
    },
    secretKey,
  );
}

export interface ParsedMuteList {
  event: Event;
  pubkeys: string[];
}

export function parseMuteListEvent(event: Event): ParsedMuteList | null {
  if (!event || event.kind !== MUTE_LIST_KIND) return null;
  if (!verifySignedEvent(event)) return null;
  const pubkeys = event.tags
    .filter((t) => t[0] === "p" && t[1])
    .map((t) => t[1].toLowerCase());
  return { event, pubkeys };
}

// ---------------------------------------------------------------------------
// Trust classification (PRD §6: clear warnings on unverified / low-trust)
// ---------------------------------------------------------------------------

export type TrustLevel = "verified" | "followed" | "low-trust";

export interface TrustAssessmentInput {
  event: Event;
  /** is the publisher in the local follow list or direct social graph? */
  followed?: boolean;
  /** social graph follow distance (0 = self, 1 = direct follow, 2 = friend-of-friend, ...) */
  followDistance?: number | null;
  /** is the publisher overmuted in the active social graph? */
  overmuted?: boolean;
  /** do all files carry a published SHA-256 (hash-consistency signal)? */
  hashesPublished?: boolean;
  /** is a downloaded copy byte-verified against published hashes? */
  downloadVerified?: boolean;
}

export interface TrustAssessment {
  level: TrustLevel;
  signatureValid: boolean;
  followed: boolean;
  followDistance?: number | null;
  overmuted?: boolean;
  hashesPublished?: boolean;
  downloadVerified?: boolean;
  warnings: string[];
}

/**
 * Classify a model event's trust:
 *  - "verified"   signature valid AND publisher followed (not overmuted)
 *  - "followed"   signature valid but publisher not directly followed (not overmuted)
 *  - "low-trust"  invalid signature, missing published hashes, overmuted
 *                 (unfollowed) publisher, or a download that failed
 *                 verification against the published hashes (hash mismatch)
 */
export function classifyTrust(input: TrustAssessmentInput): TrustAssessment {
  const signatureValid = verifySignedEvent(input.event);
  const followed = Boolean(input.followed);
  const overmuted = Boolean(input.overmuted) && !followed;
  const warnings: string[] = [];

  if (!signatureValid) {
    warnings.push("signature invalid — do not trust this event");
  }
  if (overmuted) {
    warnings.push("publisher has more mutes than follows in your social graph");
  }
  if (input.hashesPublished === false) {
    warnings.push("publisher did not publish SHA-256 hashes for all files");
  }
  if (input.downloadVerified === false) {
    warnings.push("downloaded files do NOT match published hashes (hash mismatch)");
  }

  let level: TrustLevel;
  if (
    !signatureValid ||
    overmuted ||
    input.hashesPublished === false ||
    input.downloadVerified === false
  ) {
    level = "low-trust";
  } else if (followed) {
    level = "verified";
  } else {
    level = "followed";
  }
  return {
    level,
    signatureValid,
    followed,
    followDistance: input.followDistance,
    overmuted,
    hashesPublished: input.hashesPublished,
    downloadVerified: input.downloadVerified,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Swarm stats helpers (PRD §5.2: display seeders/leechers when reported)
// ---------------------------------------------------------------------------

export interface SwarmStats {
  seeders: number;
  leechers: number;
}

/**
 * Read optional `seeders`/`leechers` numeric tags from a raw event.
 * Returns null when the event carries no swarm stats.
 */
export function swarmStatsFor(event: Event): SwarmStats | null {
  if (!event) return null;
  let seeders: number | null = null;
  let leechers: number | null = null;
  for (const t of event.tags) {
    if (t[0] === "seeders" && t[1] && /^\d+$/.test(t[1])) seeders = Number(t[1]);
    if (t[0] === "leechers" && t[1] && /^\d+$/.test(t[1])) leechers = Number(t[1]);
  }
  if (seeders === null && leechers === null) return null;
  return { seeders: seeders ?? 0, leechers: leechers ?? 0 };
}

// ---------------------------------------------------------------------------
// kind 7 — NIP-25 archive likes / reactions (+ NIP-09 kind 5 unlike)
// ---------------------------------------------------------------------------

export interface ReactionInput {
  /** id of the kind-2003 model event being liked */
  targetEventId: string;
  /** BitTorrent infohash (`x` tag) so likes stay attached across metadata updates */
  infoHashHex: string;
  /** publisher pubkey of the kind-2003 event → `p` tag */
  publisherPubkey?: string;
  /** model address (e.g. "org/model") → optional `a` tag */
  modelId?: string;
  /** reaction content (default "+") */
  content?: string;
  createdAt?: number;
}

export interface ParsedReactionEvent {
  event: Event;
  targetEventId: string;
  infoHashHex: string;
  publisherPubkey?: string;
  modelId?: string;
  content: string;
  isDislike: boolean;
}

export function buildReactionTags(input: ReactionInput): string[][] {
  const hash = input.infoHashHex.trim().toLowerCase();
  if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(hash)) {
    throw new Error(`buildReactionTags: invalid infohash "${input.infoHashHex}"`);
  }
  const tags: string[][] = [];
  if (input.targetEventId && /^[0-9a-f]{64}$/i.test(input.targetEventId)) {
    tags.push(["e", input.targetEventId.toLowerCase()]);
  }
  if (input.publisherPubkey && /^[0-9a-f]{64}$/i.test(input.publisherPubkey)) {
    tags.push(["p", input.publisherPubkey.toLowerCase()]);
  }
  tags.push(["k", "2003"]);
  tags.push(["x", hash]);
  if (input.modelId && input.modelId.trim()) {
    tags.push(["a", input.modelId.trim()]);
  }
  return tags;
}

/** Create and sign a NIP-25 kind-7 like/reaction event for an archive. */
export function createReactionEvent(
  input: ReactionInput,
  secretKey: Uint8Array,
): Event {
  const template: EventTemplate = {
    kind: REACTION_EVENT_KIND,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
    tags: buildReactionTags(input),
    content: input.content ?? "+",
  };
  return finalizeEvent(template, secretKey);
}

/** Parse and signature-verify a NIP-25 kind-7 archive reaction event. */
export function parseReactionEvent(
  event: Event | null | undefined,
  opts?: { skipSignatureVerification?: boolean },
): ParsedReactionEvent | null {
  if (!event || event.kind !== REACTION_EVENT_KIND) return null;
  if (!opts?.skipSignatureVerification && !verifySignedEvent(event)) return null;
  const k = event.tags.find((t) => t[0] === "k")?.[1];
  if (k && k !== "2003") return null;
  const x = event.tags.find((t) => t[0] === "x")?.[1]?.trim().toLowerCase() ?? "";
  if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(x)) return null;
  const targetEventId = event.tags.find((t) => t[0] === "e")?.[1]?.trim().toLowerCase() ?? "";
  const publisherPubkey = event.tags.find((t) => t[0] === "p")?.[1]?.trim().toLowerCase();
  const modelId = event.tags.find((t) => t[0] === "a")?.[1]?.trim();
  const content = (event.content ?? "+").trim() || "+";
  return {
    event,
    targetEventId,
    infoHashHex: x,
    publisherPubkey: publisherPubkey && /^[0-9a-f]{64}$/.test(publisherPubkey) ? publisherPubkey : undefined,
    modelId: modelId || undefined,
    content,
    isDislike: content === "-",
  };
}

/** Build NIP-09 kind-5 deletion tags to remove a previously published kind-7 reaction. */
export function buildUnlikeDeletionTags(reactionEventId: string): string[][] {
  const id = reactionEventId.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(id)) {
    throw new Error(`buildUnlikeDeletionTags: invalid event id "${reactionEventId}"`);
  }
  return [
    ["e", id],
    ["k", String(REACTION_EVENT_KIND)],
  ];
}