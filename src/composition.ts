import { readFileSync } from "node:fs";
import type { Dependencies } from "./application/process-drafts.js";
import { parseApprovalRules } from "./domain/approval-rules.js";
import { createClock } from "./infrastructure/clock.js";
import { createCsvReportingSource } from "./infrastructure/csv-reporting-source.js";
import type { Env } from "./infrastructure/env.js";
import { createHttpStockGateway } from "./infrastructure/http-stock-gateway.js";
import { openQuoteRepository } from "./infrastructure/sqlite-quote-repository.js";
import type { SqliteQuoteRepository } from "./infrastructure/sqlite-quote-repository.js";

const APPROVAL_RULES_PATH = "config/approval-rules.json";
const STOCK_API_TIMEOUT_MS = 2000;
const STOCK_API_MAX_ATTEMPTS = 4;

/** Connects the use cases to the real adapters. */
export function buildDependencies(env: Env): Dependencies & { repository: SqliteQuoteRepository } {
  // Rules first: invalid rules must stop the service before anything else opens.
  const rules = parseApprovalRules(JSON.parse(readFileSync(APPROVAL_RULES_PATH, "utf8")));
  return {
    rules,
    repository: openQuoteRepository(env.DATABASE_PATH),
    reporting: createCsvReportingSource(env.REPORTING_DB_PATH),
    stock: createHttpStockGateway({
      baseUrl: env.STOCK_API_URL,
      timeoutMs: STOCK_API_TIMEOUT_MS,
      maxAttempts: STOCK_API_MAX_ATTEMPTS,
    }),
    clock: createClock(env.BUSINESS_NOW ? new Date(env.BUSINESS_NOW) : undefined),
  };
}
