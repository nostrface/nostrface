/**
 * E2E test (no external network). Two stages, both against a local relay:
 *
 *  1. smoke: publish a signed kind-2003 model event through the RelayPool,
 *     query it back, verify the parsed structure (PRD §10 core story).
 *
 *  2. P2P slice: local relay + local bittorrent-tracker (HTTP + UDP; no
 *     public trackers, DHT/LSD/NAT-PMP off)
 *       → `ow publish` (library) a hybrid BEP-52 v1+v2 torrent with a flat
 *         web seed that points at a closed port (web seed server OFF)
 *       → `ow seed` (library) serves the source dir
 *       → `ow download` (library, engine on, p2p not disabled) must fetch
 *         every file from peers and pass the sha256 re-verify
 *       → `ow scrape --publish` (library) scrapes the local tracker and
 *         signs a kind-2005 tracker-scrape event
 *       → the event is read back from the relay and parsed with core's
 *         parseSwarmHealthEvent / latestSwarmHealth (trusted = scraper key).
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";

import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import {
  RelayPool,
  SWARM_HEALTH_KIND,
  TRACKER_SCRAPE_SOURCE,
  createModelEvent,
  createOapArchiveEvents,
  latestSwarmHealth,
  parseModelEvent,
  parseSwarmHealthEvent,
  sha256File,
} from "@nostrface/core/node";
import { startRelay } from "@nostrface/relay";
import { runPublish } from "@nostrface/cli/dist/publish.js";
import { runSeed } from "@nostrface/cli/dist/seed.js";
import { runDownload } from "@nostrface/cli/dist/download.js";
import { runScrape } from "@nostrface/cli/dist/scrape.js";
// @ts-expect-error -- bittorrent-tracker ships no types
import { Server as TrackerServer } from "bittorrent-tracker";

const T0 = Date.now();
const NO_DHT = { dht: false, lsd: false, nat: false };
const MODEL_ID = "e2e/p2p-hybrid";

function log(msg: string): void {
  const t = ((Date.now() - T0) / 1000).toFixed(2).padStart(6);
  process.stderr.write(`[e2e +${t}s] ${msg}\n`);
}

function check(cond: unknown, what: string): void {
  if (!cond) throw new Error("assertion failed: " + what);
  log("ok  " + what);
}

function collector(pred?: (s: string) => boolean) {
  const out: string[] = [];
  let resolve!: (s: string) => void;
  const hit = new Promise<string>((r) => (resolve = r));
  return {
    out,
    hit,
    text: () => out.join(""),
    write: (s: string) => {
      out.push(s);
      if (pred?.(s)) resolve(s);
    },
  };
}

async function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const t = new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new Error(`timeout after ${ms} ms: ${what}`)), ms);
  });
  try {
    return await Promise.race([p, t]);
  } finally {
    clearTimeout(timer);
  }
}

/** A TCP port that nothing listens on (bind, read port, close). */
async function closedPort(): Promise<number> {
  const srv = createServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const addr = srv.address();
  await new Promise<void>((r) => srv.close(() => r()));
  if (addr === null || typeof addr === "string") throw new Error("unexpected address");
  return addr.port;
}

async function startLocalTracker() {
  const server = new TrackerServer({ http: true, udp: true, ws: false, stats: false, trustProxy: false });
  server.on("error", () => {});
  server.on("warning", () => {});
  await new Promise<void>((resolve) => {
    server.listen({ http: 0, udp: 0 }, { http: "127.0.0.1", udp: "127.0.0.1", udp6: "::1" }, () => resolve());
  });
  return {
    http: `http://127.0.0.1:${server.http.address().port}/announce`,
    udp: `udp://127.0.0.1:${server.udp4.address().port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Deterministic fixture: 3 files, one spanning several 16 KiB pieces, one nested. */
async function writeModelDir(dir: string): Promise<string[]> {
  const weights = Buffer.alloc(200 * 1024 + 123); // unaligned → BEP-47 pad in the hybrid
  for (let i = 0; i < weights.length; i++) weights[i] = (i * 31 + (i >>> 8)) & 0xff;
  await writeFile(path.join(dir, "model.safetensors"), weights);
  await writeFile(path.join(dir, "config.json"), JSON.stringify({ model_type: "e2e", layers: 2 }, null, 2));
  await mkdir(path.join(dir, "tokenizer"), { recursive: true });
  await writeFile(path.join(dir, "tokenizer", "vocab.txt"), "hello\nopenweights\np2p\n");
  return ["config.json", "model.safetensors", "tokenizer/vocab.txt"];
}

async function smoke(): Promise<Record<string, unknown>> {
  const relay = await startRelay(0, "127.0.0.1", { chatLimit: 2 });
  const pool = new RelayPool([relay.url], { timeoutMs: 5000 });
  await pool.connect();

  const secretKey = generateSecretKey();
  const event = createModelEvent(
    {
      title: "e2e-model-7b-q4",
      modelId: "e2e/org",
      infoHashHex: "d".repeat(40),
      license: "mit",
      quantization: "Q4_K_M",
      params: "7B",
      files: [{ name: "model.bin", size: 1234, sha256: "e".repeat(64) }],
      webSeeds: ["http://seed.local/model.bin"],
      categories: ["language-model"],
    },
    secretKey,
  );

  const publishResult = await pool.publish(event);
  for (const content of ["first", "second", "third"]) {
    const chat = finalizeEvent({
      kind: 42, tags: [["e", "a".repeat(64), "", "root"]],
      content, created_at: Math.floor(Date.now() / 1000),
    }, secretKey);
    check((await pool.publish(chat)).accepted, "chat accepted");
  }
  const chat = await pool.query({ kinds: [42] });
  check(chat.length === 2 && !chat.some(e => e.content === "first"), "bounded chat history");
  const treeId = parseModelEvent(event)!.oapContentId!;
  const byTree = await pool.query({ kinds: [2003], "#i": [treeId] });
  check(byTree[0]?.id === event.id, "archive survives chat turnover and resolves by OAP ID");
  const url = "http://127.0.0.1:" + relay.port + "/model/" + encodeURIComponent(treeId) + ".json";
  const snapshot = await (await fetch(url)).json() as { model: typeof event };
  check(snapshot.model.id === event.id, "HTTP model lookup by encoded OAP ID");
  const native = createOapArchiveEvents({
    files: parseModelEvent(event)!.files, contentId: treeId, title: "Test model",
    logicalItemId: "oap-item:ai:e2e/org", endpoints: [{ transport: "https", uri: "https://example.org/" }],
  }, secretKey);
  for (const record of [native.keysetEvent, native.manifestEvent, native.locationEvent]) {
    check((await pool.publish(record)).accepted, "native OAP record accepted");
  }
  const catalog = await pool.query({ kinds: [3420], authors: [event.pubkey] });
  check(catalog.length === 2, "keyset and manifest retained separately");
  const locations = await pool.query({ kinds: [33420], "#c_oap": [treeId] });
  check(locations[0]?.id === native.locationEvent.id, "OAP location resolves by content ID");
  const found = await pool.query({ kinds: [2003] });
  const parsed = found
    .map((e) => parseModelEvent(e))
    .filter((p): p is NonNullable<typeof p> => p !== null);

  pool.close();
  await relay.close();

  const ok =
    publishResult.accepted &&
    parsed.length >= 1 &&
    parsed.some((p) => p.event.id === event.id) &&
    parsed.some((p) => p.modelId === "e2e/org" && p.infoHashHex === "d".repeat(40));
  check(ok, "smoke: kind-2003 publish → query → parse round-trip");
  return {
    ok,
    relayAccepted: publishResult.accepted,
    eventsFound: found.length,
    parsedModelEvents: parsed.length,
    relayStoredEvents: relay.eventCount(),
  };
}

async function p2p(): Promise<Record<string, unknown>> {
  // The engine is on unless OW_ENGINE=none; force it on for this stage.
  process.env.OW_ENGINE = "webtorrent";
  const cleanups: (() => Promise<unknown> | unknown)[] = [];
  try {
    const relay = await startRelay(0);
    cleanups.push(() => relay.close());
    const tracker = await startLocalTracker();
    cleanups.push(tracker.close);
    log(`relay ${relay.url}; tracker ${tracker.http} + ${tracker.udp}`);

    const base = path.join(process.cwd(), ".tmp");
    await mkdir(base, { recursive: true });
    const root = await mkdtemp(path.join(base, "p2p-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const src = path.join(root, "p2p-hybrid");
    const meta = path.join(root, "meta");
    await mkdir(src);
    await mkdir(meta);
    const names = await writeModelDir(src);

    // Flat web seed → a port nothing listens on: if peers fail, the HTTP
    // fallback fails too, so a green run proves the bytes came from peers.
    const deadSeed = `http://127.0.0.1:${await closedPort()}/`;

    // ---- publish (hybrid v1+v2, local trackers only, flat seed) ----
    const pubOut = collector();
    const pubCode = await runPublish(
      {
        dir: src,
        modelId: MODEL_ID,
        title: "E2E P2P hybrid",
        license: "apache-2.0",
        relays: [relay.url],
        nsec: nip19.nsecEncode(generateSecretKey()),
        webSeeds: [],
        flatWebSeeds: [deadSeed],
        trackers: [tracker.http, tracker.udp],
        pieceLength: 16384,
        revision: "0123456789abcdef0123456789abcdef01234567",
        upstream: "https://huggingface.co/" + MODEL_ID,
        outDir: meta, // .torrent elsewhere → `ow seed` must rebuild it
      },
      pubOut.write,
    );
    const pub = JSON.parse(pubOut.text());
    check(pubCode === 0 && pub.publish?.accepted === true, "publish: relay accepted kind-2003");
    const ev = parseModelEvent(pub.event)!;
    check(ev && /^[0-9a-f]{40}$/.test(ev.infoHashHex), "publish: v1 infohash (x tag)");
    check(/^[0-9a-f]{64}$/.test(ev.infoHashV2 ?? ""), "publish: v2 infohash (i btmh:1220… tag) → hybrid");
    check(
      ev.trackers.length === 2 && ev.trackers.includes(tracker.http) && ev.trackers.includes(tracker.udp),
      "publish: only the 2 local trackers (no defaults)",
    );
    check(
      ev.webSeedEntries.length === 1 && ev.webSeedEntries[0].flat && ev.webSeedEntries[0].url === deadSeed,
      "publish: one flat web seed",
    );
    check(
      ev.files.length === 3 && ev.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256 ?? "")),
      "publish: 3 files with sha256 tags",
    );
    check(ev.formats.includes("safetensors") && ev.revision === pub.revision, "publish: format + revision tags");
    log(`published ${ev.event.id.slice(0, 12)}… x=${ev.infoHashHex} btmh=${ev.infoHashV2!.slice(0, 16)}…`);

    // ---- seeder A: ow seed <src> --id MODEL_ID ----
    let stopA!: () => void;
    const seedStop = new Promise<void>((r) => (stopA = r));
    const aOut = collector((s) => s.includes('"seeding": true') || s.includes('"ok": false'));
    const aDone = runSeed(
      { dir: src, modelId: MODEL_ID, relays: [relay.url], policy: {}, engineOptions: NO_DHT, seedStop },
      aOut.write,
    );
    cleanups.push(async () => {
      stopA();
      await aDone.catch(() => {});
    });
    const aStart = JSON.parse(await withTimeout(aOut.hit, 15_000, "ow seed start"));
    check(aStart.ok === true && aStart.infoHash === ev.infoHashHex, "seed: rebuilt metainfo matches event x");
    check(!(aStart.transports ?? []).includes("dht"), "seed: DHT off");

    // ---- leecher B: ow download (engine on, p2p on, web seed dead) ----
    const bDir = path.join(root, "download");
    const bOut = collector();
    const dlStart = Date.now();
    const bCode = await withTimeout(
      runDownload(
        { modelId: MODEL_ID, dir: bDir, relays: [relay.url], engineOptions: NO_DHT, peerTimeoutMs: 15_000 },
        bOut.write,
      ),
      25_000,
      "ow download",
    );
    const dl = JSON.parse(bOut.text());
    const dlMs = Date.now() - dlStart;
    check(bCode === 0 && dl.ok === true, "download: ok");
    check(dl.p2p?.used === true && dl.p2p?.complete === true, "download: engine used, torrent complete");
    check(
      dl.results.length === 3 &&
        dl.results.every((r: { status: string; source: string }) => r.status === "verified" && r.source === "p2p"),
      "download: 3/3 files verified, source=p2p",
    );
    for (const f of ev.files) {
      const got = await sha256File(path.join(bDir, f.name));
      check(got === f.sha256, `sha256 ${f.name} = ${got.slice(0, 16)}…`);
    }
    check(names.every((n) => ev.files.some((f) => f.name === n)), "download: layout = event file names");

    // ---- scrape the local tracker, publish a signed health event ----
    const scraperSk = generateSecretKey();
    const scraperPk = getPublicKey(scraperSk);
    const sOut = collector();
    const sCode = await runScrape(
      {
        modelId: MODEL_ID,
        relays: [relay.url],
        noDefaultTrackers: true,
        timeoutMs: 5000,
        publish: true,
        nsec: nip19.nsecEncode(scraperSk),
        allowLoopback: true,
      },
      sOut.write,
    );
    const scr = JSON.parse(sOut.text());
    const r0 = scr.results?.[0];
    check(sCode === 0 && scr.ok === true && scr.count === 1, "scrape: ok, 1 model");
    check(r0.known === true && r0.seeders >= 1, `scrape: tracker answered, seeders=${r0.seeders}`);
    check(scr.publish?.events === 1 && scr.publish?.accepted === 1, "scrape: 1 kind-2005 event accepted");

    // ---- read the health event back and parse it ----
    const pool = new RelayPool([relay.url], { timeoutMs: 5000 });
    await pool.connect();
    const healthEvents = await pool.query({ kinds: [SWARM_HEALTH_KIND] });
    pool.close();
    const parsedHealth = healthEvents
      .map((e) => parseSwarmHealthEvent(e))
      .filter((h) => h !== null);
    const h = parsedHealth.find((x) => x!.event.id === scr.publish.ids[0])!;
    check(h, "health: event found on relay and parsed");
    check(
      h.event.tags.some((t) => t[0] === "source" && t[1] === TRACKER_SCRAPE_SOURCE),
      "health: source=tracker-scrape",
    );
    check(h.pubkey === scraperPk && h.infoHashHex === ev.infoHashHex, "health: signed by scraper, x matches");
    check(h.infoHashV2Hex === ev.infoHashV2 && h.modelId === MODEL_ID, "health: btmh + model id");
    check(
      h.seeders === r0.seeders && h.leechers === r0.leechers && h.completed === r0.completed,
      "health: counts match scrape output",
    );
    check(h.health === (h.seeders >= 10 ? "immortal" : h.seeders >= 3 ? "vulnerable" : "endangered"), `health: class=${h.health}`);
    const trusted = latestSwarmHealth(healthEvents, { trustedPubkeys: [scraperPk] });
    const untrusted = latestSwarmHealth(healthEvents, { trustedPubkeys: [getPublicKey(generateSecretKey())] });
    check(trusted.get(ev.infoHashHex)?.event.id === h.event.id, "health: latestSwarmHealth (trusted scraper) picks it");
    check(!untrusted.has(ev.infoHashHex), "health: ignored when the scraper is not trusted");

    return {
      ok: true,
      model: MODEL_ID,
      infoHash: ev.infoHashHex,
      infoHashV2: ev.infoHashV2,
      trackers: ev.trackers,
      flatWebSeed: deadSeed + " (closed port)",
      download: {
        ms: dlMs,
        p2p: dl.p2p,
        results: dl.results.map((r: { name: string; status: string; source: string }) => ({
          name: r.name,
          status: r.status,
          source: r.source,
        })),
      },
      scrape: { seeders: r0.seeders, leechers: r0.leechers, completed: r0.completed, health: r0.health },
      healthEvent: {
        id: h.event.id,
        kind: h.event.kind,
        pubkey: h.pubkey,
        tags: h.event.tags,
      },
    };
  } finally {
    while (cleanups.length > 0) {
      try {
        await cleanups.pop()!();
      } catch {
        /* best-effort teardown */
      }
    }
  }
}

async function main(): Promise<void> {
  const smokeReport = await smoke();
  const p2pReport = await p2p();
  const report = { ok: smokeReport.ok === true && p2pReport.ok === true, smoke: smokeReport, p2p: p2pReport, ms: Date.now() - T0 };
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  if (!report.ok) process.exitCode = 1;
  log(`done in ${((Date.now() - T0) / 1000).toFixed(2)} s`);
}

main()
  .catch((err) => {
    process.stderr.write("e2e FAILED: " + String(err?.stack ?? err?.message ?? err) + "\n");
    process.exitCode = 1;
  })
  .finally(() => {
    // webtorrent / tracker sockets can keep the loop alive; exit explicitly.
    setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
  });
