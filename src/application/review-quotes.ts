import { getBusinessDay } from "../domain/business-time.js";
import { findAvailableApprover, isOutOfOffice } from "../domain/routing.js";
import type { Approver, QuoteStatus } from "../domain/types.js";
import { ApplicationError } from "./errors.js";
import type { QuoteFilter } from "./ports.js";
import type { Dependencies } from "./process-drafts.js";
import { SYSTEM_ACTOR_ID } from "./process-drafts.js";
import type { AuditAction, AuditEntry, NewAuditEntry, Quote } from "./quote.js";

const MINUTE_MS = 60_000;

export interface QuoteView {
  quote: Quote;
  originalStatus: QuoteStatus | null;
  waitingMinutes: number | null;
  isOverdue: boolean;
}

export interface ApprovalRequest {
  draftId: string;
  user: Approver;
  hasAcknowledgedFlags: boolean;
  comment: string | null;
}

export function findUser(userId: string | undefined, { reporting }: Dependencies): Approver {
  const user = reporting.load().approvers.find((a) => a.approverId === userId);
  if (!user) throw new ApplicationError("UNKNOWN_USER", "send a known user ID in X-User-Id");
  return user;
}

export function listQuotes(filter: QuoteFilter, dependencies: Dependencies): QuoteView[] {
  reassignAbsentApprovers(dependencies);
  return dependencies.repository.list(filter).map((quote) => describeQuote(quote, dependencies));
}

export function getQuote(draftId: string, dependencies: Dependencies): QuoteView {
  reassignAbsentApprovers(dependencies);
  return describeQuote(requireQuote(draftId, dependencies), dependencies);
}

export function listAudit(draftId: string, dependencies: Dependencies): AuditEntry[] {
  requireQuote(draftId, dependencies);
  return dependencies.repository.listAudit(draftId);
}

/** Specialist sign-off or final approval, depending on where the quote is. */
export function approveQuote(request: ApprovalRequest, dependencies: Dependencies): QuoteView {
  const { draftId, user, comment } = request;
  reassignAbsentApprovers(dependencies);
  const quote = requireQuote(draftId, dependencies);
  checkUserCanDecide(quote, user);

  if (quote.status === "pending_approver") {
    return saveDecision({
      quote,
      user,
      action: "approver_approved",
      next: { status: "approved", approverId: quote.approverId },
      comment,
      dependencies,
    });
  }

  if (quote.preparedBy === user.approverId) {
    throw new ApplicationError("NOT_ALLOWED", "another specialist must sign off a quote you prepared");
  }
  if (quote.netTotal === null || quote.region === null) {
    throw new ApplicationError("QUOTE_ON_HOLD", quote.holdReason ?? "this quote has no price");
  }
  if (quote.flags.length > 0 && !request.hasAcknowledgedFlags) {
    throw new ApplicationError("FLAGS_NOT_ACKNOWLEDGED", "review and acknowledge the flags first");
  }

  let approverId: string | null = null;
  if (quote.requiredRole) {
    const today = getToday(dependencies);
    const { approvers } = dependencies.reporting.load();
    approverId = findAvailableApprover(quote.requiredRole, quote.region, approvers, today);
    if (!approverId) {
      throw new ApplicationError("QUOTE_ON_HOLD", "no approver is available today");
    }
  }
  return saveDecision({
    quote,
    user,
    action: "specialist_signed_off",
    next: { status: approverId ? "pending_approver" : "approved", approverId },
    changes: quote.flags.length > 0 ? { flags_acknowledged: { before: false, after: true } } : {},
    comment,
    dependencies,
  });
}

export function rejectQuote(
  request: { draftId: string; user: Approver; reason: string },
  dependencies: Dependencies,
): QuoteView {
  reassignAbsentApprovers(dependencies);
  const quote = requireQuote(request.draftId, dependencies);
  checkUserCanDecide(quote, request.user);
  return saveDecision({
    quote,
    user: request.user,
    action: "rejected",
    next: { status: "rejected", approverId: quote.approverId },
    comment: request.reason,
    dependencies,
  });
}

function checkUserCanDecide(quote: Quote, user: Approver): void {
  if (quote.status === "pending_specialist") {
    if (user.role === "quote_specialist") return;
    throw new ApplicationError("NOT_ALLOWED", "a quote specialist must review this quote first");
  }
  if (quote.status === "pending_approver") {
    if (user.approverId === quote.approverId) return;
    throw new ApplicationError("NOT_ALLOWED", `only ${quote.approverId} can decide on this quote`);
  }
  throw new ApplicationError("INVALID_STATE", `this quote is already ${quote.status}`);
}

interface Decision {
  quote: Quote;
  user: Approver;
  action: AuditAction;
  next: { status: QuoteStatus; approverId: string | null };
  changes?: NewAuditEntry["changes"];
  comment: string | null;
  dependencies: Dependencies;
}

function saveDecision({ quote, user, action, next, changes, comment, dependencies }: Decision): QuoteView {
  const now = dependencies.clock.now();
  const isSaved = dependencies.repository.applyChange(
    {
      draftId: quote.draftId,
      expected: { status: quote.status, approverId: quote.approverId },
      next: { ...next, statusChangedAt: now },
    },
    {
      draftId: quote.draftId,
      at: now,
      actorId: user.approverId,
      action,
      statusBefore: quote.status,
      statusAfter: next.status,
      changes: {
        ...(next.approverId === quote.approverId
          ? {}
          : { approver_id: { before: quote.approverId, after: next.approverId } }),
        ...changes,
      },
      comment,
    },
  );
  if (!isSaved) {
    throw new ApplicationError("INVALID_STATE", "someone else just changed this quote; reload it");
  }
  return describeQuote(requireQuote(quote.draftId, dependencies), dependencies);
}

/** Policy rule 7 looks at today, so a waiting quote must not stay with someone who went out. */
function reassignAbsentApprovers(dependencies: Dependencies): void {
  const { repository, reporting, clock } = dependencies;
  const waitingQuotes = repository.list({ status: "pending_approver" });
  if (waitingQuotes.length === 0) return;
  const { approvers } = reporting.load();
  const today = getToday(dependencies);

  for (const quote of waitingQuotes) {
    const current = approvers.find((a) => a.approverId === quote.approverId);
    if (!quote.requiredRole || !quote.region || (current && !isOutOfOffice(current, today))) continue;
    const approverId = findAvailableApprover(quote.requiredRole, quote.region, approvers, today);
    if (!approverId) continue;
    repository.applyChange(
      {
        draftId: quote.draftId,
        expected: { status: quote.status, approverId: quote.approverId },
        // The waiting time keeps counting from the sign-off.
        next: { status: quote.status, approverId, statusChangedAt: quote.statusChangedAt },
      },
      {
        draftId: quote.draftId,
        at: clock.now(),
        actorId: SYSTEM_ACTOR_ID,
        action: "approver_reassigned",
        statusBefore: quote.status,
        statusAfter: quote.status,
        changes: { approver_id: { before: quote.approverId, after: approverId } },
        comment: `${quote.approverId} is out of office`,
      },
    );
  }
}

function describeQuote(quote: Quote, { repository, clock, rules }: Dependencies): QuoteView {
  const isPending = quote.status === "pending_specialist" || quote.status === "pending_approver";
  const waitingMinutes = isPending
    ? (clock.now().getTime() - quote.statusChangedAt.getTime()) / MINUTE_MS
    : null;
  return {
    quote,
    originalStatus: quote.duplicateOf
      ? (repository.findById(quote.duplicateOf)?.status ?? null)
      : null,
    waitingMinutes,
    isOverdue: waitingMinutes !== null && waitingMinutes > rules.overdueAfterMinutes,
  };
}

function requireQuote(draftId: string, { repository }: Dependencies): Quote {
  const quote = repository.findById(draftId);
  if (!quote) throw new ApplicationError("QUOTE_NOT_FOUND", `quote ${draftId} does not exist`);
  return quote;
}

function getToday({ clock, rules }: Dependencies): string {
  return getBusinessDay(clock.now(), rules.timeZone);
}
