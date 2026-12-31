import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished, test } from "vitest";
import { openQuoteRepository } from "../src/infrastructure/sqlite-quote-repository.js";

test("the database refuses to change or delete audit entries", () => {
  const directory = mkdtempSync(join(tmpdir(), "quotes-"));
  const path = join(directory, "quotes.db");
  openQuoteRepository(path).close();
  const database = new DatabaseSync(path);
  onTestFinished(() => {
    database.close();
    rmSync(directory, { recursive: true });
  });
  database.exec("PRAGMA foreign_keys = OFF");
  database.exec(`INSERT INTO audit_log (draft_id, at, actor_id, action, status_after, changes_json)
    VALUES ('DQ-1', '2026-10-12', 'S01', 'rejected', 'rejected', '{}')`);
  expect(() => database.exec("UPDATE audit_log SET actor_id = 'S02'")).toThrow("append-only");
  expect(() => database.exec("DELETE FROM audit_log")).toThrow("append-only");
});
