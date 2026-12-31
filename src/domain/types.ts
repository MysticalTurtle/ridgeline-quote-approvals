import type { Decimal } from "decimal.js";

export type Role =
  | "quote_specialist"
  | "regional_manager"
  | "sales_operations_director"
  | "vp_sales";

export type QuoteStatus =
  | "pending_specialist"
  | "pending_approver"
  | "approved"
  | "rejected"
  | "duplicate";

export interface DraftLine {
  line: number;
  partNumber: string;
  description: string;
  quantity: number;
  unit: string;
  extractionConfidence: number;
}

export interface Draft {
  draftId: string;
  rfqId: string;
  customerId: string;
  createdAt: Date;
  preparedBy: string;
  proposedDiscountPct: number;
  lines: DraftLine[];
}

export interface Product {
  partNumber: string;
  listPrice: Decimal;
}

export interface Customer {
  customerId: string;
  name: string;
  region: string;
}

/** Dates are inclusive calendar days, such as "2026-10-12". */
export interface ContractPrice {
  customerId: string;
  partNumber: string;
  price: Decimal;
  validFrom: string;
  validTo: string;
}

/** Out-of-office dates are inclusive calendar days. */
export interface Approver {
  approverId: string;
  name: string;
  role: Role;
  region: string;
  backupApproverId: string | null;
  outOfOfficeFrom: string | null;
  outOfOfficeTo: string | null;
}

export interface StockReading {
  partNumber: string;
  warehouses: Record<string, number>;
  asOf: Date;
}

export type StockResult =
  | { isAvailable: true; readings: Map<string, StockReading> }
  | { isAvailable: false };

/** `line` is null when the flag concerns the whole quote. */
export interface ReviewFlag {
  line: number | null;
  reason: string;
}

export interface QuoteTotals {
  netTotal: Decimal;
  effectiveDiscountPct: Decimal;
}
