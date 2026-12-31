import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SQLOutputValue } from "node:sqlite";
import { Decimal } from "decimal.js";
import type { QuoteRepository } from "../application/ports.js";
import type { AuditEntry, NewAuditEntry, Quote } from "../application/quote.js";
import type { PricedLine } from "../domain/pricing.js";

const HOUR_MS = 3_600_000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS quotes (
  draft_id TEXT PRIMARY KEY,
  rfq_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  customer_name TEXT,
  region TEXT,
  prepared_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  proposed_discount_pct REAL NOT NULL,
  lines_json TEXT NOT NULL,
  line_fingerprint TEXT NOT NULL,
  flags_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN
    ('pending_specialist', 'pending_approver', 'approved', 'rejected', 'duplicate')),
  status_changed_at TEXT NOT NULL,
  net_total TEXT,
  effective_discount_pct TEXT,
  required_role TEXT,
  approver_id TEXT,
  hold_reason TEXT,
  duplicate_of TEXT REFERENCES quotes (draft_id),
  rules_version TEXT NOT NULL,
  reporting_exported_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS quotes_by_rfq ON quotes (rfq_id, line_fingerprint);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  draft_id TEXT NOT NULL REFERENCES quotes (draft_id),
  at TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  status_before TEXT,
  status_after TEXT NOT NULL,
  changes_json TEXT NOT NULL,
  comment TEXT
) STRICT;
CREATE TRIGGER IF NOT EXISTS audit_log_no_update BEFORE UPDATE ON audit_log
  BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_log_no_delete BEFORE DELETE ON audit_log
  BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
`;

type Row = Record<string, SQLOutputValue>;

export interface SqliteQuoteRepository extends QuoteRepository {
  close(): void;
}

export function openQuoteRepository(databasePath: string): SqliteQuoteRepository {
  if (databasePath !== ":memory:") mkdirSync(dirname(databasePath), { recursive: true });
  const database = new DatabaseSync(databasePath);
  database.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  database.exec(SCHEMA);

  function runInTransaction<T>(work: () => T): T {
    if (database.isTransaction) return work();
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      database.exec("COMMIT");
      return result;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  function insertAudit(entry: NewAuditEntry): void {
    database
      .prepare(
        `INSERT INTO audit_log
          (draft_id, at, actor_id, action, status_before, status_after, changes_json, comment)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.draftId,
        entry.at.toISOString(),
        entry.actorId,
        entry.action,
        entry.statusBefore,
        entry.statusAfter,
        JSON.stringify(entry.changes),
        entry.comment,
      );
  }

  return {
    runInTransaction,

    findById(draftId) {
      const row = database.prepare("SELECT * FROM quotes WHERE draft_id = ?").get(draftId);
      return row ? toQuote(row) : null;
    },

    findOriginal({ draftId, rfqId, lineFingerprint, createdAt, windowHours }) {
      // Looks both ways in time because drafts can arrive out of order.
      const windowMs = windowHours * HOUR_MS;
      const row = database
        .prepare(
          `SELECT * FROM quotes
           WHERE rfq_id = ? AND line_fingerprint = ? AND status <> 'duplicate'
             AND draft_id <> ? AND created_at BETWEEN ? AND ?
           ORDER BY created_at LIMIT 1`,
        )
        .get(
          rfqId,
          lineFingerprint,
          draftId,
          new Date(createdAt.getTime() - windowMs).toISOString(),
          new Date(createdAt.getTime() + windowMs).toISOString(),
        );
      return row ? toQuote(row) : null;
    },

    list({ status, approverId }) {
      return database
        .prepare(
          `SELECT * FROM quotes
           WHERE (?1 IS NULL OR status = ?1) AND (?2 IS NULL OR approver_id = ?2)
           ORDER BY created_at, draft_id`,
        )
        .all(status ?? null, approverId ?? null)
        .map(toQuote);
    },

    insert(quote, audit) {
      runInTransaction(() => {
        database
          .prepare(
            `INSERT INTO quotes
              (draft_id, rfq_id, customer_id, customer_name, region, prepared_by, created_at,
               proposed_discount_pct, lines_json, line_fingerprint, flags_json, status,
               status_changed_at, net_total, effective_discount_pct, required_role, approver_id,
               hold_reason, duplicate_of, rules_version, reporting_exported_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            quote.draftId,
            quote.rfqId,
            quote.customerId,
            quote.customerName,
            quote.region,
            quote.preparedBy,
            quote.createdAt.toISOString(),
            quote.proposedDiscountPct,
            JSON.stringify(quote.lines),
            quote.lineFingerprint,
            JSON.stringify(quote.flags),
            quote.status,
            quote.statusChangedAt.toISOString(),
            quote.netTotal?.toString() ?? null,
            quote.effectiveDiscountPct?.toString() ?? null,
            quote.requiredRole,
            quote.approverId,
            quote.holdReason,
            quote.duplicateOf,
            quote.rulesVersion,
            quote.reportingExportedAt.toISOString(),
          );
        insertAudit(audit);
      });
    },

    applyChange({ draftId, expected, next }, audit) {
      return runInTransaction(() => {
        const { changes } = database
          .prepare(
            `UPDATE quotes SET status = ?, approver_id = ?, status_changed_at = ?
             WHERE draft_id = ? AND status = ? AND approver_id IS ?`,
          )
          .run(
            next.status,
            next.approverId,
            next.statusChangedAt.toISOString(),
            draftId,
            expected.status,
            expected.approverId,
          );
        if (changes !== 1) return false;
        insertAudit(audit);
        return true;
      });
    },

    listAudit(draftId) {
      return database
        .prepare("SELECT * FROM audit_log WHERE draft_id = ? ORDER BY id")
        .all(draftId)
        .map(toAuditEntry);
    },

    checkConnection() {
      database.prepare("SELECT 1").get();
    },

    close() {
      database.close();
    },
  };
}

// The casts below are safe: only this module writes these tables, and STRICT and CHECK hold.

function toQuote(row: Row): Quote {
  const lines = JSON.parse(String(row.lines_json)) as (Omit<PricedLine, "unitPrice"> & {
    unitPrice: string | null;
  })[];
  return {
    draftId: String(row.draft_id),
    rfqId: String(row.rfq_id),
    customerId: String(row.customer_id),
    customerName: row.customer_name as string | null,
    region: row.region as string | null,
    preparedBy: String(row.prepared_by),
    createdAt: new Date(String(row.created_at)),
    proposedDiscountPct: Number(row.proposed_discount_pct),
    lines: lines.map((line) => ({
      ...line,
      unitPrice: line.unitPrice === null ? null : new Decimal(line.unitPrice),
    })),
    lineFingerprint: String(row.line_fingerprint),
    flags: JSON.parse(String(row.flags_json)) as Quote["flags"],
    status: row.status as Quote["status"],
    statusChangedAt: new Date(String(row.status_changed_at)),
    netTotal: row.net_total === null ? null : new Decimal(String(row.net_total)),
    effectiveDiscountPct:
      row.effective_discount_pct === null ? null : new Decimal(String(row.effective_discount_pct)),
    requiredRole: row.required_role as Quote["requiredRole"],
    approverId: row.approver_id as string | null,
    holdReason: row.hold_reason as string | null,
    duplicateOf: row.duplicate_of as string | null,
    rulesVersion: String(row.rules_version),
    reportingExportedAt: new Date(String(row.reporting_exported_at)),
  };
}

function toAuditEntry(row: Row): AuditEntry {
  return {
    id: Number(row.id),
    draftId: String(row.draft_id),
    at: new Date(String(row.at)),
    actorId: String(row.actor_id),
    action: row.action as AuditEntry["action"],
    statusBefore: row.status_before as AuditEntry["statusBefore"],
    statusAfter: row.status_after as AuditEntry["statusAfter"],
    changes: JSON.parse(String(row.changes_json)) as AuditEntry["changes"],
    comment: row.comment as string | null,
  };
}
