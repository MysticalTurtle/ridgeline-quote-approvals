import { Decimal } from "decimal.js";
import { expect, test } from "vitest";
import { priceLines } from "../src/domain/pricing.js";
import type { ContractPrice, Product } from "../src/domain/types.js";
import { buildLine } from "./fixtures.js";

const TODAY = "2026-10-12";
const products = new Map<string, Product>([
  ["P1", { partNumber: "P1", listPrice: new Decimal("8.01") }],
]);

function buildContract(validFrom: string, validTo: string): ContractPrice {
  return { customerId: "C1", partNumber: "P1", price: new Decimal("7.00"), validFrom, validTo };
}

function price(contracts: ContractPrice[], discountPct = "0", quantity = 10) {
  return priceLines({
    lines: [buildLine({ quantity })],
    discountPct: new Decimal(discountPct),
    products,
    contracts,
    today: TODAY,
  });
}

test.for([
  ["first valid day", TODAY, "2026-12-31", "70", 0],
  ["last valid day", "2026-01-01", TODAY, "70", 0],
  ["expired yesterday", "2026-01-01", "2026-10-11", "80.1", 1],
  ["starts tomorrow", "2026-10-13", "2026-12-31", "80.1", 0],
] as const)("contract price: %s", ([, from, to, netTotal, flagCount]) => {
  const priced = price([buildContract(from, to)]);
  expect(priced.totals?.netTotal.toString()).toBe(netTotal);
  expect(priced.flags).toHaveLength(flagCount);
});

test("the discount applies on top of the contract price and is measured against list", () => {
  const totals = price([buildContract("2026-01-01", "2026-12-31")], "10").totals;
  expect(totals?.netTotal.toString()).toBe("63");
  expect(totals?.effectiveDiscountPct.toFixed(2)).toBe("21.35");
});

test("rounding cents never pushes an exact 15% over the threshold", () => {
  expect(price([], "15", 1).totals?.effectiveDiscountPct.toString()).toBe("15");
});

test("a part missing from the reporting data is flagged, not guessed", () => {
  const priced = priceLines({
    lines: [buildLine(), buildLine({ line: 2, partNumber: "UNKNOWN" })],
    discountPct: new Decimal(0),
    products,
    contracts: [],
    today: TODAY,
  });
  expect(priced.totals).toBeNull();
  expect(priced.flags).toEqual([{ line: 2, reason: "part UNKNOWN not found in reporting data" }]);
});
