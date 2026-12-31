import type { ErrorRequestHandler } from "express";
import { z } from "zod";
import { ApplicationError } from "../application/errors.js";
import type { ErrorCode } from "../application/errors.js";

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  UNKNOWN_USER: 401,
  NOT_ALLOWED: 403,
  QUOTE_NOT_FOUND: 404,
  INVALID_STATE: 409,
  QUOTE_ON_HOLD: 409,
  DRAFT_ID_CONFLICT: 409,
  FLAGS_NOT_ACKNOWLEDGED: 422,
  NOT_IMPLEMENTED: 501,
  REPORTING_UNAVAILABLE: 503,
};

const bodyErrorSchema = z.object({ status: z.number().int().min(400).max(499) });

export const handleError: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
  if (error instanceof ApplicationError) {
    response
      .status(STATUS_BY_CODE[error.code])
      .json({ error: { code: error.code, message: error.message } });
    return;
  }
  if (error instanceof z.ZodError) {
    response
      .status(400)
      .json({ error: { code: "INVALID_REQUEST", message: z.prettifyError(error) } });
    return;
  }
  // Express reports unreadable or oversized bodies with their own 4xx status.
  const bodyError = bodyErrorSchema.safeParse(error);
  if (bodyError.success) {
    response
      .status(bodyError.data.status)
      .json({ error: { code: "INVALID_REQUEST", message: "the request body cannot be read" } });
    return;
  }
  console.error(error);
  response.status(500).json({ error: { code: "INTERNAL_ERROR", message: "unexpected error" } });
};
