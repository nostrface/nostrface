/**
 * Multi-publisher precedence, cryptographic Lab Claim verification, and
 * reproducible-build co-signer grouping for NostrFace model & dataset pages.
 *
 * Precedence (highest wins by default, never silently overridden by recency):
 *   1. official_lab — publisher's pubkey is declared in the upstream Hugging Face
 *                     repo's README.md via our README badge URL (`?npub=npub1...`),
 *                     YAML frontmatter (`nostr:` / `nostr_npub:`), invisible
 *                     `<!-- nostr: npub1... -->` comment, or `nostr-pubkey:` line.
 *   2. trusted      — publisher is trusted by the viewer's Web of Trust
 *                     (`isTrustedAuthority`: self, local follow, or kind:3 follow).
 *   3. unverified   — any other valid Schnorr-signed kind:2003 publisher (still
 *                     accessible in the Publishers switcher, never censored).
 */
import * as nip19 from "nostr-tools/nip19";
import type { ParsedModelEvent } from "@nostrface/core";

export type PublisherTier = "official_lab" | "trusted" | "unverified";

export interface RankedPublisher {
  model: ParsedModelEvent;
  tier: PublisherTier;
  labVerified: boolean;
  wotTrusted: boolean;
  /** Shares the same canonical BEP-52 v1 or v2 infohash as the primary publisher. */
  sameInfoHash: boolean;
}

export interface PublisherResolution {
  primary: RankedPublisher;
  /** All deduplicated publishers (1 newest signed event per pubkey), ranked best-first. */
  publishers: RankedPublisher[];
  /** Other publishers who signed the exact same canonical infohash (reproducible attestations). */
  coSigners: RankedPublisher[];
  /** Other publishers who signed a different infohash (e.g. another commit or repack). */
  otherEditions: RankedPublisher[];
}

const HEX64_RE = /^[0-9a-f]{64}$/i;
const NPUB_RE = /^npub1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{58}$/i;

function decodePubkeyToken(raw: string): string | null {
  const clean = raw
    .trim()
    .replace(/^['"`\s<[]+|['"`\s>,;\]]+$/g, "")
    .replace(/^nostr:/i, "");
  if (!clean) return null;
  if (HEX64_RE.test(clean)) return clean.toLowerCase();
  if (NPUB_RE.test(clean)) {
    try {
      const dec = nip19.decode(clean);
      if (dec.type === "npub" && typeof dec.data === "string" && HEX64_RE.test(dec.data)) {
        return dec.data.toLowerCase();
      }
    } catch {
      return null;
    }
  }
  return null;
}

function addTokensFromValue(value: string, out: Set<string>): void {
  // Handle single value, inline YAML arrays `[npub1..., npub1...]`, or comma/space-separated keys
  const stripped = value.replace(/^\[|\]$/g, "");
  for (const part of stripped.split(/[\s,]+/)) {
    const pk = decodePubkeyToken(part);
    if (pk) out.add(pk);
  }
}

/**
 * Extract cryptographically valid Nostr pubkeys explicitly declared by an upstream
 * repo in its README.md. Intentionally ignores random `npub1...` mentions in prose
 * to prevent false claims — only accepts:
 *   1. NostrFace README badge / archive URLs with `?npub=npub1...` (or `?pubkey=<hex>`)
 *   2. YAML frontmatter keys: `nostr`, `nostr_npub`, `nostr_npubs`, `nostr_pubkey`, `nostr_pubkeys`
 *   3. Explicit HTML comments: `<!-- nostr: npub1... -->` or `<!-- nostrface: npub1... -->`
 *   4. Standalone declaration lines: `nostr-pubkey: npub1...` / `nostr_npub: npub1...`
 */
export function extractDeclaredLabPubkeys(readmeText: string): string[] {
  if (!readmeText) return [];
  const found = new Set<string>();
  const text = readmeText.replace(/\r\n/g, "\n");

  // 1. NostrFace README badge or archive URL carrying `?npub=npub1...` / `?pubkey=...`
  const badgeUrlRe = /https?:\/\/(?:www\.)?nostrface\.co\/[^\s"'<>)\]]+/gi;
  let um: RegExpExecArray | null;
  while ((um = badgeUrlRe.exec(text)) !== null) {
    try {
      const normalized = um[0].replace(/&amp;/gi, "&");
      const u = new URL(normalized);
      const host = u.hostname.toLowerCase();
      if (host !== "nostrface.co" && host !== "www.nostrface.co") continue;
      for (const param of ["npub", "pubkey", "nostr"]) {
        for (const val of u.searchParams.getAll(param)) {
          const pk = decodePubkeyToken(val);
          if (pk) found.add(pk);
        }
      }
    } catch {
      /* ignore malformed URL */
    }
  }

  // 2. YAML frontmatter (must begin on line 1 with `---`)
  const fmMatch = text.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (fmMatch) {
    const fmLines = fmMatch[1].split("\n");
    let collectingList = false;
    for (const line of fmLines) {
      if (collectingList) {
        const item = line.match(/^\s+-\s+(.+)$/);
        if (item) {
          addTokensFromValue(item[1], found);
          continue;
        }
        if (line.trim() === "" || /^\s*#/.test(line)) continue;
        collectingList = false;
      }
      const keyMatch = line.match(
        /^\s*(?:nostr|nostr[-_]npubs?|nostr[-_]pubkeys?)\s*:\s*(.*)$/i,
      );
      if (keyMatch) {
        const val = keyMatch[1].replace(/\s+#.*$/, "").trim();
        if (val) {
          addTokensFromValue(val, found);
        } else {
          collectingList = true;
        }
      }
    }
  }

  // 2. Explicit HTML comments anywhere in README (invisible on HF rendered page)
  const commentRe = /<!--\s*(?:nostr|nostrface|nostr[-_]npub|nostr[-_]pubkey)\s*:\s*([^>]+?)\s*-->/gi;
  let cm: RegExpExecArray | null;
  while ((cm = commentRe.exec(text)) !== null) {
    addTokensFromValue(cm[1], found);
  }

  // 3. Explicit standalone key-value line in body (e.g. `nostr-pubkey: npub1...`)
  const lineRe = /^[ \t]*(?:nostr[-_]pubkey|nostr[-_]npub)\s*:\s*([^\n#]+)$/gim;
  let lm: RegExpExecArray | null;
  while ((lm = lineRe.exec(text)) !== null) {
    addTokensFromValue(lm[1], found);
  }

  return Array.from(found);
}

function tierWeight(tier: PublisherTier): number {
  if (tier === "official_lab") return 3;
  if (tier === "trusted") return 2;
  return 1;
}

function hasFullHashes(m: ParsedModelEvent): boolean {
  return m.files.length > 0 && m.files.every((f) => Boolean(f.sha256));
}

function hasPinnedRevision(m: ParsedModelEvent): boolean {
  const rev = m.revision?.trim().toLowerCase();
  return Boolean(rev && rev !== "main" && rev !== "master");
}

function sharesInfoHash(a: ParsedModelEvent, b: ParsedModelEvent): boolean {
  if (a.infoHashHex.toLowerCase() === b.infoHashHex.toLowerCase()) return true;
  if (a.infoHashV2 && b.infoHashV2 && a.infoHashV2.toLowerCase() === b.infoHashV2.toLowerCase()) {
    return true;
  }
  return false;
}

/**
 * Deduplicate signed kind:2003 events per publisher (keeping each pubkey's newest
 * signed event) and rank them strictly by cryptographic trust tier:
 *   official_lab > trusted > unverified, then full SHA-256 hashes, then newest created_at.
 */
export function rankModelPublishers(
  events: ParsedModelEvent[],
  opts: {
    labPubkeys?: ReadonlySet<string> | string[];
    isTrusted: (pubkey: string) => boolean;
    /** Optional live seeder count lookup used to prefer active swarms when a publisher has multiple torrents for the same modelId. */
    seedersOf?: (m: ParsedModelEvent) => number;
  },
): PublisherResolution | null {
  const signed = events.filter((e) => Boolean(e.event?.sig) && Boolean(e.event?.pubkey));
  if (signed.length === 0) return null;

  const labSet = new Set(Array.from(opts.labPubkeys ?? [], (k) => k.toLowerCase()));
  const seeders = (m: ParsedModelEvent) => opts.seedersOf?.(m) ?? 0;

  // Deduplicate by pubkey, preferring the healthiest live swarm (when seedersOf is supplied),
  // then newest signed event (preferring full SHA-256 on ties).
  const byPubkey = new Map<string, ParsedModelEvent>();
  for (const m of signed) {
    const pk = m.event.pubkey.toLowerCase();
    const prev = byPubkey.get(pk);
    const mSeeders = seeders(m);
    const prevSeeders = prev ? seeders(prev) : -1;
    if (
      !prev ||
      mSeeders > prevSeeders ||
      (mSeeders === prevSeeders &&
        (m.event.created_at > prev.event.created_at ||
          (m.event.created_at === prev.event.created_at && hasFullHashes(m) && !hasFullHashes(prev))))
    ) {
      byPubkey.set(pk, m);
    }
  }

  const ranked: RankedPublisher[] = Array.from(byPubkey.values()).map((model) => {
    const pk = model.event.pubkey.toLowerCase();
    const labVerified = labSet.has(pk);
    const wotTrusted = opts.isTrusted(pk);
    const tier: PublisherTier = labVerified
      ? "official_lab"
      : wotTrusted
        ? "trusted"
        : "unverified";
    return {
      model,
      tier,
      labVerified,
      wotTrusted,
      sameInfoHash: false,
    };
  });

  ranked.sort(
    (a, b) =>
      tierWeight(b.tier) - tierWeight(a.tier) ||
      seeders(b.model) - seeders(a.model) ||
      Number(hasFullHashes(b.model)) - Number(hasFullHashes(a.model)) ||
      Number(hasPinnedRevision(b.model)) - Number(hasPinnedRevision(a.model)) ||
      b.model.event.created_at - a.model.event.created_at ||
      a.model.event.id.localeCompare(b.model.event.id),
  );

  const primary = ranked[0];
  primary.sameInfoHash = true;

  const coSigners: RankedPublisher[] = [];
  const otherEditions: RankedPublisher[] = [];
  for (let i = 1; i < ranked.length; i++) {
    const entry = ranked[i];
    const same = sharesInfoHash(primary.model, entry.model);
    entry.sameInfoHash = same;
    if (same) coSigners.push(entry);
    else otherEditions.push(entry);
  }

  return {
    primary,
    publishers: ranked,
    coSigners,
    otherEditions,
  };
}

export interface UpstreamLabClaimResult {
  status: "ready" | "onion-blocked" | "unavailable";
  pubkeys: string[];
  sourceUrl: string | null;
}

const labClaimCache = new Map<string, Promise<UpstreamLabClaimResult>>();

/** Extract canonical upstream HF `org/repo` (stripping any `--subset` suffix). */
export function upstreamHfRepoOf(model: Pick<ParsedModelEvent, "modelId" | "type">): string | null {
  const raw = (model.modelId || "").trim();
  const base = raw.includes("--") ? raw.slice(0, raw.indexOf("--")) : raw;
  if (base.toLowerCase().startsWith("magnet/")) return null;
  if (!/^[^/\s]+\/[^/\s]+$/.test(base)) return null;
  return base;
}

/**
 * Fetch the live upstream Hugging Face `resolve/main/README.md` (via our edge
 * `/api/file-preview` proxy on clearnet; strictly disabled on `.onion`) and
 * extract any officially declared Nostr lab pubkeys.
 */
export function fetchUpstreamLabClaim(
  model: Pick<ParsedModelEvent, "modelId" | "type">,
): Promise<UpstreamLabClaimResult> {
  if (typeof window !== "undefined" && window.location.hostname.toLowerCase().endsWith(".onion")) {
    return Promise.resolve({ status: "onion-blocked", pubkeys: [], sourceUrl: null });
  }
  const baseRepo = upstreamHfRepoOf(model);
  if (!baseRepo) {
    return Promise.resolve({ status: "unavailable", pubkeys: [], sourceUrl: null });
  }

  const cacheKey = `${model.type}:${baseRepo.toLowerCase()}`;
  const hit = labClaimCache.get(cacheKey);
  if (hit) return hit;

  const prefix = model.type === "dataset" ? `datasets/${baseRepo}` : baseRepo;
  const sourceUrl = `https://huggingface.co/${prefix}/resolve/main/README.md`;
  const endpoint = import.meta.env.DEV
    ? sourceUrl
    : `/api/file-preview?url=${encodeURIComponent(sourceUrl)}`;

  const p = fetch(endpoint)
    .then(async (res) => {
      if (!res.ok) return { status: "unavailable" as const, pubkeys: [], sourceUrl };
      const text = await res.text();
      return {
        status: "ready" as const,
        pubkeys: extractDeclaredLabPubkeys(text),
        sourceUrl,
      };
    })
    .catch(() => ({ status: "unavailable" as const, pubkeys: [], sourceUrl }));

  labClaimCache.set(cacheKey, p);
  return p;
}
