import { expect, it, vi } from "vitest";
import type { Event } from "nostr-tools";
import type { ParsedModelEvent } from "@nostrface/core";
import { queryModelPage, readModelPage } from "./feed";

vi.mock("@nostrface/core", async (original) => ({
  ...await original<typeof import("@nostrface/core")>(),
  parseModelEvent: (event: Event) => ({ event, infoHashHex: event.id }),
}));

it("replaces cached models atomically across multiple relay slices", async () => {
  const cached = [{ infoHashHex: "stale" }] as ParsedModelEvent[];
  const events = Array.from({ length: 301 }, (_, i) =>
    ({ id: String(i), created_at: i }) as Event);
  const publish = vi.fn();
  const page = await readModelPage([...events, events[0]], false, () => cached, publish, () => false);
  expect(publish).not.toHaveBeenCalled();
  expect(page.map(m => m.infoHashHex)).toEqual(events.map(e => e.id).reverse());
});

it("drains a timestamp larger than two pages before fetching older events", async () => {
  const rows = Array.from({ length: 174 }, (_, i) =>
    ({ id: String(i), created_at: i < 173 ? 15 : 10 }) as Event);
  const pool = {
    query: async ({ until, limit }: Record<string, unknown>) =>
      rows.filter(e => e.created_at <= Number(until ?? Infinity)).slice(0, Number(limit)),
  };
  const seen = new Set<string>();
  let cursor: number | null = null;
  for (let i = 0; i < 8; i++) {
    const { events, exhausted } = await queryModelPage(pool, {}, cursor, 80, seen);
    for (const e of events) {
      expect(seen.has(e.id)).toBe(false);
      seen.add(e.id);
      cursor = e.created_at;
    }
    if (exhausted) break;
  }
  expect(seen.size).toBe(rows.length);
});
