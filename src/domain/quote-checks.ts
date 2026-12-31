import type { ApprovalRules } from "./approval-rules.js";
import { calculateAgeHours } from "./business-time.js";
import type { DraftLine, ReviewFlag, StockResult } from "./types.js";

export function checkConfidence(lines: DraftLine[], rules: ApprovalRules): ReviewFlag[] {
  return lines
    .filter((line) => line.extractionConfidence < rules.minExtractionConfidence)
    .map((line) => ({
      line: line.line,
      reason: `extraction confidence ${line.extractionConfidence} is below ${rules.minExtractionConfidence}`,
    }));
}

export function checkReportingAge(exportedAt: Date, now: Date, rules: ApprovalRules): ReviewFlag[] {
  const ageHours = calculateAgeHours(exportedAt, now);
  if (ageHours <= rules.maxReportingAgeHours) return [];
  return [
    {
      line: null,
      reason: `pricing data is ${ageHours.toFixed(1)} hours old (limit ${rules.maxReportingAgeHours}); confirm prices`,
    },
  ];
}

export function checkStock(
  lines: DraftLine[],
  stock: StockResult,
  now: Date,
  rules: ApprovalRules,
): ReviewFlag[] {
  if (!stock.isAvailable) return [{ line: null, reason: "stock unavailable after retries" }];

  return lines.flatMap(({ line, partNumber, quantity }): ReviewFlag[] => {
    const reading = stock.readings.get(partNumber);
    if (!reading) return [{ line, reason: `part ${partNumber} not found in stock API` }];

    const reasons: string[] = [];
    const quantities = Object.values(reading.warehouses);
    const total = quantities.reduce((sum, count) => sum + count, 0);
    if (total === 0) {
      reasons.push("out of stock in all warehouses");
    } else if (total < quantity) {
      reasons.push(`only ${total} in stock for a quantity of ${quantity}`);
    } else if (Math.max(...quantities) < quantity) {
      reasons.push(`split shipment: no single warehouse has ${quantity}`);
    }

    const ageHours = calculateAgeHours(reading.asOf, now);
    if (ageHours > rules.maxStockAgeHours) {
      reasons.push(
        `stock reading is ${ageHours.toFixed(1)} hours old (limit ${rules.maxStockAgeHours})`,
      );
    }
    return reasons.map((reason) => ({ line, reason }));
  });
}
