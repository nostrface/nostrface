// Exercise the actual packaged runtime, without workspace dependency resolution.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const dir = await mkdtemp(join(tmpdir(), "nf-bundle-"));
try {
  const bundle = resolve(process.argv[2] || ".tmp/nostrface-services.tar.gz");
  await run("tar", ["-xzf", bundle, "-C", dir]);
  for (const role of ["archiver", "relay"]) {
    await run("bash", [join(import.meta.dirname, "activate-service.sh"), role, dir, "--check"]);
  }
  const { startRelay } = await import(pathToFileURL(join(dir, "server/relay/dist/index.js")));
  const { RelayPool, createModelEvent, computeOapTreeSha256, createOapArchiveEvents } =
    await import(pathToFileURL(join(dir, "packages/core/dist/node.js")));
  const { generateSecretKey, finalizeEvent } =
    createRequire(join(dir, "packages/core/package.json"))("nostr-tools");
  const source = await startRelay(0);
  const target = await startRelay(0);
  const sender = new RelayPool([source.url]);
  const receiver = new RelayPool([target.url]);
  try {
    await sender.connect();
    await receiver.connect();
    const key = generateSecretKey();
    const files = [{
      name: "a.txt", size: 5,
      sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    }];
    const infoHashHex = "a".repeat(40);
    const model = createModelEvent({ infoHashHex, modelId: "test/foo", title: "Test", files }, key);
    const oap = createOapArchiveEvents({
      contentId: computeOapTreeSha256(files), files, logicalItemId: "oap-item:ai:test/foo",
      endpoints: [{ transport: "bittorrent", magnet: "magnet:?xt=urn:btih:" + infoHashHex }],
      title: "Test",
    }, key);
    const chat = finalizeEvent({
      kind: 42, content: "hello", created_at: model.created_at,
      tags: [["e", "a".repeat(64), "", "root"]],
    }, key);
    const events = [model, chat, oap.keysetEvent, oap.manifestEvent, oap.locationEvent];
    for (const event of events) assert((await sender.publish(event)).accepted);
    await run(process.execPath, [
      join(dir, "scripts/relay-sync.mjs"), "--full", "--local=" + target.url,
      "--remote=" + source.url, "--state=" + join(dir, "sync.json"),
    ], { cwd: dir, timeout: 30000 });
    const rows = await receiver.query({ kinds: [42, 2003, 3420, 33420] });
    assert.deepEqual(rows.map(e => e.id).sort(), events.map(e => e.id).sort());
    console.log("Service bundle passed archiver, relay and five-event sync checks");
  } finally {
    sender.close();
    receiver.close();
    await Promise.all([source.close(), target.close()]);
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
