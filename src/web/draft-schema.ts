import { z } from "zod";
import type { Draft } from "../domain/types.js";

const draftLineSchema = z
  .object({
    line: z.number().int().positive(),
    part_number: z.string().min(1),
    description: z.string(),
    quantity: z.number().int().positive(),
    unit: z.string().min(1),
    extraction_confidence: z.number().min(0).max(1),
  })
  .transform((line) => ({
    line: line.line,
    partNumber: line.part_number,
    description: line.description,
    quantity: line.quantity,
    unit: line.unit,
    extractionConfidence: line.extraction_confidence,
  }));

const draftSchema = z
  .object({
    draft_id: z.string().min(1),
    rfq_id: z.string().min(1),
    customer_id: z.string().min(1),
    created_at: z.iso.datetime({ offset: true }),
    prepared_by: z.string().min(1),
    proposed_discount_pct: z.number().min(0).max(100),
    lines: z
      .array(draftLineSchema)
      .min(1)
      .refine((lines) => new Set(lines.map((l) => l.line)).size === lines.length, {
        message: "line numbers must be unique",
      }),
  })
  .transform(
    (draft): Draft => ({
      draftId: draft.draft_id,
      rfqId: draft.rfq_id,
      customerId: draft.customer_id,
      createdAt: new Date(draft.created_at),
      preparedBy: draft.prepared_by,
      proposedDiscountPct: draft.proposed_discount_pct,
      lines: draft.lines,
    }),
  );

export const draftBatchSchema = z.object({ drafts: z.array(draftSchema).min(1) });
