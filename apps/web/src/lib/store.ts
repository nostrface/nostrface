/**
 * Persisted client settings (localStorage): relay pool, web-of-trust follow
 * list, mute list, and nostr-social-graph preferences. All persistence is
 * local-only — no telemetry, no remote state (PRD §5.2 Settings, §8 privacy).
 */

const RELAYS_KEY = "openweights:relays";
const FOLLOWS_KEY = "openweights:follows";
const MUTES_KEY = "openweights:mutes";
const SOCIAL_GRAPH_SETTINGS_KEY = "openweights:socialGraph";

export const ONION_HOSTNAME =
  "nostrfacer765mwwdv5rktad4zxdbs33x3d2bbnxpkd4juk4f6v5ityd.onion";
export const ONION_URL = `http://${ONION_HOSTNAME}`;
export const ONION_RELAY_URL = `ws://${ONION_HOSTNAME}/relay`;
export const ONION_RELAY2_URL =
  "ws://nfrelayts5ygocgfl3ndw7xehmh2mvpnqab7v4pfvtkssn7dyr4ptcqd.onion";
export const NSITE_NPUB =
  "npub14w4hlvvr3fa2v88dkyuczpm9r2azrxmeckp4avx8pdv2vak5vapq8fyd3c";
export const NSITE_URL = `https://${NSITE_NPUB}.nsite.lol/`;
export const CX_HOSTNAME = "nostrface.cx";
export const CX_URL = `https://${CX_HOSTNAME}`;
export const CODEBERG_PAGES_URL = "https://nostrface.codeberg.page";

export function isOnionOrigin(): boolean {
  return typeof window !== "undefined" && window.location.hostname.endsWith(".onion");
}

export function isCxOrigin(): boolean {
  if (typeof window === "undefined") return false;
  const h = window.location.hostname.toLowerCase();
  return h === CX_HOSTNAME || h.endsWith(`.${CX_HOSTNAME}`);
}

export const CLEARNET_DEFAULT_RELAYS = [
  "wss://relay.nostrface.co",
  "wss://relay2.nostrface.co",
  "wss://relay3.nostrface.co",
];

export const CX_DEFAULT_RELAYS = [
  "wss://relay.nostrface.cx",
  "wss://relay2.nostrface.cx",
  "wss://relay3.nostrface.cx",
];

export const DEFAULT_RELAYS: string[] = isOnionOrigin()
  ? [`ws://${window.location.host}/relay`, ONION_RELAY2_URL]
  : isCxOrigin()
    ? [...CX_DEFAULT_RELAYS]
    : import.meta.env.MODE === "test"
      ? ["ws://127.0.0.1:7777"]
      : import.meta.env.DEV
        ? ["ws://127.0.0.1:7777", "wss://relay.nostrface.co"]
        : [...CLEARNET_DEFAULT_RELAYS];

/** Default Web-of-Trust follow list: NostrFace's primary swarm scraper/importer
 *  pubkey so fresh visitors see Trusted swarm health on first load (users can
 *  unfollow or replace it anytime in Settings). */
export const DEFAULT_FOLLOWS = import.meta.env.DEV
  ? []
  : ["abab7fb1838a7aa61cedb1398107651aba219b79c5835eb0c70b58a676d46742"];

export interface SocialGraphSettings {
  /** Optional custom perspective pubkey (64-hex). Null = auto (connected viewer or local lists only). */
  customRoot: string | null;
  /** Allow fetching a fresh signed Hashtree social graph snapshot on cold start (clearnet only). */
  publicGraphSnapshot: boolean;
  /** Allow bounded NIP-77 catch-up & live kind-3/10000/1984 reads from public social relays (clearnet only). */
  relayGraphSync: boolean;
  /** Hide unfollowed authors marked overmuted by the social graph. */
  hideOvermuted: boolean;
  /** Strict relay isolation: never contact third-party profile/social relays or CDNs outside configured relays. */
  strictRelayIsolation?: boolean;
}

export function defaultSocialGraphSettings(): SocialGraphSettings {
  const onion = isOnionOrigin();
  return {
    customRoot: null,
    publicGraphSnapshot: !onion,
    relayGraphSync: !onion,
    hideOvermuted: true,
  };
}

function ls(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function emitWindowEvent(name: string): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(name));
  }
}

function normalizePubkeyList(items: unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    if (typeof raw !== "string") continue;
    const hex = raw.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(hex) || seen.has(hex)) continue;
    seen.add(hex);
    out.push(hex);
  }
  return out;
}

export function loadRelays(): string[] {
  const raw = ls()?.getItem(RELAYS_KEY);
  if (!raw) return [...DEFAULT_RELAYS];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((u) => typeof u === "string")) {
      return parsed.length > 0 ? parsed : [...DEFAULT_RELAYS];
    }
  } catch {
    /* corrupted → default */
  }
  return [...DEFAULT_RELAYS];
}

export const RELAYS_CHANGED_EVENT = "ow:relays-changed";
export const RELAY_ACTIVITY_EVENT = "ow:relay-activity";
export const FOLLOWS_CHANGED_EVENT = "ow:follows-changed";
export const MUTES_CHANGED_EVENT = "ow:mutes-changed";
export const SOCIAL_GRAPH_SETTINGS_CHANGED_EVENT = "ow:social-graph-settings-changed";

function normalizeRelayUrl(url: string): string {
  return url.trim().toLowerCase().replace(/\/+$/, "");
}

/** Count how many connected relay URLs belong to the user's configured relay list. */
export function countConfiguredConnected(
  connectedUrls: readonly string[],
  configuredRelays: readonly string[] = loadRelays(),
): { online: number; total: number } {
  const configuredSet = new Set(configuredRelays.map(normalizeRelayUrl));
  let online = 0;
  const matched = new Set<string>();
  for (const url of connectedUrls) {
    const norm = normalizeRelayUrl(url);
    if (configuredSet.has(norm) && !matched.has(norm)) {
      matched.add(norm);
      online += 1;
    }
  }
  return { online, total: configuredSet.size };
}

export function reportRelayActivity(online: number, total: number): void {
  if (typeof window !== "undefined" && online > 0 && total > 0) {
    const clampedOnline = Math.min(online, total);
    window.dispatchEvent(
      new CustomEvent<{ online: number; total: number }>(RELAY_ACTIVITY_EVENT, {
        detail: { online: clampedOnline, total },
      }),
    );
  }
}

/**
 * Returns false on `.onion` origins, when `strictRelayIsolation` is enabled,
 * or when the user replaced the relay list strictly with custom/private/loopback/.onion
 * relays (preventing unintended third-party clearnet connections to damus/primal/purplepag.es/cdn.iris.to).
 */
export function allowPublicSocialRelays(configuredRelays?: string[]): boolean {
  if (isOnionOrigin()) return false;
  const settings = loadSocialGraphSettings();
  if (settings.strictRelayIsolation || !settings.relayGraphSync) return false;
  const relays = configuredRelays ?? loadRelays();
  if (relays.length === 0) return false;
  // If every configured relay is `.onion` or private/loopback (and none is a public wss:// relay), stay isolated
  const hasPublicClearnetRelay = relays.some((r) => {
    try {
      const u = new URL(r);
      const h = u.hostname.toLowerCase();
      return (
        u.protocol === "wss:" &&
        !h.endsWith(".onion") &&
        h !== "localhost" &&
        h !== "127.0.0.1" &&
        h !== "::1"
      );
    } catch {
      return false;
    }
  });
  return hasPublicClearnetRelay;
}

export function saveRelays(relays: string[]): void {
  ls()?.setItem(RELAYS_KEY, JSON.stringify(relays));
  emitWindowEvent(RELAYS_CHANGED_EVENT);
}

export function loadFollows(): string[] {
  const raw = ls()?.getItem(FOLLOWS_KEY);
  if (raw === null || raw === undefined) return [...DEFAULT_FOLLOWS];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return normalizePubkeyList(parsed);
  } catch {
    /* corrupted → default */
  }
  return [...DEFAULT_FOLLOWS];
}

export function saveFollows(follows: string[]): void {
  const clean = normalizePubkeyList(follows);
  ls()?.setItem(FOLLOWS_KEY, JSON.stringify(clean));
  emitWindowEvent(FOLLOWS_CHANGED_EVENT);
}

export function loadMutes(): string[] {
  const raw = ls()?.getItem(MUTES_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return normalizePubkeyList(parsed);
  } catch {
    /* corrupted → empty */
  }
  return [];
}

export function saveMutes(mutes: string[]): void {
  const clean = normalizePubkeyList(mutes);
  ls()?.setItem(MUTES_KEY, JSON.stringify(clean));
  emitWindowEvent(MUTES_CHANGED_EVENT);
}

export function loadSocialGraphSettings(): SocialGraphSettings {
  const defaults = defaultSocialGraphSettings();
  const raw = ls()?.getItem(SOCIAL_GRAPH_SETTINGS_KEY);
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as Partial<SocialGraphSettings>;
    const customRoot =
      typeof parsed.customRoot === "string" && /^[0-9a-f]{64}$/i.test(parsed.customRoot.trim())
        ? parsed.customRoot.trim().toLowerCase()
        : null;
    const onion = isOnionOrigin();
    return {
      customRoot,
      publicGraphSnapshot: onion
        ? false
        : typeof parsed.publicGraphSnapshot === "boolean"
          ? parsed.publicGraphSnapshot
          : defaults.publicGraphSnapshot,
      relayGraphSync: onion
        ? false
        : typeof parsed.relayGraphSync === "boolean"
          ? parsed.relayGraphSync
          : defaults.relayGraphSync,
      hideOvermuted:
        typeof parsed.hideOvermuted === "boolean"
          ? parsed.hideOvermuted
          : defaults.hideOvermuted,
      strictRelayIsolation: onion
        ? true
        : typeof parsed.strictRelayIsolation === "boolean"
          ? parsed.strictRelayIsolation
          : false,
    };
  } catch {
    return defaults;
  }
}

export function saveSocialGraphSettings(
  patch: Partial<SocialGraphSettings>,
): SocialGraphSettings {
  const current = loadSocialGraphSettings();
  const onion = isOnionOrigin();
  const next: SocialGraphSettings = {
    customRoot:
      patch.customRoot === undefined
        ? current.customRoot
        : patch.customRoot && /^[0-9a-f]{64}$/i.test(patch.customRoot.trim())
          ? patch.customRoot.trim().toLowerCase()
          : null,
    publicGraphSnapshot: onion
      ? false
      : patch.publicGraphSnapshot ?? current.publicGraphSnapshot,
    relayGraphSync: onion ? false : patch.relayGraphSync ?? current.relayGraphSync,
    hideOvermuted: patch.hideOvermuted ?? current.hideOvermuted,
    strictRelayIsolation: onion
      ? true
      : patch.strictRelayIsolation ?? current.strictRelayIsolation ?? false,
  };
  ls()?.setItem(SOCIAL_GRAPH_SETTINGS_KEY, JSON.stringify(next));
  emitWindowEvent(SOCIAL_GRAPH_SETTINGS_CHANGED_EVENT);
  return next;
}

/** Probe relay WS reachability + round-trip open latency in ms. */
export function probeRelayLatency(
  url: string,
  timeoutMs = 5000,
): Promise<{ ok: boolean; ms: number | null }> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result: { ok: boolean; ms: number | null }) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const start = performance.now();
    try {
      const ws = new WebSocket(url);
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        done({ ok: false, ms: null });
      }, timeoutMs);
      ws.onopen = () => {
        clearTimeout(timer);
        const ms = Math.max(1, Math.round(performance.now() - start));
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        done({ ok: true, ms });
      };
      ws.onerror = () => {
        clearTimeout(timer);
        done({ ok: false, ms: null });
      };
    } catch {
      done({ ok: false, ms: null });
    }
  });
}

/** Is the browser relay WS reachable? Quick probe used by Settings status dots. */
export async function probeRelay(url: string, timeoutMs = 5000): Promise<boolean> {
  return (await probeRelayLatency(url, timeoutMs)).ok;
}
