/**
 * Shared tab activity / inactive-mode controller.
 *
 * Three-tier lifecycle:
 *  - `active`: tab is visible and user interacted within `QUIET_TIMEOUT_MS` (1 min).
 *  - `quiet`:  tab is visible with no interaction for 1–5 min; high-frequency pollers
 *              step down their cadence while long-lived views stay warm.
 *  - `paused`: tab is hidden (`document.hidden === true`, minimized, sleeping) OR
 *              has had no interaction for `IDLE_TIMEOUT_MS` (5 min). All background
 *              sync loops, WebSocket subscriptions, and polling intervals stop
 *              completely (zero network traffic) and wake immediately on return.
 */
import { useSyncExternalStore } from "react";

export type TabActivityTier = "active" | "quiet" | "paused";

export const QUIET_TIMEOUT_MS = 60_000;
export const IDLE_TIMEOUT_MS = 5 * 60_000;
const ACTIVITY_THROTTLE_MS = 10_000;

type ActivityListener = (active: boolean) => void;
type TierListener = (tier: TabActivityTier) => void;

let currentTier: TabActivityTier = "active";
let idleTier: TabActivityTier = "active";
let testOverride: TabActivityTier | null = null;
let initialized = false;
let quietTimer: ReturnType<typeof setTimeout> | null = null;
let pauseTimer: ReturnType<typeof setTimeout> | null = null;
let lastActivityMark = 0;

const boolListeners = new Set<ActivityListener>();
const tierListeners = new Set<TierListener>();

function computeTier(): TabActivityTier {
  if (testOverride !== null) return testOverride;
  if (typeof document !== "undefined" && document.hidden) return "paused";
  return idleTier;
}

function emitIfChanged(): void {
  const next = computeTier();
  if (next === currentTier) return;
  const prevActive = currentTier !== "paused";
  const nextActive = next !== "paused";
  currentTier = next;

  for (const fn of tierListeners) {
    try {
      fn(currentTier);
    } catch {
      /* isolate listener errors */
    }
  }
  if (prevActive !== nextActive) {
    for (const fn of boolListeners) {
      try {
        fn(nextActive);
      } catch {
        /* isolate listener errors */
      }
    }
  }
}

function clearIdleTimers(): void {
  if (quietTimer !== null) {
    clearTimeout(quietTimer);
    quietTimer = null;
  }
  if (pauseTimer !== null) {
    clearTimeout(pauseTimer);
    pauseTimer = null;
  }
}

function armIdleTimers(): void {
  clearIdleTimers();
  if (typeof window === "undefined") return;
  if (typeof document !== "undefined" && document.hidden) return;
  quietTimer = setTimeout(() => {
    quietTimer = null;
    if (idleTier === "active") {
      idleTier = "quiet";
      emitIfChanged();
    }
  }, QUIET_TIMEOUT_MS);
  pauseTimer = setTimeout(() => {
    pauseTimer = null;
    idleTier = "paused";
    emitIfChanged();
  }, IDLE_TIMEOUT_MS);
}

function markUserActivity(force = false): void {
  const now = Date.now();
  if (!force && idleTier === "active" && now - lastActivityMark < ACTIVITY_THROTTLE_MS) {
    return;
  }
  lastActivityMark = now;
  idleTier = "active";
  armIdleTimers();
  emitIfChanged();
}

function ensureInitialized(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  currentTier = computeTier();

  const onVisibility = () => {
    if (typeof document !== "undefined" && document.hidden) {
      clearIdleTimers();
      emitIfChanged();
    } else {
      markUserActivity(true);
    }
  };

  const onInteraction = () => markUserActivity(false);
  const onFocus = () => markUserActivity(true);
  const onPageHide = () => {
    clearIdleTimers();
    idleTier = "paused";
    emitIfChanged();
  };
  const onPageShow = () => markUserActivity(true);

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("freeze", onPageHide);
    document.addEventListener("resume", onPageShow);
  }
  window.addEventListener("focus", onFocus);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pointermove", onInteraction, { passive: true });
  window.addEventListener("pointerdown", onInteraction, { passive: true });
  window.addEventListener("keydown", onInteraction, { passive: true });
  window.addEventListener("wheel", onInteraction, { passive: true });
  window.addEventListener("touchstart", onInteraction, { passive: true });

  armIdleTimers();
}

/** Returns the current 3-tier activity state (`active` | `quiet` | `paused`). */
export function getTabActivityTier(): TabActivityTier {
  ensureInitialized();
  return currentTier;
}

/** Returns `true` when the tab is not paused (`active` or `quiet`). */
export function isTabActive(): boolean {
  return getTabActivityTier() !== "paused";
}

/** Subscribe to 3-tier transitions (`active` | `quiet` | `paused`). */
export function subscribeTabActivityTier(listener: TierListener): () => void {
  ensureInitialized();
  tierListeners.add(listener);
  return () => {
    tierListeners.delete(listener);
  };
}

/** Subscribe to active/paused boolean transitions. Returns an unsubscribe function. */
export function subscribeTabActivity(listener: ActivityListener): () => void {
  ensureInitialized();
  boolListeners.add(listener);
  return () => {
    boolListeners.delete(listener);
  };
}

/** React hook returning the current 3-tier activity state (`active` | `quiet` | `paused`). */
export function useTabActivityTier(): TabActivityTier {
  return useSyncExternalStore(
    (onStoreChange) => subscribeTabActivityTier(() => onStoreChange()),
    getTabActivityTier,
    () => "active",
  );
}

/** React hook that re-renders when the tab enters or leaves paused mode. */
export function useTabActive(): boolean {
  return useSyncExternalStore(
    (onStoreChange) => subscribeTabActivity(() => onStoreChange()),
    isTabActive,
    () => true,
  );
}

/** Test-only helper to force 3-tier transitions deterministically. */
export function __setTabActivityTierForTest(tier: TabActivityTier | null): void {
  testOverride = tier;
  if (tier === null) {
    idleTier = "active";
  }
  emitIfChanged();
}

/** Test-only helper to force active/paused transitions deterministically. */
export function __setTabActivityForTest(active: boolean | null): void {
  __setTabActivityTierForTest(active === null ? null : active ? "active" : "paused");
}
