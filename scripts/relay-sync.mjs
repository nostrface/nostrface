#!/usr/bin/env node
/**
 * Bidirectional Nostr event sync between a local NostrFace relay and an upstream peer relay.
 *
 * Usage:
 *   node scripts/relay-sync.mjs \
 *     --local=ws://127.0.0.1:7777 \
 *     --remote=wss://relay.nostrface.co \
 *     --state=/var/lib/nostrface/sync-state.json \
 *     [--bootstrap-http=https://relay.nostrface.co/snapshot.json]
 *
 * Design:
 * - On first run (or when local has 0 kind:2003 events), optionally bootstraps from the
 *   remote HTTP /snapshot.json so 1,200+ archives sync in one gzipped transfer instead of
 *   streaming 16 MB over WebSocket frames.
 * - On subsequent runs, syncs only the rolling `since` delta (lastSync - 600s) in BOTH
 *   directions (remote -> local AND local -> remote) for all SYNC_KINDS, including chat and OAP records.
 * - Reads the window page by page, and moves lastSync only when every page was read and every
 *   publish was answered, so a bulk import larger than one page is never skipped.
 * - Idempotent & trustless: every event is already cryptographically signed and verified by
 *   the receiving relay.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

// ws belongs to the relay package. Strict pnpm installs do not hoist it.
const WebSocket = createRequire(new URL("../server/relay/package.json", import.meta.url))("ws");

const SYNC_KINDS = [0, 5, 7, 40, 41, 42, 1984, 2003, 2004, 2005, 2006, 3420, 13420, 33420];

function argValue(name, fallback = "") {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

const DEFAULT_DATA_DIR =
  process.platform === "win32"
    ? path.join(
        process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
        "nostrface",
      )
    : "/var/lib/nostrface";

const LOCAL_URL = argValue("local", "ws://127.0.0.1:7777");
const REMOTE_URL = argValue("remote", "wss://relay.nostrface.co");
const STATE_PATH = argValue("state", path.join(DEFAULT_DATA_DIR, "sync-state.json"));
const BOOTSTRAP_HTTP = argValue(
  "bootstrap-http",
  REMOTE_URL.replace(/^wss:\/\//, "https://").replace(/^ws:\/\//, "http://").replace(/\/+$/, "") +
    "/snapshot.json",
);
const FULL = process.argv.includes("--full");
const LOOKBACK_SEC = 600;
// Small pages: the relay drops frames once a socket has more than 4 MiB waiting.
const PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 5000;

function readState() {
  if (!existsSync(STATE_PATH)) return { lastSync: 0, bootstrapped: false };
  try {
    const parsed = JSON.parse(readFileSync(STATE_PATH, "utf8"));
    return {
      lastSync: typeof parsed.lastSync === "number" ? parsed.lastSync : 0,
      bootstrapped: Boolean(parsed.bootstrapped),
    };
  } catch {
    return { lastSync: 0, bootstrapped: false };
  }
}

function writeState(state) {
  mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + "\n");
}

function connectWs(url, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { maxPayload: 4 * 1024 * 1024 });
    const timer = setTimeout(() => {
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
      reject(new Error(`timeout connecting to ${url}`));
    }, timeoutMs);
    ws.once("open", () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function queryRelay(ws, filter, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const subId = `sync-${Math.random().toString(36).slice(2, 10)}`;
    const events = [];
    let settled = false;

    const finish = (eose) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.off("message", onMsg);
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(["CLOSE", subId]));
        }
      } catch {
        /* ignore */
      }
      resolve({ events, eose });
    };

    const onMsg = (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!Array.isArray(msg)) return;
      if (msg[0] === "EVENT" && msg[1] === subId && msg[2] && typeof msg[2] === "object") {
        events.push(msg[2]);
      } else if (msg[0] === "EOSE" && msg[1] === subId) {
        finish(true);
      }
    };

    const timer = setTimeout(() => finish(false), timeoutMs);
    ws.on("message", onMsg);
    ws.send(JSON.stringify(["REQ", subId, filter]));
  });
}

/**
 * Read every event created in [since, until]. A full or cut-off page splits the window in half, so
 * the result does not depend on the order of the answer (the relay can send trusted keys first).
 */
async function queryAll(ws, filter, since, until, timeoutMs, limit = PAGE_SIZE) {
  const { events, eose } = await queryRelay(ws, { ...filter, since, until, limit }, timeoutMs);
  if (eose && events.length < limit) return { events, complete: true };
  if (events.length === 0) return { events, complete: false };
  if (since === until) {
    if (!eose || limit >= MAX_PAGE_SIZE) return { events, complete: false };
    return queryAll(ws, filter, since, until, timeoutMs, Math.min(MAX_PAGE_SIZE, limit * 2)); // more than `limit` in one second
  }
  const mid = Math.floor((since + until) / 2);
  const newer = await queryAll(ws, filter, mid + 1, until, timeoutMs);
  const older = await queryAll(ws, filter, since, mid, timeoutMs);
  return { events: [...newer.events, ...older.events], complete: newer.complete && older.complete };
}

async function publishEvents(ws, events) {
  let accepted = 0;
  let rejected = 0;
  let unanswered = 0;
  const BATCH = 25;
  const pending = new Map();

  const onMsg = (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (Array.isArray(msg) && msg[0] === "OK" && typeof msg[1] === "string") {
      const resolve = pending.get(msg[1]);
      if (resolve) {
        pending.delete(msg[1]);
        if (msg[2]) accepted++;
        else rejected++;
        resolve();
      }
    }
  };
  ws.on("message", onMsg);

  try {
    for (let i = 0; i < events.length; i += BATCH) {
      const slice = events.slice(i, i + BATCH);
      await Promise.all(
        slice.map(
          (ev) =>
            new Promise((resolve) => {
              if (!ev || typeof ev.id !== "string") return resolve();
              const timer = setTimeout(() => {
                pending.delete(ev.id);
                unanswered++;
                resolve();
              }, 8000);
              pending.set(ev.id, () => {
                clearTimeout(timer);
                resolve();
              });
              try {
                ws.send(JSON.stringify(["EVENT", ev]));
              } catch {
                clearTimeout(timer);
                pending.delete(ev.id);
                rejected++;
                resolve();
              }
            }),
        ),
      );
    }
  } finally {
    ws.off("message", onMsg);
  }
  return { accepted, rejected, unanswered };
}

async function main() {
  const now = Math.floor(Date.now() / 1000);
  const state = readState();
  const localWs = await connectWs(LOCAL_URL);

  let bootstrappedNow = false;
  let snapshotEvents = [];
  try {
    // Check if local relay is empty or --full requested
    const localProbe = await queryRelay(localWs, { kinds: [2003], limit: 1 }, 8000);
    if (FULL || !state.bootstrapped || localProbe.events.length === 0) {
      console.log(`[relay-sync] bootstrapping from ${BOOTSTRAP_HTTP}...`);
      const res = await fetch(BOOTSTRAP_HTTP, { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`bootstrap HTTP ${res.status}`);
      const snap = await res.json();
      snapshotEvents = [
        ...(Array.isArray(snap.models) ? snap.models : []),
        ...(Array.isArray(snap.health) ? snap.health : []),
      ];
      const r = await publishEvents(localWs, snapshotEvents);
      console.log(
        `[relay-sync] bootstrap pushed ${snapshotEvents.length} events (accepted=${r.accepted}, rejected=${r.rejected})`,
      );
      bootstrappedNow = true;
    }

    const remoteWs = await connectWs(REMOTE_URL);
    try {
      const since =
        FULL || bootstrappedNow || state.lastSync === 0
          ? Math.max(0, now - 86400 * 30)
          : Math.max(0, state.lastSync - LOOKBACK_SEC);

      // 1. Pull non-2003/2005 social events (full on bootstrap) + delta for all kinds from remote
      const pullFilter =
        bootstrappedNow || FULL
          ? { kinds: [0, 5, 7, 40, 41, 42, 1984, 2004, 3420, 13420, 33420] }
          : { kinds: SYNC_KINDS };
      const pullSince = bootstrappedNow || FULL ? 0 : since;
      const until = now + LOOKBACK_SEC; // the relay accepts events up to 10 minutes in the future

      const [remote, local] = await Promise.all([
        queryAll(remoteWs, pullFilter, pullSince, until, 25000),
        queryAll(localWs, { kinds: SYNC_KINDS }, since, until, 25000),
      ]);

      const localIds = new Set(local.events.map((e) => e.id));
      const remoteIds = new Set([...snapshotEvents, ...remote.events].map((e) => e.id));

      const toLocal = remote.events.filter((e) => !localIds.has(e.id));
      const toRemote = local.events.filter((e) => !remoteIds.has(e.id));

      const rIn = await publishEvents(localWs, toLocal);
      const rOut = await publishEvents(remoteWs, toRemote);

      const complete = remote.complete && local.complete && rIn.unanswered === 0 && rOut.unanswered === 0;
      writeState({ lastSync: complete ? now : state.lastSync, bootstrapped: true });
      if (!complete) console.warn("[relay-sync] incomplete: lastSync not moved, the next run retries this window");
      console.log(
        `[relay-sync] done (since=${since}): remote->local +${rIn.accepted}/${toLocal.length}, local->remote +${rOut.accepted}/${toRemote.length}`,
      );
      await mirrorHfMetrics();
    } finally {
      remoteWs.close();
    }
  } finally {
    localWs.close();
  }
}

async function mirrorHfMetrics() {
  const remoteOrigin = REMOTE_URL
    .replace(/^wss:\/\//, "https://")
    .replace(/^ws:\/\//, "http://")
    .replace(/\/+$/, "");
  const targetPath = path.join(path.dirname(STATE_PATH), "hf-metrics.json");
  let localUpdatedAt = 0;
  try {
    if (existsSync(targetPath)) {
      const cur = JSON.parse(readFileSync(targetPath, "utf8"));
      if (typeof cur?.updatedAt === "number") localUpdatedAt = cur.updatedAt;
    }
  } catch {
    /* overwrite corrupt file */
  }
  try {
    const res = await fetch(`${remoteOrigin}/hf-metrics.json`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return;
    const text = await res.text();
    const parsed = JSON.parse(text);
    const remoteUpdatedAt = typeof parsed?.updatedAt === "number" ? parsed.updatedAt : 0;
    const count = parsed?.metrics && typeof parsed.metrics === "object" ? Object.keys(parsed.metrics).length : 0;
    if (count > 0 && remoteUpdatedAt > localUpdatedAt) {
      mkdirSync(path.dirname(targetPath), { recursive: true });
      const tmp = `${targetPath}.tmp`;
      writeFileSync(tmp, text, "utf8");
      renameSync(tmp, targetPath);
      console.log(`[relay-sync] mirrored hf-metrics.json (${count} entries, updatedAt=${remoteUpdatedAt})`);
    }
  } catch {
    /* non-fatal — remote may not serve /hf-metrics.json yet */
  }
}

main().catch((err) => {
  console.error("[relay-sync] failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
