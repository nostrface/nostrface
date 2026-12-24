/**
 * Multiplayer co-explore module — technical plan v1.1 §3.13 (Idea 13, 多人共游).
 *
 * Standalone, DOM-free controller (same DI pattern as quests.ts / audio.ts /
 * questHud.ts): scenes and HUD components only mount thin adapters, this module
 * owns all protocol state so acceptance criteria can be verified offline with
 * an injected transport + clock + storage.
 *
 * Protocol (plan §3.13, client-local, nothing persisted server-side):
 * - presence: `{ t:'presence', sid, pos:[x,y,z], scene:'forest'|'galaxy', ts }`
 * broadcast every 2 s (PRESENCE_BROADCAST_MS); peers fade out after 5 s
 * without an update (PRESENCE_TTL_MS — client-side TTL filter, because the
 * relay is a store-and-forward Nostr relay that persists everything).
 * - mark: `{ t:'mark', sid, infoHash, ts }` — "N 人标记" badge counting.
 * - squad: temporary 64-bit random group id; members broadcast presence with
 * a `["g", groupId]` tag and subscribe presence with the same `#g` filter;
 * rally = camera fly to the centroid of squad members' positions.
 *
 * Privacy (plan §3.13 隐私 + 验收 4):
 * - Events are signed with a per-session EPHEMERAL key; the payload only
 * carries the random session id `sid` — the viewer's long-term pubkey is
 * never placed in content or tags.
 * - Co-explore is OFF by default (opt-in toggle), persisted under
 * `openweights:coop` (openweights:* prefix); while disabled the module
 * creates no transport, subscribes to nothing and publishes nothing
 * (验收 2: zero broadcast).
 *
 * Rendering helpers (scene-side, no three.js import here):
 * - `peerColor(sid)` — stable per-sid RGB from a hash (plan: 颜色 hash(sid)).
 * - `peerPointData(peers)` — Float32Array positions/colors for a THREE.Points
 * geometry reusing the starfield pattern (plan: 光点渲染 = Points).
 */
import { finalizeEvent, type Event, type EventTemplate } from "nostr-tools";
import { RelayPool } from "@nostrface/core";
import { DEFAULT_RELAYS } from "./store";
import { isTabActive } from "./tabActivity";

// ---------------------------------------------------------------------------
// Constants (plan §3.13 协议草案)
// ---------------------------------------------------------------------------

/** Ephemeral custom kind for presence beacons (NIP-01 ephemeral range). */
export const COOP_PRESENCE_KIND = 20013;
/** Ephemeral custom kind for "mark interesting model" events. */
export const COOP_MARK_KIND = 20014;
/** Ephemeral custom kind for "wave / light ripple" pulse beacons. */
export const COOP_PULSE_KIND = 20015;
/** Broadcast cadence for presence (plan: 每 2s 广播). */
export const PRESENCE_BROADCAST_MS = 2_000;
/** Peer fade-out TTL — 5 s without an update drops the light point. */
export const PRESENCE_TTL_MS = 5_000;
/** localStorage key for the opt-in toggle (openweights:* prefix). */
export const COOP_STORAGE_KEY = "openweights:coop";

export type CoopSceneId = "forest" | "galaxy";

// ---------------------------------------------------------------------------
// Injectable surfaces
// ---------------------------------------------------------------------------

export interface CoopTransport {
  connect(): Promise<void>;
  publish(event: Event): Promise<unknown> | void;
  subscribe(
    filter: Record<string, unknown>,
    handlers: { onEvent: (event: Event) => void },
  ): { close(): void };
  close(): void;
}

export type CoopTransportFactory = (relays: string[]) => CoopTransport;
export type TimerHandle = ReturnType<typeof setInterval>;

export interface CoopPulse {
  sid: string;
  pos: [number, number, number];
  scene: CoopSceneId;
  ts: number;
}

export interface CoopOptions {
  /** Persistence for openweights:coop (null = in-memory). Default: localStorage. */
  storage?: Storage | null;
  /** Default enabled state when no saved preference exists yet (default: false). */
  defaultEnabled?: boolean;
  /** Injected clock in ms (offline tests use a controllable clock). */
  now?: () => number;
  /** Transport factory; default builds a RelayPool over loadRelays(). */
  makeTransport?: CoopTransportFactory;
  /** Relay URLs when using the default factory (defaults to openweights:relays). */
  relays?: string[];
  /** Injected ephemeral identity (tests); default: fresh random key + sid. */
  identity?: { secretKey: string; sid: string };
  /** Interval scheduling (tests inject a manual pump). Default: setInterval. */
  setTimer?: (cb: () => void, ms: number) => TimerHandle;
  clearTimer?: (handle: TimerHandle) => void;
  onPeers?: (peers: readonly CoopPeer[]) => void;
  onMarks?: (infoHash: string, count: number) => void;
  onSquad?: (squad: CoopSquad | null) => void;
  onPulse?: (pulse: CoopPulse) => void;
}

export interface CoopPeer {
  sid: string;
  pos: [number, number, number];
  scene: CoopSceneId;
  /** Local receive time (ms) — used for the 5 s fade-out TTL. */
  lastUpdateMs: number;
  /** Squad group id observed on this peer's presence (null = none). */
  groupId: string | null;
}

export interface CoopSquad {
  groupId: string;
  /** Members (other sessions) currently present in the squad. */
  members: readonly CoopPeer[];
}

interface CoopPersistedState {
  v: 1;
  enabled: boolean;
}

// ---------------------------------------------------------------------------
// Payload builders / privacy review surface (验收 4)
// ---------------------------------------------------------------------------

export interface CoopPresencePayload {
  t: "presence";
  sid: string;
  pos: [number, number, number];
  scene: CoopSceneId;
  ts: number;
}

export interface CoopMarkPayload {
  t: "mark";
  sid: string;
  infoHash: string;
  ts: number;
}

export function buildPresencePayload(
  sid: string,
  pos: [number, number, number],
  scene: CoopSceneId,
  ts: number,
): CoopPresencePayload {
  return { t: "presence", sid, pos, scene, ts };
}

export function buildMarkPayload(sid: string, infoHash: string, ts: number): CoopMarkPayload {
  return { t: "mark", sid, infoHash, ts };
}

/** Deterministic anonymous callsign for a session id (e.g. `wisp-7c2a`). */
export function peerCallsign(sid: string): string {
  const clean = sid.replace(/[^a-z0-9]/gi, "").toLowerCase();
  const suffix = (clean.slice(0, 4) || hashSid(sid).toString(16).slice(0, 4)).padEnd(4, "0");
  return `wisp-${suffix}`;
}

/** Deterministic 32-bit string hash → stable per-sid hue. */
export function hashSid(sid: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < sid.length; i++) {
    h ^= sid.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Stable RGB color for a peer light point (plan: 颜色 hash(sid) 稳定). */
export function peerColor(sid: string): [number, number, number] {
  const hue = (hashSid(sid) % 360) / 360;
   // HSV(hue, 0.75, 1) → RGB
  const i = Math.floor(hue * 6);
  const f = hue * 6 - i;
  const q = 1 - 0.75 * f;
  const p = 1 - 0.75;
  const t = 1 - 0.75 * (1 - f);
  const seg =
    [
      [1, t, p],
      [q, 1, p],
      [p, 1, t],
      [p, q, 1],
      [t, p, 1],
      [1, p, q],
    ][i % 6] ?? [1, t, p];
  return [seg[0], seg[1], seg[2]];
}

/** Flat position/color Float32Arrays for a THREE.Points geometry (starfield pattern). */
export function peerPointData(peers: readonly CoopPeer[]): {
  positions: Float32Array;
  colors: Float32Array;
} {
  const positions = new Float32Array(peers.length * 3);
  const colors = new Float32Array(peers.length * 3);
  peers.forEach((peer, idx) => {
    positions.set(peer.pos, idx * 3);
    colors.set(peerColor(peer.sid), idx * 3);
  });
  return { positions, colors };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function randomHex(byteLength: number): string {
  const buf = new Uint8Array(byteLength);
  const c = globalThis.crypto;
  if (c && typeof c.getRandomValues === "function") {
    c.getRandomValues(buf);
  } else {
    for (let i = 0; i < byteLength; i++) buf[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

function defaultStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function loadEnabled(storage: Storage | null, defaultEnabled = false): boolean {
  try {
    const raw = storage?.getItem(COOP_STORAGE_KEY);
    if (!raw) return defaultEnabled;
    const parsed = JSON.parse(raw) as Partial<CoopPersistedState>;
    if (typeof parsed?.enabled === "boolean") return parsed.enabled;
    return defaultEnabled;
  } catch {
    return defaultEnabled;
  }
}

function saveEnabled(storage: Storage | null, enabled: boolean): void {
  try {
    storage?.setItem(COOP_STORAGE_KEY, JSON.stringify({ v: 1, enabled } satisfies CoopPersistedState));
  } catch {
       /* storage unavailable — session-local only */
  }
}

function groupIdFilter(gid: string): Record<string, unknown> {
  return { kinds: [COOP_PRESENCE_KIND], "#g": [gid] };
}

function isNum3(v: unknown): v is [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n));
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export interface CoopClient {
  /** Session id (random, broadcast instead of any long-term pubkey). */
  readonly sid: string;
  isEnabled(): boolean;
  /** Opt-in toggle; persists under openweights:coop. Disabled ⇒ zero broadcast. */
  setEnabled(enabled: boolean): void;
  /** Called from the scene animate loop / camera controller. */
  updatePosition(pos: [number, number, number], scene: CoopSceneId): void;
  /** Active peers after TTL filtering, excluding self. */
  peers(nowMs?: number): CoopPeer[];
  /** Local mark + broadcast; returns the unique-peer badge count (incl. self). */
  markInteresting(infoHash: string): number;
  /** Badge count for a model: distinct sessions that marked it (incl. self). */
  marksFor(infoHash: string): number;
  /** Create a temporary 64-bit squad id and join it. */
  createSquad(): string;
  joinSquad(groupId: string): void;
  leaveSquad(): void;
  squad(): CoopSquad | null;
  /** Centroid of squad members' positions (rally target); null when <2 members. */
  rallyCentroid(): [number, number, number] | null;
  /** Emit an ephemeral light-ripple wave pulse at the viewer's current position. */
  sendPulse(): void;
  /** Subscribe to live presence/peer/squad/enabled changes (returns unsubscribe fn). */
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

export function createCoop(options: CoopOptions = {}): CoopClient {
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const now = options.now ?? (() => Date.now());
  const setTimer =
    options.setTimer ?? ((cb, ms) => setInterval(cb, ms) as TimerHandle);
  const clearTimer =
    options.clearTimer ??
    ((h) => clearInterval(h as unknown as Parameters<typeof clearInterval>[0]));
  const makeTransport = options.makeTransport;

  const identity = options.identity ?? {
    secretKey: randomHex(32),
    sid: randomHex(16),
  };

  let enabled = loadEnabled(storage, options.defaultEnabled === true);
  let transport: CoopTransport | null = null;
  let connectPromise: Promise<void> | null = null;
  let presenceSub: { close(): void } | null = null;
  let markSub: { close(): void } | null = null;
  let pulseSub: { close(): void } | null = null;
  let squadSub: { close(): void } | null = null;
  let interval: TimerHandle | null = null;

  let position: [number, number, number] = [0, 0, 0];
  let scene: CoopSceneId = "forest";
  let squadGroupId: string | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let livePool: RelayPool | null = null;

  const peers = new Map<string, CoopPeer>();
  const marks = new Map<string, Set<string>>(); // infoHash → set of sids (self included)
  const listeners = new Set<() => void>();

  function emitChange(): void {
    for (const fn of listeners) {
      try {
        fn();
      } catch {
        /* isolate subscriber errors */
      }
    }
  }

  // 刷新恢复 (): when the opt-in preference was enabled=true before a
  // page refresh, resume the session immediately — otherwise co-explore dies
  // silently after every refresh.
  if (enabled) void startSession();

  function notifyPeers(): void {
    options.onPeers?.(listPeers(now()));
    emitChange();
  }

  function notifySquad(): void {
    options.onSquad?.(squadState());
    emitChange();
  }

  const identitySecretBytes = new Uint8Array(
    (identity.secretKey.match(/.{2}/g) ?? []).map((b) => parseInt(b, 16)),
  );

  function buildEvent(kind: number, content: string, tags: string[][] = []): Event {
    const template: EventTemplate = {
      kind,
      created_at: Math.floor(now() / 1000),
      tags,
      content,
    };
    return finalizeEvent(template, identitySecretBytes);
  }

  async function publish(kind: number, content: string, tags: string[][] = []): Promise<void> {
    if (!transport || !enabled) return; // disabled ⇒ zero broadcast
    try {
      if (connectPromise) await connectPromise; // don't publish before sockets open
      await transport.publish(buildEvent(kind, content, tags));
    } catch {
           /* presence is soft state — drop silently */
    }
  }

  function broadcastPresence(): void {
    if (!enabled || !transport) return;
    const payload = buildPresencePayload(identity.sid, position, scene, now());
    const tags = squadGroupId ? [["g", squadGroupId]] : [];
    void publish(COOP_PRESENCE_KIND, JSON.stringify(payload), tags);
  }

  function tick(): void {
    if (!isTabActive()) return;
    // Auto-reconnect if all sockets dropped while co-explore is active
    if (livePool && livePool.connectedRelays.length === 0) {
      stop();
      if (enabled) void startSession();
      return;
    }
    const t = now();
    let dropped = false;
    for (const [sid, peer] of peers) {
      if (t - peer.lastUpdateMs > PRESENCE_TTL_MS) {
        peers.delete(sid);
        dropped = true;
      }
    }
    if (dropped) notifyPeers();
    broadcastPresence();
  }

  function start(): void {
    if (interval !== null || !transport) return;
    presenceSub = transport.subscribe(
      { kinds: [COOP_PRESENCE_KIND] },
      { onEvent: (e) => handleEvent(e) },
    );
    markSub = transport.subscribe({ kinds: [COOP_MARK_KIND] }, { onEvent: (e) => handleEvent(e) });
    pulseSub = transport.subscribe({ kinds: [COOP_PULSE_KIND] }, { onEvent: (e) => handleEvent(e) });
    if (squadGroupId) squadSub = transport.subscribe(groupIdFilter(squadGroupId), { onEvent: (e) => handleEvent(e) });
    interval = setTimer(tick, PRESENCE_BROADCAST_MS);
    broadcastPresence();
  }

  function stop(): void {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (interval !== null) {
      clearTimer(interval);
      interval = null;
    }
    presenceSub?.close();
    markSub?.close();
    pulseSub?.close();
    squadSub?.close();
    presenceSub = markSub = pulseSub = squadSub = null;
    transport?.close();
    transport = null;
    livePool = null;
    connectPromise = null;
    peers.clear();
    notifyPeers();
    notifySquad();
  }

  function handleEvent(event: Event): void {
    const t = now();
    let payload: Record<string, unknown> | null = null;
    try {
      payload = JSON.parse(event.content) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!payload || typeof payload.sid !== "string") return;
    const sid = payload.sid;
    if (sid === identity.sid) return; // never count self as remote peer

    if (event.kind === COOP_PRESENCE_KIND && payload.t === "presence") {
      if (!isNum3(payload.pos)) return;
      const sceneId: CoopSceneId = payload.scene === "galaxy" ? "galaxy" : "forest";
      const tag = (event.tags ?? []).find((x) => x[0] === "g");
      const groupId = tag && typeof tag[1] === "string" ? tag[1] : null;
      const had = peers.has(sid);
      peers.set(sid, {
        sid,
        pos: [payload.pos[0], payload.pos[1], payload.pos[2]],
        scene: sceneId,
        lastUpdateMs: t,
        groupId,
      });
      if (!had || groupId !== null || listPeers(t).some((p) => p.groupId === squadGroupId)) {
        notifyPeers();
        notifySquad();
      } else {
        notifyPeers();
      }
      return;
    }

    if (event.kind === COOP_MARK_KIND && payload.t === "mark" && typeof payload.infoHash === "string") {
      const infoHash = payload.infoHash;
      const set = marks.get(infoHash) ?? new Set<string>();
      set.add(sid);
      marks.set(infoHash, set);
      options.onMarks?.(infoHash, set.size);
      return;
    }

    if (event.kind === COOP_PULSE_KIND && payload.t === "pulse" && isNum3(payload.pos)) {
      const sceneId: CoopSceneId = payload.scene === "galaxy" ? "galaxy" : "forest";
      options.onPulse?.({
        sid,
        pos: [payload.pos[0], payload.pos[1], payload.pos[2]],
        scene: sceneId,
        ts: typeof payload.ts === "number" ? payload.ts : t,
      });
      return;
    }
  }

  function listPeers(t: number): CoopPeer[] {
    return [...peers.values()].filter((p) => t - p.lastUpdateMs <= PRESENCE_TTL_MS);
  }

  function squadState(): CoopSquad | null {
    if (!squadGroupId) return null;
    const members = listPeers(now()).filter((p) => p.groupId === squadGroupId);
    return { groupId: squadGroupId, members };
  }

  function ensureTransport(): CoopTransport {
    if (transport) return transport;
    const factory = makeTransport;
    if (factory) {
 // the injected factory always receives the
 // resolved relay pool (app-configured relays, falling back to the
 // store.ts DEFAULT_RELAYS production pool) — never an empty list.
      livePool = null;
      transport = factory(options.relays ?? defaultRelays());
    } else {
      const relays = options.relays ?? defaultRelays();
      // 6s connect window + auto-reconnect so heavy WebGL init never stalls co-explore
      const pool = new RelayPool(relays, { timeoutMs: 6_000 });
      livePool = pool;
      transport = {
        connect: () => pool.connect().catch(() => undefined),
        publish: (event) => pool.publish(event),
        subscribe: (filter, handlers) =>
          pool.subscribe(filter, { onEvent: handlers.onEvent }),
        close: () => pool.close(),
      };
    }
    connectPromise = transport.connect().catch(() => undefined);
    return transport;
  }

   /** Await relay connection, then open subscriptions + start the 2s ticker. */
  async function startSession(): Promise<void> {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    const tr = ensureTransport();
    await connectPromise;
    if (!enabled || transport !== tr) return; // disabled/disposed while connecting
    // If all relays timed out (e.g. main thread blocked during WebGL init), retry cleanly
    if (livePool && livePool.connectedRelays.length === 0) {
      transport.close();
      transport = null;
      livePool = null;
      connectPromise = null;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (enabled && !transport) void startSession();
      }, 2_500);
      return;
    }
    start();
  }

  const client: CoopClient = {
    sid: identity.sid,

    isEnabled(): boolean {
      return enabled;
    },

    setEnabled(next: boolean): void {
      if (next === enabled) {
        // Already enabled but the session is inactive (e.g. after a restore
        // or a dispose) → resume it instead of silently early-returning ().
        if (next && !transport) void startSession();
        return;
      }
      enabled = next;
      saveEnabled(storage, enabled);
      if (enabled) {
        void startSession();
      } else {
        stop();
      }
      emitChange();
    },

    updatePosition(pos, nextScene) {
      position = [pos[0], pos[1], pos[2]];
      scene = nextScene;
    },

    peers(nowMs = now()): CoopPeer[] {
      return listPeers(nowMs);
    },

    markInteresting(infoHash: string): number {
      if (!enabled) return marks.get(infoHash)?.size ?? 0;
      const set = marks.get(infoHash) ?? new Set<string>();
      const isNew = !set.has(identity.sid);
      set.add(identity.sid);
      marks.set(infoHash, set);
      if (isNew) options.onMarks?.(infoHash, set.size);
      const payload = buildMarkPayload(identity.sid, infoHash, now());
      void publish(COOP_MARK_KIND, JSON.stringify(payload));
      return set.size;
    },

    marksFor(infoHash: string): number {
      return marks.get(infoHash)?.size ?? 0;
    },

    createSquad(): string {
      const gid = randomHex(8); // 64-bit random group id (plan §3.13)
      client.joinSquad(gid);
      return gid;
    },

    joinSquad(groupId: string): void {
      squadGroupId = groupId;
      if (!enabled || !transport) {
        notifySquad();
        return;
      }
      squadSub?.close();
      squadSub = transport.subscribe(groupIdFilter(groupId), {
        onEvent: (e) => handleEvent(e),
      });
      broadcastPresence(); // re-announce with #g tag
      notifySquad();
    },

    leaveSquad(): void {
      if (!squadGroupId) return;
      squadGroupId = null;
      squadSub?.close();
      squadSub = null;
      for (const peer of peers.values()) peer.groupId = null;
      notifyPeers();
      notifySquad();
    },

    squad(): CoopSquad | null {
      return squadState();
    },

    rallyCentroid(): [number, number, number] | null {
      const squad = squadState();
      if (!squad || squad.members.length < 1) return null; // 集合需要 ≥2 人 (self + ≥1 member)
      const sum: [number, number, number] = [0, 0, 0];
      for (const m of squad.members) {
        sum[0] += m.pos[0];
        sum[1] += m.pos[1];
        sum[2] += m.pos[2];
      }
      const n = squad.members.length;
      return [sum[0] / n, sum[1] / n, sum[2] / n];
    },

    sendPulse(): void {
      if (!enabled || !transport) return;
      const payload = {
        t: "pulse",
        sid: identity.sid,
        pos: [position[0], position[1], position[2]],
        scene,
        ts: now(),
      };
      void publish(COOP_PULSE_KIND, JSON.stringify(payload));
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    dispose(): void {
      listeners.clear();
      stop();
    },
  };

  return client;
}

/**
 * Default relay URLs from openweights:relays / store.ts DEFAULT_RELAYS.
 * when no relays are configured the fallback must be
 * the app-configured relay pool — on production builds DEFAULT_RELAYS is the
 * wss production relay set, so co-op no longer defaults to the dev-only
 * ws://127.0.0.1:7777 outside of local dev.
 */
export function defaultRelays(): string[] {
  try {
 // store.ts reads localStorage which is unavailable in some test contexts;
 // fall back to the environment default when it throws.
    const raw = globalThis.localStorage?.getItem("openweights:relays");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed as string[];
    }
  } catch {
 /* fall through */
  }
  return [...DEFAULT_RELAYS];
}