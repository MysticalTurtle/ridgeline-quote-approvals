import { Decimal } from "decimal.js";
import { describe, expect, test } from "vitest";
import { parseApprovalRules } from "../src/domain/approval-rules.js";
import { findAvailableApprover, findRequiredRole } from "../src/domain/routing.js";
import { approvers, rules } from "./fixtures.js";

const TODAY = "2026-10-12";

describe("approval tier", () => {
  test.for([
    ["specialist only", "10", "1000", null],
    ["exactly 15% stays with the specialist", "15", "1000", null],
    ["just over 15% needs a regional manager", "15.0001", "1000", "regional_manager"],
    ["exactly 25% stays with the regional manager", "25", "1000", "regional_manager"],
    ["just over 25% needs the VP", "25.0001", "1000", "vp_sales"],
    ["just under $25,000 stays with the specialist", "5", "24999.99", null],
    ["exactly $25,000 needs a regional manager", "5", "25000", "regional_manager"],
    ["a high discount outranks a high total", "30", "50000", "vp_sales"],
  ] as const)("%s", ([, discountPct, netTotal, expectedRole]) => {
    const role = findRequiredRole(
      { effectiveDiscountPct: new Decimal(discountPct), netTotal: new Decimal(netTotal) },
      rules,
    );
    expect(role).toBe(expectedRole);
  });

  test("a changed threshold changes the result without code changes", () => {
    const stricter = parseApprovalRules({
      ...rules,
      approverTiers: [{ approverRole: "vp_sales", discountOverPct: 5 }],
    });
    const quote = { effectiveDiscountPct: new Decimal(10), netTotal: new Decimal(100) };
    expect(findRequiredRole(quote, stricter)).toBe("vp_sales");
  });

  test.for([
    ["a tier without conditions", [{ approverRole: "vp_sales" }]],
    [
      "tiers ordered from least to most strict",
      [
        { approverRole: "regional_manager", discountOverPct: 15 },
        { approverRole: "vp_sales", discountOverPct: 25 },
      ],
    ],
  ] as const)("refuses %s", ([, approverTiers]) => {
    expect(() => parseApprovalRules({ ...rules, approverTiers })).toThrow();
  });
});

describe("approver", () => {
  test("is the manager for the customer's region", () => {
    expect(findAvailableApprover("regional_manager", "West", approvers, TODAY)).toBe("U01");
  });

  test.for([
    ["2026-10-11", "U02"],
    ["2026-10-12", "U04"],
    ["2026-10-16", "U04"],
    ["2026-10-17", "U02"],
  ] as const)("on %s the Central approver is %s", ([today, expected]) => {
    expect(findAvailableApprover("regional_manager", "Central", approvers, today)).toBe(expected);
  });

  const absence = { outOfOfficeFrom: TODAY, outOfOfficeTo: TODAY };

  test("follows the chain when the backup is out too", () => {
    const team = approvers.map((a) => (a.approverId === "U04" ? { ...a, ...absence } : a));
    expect(findAvailableApprover("regional_manager", "Central", team, TODAY)).toBe("U05");
  });

  test("is null when everyone in the chain is out, even if backups form a loop", () => {
    const team = approvers.map((a) => ({
      ...a,
      ...absence,
      backupApproverId: a.approverId === "U05" ? "U02" : a.backupApproverId,
    }));
    expect(findAvailableApprover("regional_manager", "Central", team, TODAY)).toBeNull();
  });
});
