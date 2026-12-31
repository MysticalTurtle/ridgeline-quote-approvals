import type { Decimal } from "decimal.js";
import type { Health } from "../application/check-health.js";
import type { AuditEntry, Quote } from "../application/quote.js";
import type { QuoteView } from "../application/review-quotes.js";
import type { Approver } from "../domain/types.js";

/** Half up is decimal.js's default rounding. */
function toRoundedNumber(amount: Decimal | null): number | null {
  return amount === null ? null : amount.toDecimalPlaces(2).toNumber();
}

/** One object of outputs/routing_results.json. */
export function presentRoutingResult(quote: Quote) {
  let status = "specialist_only";
  if (quote.duplicateOf) status = "duplicate";
  // A quote on hold must never look as if a specialist alone could complete it.
  else if (quote.requiredRole || quote.holdReason) status = "approver_required";
  return {
    draft_id: quote.draftId,
    status,
    net_total: toRoundedNumber(quote.netTotal),
    effective_discount_pct: toRoundedNumber(quote.effectiveDiscountPct),
    approver_id: quote.approverId,
    specialist_review_flags: quote.flags,
    duplicate_of: quote.duplicateOf,
  };
}

export function presentQuote({ quote, originalStatus, waitingMinutes, isOverdue }: QuoteView) {
  return {
    draft_id: quote.draftId,
    rfq_id: quote.rfqId,
    customer_id: quote.customerId,
    customer_name: quote.customerName,
    region: quote.region,
    prepared_by: quote.preparedBy,
    created_at: quote.createdAt.toISOString(),
    status: quote.status,
    status_changed_at: quote.statusChangedAt.toISOString(),
    waiting_minutes: waitingMinutes === null ? null : Math.floor(waitingMinutes),
    is_overdue: isOverdue,
    proposed_discount_pct: quote.proposedDiscountPct,
    effective_discount_pct: toRoundedNumber(quote.effectiveDiscountPct),
    net_total: toRoundedNumber(quote.netTotal),
    required_role: quote.requiredRole,
    approver_id: quote.approverId,
    hold_reason: quote.holdReason,
    flags: quote.flags,
    duplicate_of: quote.duplicateOf,
    original_status: originalStatus,
    rules_version: quote.rulesVersion,
    reporting_exported_at: quote.reportingExportedAt.toISOString(),
    lines: quote.lines.map((line) => ({
      line: line.line,
      part_number: line.partNumber,
      description: line.description,
      quantity: line.quantity,
      unit: line.unit,
      unit_price: toRoundedNumber(line.unitPrice),
      price_source: line.priceSource,
      extraction_confidence: line.extractionConfidence,
    })),
  };
}

export function presentAuditEntry(entry: AuditEntry) {
  return {
    id: entry.id,
    at: entry.at.toISOString(),
    actor_id: entry.actorId,
    action: entry.action,
    status_before: entry.statusBefore,
    status_after: entry.statusAfter,
    changes: entry.changes,
    comment: entry.comment,
  };
}

export function presentUser(user: Approver) {
  return { user_id: user.approverId, name: user.name, role: user.role, region: user.region };
}

export function presentHealth(health: Health) {
  return {
    status: "ok",
    reporting: {
      exported_at: health.reportingExportedAt.toISOString(),
      age_hours: Math.round(health.reportingAgeHours * 10) / 10,
      is_refresh_missed: health.isRefreshMissed,
    },
    rules_version: health.rulesVersion,
  };
}
