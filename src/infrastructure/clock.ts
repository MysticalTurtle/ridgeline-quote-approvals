import type { Clock } from "../application/ports.js";

/** With a start time, the clock starts there and then runs normally. Used for the sample data. */
export function createClock(startsAt?: Date): Clock {
  const offsetMs = startsAt ? startsAt.getTime() - Date.now() : 0;
  return { now: () => new Date(Date.now() + offsetMs) };
}
