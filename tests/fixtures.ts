import { readFileSync } from "node:fs";
import { parseApprovalRules } from "../src/domain/approval-rules.js";
import type { Approver, DraftLine } from "../src/domain/types.js";

export const rules = parseApprovalRules(
  JSON.parse(readFileSync("config/approval-rules.json", "utf8")),
);

export const NOW = new Date("2026-10-12T09:30:00-05:00");

export function buildLine(changes: Partial<DraftLine> = {}): DraftLine {
  return {
    line: 1,
    partNumber: "P1",
    description: "Part one",
    quantity: 10,
    unit: "EA",
    extractionConfidence: 0.97,
    ...changes,
  };
}

function buildApprover(changes: Partial<Approver> & { approverId: string }): Approver {
  return {
    name: changes.approverId,
    role: "regional_manager",
    region: "ALL",
    backupApproverId: null,
    outOfOfficeFrom: null,
    outOfOfficeTo: null,
    ...changes,
  };
}

export const approvers: Approver[] = [
  buildApprover({ approverId: "U01", region: "West", backupApproverId: "U04" }),
  buildApprover({
    approverId: "U02",
    region: "Central",
    backupApproverId: "U04",
    outOfOfficeFrom: "2026-10-12",
    outOfOfficeTo: "2026-10-16",
  }),
  buildApprover({ approverId: "U04", role: "sales_operations_director", backupApproverId: "U05" }),
  buildApprover({ approverId: "U05", role: "vp_sales" }),
];
