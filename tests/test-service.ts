import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { onTestFinished } from "vitest";
import type { StockGateway } from "../src/application/ports.js";
import type { StockReading } from "../src/domain/types.js";
import { createApp } from "../src/app.js";
import { createCsvReportingSource } from "../src/infrastructure/csv-reporting-source.js";
import { openQuoteRepository } from "../src/infrastructure/sqlite-quote-repository.js";
import { NOW, rules } from "./fixtures.js";

interface SampleDraft {
  draft_id: string;
  rfq_id: string;
  customer_id: string;
  created_at: string;
  prepared_by: string;
  proposed_discount_pct: number;
  lines: Record<string, unknown>[];
}

export function readSampleDrafts(): SampleDraft[] {
  return JSON.parse(readFileSync("data/draft_quotes.json", "utf8")).drafts;
}

export function getSampleDraft(draftId: string): SampleDraft {
  const draft = readSampleDrafts().find((d) => d.draft_id === draftId);
  if (!draft) throw new Error(`no sample ${draftId}`);
  return draft;
}

const fixtureStock: StockGateway = {
  async fetchStock(partNumbers) {
    const fixture: Record<
      string,
      { part_number: string; warehouses: Record<string, number>; as_of: string }
    > = JSON.parse(readFileSync("data/stock_fixture.json", "utf8"));
    const readings = new Map<string, StockReading>();
    for (const partNumber of partNumbers) {
      const entry = fixture[partNumber];
      if (entry) {
        readings.set(partNumber, {
          partNumber,
          warehouses: entry.warehouses,
          asOf: new Date(entry.as_of),
        });
      }
    }
    return { isAvailable: true, readings };
  },
};

/** Starts the real app with the sample reporting data, an in-memory database and a movable clock. */
export async function startTestService(options: { stock?: StockGateway } = {}) {
  let now = NOW;
  const repository = openQuoteRepository(":memory:");
  const app = createApp({
    repository,
    reporting: createCsvReportingSource("data/reporting_db"),
    stock: options.stock ?? fixtureStock,
    clock: { now: () => now },
    rules,
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
    repository.close();
  });
  const { port } = server.address() as AddressInfo;

  async function request(method: string, path: string, userId?: string, body?: unknown) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(userId ? { "x-user-id": userId } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as any };
  }

  return {
    request,
    submit: (drafts: unknown[]) =>
      request("POST", "/v1/drafts", "extraction-service", { drafts }),
    approve: (draftId: string, userId: string, body: object = { acknowledge_flags: true }) =>
      request("POST", `/v1/quotes/${draftId}/approve`, userId, body),
    reject: (draftId: string, userId: string, body: object = { reason: "Price too low" }) =>
      request("POST", `/v1/quotes/${draftId}/reject`, userId, body),
    getQuote: async (draftId: string) =>
      (await request("GET", `/v1/quotes/${draftId}`, "S01")).body,
    getAudit: async (draftId: string) =>
      (await request("GET", `/v1/quotes/${draftId}/audit`, "S01")).body.entries,
    setNow: (moment: string) => {
      now = new Date(moment);
    },
  };
}
