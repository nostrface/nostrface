import { expect, it } from "vitest";
import { createModelEvent, parseModelEvent } from "@nostrface/core";
import { generateSecretKey } from "nostr-tools";
import { getCachedModel, matchesModelKey, modelLookupTag, readModelPage } from "./feed";

it("looks up a signed tree by i tag and caches it alongside its torrent hash", async () => {
  const input = {
    title: "Fixture", modelId: "test/model", infoHashHex: "a".repeat(40),
    files: [{ name: "weights.bin", size: 5, sha256: "b".repeat(64) }],
  };
  const sk = generateSecretKey();
  const event = createModelEvent(input, sk);
  const [model] = await readModelPage([event], false, () => [], () => {}, () => false);
  const id = model.oapContentId!;
  expect(modelLookupTag(id)).toBe("i");
  expect(modelLookupTag(input.infoHashHex)).toBe("x");
  expect(matchesModelKey(model, id)).toBe(true);
  expect(getCachedModel(id)?.event.id).toBe(event.id);
  expect(getCachedModel(input.infoHashHex)?.event.id).toBe(event.id);
  const partial = createModelEvent({ ...input, totalSize: 10, oapContentId: id }, sk);
  expect(matchesModelKey(parseModelEvent(partial)!, id)).toBe(false);
  expect(matchesModelKey({ ...model, event: { ...event, sig: "" } }, id)).toBe(false);
});
