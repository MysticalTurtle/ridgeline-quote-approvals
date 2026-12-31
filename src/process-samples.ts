import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { processDrafts } from "./application/process-drafts.js";
import { buildDependencies } from "./composition.js";
import { loadEnv } from "./infrastructure/env.js";
import { draftBatchSchema } from "./web/draft-schema.js";
import { presentRoutingResult } from "./web/presenters.js";

/** Usage: npm run process:samples [-- output path] */
const outputPath = process.argv[2] ?? "outputs/routing_results.json";

const dependencies = buildDependencies(loadEnv());
try {
  const { drafts } = draftBatchSchema.parse(
    JSON.parse(readFileSync("data/draft_quotes.json", "utf8")),
  );
  const results = (await processDrafts(drafts, dependencies)).map(presentRoutingResult);
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(results, null, 2)}\n`);
  console.table(
    results.map((result) => ({
      draft: result.draft_id,
      status: result.status,
      "net total": result.net_total,
      "discount %": result.effective_discount_pct,
      approver: result.approver_id,
      flags: result.specialist_review_flags.length,
      "duplicate of": result.duplicate_of,
    })),
  );
  console.log(`Wrote ${results.length} results to ${outputPath}`);
} finally {
  dependencies.repository.close();
}
