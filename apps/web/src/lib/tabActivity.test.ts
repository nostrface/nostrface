import { afterEach, describe, expect, it, vi } from "vitest";
import {
  IDLE_TIMEOUT_MS,
  QUIET_TIMEOUT_MS,
  type TabActivityTier,
  __setTabActivityForTest,
  __setTabActivityTierForTest,
  getTabActivityTier,
  isTabActive,
  subscribeTabActivity,
  subscribeTabActivityTier,
} from "./tabActivity";

describe("tabActivity", () => {
  afterEach(() => {
    __setTabActivityTierForTest(null);
  });

  it("defaults to active and notifies boolean subscribers on active/paused transitions", () => {
    expect(isTabActive()).toBe(true);
    expect(getTabActivityTier()).toBe("active");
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

  it("supports 3-tier active -> quiet -> paused transitions without prematurely pausing bool listeners", () => {
    expect(QUIET_TIMEOUT_MS).toBe(60_000);
    expect(IDLE_TIMEOUT_MS).toBe(5 * 60_000);

    const tiers: TabActivityTier[] = [];
    const bools: boolean[] = [];
    const unsubTier = subscribeTabActivityTier((t) => tiers.push(t));
    const unsubBool = subscribeTabActivity((a) => bools.push(a));

    __setTabActivityTierForTest("quiet");
    expect(getTabActivityTier()).toBe("quiet");
    expect(isTabActive()).toBe(true);

    __setTabActivityTierForTest("paused");
    expect(getTabActivityTier()).toBe("paused");
    expect(isTabActive()).toBe(false);

    __setTabActivityTierForTest("active");
    expect(getTabActivityTier()).toBe("active");
    expect(isTabActive()).toBe(true);

    unsubTier();
    unsubBool();
    expect(tiers).toEqual(["quiet", "paused", "active"]);
    expect(bools).toEqual([false, true]);
  });

  it("isolates boolean subscriber notifications", () => {
    const spy = vi.fn();
    const unsub = subscribeTabActivity(spy);
    __setTabActivityForTest(false);
    expect(spy).toHaveBeenCalledWith(false);
    unsub();
  });
});
