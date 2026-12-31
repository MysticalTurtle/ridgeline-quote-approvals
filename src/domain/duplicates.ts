import type { DraftLine } from "./types.js";

/** Two drafts have the same lines when their fingerprints are equal. */
export function buildLineFingerprint(lines: DraftLine[]): string {
  return JSON.stringify(
    lines.map((line) => JSON.stringify([line.partNumber, line.quantity, line.unit])).sort(),
  );
}
