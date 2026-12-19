import { afterEach, describe, expect, it, vi } from "vitest";
import {
  IDLE_TIMEOUT_MS,
  __setTabActivityForTest,
  isTabActive,
  subscribeTabActivity,
} from "./tabActivity";

describe("tabActivity", () => {
  afterEach(() => {
    __setTabActivityForTest(null);
  });

  it("defaults to active and notifies subscribers on transitions", () => {
    expect(isTabActive()).toBe(true);
    const seen: boolean[] = [];
    const unsub = subscribeTabActivity((active) => seen.push(active));

    __setTabActivityForTest(false);
    expect(isTabActive()).toBe(false);
    __setTabActivityForTest(false); // duplicate transition ignored
    __setTabActivityForTest(true);
    expect(isTabActive()).toBe(true);

    unsub();
    __setTabActivityForTest(false);
    expect(seen).toEqual([false, true]);
  });

  it("uses a 5-minute idle timeout constant", () => {
    expect(IDLE_TIMEOUT_MS).toBe(5 * 60_000);
    const spy = vi.fn();
    const unsub = subscribeTabActivity(spy);
    __setTabActivityForTest(false);
    expect(spy).toHaveBeenCalledWith(false);
    unsub();
  });
});
