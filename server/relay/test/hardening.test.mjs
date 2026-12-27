import assert from "node:assert/strict";
import { test } from "node:test";
import WebSocket from "ws";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools";
import { RelayPool, createModelEvent } from "@nostrface/core/node";
import { startRelay } from "../dist/index.js";

test("relay rejects oversized REQ filters (>256 ids) with NOTICE", async () => {
  const relay = await startRelay(0, "127.0.0.1");
  try {
    const ws = new WebSocket(relay.url);
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    const bigIds = Array.from({ length: 300 }, (_, i) => i.toString(16).padStart(64, "0"));
    const msgPromise = new Promise((resolve) => ws.once("message", (d) => resolve(JSON.parse(String(d)))));
    ws.send(JSON.stringify(["REQ", "s1", { ids: bigIds }]));
    const reply = await msgPromise;
    assert.equal(reply[0], "CLOSED");
    assert.equal(reply[1], "s1");
    assert.match(String(reply[2]), /oversized filter/i);
    ws.close();
  } finally {
    await relay.close();
  }
});

test("relay enforces per-IP connection cap using X-Forwarded-For behind loopback proxy", async () => {
  const relay = await startRelay(0, "127.0.0.1");
  const sockets = [];
  try {
    const fakeClientIp = "203.0.113.42";
    // Open 64 connections with the same forwarded client IP — all should succeed.
    for (let i = 0; i < 64; i++) {
      const ws = new WebSocket(relay.url, { headers: { "x-forwarded-for": fakeClientIp } });
      await new Promise((resolve, reject) => {
        ws.once("open", resolve);
        ws.once("error", reject);
      });
      sockets.push(ws);
    }
    // 65th connection from the same forwarded IP must be closed with 1008.
    const extra = new WebSocket(relay.url, { headers: { "x-forwarded-for": fakeClientIp } });
    const closeCode = await new Promise((resolve) => {
      extra.once("close", (code) => resolve(code));
      extra.once("error", () => resolve(1008));
    });
    assert.equal(closeCode, 1008);
  } finally {
    for (const s of sockets) s.close();
    await relay.close();
  }
});

test("relay enforces maxStoreBytes eviction and preserves knownParticipantPubkeys across kind:5 deletions", async () => {
  const relay = await startRelay(0, "127.0.0.1", { maxStoreBytes: 64 * 1024 });
  const pool = new RelayPool([relay.url]);
  try {
    await pool.connect();
    const skA = generateSecretKey();
    const pkA = getPublicKey(skA);
    const skB = generateSecretKey();
    const wrapSk = generateSecretKey();

    // Publish one model for A (registers pkA as known participant)
    const evA = createModelEvent(
      {
        title: "Model A",
        modelId: "org/model-a",
        infoHashHex: "a".repeat(40),
        files: [{ name: "a.bin", size: 100 }],
      },
      skA,
    );
    assert.equal((await pool.publish(evA)).accepted, true);

    // Publish and delete an event from B (triggers in-place kind:5 deletion)
    const evB = createModelEvent(
      {
        title: "Model B",
        modelId: "org/model-b",
        infoHashHex: "b".repeat(40),
        files: [{ name: "b.bin", size: 100 }],
      },
      skB,
    );
    assert.equal((await pool.publish(evB)).accepted, true);
    const delB = finalizeEvent(
      {
        kind: 5,
        created_at: Math.floor(Date.now() / 1000) + 1,
        tags: [["e", evB.id]],
        content: "retract",
      },
      skB,
    );
    assert.equal((await pool.publish(delB)).accepted, true);

    // Gift-wrap to pkA MUST still be accepted after B's kind:5 deletion
    const wrapA = finalizeEvent(
      {
        kind: 1059,
        created_at: Math.floor(Date.now() / 1000) + 2,
        tags: [["p", pkA]],
        content: "nip44_ciphertext",
      },
      wrapSk,
    );
    assert.equal((await pool.publish(wrapA)).accepted, true);

    // Now flood 10 ~12 KB events (~120 KB total) and confirm 64 KiB maxStoreBytes caps event count
    for (let i = 0; i < 10; i++) {
      const big = createModelEvent(
        {
          title: `Big ${i} ${"x".repeat(12_000)}`,
          modelId: `org/big-${i}`,
          infoHashHex: i.toString(16).repeat(40),
          files: [{ name: "weights.gguf", size: 1000 }],
        },
        skB,
      );
      assert.equal((await pool.publish(big)).accepted, true);
    }
    assert.ok(relay.eventCount() <= 6, `expected byte-capped store <= 6 events, got ${relay.eventCount()}`);
  } finally {
    pool.close();
    await relay.close();
  }
});

test("relay honors NIP-09 tombstones out-of-order and rejects ../etc d tags", async () => {
  const relay = await startRelay(0, "127.0.0.1");
  const pool = new RelayPool([relay.url]);
  try {
    await pool.connect();
    const sk = generateSecretKey();
    const now = Math.floor(Date.now() / 1000);

    // 1. Path traversal d-tag is rejected at ingest
    const badModel = finalizeEvent(
      {
        kind: 2003,
        created_at: now,
        tags: [
          ["title", "../etc"],
          ["d", "../etc"],
          ["x", "c".repeat(40)],
        ],
        content: "",
      },
      sk,
    );
    const badRes = await pool.publish(badModel);
    assert.equal(badRes.accepted, false);

    // 2. Out-of-order NIP-09 tombstone: kind:5 arrives BEFORE target event (newest-first sync)
    const target = createModelEvent(
      {
        title: "org/retracted",
        modelId: "org/retracted",
        infoHashHex: "d".repeat(40),
        files: [{ name: "a.bin", size: 100 }],
        createdAt: now - 10,
      },
      sk,
    );
    const del = finalizeEvent(
      {
        kind: 5,
        created_at: now,
        tags: [["e", target.id]],
        content: "cleanup",
      },
      sk,
    );
    assert.equal((await pool.publish(del)).accepted, true);
    const resurrected = await pool.publish(target);
    assert.equal(resurrected.accepted, false);
  } finally {
    pool.close();
    await relay.close();
  }
});
