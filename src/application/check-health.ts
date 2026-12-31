import { calculateAgeHours, getBusinessDay } from "../domain/business-time.js";
import type { Dependencies } from "./process-drafts.js";

const DAY_MS = 24 * 3_600_000;
/** The nightly export runs at 02:00, so before 03:00 today's copy may not be there yet. */
const REFRESH_EXPECTED_BY_HOUR = 3;

export interface Health {
  reportingExportedAt: Date;
  reportingAgeHours: number;
  isRefreshMissed: boolean;
  rulesVersion: string;
}

export function checkHealth({ repository, reporting, clock, rules }: Dependencies): Health {
  repository.checkConnection();
  const { exportedAt } = reporting.load();
  const now = clock.now();
  const hour = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: rules.timeZone,
      hour: "numeric",
      hourCycle: "h23",
    }).format(now),
  );
  const latestExpected = hour >= REFRESH_EXPECTED_BY_HOUR ? now : new Date(now.getTime() - DAY_MS);
  return {
    reportingExportedAt: exportedAt,
    reportingAgeHours: calculateAgeHours(exportedAt, now),
    isRefreshMissed:
      getBusinessDay(exportedAt, rules.timeZone) < getBusinessDay(latestExpected, rules.timeZone),
    rulesVersion: rules.version,
  };
}
