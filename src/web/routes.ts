import { Router } from "express";
import type { Request } from "express";
import { z } from "zod";
import { ApplicationError } from "../application/errors.js";
import { processDrafts } from "../application/process-drafts.js";
import type { Dependencies } from "../application/process-drafts.js";
import { approveQuote, findUser, getQuote, listAudit, listQuotes, rejectQuote } from "../application/review-quotes.js";
import { draftBatchSchema } from "./draft-schema.js";
import { presentAuditEntry, presentQuote, presentRoutingResult, presentUser } from "./presenters.js";

/** Only the extraction service may send drafts. */
const EXTRACTION_SERVICE_ID = "extraction-service";

const quoteFilterSchema = z.object({
  status: z
    .enum(["pending_specialist", "pending_approver", "approved", "rejected", "duplicate"])
    .optional(),
  approver_id: z.string().optional(),
});
const approvalSchema = z.object({
  acknowledge_flags: z.boolean().default(false),
  comment: z.string().trim().max(1000).optional(),
});
const rejectionSchema = z.object({ reason: z.string().trim().min(1).max(1000) });

export function createRoutes(dependencies: Dependencies): Router {
  const router = Router();
  const requireUser = (request: Request) => findUser(request.get("x-user-id"), dependencies);

  router.post("/drafts", async (request, response) => {
    if (request.get("x-user-id") !== EXTRACTION_SERVICE_ID) {
      requireUser(request);
      throw new ApplicationError("NOT_ALLOWED", "only the extraction service can send drafts");
    }
    const { drafts } = draftBatchSchema.parse(request.body);
    const quotes = await processDrafts(drafts, dependencies);
    response.json({ results: quotes.map(presentRoutingResult) });
  });

  // Open on purpose: the demo page needs it to offer a user. Single sign-on replaces it.
  router.get("/users", (_request, response) => {
    response.json({ users: dependencies.reporting.load().approvers.map(presentUser) });
  });

  router.get("/quotes", (request, response) => {
    requireUser(request);
    const filter = quoteFilterSchema.parse(request.query);
    const views = listQuotes(
      { status: filter.status, approverId: filter.approver_id },
      dependencies,
    );
    response.json({ quotes: views.map(presentQuote) });
  });

  router.get("/quotes/:draftId", (request, response) => {
    requireUser(request);
    response.json(presentQuote(getQuote(request.params.draftId, dependencies)));
  });

  router.get("/quotes/:draftId/audit", (request, response) => {
    requireUser(request);
    const entries = listAudit(request.params.draftId, dependencies);
    response.json({ entries: entries.map(presentAuditEntry) });
  });

  router.post("/quotes/:draftId/approve", (request, response) => {
    const user = requireUser(request);
    const body = approvalSchema.parse(request.body ?? {});
    const view = approveQuote(
      {
        draftId: request.params.draftId,
        user,
        hasAcknowledgedFlags: body.acknowledge_flags,
        comment: body.comment || null,
      },
      dependencies,
    );
    response.json(presentQuote(view));
  });

  router.post("/quotes/:draftId/reject", (request, response) => {
    const user = requireUser(request);
    const { reason } = rejectionSchema.parse(request.body);
    const view = rejectQuote({ draftId: request.params.draftId, user, reason }, dependencies);
    response.json(presentQuote(view));
  });

  // Stub. An edit would save a new version, price and route it again, and cancel earlier approvals.
  router.patch("/quotes/:draftId", (request) => {
    requireUser(request);
    throw new ApplicationError("NOT_IMPLEMENTED", "editing a quote is not available yet");
  });

  return router;
}
