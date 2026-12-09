export interface ClockSample {
  unixMs: number;
  receivedAt: number;
}

/** Anchor each new server tick to a monotonic browser clock, never Date.now(). */
export function sampleClock(
  unixMs: number,
  previous: ClockSample | null,
  receivedAt = performance.now(),
): ClockSample {
  return previous?.unixMs === unixMs ? previous : { unixMs, receivedAt };
}

export function serverTime(
  sample: ClockSample | null,
  at = performance.now(),
): number | null {
  return sample ? sample.unixMs + Math.max(0, at - sample.receivedAt) : null;
}

export function remainingSeconds(
  endsAt: number,
  sample: ClockSample | null,
  at = performance.now(),
): number | null {
  const now = serverTime(sample, at);
  return now === null ? null : Math.max(0, Math.ceil((endsAt - now) / 1000));
}
