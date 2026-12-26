import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools";
import { RelayPool, createModelEvent } from "@nostrface/core/node";
import { startRelay } from "../dist/index.js";

test("kind:1059 blocks nym-sync / unknown-recipient spam and purges legacy spam on boot", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nf-giftwrap-"));
  const dataPath = path.join(dir, "events.json");
  try {
    const publisherSk = generateSecretKey();
    const publisherPk = getPublicKey(publisherSk);
    const strangerSk = generateSecretKey();
    const strangerPk = getPublicKey(strangerSk);
    const wrapSk = generateSecretKey();

    const modelEv = createModelEvent(
      {
        title: "Publisher Model",
        modelId: "org/xap-recipient-model",
        infoHashHex: "a".repeat(40),
        files: [{ name: "model.safetensors", size: 1024 }],
      },
      publisherSk,
    );

    const nymSyncSpam = finalizeEvent(
      {
        kind: 1059,
        created_at: Math.floor(Date.now() / 1000) - 10,
        tags: [
          ["p", publisherPk],
          ["d", "f5c7c64b28ce690f2a04f49d83496c683cca0d42025d849ba0f99ba2bc238196"],
          ["k", "nym-sync"],
        ],
        content: "x".repeat(4096),
      },
      wrapSk,
    );

    const validLegacyWrap = finalizeEvent(
      {
        kind: 1059,
        created_at: Math.floor(Date.now() / 1000) - 5,
        tags: [["p", publisherPk]],
        content: "nip44_ciphertext_xap_proof",
      },
      wrapSk,
    );

    // Seed events.json with 1 model + 1 nym-sync spam + 1 valid gift-wrap
    writeFileSync(dataPath, JSON.stringify([modelEv, nymSyncSpam, validLegacyWrap]), "utf8");

    const relay = await startRelay(0, "127.0.0.1", { dataPath });
    const pool = new RelayPool([relay.url]);
    await pool.connect();

    // 1. Startup compaction must have purged nymSyncSpam while preserving validLegacyWrap
    const compactedOnDisk = JSON.parse(readFileSync(dataPath, "utf8"));
    assert.equal(
      compactedOnDisk.some((e) => e.id === nymSyncSpam.id),
      false,
      "nym-sync spam should be purged from events.json on startup",
    );
    assert.equal(
      compactedOnDisk.some((e) => e.id === validLegacyWrap.id),
      true,
      "valid gift-wrap to known publisher should be preserved",
    );

    // 2. Live ingest: reject nym-sync tag abuse
    const liveNymSpam = finalizeEvent(
      {
        kind: 1059,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ["p", publisherPk],
          ["k", "nym-sync"],
        ],
        content: "ciphertext",
      },
      wrapSk,
    );
    const rejNym = await pool.publish(liveNymSpam);
    assert.equal(rejNym.accepted, false);

    // 3. Live ingest: reject gift-wrap addressed to unknown non-NostrFace pubkey
    const unknownRecipientWrap = finalizeEvent(
      {
        kind: 1059,
        created_at: Math.floor(Date.now() / 1000),
        tags: [["p", strangerPk]],
        content: "ciphertext",
      },
      wrapSk,
    );
    const rejUnknown = await pool.publish(unknownRecipientWrap);
    assert.equal(rejUnknown.accepted, false);

    // 4. Live ingest: reject oversized (>8 KB) gift-wrap payload
    const oversizedWrap = finalizeEvent(
      {
        kind: 1059,
        created_at: Math.floor(Date.now() / 1000),
        tags: [["p", publisherPk]],
        content: "y".repeat(9000),
      },
      wrapSk,
    );
    const rejBig = await pool.publish(oversizedWrap);
    assert.equal(rejBig.accepted, false);

    // 5. Live ingest: accept genuine NIP-59 gift-wrap to a registered NIP-A3 kind:10133 Xap recipient
    const nipA3Ev = finalizeEvent(
      {
        kind: 10133,
        created_at: Math.floor(Date.now() / 1000),
        tags: [["monero", "89BX1B9o17G1FD2SGD4U184YP6E22dtSvMjUnDrq9mDwaiqHd8egJKhXdcXuek2N6fCr4k7NsWdD5jFnGmY1G783UbPE1ou"]],
        content: "",
      },
      strangerSk,
    );
    const pubA3 = await pool.publish(nipA3Ev);
    assert.equal(pubA3.accepted, true);

    const validXapWrap = finalizeEvent(
      {
        kind: 1059,
        created_at: Math.floor(Date.now() / 1000),
        tags: [["p", strangerPk]],
        content: "valid_encrypted_kind_9043_xap_proof",
      },
      wrapSk,
    );
    const pubWrap = await pool.publish(validXapWrap);
    assert.equal(pubWrap.accepted, true);

    pool.close();
    await relay.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
