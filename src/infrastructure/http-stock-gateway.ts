import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { StockGateway } from "../application/ports.js";
import type { StockReading } from "../domain/types.js";

const MAX_PARTS_PER_REQUEST = 50;
const BASE_DELAY_MS = 200;
const MAX_DELAY_MS = 10_000;

const stockResponseSchema = z.object({
  items: z.array(
    z.object({
      part_number: z.string(),
      warehouses: z.record(z.string(), z.number().int().min(0)),
      as_of: z.iso.datetime({ offset: true }),
    }),
  ),
  not_found: z.array(z.string()),
});

const retryHintSchema = z.object({ retry_after_seconds: z.number().min(0) });

export interface StockGatewayOptions {
  baseUrl: string;
  timeoutMs: number;
  maxAttempts: number;
  /** Replaceable so tests do not wait. */
  wait?: (delayMs: number) => Promise<unknown>;
}

class StockRequestError extends Error {
  constructor(
    message: string,
    readonly isRetryable: boolean,
    readonly retryAfterMs = 0,
  ) {
    super(message);
  }
}

export function createHttpStockGateway(options: StockGatewayOptions): StockGateway {
  const { baseUrl, timeoutMs, maxAttempts, wait = sleep } = options;

  async function requestStock(partNumbers: string[]): Promise<StockReading[]> {
    const url = new URL("/v1/stock", baseUrl);
    url.searchParams.set("part_numbers", partNumbers.join(","));

    let status: number;
    let body: unknown;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      status = response.status;
      body = await response.json().catch((error: unknown) => {
        // An error page may not be JSON; a cut-off connection must still be retried.
        if (response.ok) throw error;
        return null;
      });
    } catch (error) {
      throw new StockRequestError(error instanceof Error ? error.message : String(error), true);
    }

    if (status !== 200) {
      const hint = retryHintSchema.safeParse(body);
      throw new StockRequestError(
        `status ${status}`,
        status === 429 || status >= 500,
        hint.success ? hint.data.retry_after_seconds * 1000 : 0,
      );
    }
    const parsed = stockResponseSchema.safeParse(body);
    if (!parsed.success) throw new StockRequestError("unexpected response format", false);
    // A part missing from both lists would otherwise look like "not found".
    const answered = new Set([
      ...parsed.data.items.map((reading) => reading.part_number),
      ...parsed.data.not_found,
    ]);
    if (partNumbers.some((partNumber) => !answered.has(partNumber))) {
      throw new StockRequestError("incomplete response", false);
    }
    return parsed.data.items.map((reading) => ({
      partNumber: reading.part_number,
      warehouses: reading.warehouses,
      asOf: new Date(reading.as_of),
    }));
  }

  async function requestWithRetries(partNumbers: string[]): Promise<StockReading[]> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await requestStock(partNumbers);
      } catch (error) {
        if (!(error instanceof StockRequestError)) throw error;
        console.warn(`Stock API attempt ${attempt} of ${maxAttempts} failed: ${error.message}`);
        if (!error.isRetryable || attempt >= maxAttempts) throw error;
        // Half fixed, half random, so many clients do not retry at the same moment.
        const backoffMs = BASE_DELAY_MS * 2 ** (attempt - 1) * (0.5 + Math.random() / 2);
        await wait(Math.min(Math.max(backoffMs, error.retryAfterMs), MAX_DELAY_MS));
      }
    }
  }

  return {
    async fetchStock(partNumbers) {
      const uniquePartNumbers = [...new Set(partNumbers)];
      const readings = new Map<string, StockReading>();
      try {
        for (let start = 0; start < uniquePartNumbers.length; start += MAX_PARTS_PER_REQUEST) {
          const batch = uniquePartNumbers.slice(start, start + MAX_PARTS_PER_REQUEST);
          for (const reading of await requestWithRetries(batch)) {
            readings.set(reading.partNumber, reading);
          }
        }
      } catch (error) {
        if (!(error instanceof StockRequestError)) throw error;
        return { isAvailable: false };
      }
      return { isAvailable: true, readings };
    },
  };
}
