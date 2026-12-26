import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { generateSecretKey } from "nostr-tools";
import { RelayPool, createModelEvent } from "@nostrface/core/node";
import {
  isDirectRunEntrypoint,
  renameAsyncWithWin32Retry,
  renameSyncWithWin32Retry,
  startRelay,
} from "../dist/index.js";

test("relay persists accepted events via append-only .wal and recovers cleanly across restart", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nf-wal-"));
  const dataPath = path.join(dir, "events.json");
  const walPath = `${dataPath}.wal`;
  try {
    const relay1 = await startRelay(0, "127.0.0.1", { dataPath });
    const pool1 = new RelayPool([relay1.url]);
    await pool1.connect();

    const sk = generateSecretKey();
    const ev = createModelEvent(
      {
        title: "WAL Recovery Test Model",
        modelId: "test-org/wal-model",
        infoHashHex: "c".repeat(40),
        files: [{ name: "model.safetensors", size: 2048 }],
      },
      sk,
    );
    const pub = await pool1.publish(ev);
    assert.equal(pub.accepted, true);

    // Wait briefly (>100ms) for async WAL flush
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(existsSync(walPath), true, "WAL file should exist after live ingest");
    assert.ok(readFileSync(walPath, "utf8").includes(ev.id), "WAL file should contain new event");

    // Graceful close compacts WAL into base snapshot and removes .wal
    pool1.close();
    await relay1.close();
    assert.equal(existsSync(walPath), false, "WAL should be cleaned up after graceful compaction");

    // Restart from base snapshot and verify event survived
    const relay2 = await startRelay(0, "127.0.0.1", { dataPath });
    const statsRes = await fetch(`http://127.0.0.1:${relay2.port}/stats.json`);
    const stats = await statsRes.json();
    assert.equal(stats.archives.length, 1);
    assert.equal(stats.archives[0].modelId, "test-org/wal-model");
    await relay2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("win32 atomic rename retry helpers and direct-run entrypoint checks handle Windows quirks", async () => {
  let syncCalls = 0;
  renameSyncWithWin32Retry("tmp", "dest", "win32", () => {
    syncCalls++;
    if (syncCalls < 3) {
      const err = new Error("EPERM");
      err.code = "EPERM";
      throw err;
    }
  });
  assert.equal(syncCalls, 3);

  let asyncCalls = 0;
  await renameAsyncWithWin32Retry("tmp", "dest", "win32", async () => {
    asyncCalls++;
    if (asyncCalls < 4) {
      const err = new Error("EBUSY");
      err.code = "EBUSY";
      throw err;
    }
  });
  assert.equal(asyncCalls, 4);

  // Lowercase c:\ vs uppercase C:\ and `#` in directory path
  assert.equal(
    isDirectRunEntrypoint(
      "file:///C:/Users/dev/project%231/dist/index.js",
      "c:\\Users\\dev\\project#1\\dist\\index.js",
      "win32",
    ),
    true,
  );
  assert.equal(
    isDirectRunEntrypoint(
      "file:///C:/Users/dev/dist/index.js",
      "D:\\Users\\dev\\dist\\index.js",
      "win32",
    ),
    false,
  );
});
