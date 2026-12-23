/**
 * Date-gated Winter Solstice / Christmas / New Year seasonal phase helper.
 *
 * Pure TypeScript (zero React / Three.js) so both the 3D Model Forest
 * (`/discover/3d`) and `/families` botanical canopy stay strictly in sync
 * and auto-retire cleanly after Jan 3 with zero lingering overhead.
 *
 * Schedule (local calendar date):
 *   - Dec 24 – Dec 30 → "christmas" (gentle snow, aurora, cedar starlight crowns, fairy twinkle)
 *   - Dec 31 – Jan 3  → "newyear"   (snow + aurora + bioluminescent sky starlight bursts)
 *   - Jan 4  – Dec 23 → "none"      (inactive; zero GPU/DOM cost)
 *
 * Preview / opt-out overrides via query param:
 *   ?holiday=christmas | ?holiday=newyear | ?holiday=off
 */

export type HolidayPhase = "none" | "christmas" | "newyear";

export const HOLIDAY_OPT_OUT_KEY = "ow-holiday-fx";

export function resolveHolidayPhase(
  now: Date = new Date(),
  search?: string,
): HolidayPhase {
  const qs =
    search !== undefined
      ? search
      : typeof window !== "undefined"
        ? window.location.search
        : "";

  if (qs) {
    const raw = new URLSearchParams(qs).get("holiday")?.trim().toLowerCase();
    if (raw === "off" || raw === "none" || raw === "0" || raw === "false") {
      return "none";
    }
    if (raw === "christmas" || raw === "xmas" || raw === "winter" || raw === "solstice") {
      return "christmas";
    }
    if (raw === "newyear" || raw === "nye" || raw === "2027") {
      return "newyear";
    }
  }

  const month = now.getMonth() + 1; // 1..12
  const day = now.getDate(); // 1..31

  if (month === 12 && day >= 24 && day <= 30) return "christmas";
  if ((month === 12 && day === 31) || (month === 1 && day >= 1 && day <= 3)) {
    return "newyear";
  }
  return "none";
}

export function readHolidayEnabled(): boolean {
  try {
    return localStorage.getItem(HOLIDAY_OPT_OUT_KEY) !== "off";
  } catch {
    return true;
  }
}

export function writeHolidayEnabled(enabled: boolean): void {
  try {
    if (enabled) localStorage.removeItem(HOLIDAY_OPT_OUT_KEY);
    else localStorage.setItem(HOLIDAY_OPT_OUT_KEY, "off");
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("ow:holiday-change"));
    }
  } catch {
    // storage unavailable (private mode / Tor Safest)
  }
}

export function holidayBadgeLabel(phase: HolidayPhase, year = new Date().getFullYear()): string {
  if (phase === "christmas") return "Winter Solstice";
  if (phase === "newyear") {
    const targetYear = new Date().getMonth() === 11 ? year + 1 : year;
    return `New Year ${targetYear}`;
  }
  return "";
}
