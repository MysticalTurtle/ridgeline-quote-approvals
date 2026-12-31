import type { Approver, ContractPrice, Customer, Product, QuoteStatus, StockResult } from "../domain/types.js";
import type { AuditEntry, NewAuditEntry, Quote } from "./quote.js";

export interface Clock {
  now(): Date;
}

export interface ReportingSnapshot {
  exportedAt: Date;
  products: Map<string, Product>;
  customers: Map<string, Customer>;
  contracts: ContractPrice[];
  approvers: Approver[];
}

export interface ReportingSource {
  load(): ReportingSnapshot;
}

export interface StockGateway {
  fetchStock(partNumbers: string[]): Promise<StockResult>;
}

export interface QuoteFilter {
  status?: QuoteStatus | undefined;
  approverId?: string | undefined;
}

export interface OriginalSearch {
  draftId: string;
  rfqId: string;
  lineFingerprint: string;
  createdAt: Date;
  windowHours: number;
}

export interface QuoteChange {
  draftId: string;
  /** The change only happens if the quote still has this status and approver. */
  expected: { status: QuoteStatus; approverId: string | null };
  next: { status: QuoteStatus; approverId: string | null; statusChangedAt: Date };
}

export interface QuoteRepository {
  runInTransaction<T>(work: () => T): T;
  findById(draftId: string): Quote | null;
  findOriginal(search: OriginalSearch): Quote | null;
  list(filter: QuoteFilter): Quote[];
  /** Saves the quote and its audit entry together. */
  insert(quote: Quote, audit: NewAuditEntry): void;
  /** Saves the change and its audit entry together. Returns false if the quote changed meanwhile. */
  applyChange(change: QuoteChange, audit: NewAuditEntry): boolean;
  listAudit(draftId: string): AuditEntry[];
  checkConnection(): void;
}
