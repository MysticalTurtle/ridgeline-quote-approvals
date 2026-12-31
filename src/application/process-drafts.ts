import { Decimal } from "decimal.js";
import type { ApprovalRules } from "../domain/approval-rules.js";
import { getBusinessDay } from "../domain/business-time.js";
import { buildLineFingerprint } from "../domain/duplicates.js";
import { priceLines } from "../domain/pricing.js";
import { checkConfidence, checkReportingAge, checkStock } from "../domain/quote-checks.js";
import { findAvailableApprover, findRequiredRole } from "../domain/routing.js";
import type { Draft } from "../domain/types.js";
import { ApplicationError } from "./errors.js";
import type { Clock, QuoteRepository, ReportingSnapshot, ReportingSource, StockGateway } from "./ports.js";
import type { NewAuditEntry, Quote } from "./quote.js";

/** Actor recorded for automated steps. */
export const SYSTEM_ACTOR_ID = "system";

export interface Dependencies {
  repository: QuoteRepository;
  reporting: ReportingSource;
  stock: StockGateway;
  clock: Clock;
  rules: ApprovalRules;
}

/** Prices, checks and routes each draft, in order. Safe to repeat with the same drafts. */
export async function processDrafts(drafts: Draft[], dependencies: Dependencies): Promise<Quote[]> {
  const snapshot = dependencies.reporting.load();
  const quotes: Quote[] = [];
  for (const draft of drafts) quotes.push(await processDraft(draft, snapshot, dependencies));
  return quotes;
}

async function processDraft(
  draft: Draft,
  snapshot: ReportingSnapshot,
  dependencies: Dependencies,
): Promise<Quote> {
  const { repository, stock, clock, rules } = dependencies;
  const known = findKnownQuote(draft, dependencies);
  if (known) return known;

  // Copies skip the stock call. The check runs again below, in case a copy arrives meanwhile.
  const stockResult = findOriginal(draft, dependencies)
    ? null
    : await stock.fetchStock(draft.lines.map((line) => line.partNumber));

  return repository.runInTransaction(() => {
    const savedMeanwhile = findKnownQuote(draft, dependencies);
    if (savedMeanwhile) return savedMeanwhile;

    const now = clock.now();
    const original = findOriginal(draft, dependencies);
    const quote =
      original || !stockResult
        ? buildDuplicate(draft, original?.draftId ?? null, snapshot, rules, now)
        : buildRoutedQuote(draft, stockResult, snapshot, rules, now);
    repository.insert(quote, buildIntakeEntry(quote, now));
    return quote;
  });
}

/** Finds a draft that was already received, so a repeated delivery changes nothing. */
function findKnownQuote(draft: Draft, { repository }: Dependencies): Quote | null {
  const known = repository.findById(draft.draftId);
  if (!known) return null;
  const isSameDraft =
    known.rfqId === draft.rfqId &&
    known.customerId === draft.customerId &&
    known.proposedDiscountPct === draft.proposedDiscountPct &&
    known.lineFingerprint === buildLineFingerprint(draft.lines);
  if (!isSameDraft) {
    throw new ApplicationError(
      "DRAFT_ID_CONFLICT",
      `draft ${draft.draftId} was already received with different content`,
    );
  }
  return known;
}

function findOriginal(draft: Draft, { repository, rules }: Dependencies): Quote | null {
  return repository.findOriginal({
    draftId: draft.draftId,
    rfqId: draft.rfqId,
    lineFingerprint: buildLineFingerprint(draft.lines),
    createdAt: draft.createdAt,
    windowHours: rules.duplicateWindowHours,
  });
}

function buildBaseQuote(draft: Draft, snapshot: ReportingSnapshot, rules: ApprovalRules, now: Date) {
  const customer = snapshot.customers.get(draft.customerId);
  return {
    ...draft,
    customerName: customer?.name ?? null,
    region: customer?.region ?? null,
    lineFingerprint: buildLineFingerprint(draft.lines),
    statusChangedAt: now,
    rulesVersion: rules.version,
    reportingExportedAt: snapshot.exportedAt,
  };
}

function buildDuplicate(
  draft: Draft,
  originalId: string | null,
  snapshot: ReportingSnapshot,
  rules: ApprovalRules,
  now: Date,
): Quote {
  // Quotes are never deleted, so an original found before the transaction is still there.
  if (!originalId) throw new Error(`original of draft ${draft.draftId} disappeared`);
  return {
    ...buildBaseQuote(draft, snapshot, rules, now),
    lines: draft.lines.map((line) => ({ ...line, unitPrice: null, priceSource: null })),
    flags: [],
    status: "duplicate",
    netTotal: null,
    effectiveDiscountPct: null,
    requiredRole: null,
    approverId: null,
    holdReason: null,
    duplicateOf: originalId,
  };
}

function buildRoutedQuote(
  draft: Draft,
  stockResult: Awaited<ReturnType<StockGateway["fetchStock"]>>,
  snapshot: ReportingSnapshot,
  rules: ApprovalRules,
  now: Date,
): Quote {
  const base = buildBaseQuote(draft, snapshot, rules, now);
  const today = getBusinessDay(now, rules.timeZone);
  const priced = priceLines({
    lines: draft.lines,
    discountPct: new Decimal(draft.proposedDiscountPct),
    products: snapshot.products,
    contracts: snapshot.contracts.filter((c) => c.customerId === draft.customerId),
    today,
  });

  const flags = [
    ...checkReportingAge(snapshot.exportedAt, now, rules),
    ...checkConfidence(draft.lines, rules),
    ...priced.flags,
    ...checkStock(draft.lines, stockResult, now, rules),
    // Whole-quote flags first, then by line. The sort keeps the order of flags on the same line.
  ].sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  const pending = { ...base, lines: priced.lines, status: "pending_specialist", duplicateOf: null } as const;

  // Without the customer there are no contract prices and no region, so any total is a guess.
  if (base.region === null || priced.totals === null) {
    if (base.region === null) {
      flags.unshift({
        line: null,
        reason: `customer ${draft.customerId} not found in reporting data`,
      });
    }
    return {
      ...pending,
      flags,
      netTotal: null,
      effectiveDiscountPct: null,
      requiredRole: null,
      approverId: null,
      holdReason: "cannot price this quote: a customer or part is missing from the reporting data",
    };
  }

  const requiredRole = findRequiredRole(priced.totals, rules);
  const approverId =
    requiredRole && findAvailableApprover(requiredRole, base.region, snapshot.approvers, today);
  return {
    ...pending,
    ...priced.totals,
    flags,
    requiredRole,
    approverId,
    holdReason: requiredRole && !approverId ? "no approver is available today" : null,
  };
}

function buildIntakeEntry(quote: Quote, now: Date): NewAuditEntry {
  return {
    draftId: quote.draftId,
    at: now,
    actorId: SYSTEM_ACTOR_ID,
    action: quote.duplicateOf ? "duplicate_detected" : "draft_routed",
    statusBefore: null,
    statusAfter: quote.status,
    changes: quote.duplicateOf
      ? { duplicate_of: { before: null, after: quote.duplicateOf } }
      : {
          net_total: { before: null, after: quote.netTotal?.toFixed(2) ?? null },
          effective_discount_pct: {
            before: null,
            after: quote.effectiveDiscountPct?.toFixed(2) ?? null,
          },
          approver_id: { before: null, after: quote.approverId },
          rules_version: { before: null, after: quote.rulesVersion },
        },
    comment: quote.holdReason,
  };
}
