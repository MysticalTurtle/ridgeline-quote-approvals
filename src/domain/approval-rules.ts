import { z } from "zod";

const approverTierSchema = z
  .strictObject({
    approverRole: z.enum(["regional_manager", "sales_operations_director", "vp_sales"]),
    /** Applies when the effective discount is strictly greater. */
    discountOverPct: z.number().min(0).max(100).optional(),
    /** Applies when the net total is equal or greater. */
    netTotalFromUsd: z.number().positive().optional(),
  })
  .refine((tier) => tier.discountOverPct !== undefined || tier.netTotalFromUsd !== undefined, {
    message: "each tier needs discountOverPct or netTotalFromUsd",
  });

function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
    return true;
  } catch {
    return false;
  }
}

const approvalRulesSchema = z.strictObject({
  version: z.string().min(1),
  timeZone: z.string().refine(isValidTimeZone, { message: "unknown time zone" }),
  approverTiers: z.array(approverTierSchema).refine(
    (tiers) => {
      const limits = tiers.flatMap((tier) => tier.discountOverPct ?? []);
      return limits.every((limit, index) => index === 0 || limit < (limits[index - 1] ?? 0));
    },
    // The first match wins, so a lower limit placed first would hide a stricter tier.
    { message: "tiers must go from the highest discountOverPct to the lowest" },
  ),
  minExtractionConfidence: z.number().min(0).max(1),
  maxStockAgeHours: z.number().positive(),
  maxReportingAgeHours: z.number().positive(),
  duplicateWindowHours: z.number().positive(),
  overdueAfterMinutes: z.number().positive(),
});

export type ApprovalRules = z.infer<typeof approvalRulesSchema>;

export function parseApprovalRules(source: unknown): ApprovalRules {
  const parsed = approvalRulesSchema.safeParse(source);
  if (!parsed.success) throw new Error(`Invalid approval rules:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}
