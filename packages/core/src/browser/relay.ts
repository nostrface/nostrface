/**
 * Browser-safe relay-pool client (PRD §4/§5.2): connects to N relays,
 * publishes signed events (NIP-01 ["EVENT"]) and runs queries (["REQ"])
 * collecting and signature-verifying responses.
 *
 * Transport is injectable: by default the ambient `globalThis.WebSocket`
 * (browser) is used; pass `{ socketFactory }` to plug in `ws` or a mock in
 * node/test contexts. The node-flavored variant lives in ../relay.ts and is
 * exported from the `@nostrface/core/node` subpath.
 */

import { verifyEvent, type Event } from "nostr-tools";

/** Minimal ws-compatible socket surface RelayPool needs. */
export interface RelaySocket {
  send(data: string): void;
  close(): void;
  /** node `ws` style; absent on browser sockets */
  on?(event: string, listener: (...args: any[]) => void): void;
  terminate?(): void;
  onopen?: ((ev: unknown) => void) | null;
  onmessage?: ((ev: { data: unknown }) => void) | null;
  onerror?: ((ev: unknown) => void) | null;
  onclose?: ((ev: unknown) => void) | null;
}

export type RelaySocketFactory = (url: string) => RelaySocket;

export interface RelayPoolOptions {
  /** per-relay/per-query timeout in ms */
  timeoutMs?: number;
  /** override socket construction (default: global WebSocket) */
  socketFactory?: RelaySocketFactory;
}

/** Default factory: ambient browser/Node-2x WebSocket. */
export const globalWebSocketFactory: RelaySocketFactory = (url) => {
  const WS = (globalThis as any).WebSocket;
  if (!WS) {
    throw new Error(
      "RelayPool: no WebSocket available — pass options.socketFactory (e.g. the ws module) or run in a browser",
    );
  }
  return new WS(url) as RelaySocket;
};

interface PublishWaiters {
  accepted: Set<string>;
  rejected: Set<string>;
  resolve: (r: PublishResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingQuery {
  subId: string;
  events: Event[];
  seen: Set<string>;
  relaysSeenEose: number;
  relayCount: number;
  resolve: (events: Event[]) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface RelaySubscriptionHandlers {
  onEvent: (event: Event, relayUrl: string) => void;
  onEose?: (relayUrl: string) => void;
  onAllEose?: () => void;
  onDisconnect?: () => void;
}

export interface RelaySubscription {
  readonly subId: string;
  close(): void;
}

interface ActiveSubscription {
  subId: string;
  seen: Set<string>;
  eosedRelays: Set<string>;
  allEoseFired: boolean;
  handlers: RelaySubscriptionHandlers;
}

const MAX_SUB_SEEN_IDS = 2048;

function messageToString(data: unknown): string | null {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  return null;
}

export class RelayPool {
  private sockets = new Map<string, RelaySocket>();
  private queries = new Map<string, PendingQuery>();
  private subscriptions = new Map<string, ActiveSubscription>();
  private publishWaiters = new Map<string, PublishWaiters>();
  private timeoutMs: number;
  private socketFactory: RelaySocketFactory;

  constructor(
    public readonly relayUrls: string[],
    options: RelayPoolOptions = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.socketFactory = options.socketFactory ?? globalWebSocketFactory;
  }

  get connectedRelays(): string[] {
    return [...this.sockets.keys()];
  }

  /** Connect to every configured relay. Waits for all relays to settle, then rejects if any failed. */
  async connect(): Promise<void> {
    const results = await Promise.allSettled(
      this.relayUrls.map(
        (url) =>
          new Promise<void>((resolve, reject) => {
            let ws: RelaySocket;
            try {
              ws = this.socketFactory(url);
            } catch (err) {
              reject(err as Error);
              return;
            }
            let settled = false;
            const acceptOpen = () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              this.sockets.set(url, ws);
              this.attach(url, ws);
              resolve();
            };
            const timer = setTimeout(() => {
              if ((ws as { readyState?: number }).readyState === 1) {
                acceptOpen();
                return;
              }
              if (settled) return;
              settled = true;
              ws.terminate?.();
              ws.close();
              reject(new Error(`relay connect timeout: ${url}`));
            }, this.timeoutMs);
            ws.onopen = acceptOpen;
            ws.onerror = (err) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              reject(err instanceof Error ? err : new Error(`relay connect error: ${url}`));
            };
          }),
      ),
    );
    const failed = results.find(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    if (failed) throw failed.reason;
  }

  private sendToAll(payload: string): void {
    for (const ws of this.sockets.values()) {
      try {
        ws.send(payload);
      } catch {
        /* ignore closed socket */
      }
    }
  }

  private attach(url: string, ws: RelaySocket): void {
    ws.onmessage = (ev) => {
      const text = messageToString(ev?.data);
      if (text === null) return;
      let msg: unknown;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (!Array.isArray(msg)) return;
      const [type, ...rest] = msg as [string, ...unknown[]];
      if (
        type === "EVENT" &&
        typeof rest[0] === "string" &&
        rest[1] &&
        typeof rest[1] === "object"
      ) {
        const subId = rest[0] as string;
        const ev = rest[1] as Event;
        const q = this.queries.get(subId);
        if (q && typeof ev.id === "string" && !q.seen.has(ev.id) && verifyEvent(ev)) {
          q.seen.add(ev.id);
          q.events.push(ev);
        }
        const sub = this.subscriptions.get(subId);
        if (sub && typeof ev.id === "string" && !sub.seen.has(ev.id) && verifyEvent(ev)) {
          if (sub.seen.size >= MAX_SUB_SEEN_IDS) {
            const oldest = sub.seen.values().next().value;
            if (oldest !== undefined) sub.seen.delete(oldest);
          }
          sub.seen.add(ev.id);
          try {
            sub.handlers.onEvent(ev, url);
          } catch {
            /* isolate subscriber callback errors */
          }
        }
      } else if (type === "EOSE" && typeof rest[0] === "string") {
        const subId = rest[0];
        const q = this.queries.get(subId);
        if (q) {
          q.relaysSeenEose += 1;
          if (q.relaysSeenEose >= q.relayCount) this.finishQuery(q);
        }
        const sub = this.subscriptions.get(subId);
        if (sub) {
          sub.eosedRelays.add(url);
          try {
            sub.handlers.onEose?.(url);
          } catch {
            /* ignore */
          }
          if (!sub.allEoseFired && sub.eosedRelays.size >= this.sockets.size) {
            sub.allEoseFired = true;
            try {
              sub.handlers.onAllEose?.();
            } catch {
              /* ignore */
            }
          }
        }
      } else if (
        type === "OK" &&
        typeof rest[0] === "string" &&
        typeof rest[1] === "boolean"
      ) {
        const w = this.publishWaiters.get(rest[0]);
        if (w) {
          if (rest[1]) w.accepted.add(url);
          else w.rejected.add(url);
          if (w.accepted.size + w.rejected.size >= this.sockets.size) {
            this.finishPublish(rest[0] as string, w);
          }
        }
      }
      // NOTICE / CLOSED ignored for MVP
    };
    ws.onclose = () => {
      this.sockets.delete(url);
      if (this.sockets.size === 0 && this.subscriptions.size > 0) {
        for (const sub of this.subscriptions.values()) {
          try {
            sub.handlers.onDisconnect?.();
          } catch {
            /* ignore */
          }
        }
      }
    };
  }

  private finishQuery(q: PendingQuery): void {
    clearTimeout(q.timer);
    this.queries.delete(q.subId);
    this.sendToAll(JSON.stringify(["CLOSE", q.subId]));
    q.resolve(q.events);
  }

  private finishPublish(eventId: string, w: PublishWaiters): void {
    clearTimeout(w.timer);
    if (this.publishWaiters.get(eventId) === w) this.publishWaiters.delete(eventId);
    w.resolve({
      accepted: w.accepted.size > 0,
      acceptedBy: [...w.accepted],
      rejectedBy: [...w.rejected],
    });
  }

  /** Publish a signed event; resolves once every relay answered OK (or timeout). */
  publish(event: Event): Promise<PublishResult> {
    return new Promise((resolve) => {
      if (this.sockets.size === 0) {
        resolve({ accepted: false, acceptedBy: [], rejectedBy: [] });
        return;
      }
      const waiters: PublishWaiters = {
        accepted: new Set<string>(),
        rejected: new Set<string>(),
        resolve,
        timer: setTimeout(
          () => this.finishPublish(event.id, waiters),
          this.timeoutMs,
        ),
      };
      this.publishWaiters.set(event.id, waiters);
      this.sendToAll(JSON.stringify(["EVENT", event]));
    });
  }

  /** REQ a filter on every relay; returns signature-verified events. */
  query(filter: Record<string, unknown>): Promise<Event[]> {
    return new Promise((resolve) => {
      if (this.sockets.size === 0) {
        resolve([]);
        return;
      }
      const subId = `sub-${Math.random().toString(36).slice(2, 10)}`;
      const timer = setTimeout(() => this.finishQuery(q), this.timeoutMs);
      const q: PendingQuery = {
        subId,
        events: [],
        seen: new Set<string>(),
        relaysSeenEose: 0,
        relayCount: this.sockets.size,
        resolve,
        timer,
      };
      this.queries.set(subId, q);
      this.sendToAll(JSON.stringify(["REQ", subId, filter]));
    });
  }

  /**
   * Open a persistent live NIP-01 subscription on every connected relay.
   * Stays open after EOSE, deduplicating and signature-verifying arriving events.
   */
  subscribe(
    filter: Record<string, unknown>,
    handlers: RelaySubscriptionHandlers,
  ): RelaySubscription {
    const subId = `live-${Math.random().toString(36).slice(2, 10)}`;
    if (this.sockets.size === 0) {
      return { subId, close: () => {} };
    }
    const sub: ActiveSubscription = {
      subId,
      seen: new Set<string>(),
      eosedRelays: new Set<string>(),
      allEoseFired: false,
      handlers,
    };
    this.subscriptions.set(subId, sub);
    this.sendToAll(JSON.stringify(["REQ", subId, filter]));
    return {
      subId,
      close: () => {
        if (!this.subscriptions.delete(subId)) return;
        this.sendToAll(JSON.stringify(["CLOSE", subId]));
      },
    };
  }

  close(): void {
    for (const subId of this.subscriptions.keys()) {
      this.sendToAll(JSON.stringify(["CLOSE", subId]));
    }
    this.subscriptions.clear();
    for (const ws of this.sockets.values()) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    this.sockets.clear();
  }
}

export interface PublishResult {
  accepted: boolean;
  acceptedBy: string[];
  rejectedBy: string[];
}