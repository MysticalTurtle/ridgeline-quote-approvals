export type ErrorCode =
  | "UNKNOWN_USER"
  | "NOT_ALLOWED"
  | "QUOTE_NOT_FOUND"
  | "INVALID_STATE"
  | "QUOTE_ON_HOLD"
  | "FLAGS_NOT_ACKNOWLEDGED"
  | "DRAFT_ID_CONFLICT"
  | "REPORTING_UNAVAILABLE"
  | "NOT_IMPLEMENTED";

export class ApplicationError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ApplicationError";
  }
}
