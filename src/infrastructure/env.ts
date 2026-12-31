import { z } from "zod";

/** A blank variable, such as `PORT=`, counts as missing. */
const blankAsMissing = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const envSchema = z.object({
  PORT: z.preprocess(blankAsMissing, z.coerce.number().int().min(1).max(65535).default(3000)),
  DATABASE_PATH: z.preprocess(blankAsMissing, z.string().default("storage/quotes.db")),
  REPORTING_DB_PATH: z.preprocess(blankAsMissing, z.string().default("data/reporting_db")),
  APPROVAL_RULES_PATH: z.preprocess(
    blankAsMissing,
    z.string().default("config/approval-rules.json"),
  ),
  STOCK_API_URL: z.preprocess(blankAsMissing, z.url().default("http://localhost:8080")),
  STOCK_API_TIMEOUT_MS: z.preprocess(blankAsMissing, z.coerce.number().int().positive().default(2000)),
  STOCK_API_MAX_ATTEMPTS: z.preprocess(
    blankAsMissing,
    z.coerce.number().int().min(1).max(10).default(4),
  ),
  /** Starts the clock at a fixed moment, for the sample data. Leave blank for real time. */
  BUSINESS_NOW: z.preprocess(blankAsMissing, z.iso.datetime({ offset: true }).optional()),
});

export type Env = z.infer<typeof envSchema>;

/** Call once, at startup. Error messages name the variable, never its value. */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
  throw new Error(`Invalid settings:\n${problems.join("\n")}`);
}
