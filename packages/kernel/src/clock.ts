export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

/** Deterministic clock for tests; every read returns a fresh Date copy. */
export function fixedClock(iso: string): Clock {
  const fixed = new Date(iso);
  if (Number.isNaN(fixed.getTime())) {
    throw new Error('fixedClock requires a valid ISO timestamp');
  }
  return { now: () => new Date(fixed.getTime()) };
}
