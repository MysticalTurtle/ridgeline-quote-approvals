import { Decimal } from "decimal.js";
import type { ContractPrice, DraftLine, Product, QuoteTotals, ReviewFlag } from "./types.js";

export interface PricedLine extends DraftLine {
  /** Price before the proposed discount. Null when the part is unknown. */
  unitPrice: Decimal | null;
  priceSource: "contract" | "list" | null;
}

export interface PricedQuote {
  lines: PricedLine[];
  /** Null when at least one line has no price. */
  totals: QuoteTotals | null;
  flags: ReviewFlag[];
}

interface PricingInput {
  lines: DraftLine[];
  discountPct: Decimal;
  products: ReadonlyMap<string, Product>;
  /** Contract prices of this customer only. */
  contracts: ContractPrice[];
  today: string;
}

export function priceLines(input: PricingInput): PricedQuote {
  const { lines, discountPct, products, contracts, today } = input;
  const flags: ReviewFlag[] = [];
  let contractTotal = new Decimal(0);
  let listTotal = new Decimal(0);

  const pricedLines = lines.map((line): PricedLine => {
    const product = products.get(line.partNumber);
    if (!product) {
      flags.push({
        line: line.line,
        reason: `part ${line.partNumber} not found in reporting data`,
      });
      return { ...line, unitPrice: null, priceSource: null };
    }

    const partContracts = contracts.filter((c) => c.partNumber === line.partNumber);
    const validContract = partContracts.find((c) => c.validFrom <= today && today <= c.validTo);
    const expiredContract = partContracts.find((c) => c.validTo < today);
    if (!validContract && expiredContract) {
      flags.push({
        line: line.line,
        reason: `contract price expired on ${expiredContract.validTo}; list price used`,
      });
    }

    const unitPrice = validContract?.price ?? product.listPrice;
    contractTotal = contractTotal.plus(unitPrice.times(line.quantity));
    listTotal = listTotal.plus(product.listPrice.times(line.quantity));
    return { ...line, unitPrice, priceSource: validContract ? "contract" : "list" };
  });

  if (pricedLines.some((line) => line.unitPrice === null)) {
    return { lines: pricedLines, totals: null, flags };
  }

  // Totals stay unrounded: rounding first could move a quote across an approval threshold.
  const netTotal = contractTotal.times(new Decimal(100).minus(discountPct)).div(100);
  const effectiveDiscountPct = listTotal.minus(netTotal).times(100).div(listTotal);
  return { lines: pricedLines, totals: { netTotal, effectiveDiscountPct }, flags };
}
