/**
 * Shared tab activity / inactive-mode controller.
 *
 * A tab is considered **inactive** when either:
 *  1. The browser tab is hidden (`document.hidden === true`, e.g. background tab,
 *     minimized window, or sleeping screen), OR
 *  2. The user has not interacted with the page for `IDLE_TIMEOUT_MS` (5 min),
 *     catching tabs left open in a visible desktop window overnight.
 *
 * Background sync loops, WebSocket subscriptions, and polling intervals subscribe
 * here so inactive tabs consume zero network bandwidth and wake cleanly on return.
 */
import { useSyncExternalStore } from "react";

export const IDLE_TIMEOUT_MS = 5 * 60_000;
const ACTIVITY_THROTTLE_MS = 10_000;

type ActivityListener = (active: boolean) => void;

let activeState = true;
let isIdle = false;
let testOverride: boolean | null = null;
let initialized = false;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let lastActivityMark = 0;

const listeners = new Set<ActivityListener>();

function computeActive(): boolean {
  if (testOverride !== null) return testOverride;
  if (typeof document !== "undefined" && document.hidden) return false;
  return !isIdle;
}

function emitIfChanged(): void {
  const next = computeActive();
  if (next === activeState) return;
  activeState = next;
  for (const fn of listeners) {
    try {
      fn(activeState);
    } catch {
      /* isolate listener errors */
    }
  }
}

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function armIdleTimer(): void {
  clearIdleTimer();
  if (typeof window === "undefined") return;
  if (typeof document !== "undefined" && document.hidden) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    isIdle = true;
    emitIfChanged();
  }, IDLE_TIMEOUT_MS);
}

function markUserActivity(force = false): void {
  const now = Date.now();
  if (!force && !isIdle && now - lastActivityMark < ACTIVITY_THROTTLE_MS) {
    return;
  }
  lastActivityMark = now;
  isIdle = false;
  armIdleTimer();
  emitIfChanged();
}

function ensureInitialized(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  activeState = computeActive();

  const onVisibility = () => {
    if (typeof document !== "undefined" && document.hidden) {
      clearIdleTimer();
      emitIfChanged();
    } else {
      markUserActivity(true);
    }
  };

  const onInteraction = () => markUserActivity(false);
  const onFocus = () => markUserActivity(true);
  const onPageHide = () => {
    clearIdleTimer();
    isIdle = true;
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
  window.addEventListener("pointerdown", onInteraction, { passive: true });
  window.addEventListener("keydown", onInteraction, { passive: true });
  window.addEventListener("wheel", onInteraction, { passive: true });
  window.addEventListener("touchstart", onInteraction, { passive: true });

  armIdleTimer();
}

/** Returns `true` when the tab is visible and recently active. */
export function isTabActive(): boolean {
  ensureInitialized();
  return activeState;
}

/** Subscribe to active/inactive transitions. Returns an unsubscribe function. */
export function subscribeTabActivity(listener: ActivityListener): () => void {
  ensureInitialized();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** React hook that re-renders when the tab enters or leaves inactive mode. */
export function useTabActive(): boolean {
  return useSyncExternalStore(
    (onStoreChange) => subscribeTabActivity(() => onStoreChange()),
    isTabActive,
    () => true,
  );
}

/** Test-only helper to force active/inactive transitions deterministically. */
export function __setTabActivityForTest(active: boolean | null): void {
  testOverride = active;
  if (active === null) {
    isIdle = false;
  }
  emitIfChanged();
}
