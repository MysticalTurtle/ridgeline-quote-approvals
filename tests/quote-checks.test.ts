import { describe, expect, test } from "vitest";
import { buildLineFingerprint } from "../src/domain/duplicates.js";
import { checkConfidence, checkStock } from "../src/domain/quote-checks.js";
import type { StockReading } from "../src/domain/types.js";
import { buildLine, NOW, rules } from "./fixtures.js";

const HOUR_MS = 3_600_000;

function buildReading(warehouses: Record<string, number>, ageHours = 1): Map<string, StockReading> {
  const asOf = new Date(NOW.getTime() - ageHours * HOUR_MS);
  return new Map([["P1", { partNumber: "P1", warehouses, asOf }]]);
}

describe("stock flags for a quantity of 10", () => {
  test.for([
    ["one warehouse has enough", { DAL: 10, PHX: 0 }, 1, []],
    ["no single warehouse has enough", { DAL: 6, PHX: 4 }, 1, ["split shipment"]],
    ["less than requested", { DAL: 6, PHX: 3 }, 1, ["only 9 in stock"]],
    ["none left", { DAL: 0, PHX: 0 }, 1, ["out of stock in all warehouses"]],
    ["exactly 24 hours old", { DAL: 10 }, 24, []],
    ["over 24 hours old", { DAL: 10 }, 24.01, ["stock reading"]],
  ] as const)("%s", ([, warehouses, ageHours, expected]) => {
    const stock = { isAvailable: true as const, readings: buildReading(warehouses, ageHours) };
    const flags = checkStock([buildLine()], stock, NOW, rules);
    expect(flags).toHaveLength(expected.length);
    expected.forEach((text, index) => expect(flags[index]?.reason).toContain(text));
  });

  test("a part the API does not know", () => {
    const stock = { isAvailable: true as const, readings: new Map() };
    expect(checkStock([buildLine()], stock, NOW, rules)[0]).toEqual({
      line: 1,
      reason: "part P1 not found in stock API",
    });
  });

  test("an unavailable API flags the whole quote", () => {
    expect(checkStock([buildLine()], { isAvailable: false }, NOW, rules)).toEqual([
      { line: null, reason: "stock unavailable after retries" },
    ]);
  });
});

test("confidence is flagged below 0.85, not at 0.85", () => {
  const lines = [
    buildLine({ extractionConfidence: 0.85 }),
    buildLine({ line: 2, extractionConfidence: 0.849 }),
  ];
  expect(checkConfidence(lines, rules)).toEqual([
    { line: 2, reason: "extraction confidence 0.849 is below 0.85" },
  ]);
});

test("the duplicate fingerprint ignores order, description and confidence but not quantity", () => {
  const first = buildLine();
  const second = buildLine({ line: 2, partNumber: "P2" });
  const fingerprint = buildLineFingerprint([first, second]);
  expect(
    buildLineFingerprint([second, { ...first, description: "Other", extractionConfidence: 0.5 }]),
  ).toBe(fingerprint);
  expect(buildLineFingerprint([{ ...first, quantity: 11 }, second])).not.toBe(fingerprint);
});
