import { createServer } from "node:http";
import type { ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, test, vi } from "vitest";
import { createHttpStockGateway } from "../src/infrastructure/http-stock-gateway.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.restoreAllMocks();
});

const SUCCESS = {
  items: [{ part_number: "P1", warehouses: { DAL: 5 }, as_of: "2026-10-12T08:00:00-05:00" }],
  not_found: ["P2"],
};

async function startStockApi(answer: (response: ServerResponse, attempt: number) => void) {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  let attempts = 0;
  const delaysMs: number[] = [];
  const server = createServer((_request, response) => {
    attempts += 1;
    answer(response, attempts);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  const gateway = createHttpStockGateway({
    baseUrl: `http://127.0.0.1:${port}`,
    timeoutMs: 100,
    maxAttempts: 3,
    wait: async (delayMs) => delaysMs.push(delayMs),
  });
  return { gateway, delaysMs, countAttempts: () => attempts };
}

function reply(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

test("retries a 503, waits as long as the API asks, then succeeds", async () => {
  const { gateway, delaysMs, countAttempts } = await startStockApi((response, attempt) =>
    attempt < 3 ? reply(response, 503, { retry_after_seconds: 2 }) : reply(response, 200, SUCCESS),
  );
  const stock = await gateway.fetchStock(["P1", "P2"]);
  expect(stock.isAvailable && [...stock.readings.keys()]).toEqual(["P1"]);
  expect(countAttempts()).toBe(3);
  expect(delaysMs).toEqual([2000, 2000]);
});

test("reports stock as unavailable once every attempt fails", async () => {
  const { gateway, countAttempts } = await startStockApi((response) => reply(response, 503, {}));
  expect(await gateway.fetchStock(["P1"])).toEqual({ isAvailable: false });
  expect(countAttempts()).toBe(3);
});

test("retries when the API does not answer in time", async () => {
  const { gateway, countAttempts } = await startStockApi((response, attempt) => {
    if (attempt > 1) reply(response, 200, { ...SUCCESS, not_found: [] });
  });
  expect((await gateway.fetchStock(["P1"])).isAvailable).toBe(true);
  expect(countAttempts()).toBe(2);
});

test.for([
  ["a client error", 400, {}],
  ["an unexpected format", 200, { unexpected: true }],
  ["an answer that skips a part", 200, { items: [], not_found: [] }],
] as const)("does not retry %s, and never guesses", async ([, status, body]) => {
  const { gateway, countAttempts } = await startStockApi((response) =>
    reply(response, status, body),
  );
  expect(await gateway.fetchStock(["P1"])).toEqual({ isAvailable: false });
  expect(countAttempts()).toBe(1);
});
