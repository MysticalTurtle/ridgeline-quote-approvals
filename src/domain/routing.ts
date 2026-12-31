import type { ApprovalRules } from "./approval-rules.js";
import type { Approver, QuoteTotals, Role } from "./types.js";

/** Returns the role that must approve after the specialist, or null when none is needed. */
export function findRequiredRole(totals: QuoteTotals, rules: ApprovalRules): Role | null {
  const tier = rules.approverTiers.find(
    ({ discountOverPct, netTotalFromUsd }) =>
      (discountOverPct !== undefined && totals.effectiveDiscountPct.gt(discountOverPct)) ||
      (netTotalFromUsd !== undefined && totals.netTotal.gte(netTotalFromUsd)),
  );
  return tier?.approverRole ?? null;
}

export function isOutOfOffice(approver: Approver, today: string): boolean {
  if (!approver.outOfOfficeFrom) return false;
  // Without an end date the absence is open-ended.
  return (
    approver.outOfOfficeFrom <= today &&
    (approver.outOfOfficeTo === null || today <= approver.outOfOfficeTo)
  );
}

/** Follows the backup chain. Returns null when nobody in it is available. */
export function findAvailableApprover(
  role: Role,
  region: string,
  approvers: Approver[],
  today: string,
): string | null {
  const visitedIds = new Set<string>();
  let candidate = approvers.find(
    (a) => a.role === role && (a.region === region || a.region === "ALL"),
  );
  while (candidate && !visitedIds.has(candidate.approverId)) {
    if (!isOutOfOffice(candidate, today)) return candidate.approverId;
    visitedIds.add(candidate.approverId);
    const backupId = candidate.backupApproverId;
    candidate = approvers.find((a) => a.approverId === backupId);
  }
  return null;
}
