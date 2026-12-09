import { describe, expect, it, vi } from "vitest";
import { remainingSeconds, sampleClock, serverTime } from "./clock";

describe("server-derived workshop time", () => {
  it("counts down independently of a skewed or changed device wall clock", () => {
    const wall = vi.spyOn(Date, "now").mockReturnValue(99_000_000);
    try {
      const sample = sampleClock(100_000, null, 250);
      expect(remainingSeconds(160_000, sample, 250)).toBe(60);
      wall.mockReturnValue(-99_000_000);
      expect(remainingSeconds(160_000, sample, 2250)).toBe(58);
      expect(remainingSeconds(160_000, sample, 61_250)).toBe(0);
    } finally {
      wall.mockRestore();
    }
  });
  it("does not reset elapsed time when unrelated subscriptions refresh", () => {
    const sample = sampleClock(100_000, null, 250);
    expect(sampleClock(100_000, sample, 2000)).toBe(sample);
    expect(serverTime(sample, 2250)).toBe(102_000);
    expect(serverTime(sampleClock(102_500, sample, 2500), 3000)).toBe(103_000);
  });
  it("waits for a server sample and clamps expired timers and early reads", () => {
    expect(remainingSeconds(160_000, null, 0)).toBeNull();
    const sample = sampleClock(100_000, null, 250);
    expect(serverTime(sample, 200)).toBe(100_000);
    expect(remainingSeconds(99_000, sample, 250)).toBe(0);
  });
});
