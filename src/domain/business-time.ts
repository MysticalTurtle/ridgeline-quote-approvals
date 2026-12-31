const HOUR_MS = 3_600_000;

/** Calendar day in the business time zone, such as "2026-10-12". */
export function getBusinessDay(moment: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(moment);
}

export function calculateAgeHours(moment: Date, now: Date): number {
  return (now.getTime() - moment.getTime()) / HOUR_MS;
}
