import { describe, expect, it } from "vitest";
import { holidayBadgeLabel, resolveHolidayPhase } from "./holidaySeason";

describe("holidaySeason date gating & query overrides", () => {
  it("activates christmas phase from Dec 24 through Dec 30", () => {
    expect(resolveHolidayPhase(new Date(2026, 11, 23, 23, 59), "")).toBe("none");
    expect(resolveHolidayPhase(new Date(2026, 11, 24, 0, 1), "")).toBe("christmas");
    expect(resolveHolidayPhase(new Date(2026, 11, 25, 12, 0), "")).toBe("christmas");
    expect(resolveHolidayPhase(new Date(2026, 11, 30, 23, 59), "")).toBe("christmas");
  });

  it("activates newyear phase from Dec 31 through Jan 3 and auto-retires Jan 4", () => {
    expect(resolveHolidayPhase(new Date(2026, 11, 31, 0, 0), "")).toBe("newyear");
    expect(resolveHolidayPhase(new Date(2027, 0, 1, 0, 1), "")).toBe("newyear");
    expect(resolveHolidayPhase(new Date(2027, 0, 3, 23, 59), "")).toBe("newyear");
    expect(resolveHolidayPhase(new Date(2027, 0, 4, 0, 0), "")).toBe("none");
  });

  it("honors explicit ?holiday= query overrides regardless of calendar date", () => {
    const july = new Date(2026, 6, 15, 12, 0);
    const xmas = new Date(2026, 11, 25, 12, 0);
    expect(resolveHolidayPhase(july, "?holiday=christmas")).toBe("christmas");
    expect(resolveHolidayPhase(july, "?holiday=newyear")).toBe("newyear");
    expect(resolveHolidayPhase(xmas, "?holiday=off")).toBe("none");
  });

  it("produces clean labels", () => {
    expect(holidayBadgeLabel("christmas", 2026)).toBe("Winter Solstice");
    expect(holidayBadgeLabel("newyear", 2026)).toContain("New Year");
    expect(holidayBadgeLabel("none", 2026)).toBe("");
  });
});
