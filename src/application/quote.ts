import type { Decimal } from "decimal.js";
import type { PricedLine } from "../domain/pricing.js";
import type { QuoteStatus, ReviewFlag, Role } from "../domain/types.js";

export interface Quote {
  draftId: string;
  rfqId: string;
  customerId: string;
  customerName: string | null;
  region: string | null;
  preparedBy: string;
  createdAt: Date;
  proposedDiscountPct: number;
  lines: PricedLine[];
  lineFingerprint: string;
  flags: ReviewFlag[];
  status: QuoteStatus;
  statusChangedAt: Date;
  netTotal: Decimal | null;
  effectiveDiscountPct: Decimal | null;
  /** Role that must approve after the specialist. Null when none is needed. */
  requiredRole: Role | null;
  approverId: string | null;
  /** Why the quote cannot move on yet, such as a missing price. */
  holdReason: string | null;
  duplicateOf: string | null;
  rulesVersion: string;
  reportingExportedAt: Date;
}

export type AuditAction =
  | "draft_routed"
  | "duplicate_detected"
  | "specialist_signed_off"
  | "approver_approved"
  | "rejected"
  | "approver_reassigned";

export interface NewAuditEntry {
  draftId: string;
  at: Date;
  actorId: string;
  action: AuditAction;
  statusBefore: QuoteStatus | null;
  statusAfter: QuoteStatus;
  changes: Record<string, { before: unknown; after: unknown }>;
  comment: string | null;
}

export interface AuditEntry extends NewAuditEntry {
  id: number;
}
