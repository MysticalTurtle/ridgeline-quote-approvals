import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "csv-parse/sync";
import { Decimal } from "decimal.js";
import { z } from "zod";
import { ApplicationError } from "../application/errors.js";
import type { ReportingSource } from "../application/ports.js";

const priceSchema = z
  .string()
  .regex(/^\d+(\.\d+)?$/)
  .transform((price) => new Decimal(price))
  .refine((price) => price.gt(0), { message: "price must be greater than zero" });
const blankAsNull = z.string().transform((text) => text.trim() || null);
const optionalDaySchema = blankAsNull.pipe(z.iso.date().nullable());

const productSchema = z
  .object({ part_number: z.string().min(1), list_price: priceSchema })
  .transform((row) => ({ partNumber: row.part_number, listPrice: row.list_price }));

const customerSchema = z
  .object({ customer_id: z.string().min(1), name: z.string(), region: z.string().min(1) })
  .transform((row) => ({ customerId: row.customer_id, name: row.name, region: row.region }));

const contractSchema = z
  .object({
    customer_id: z.string().min(1),
    part_number: z.string().min(1),
    contract_price: priceSchema,
    valid_from: z.iso.date(),
    valid_to: z.iso.date(),
  })
  .transform((row) => ({
    customerId: row.customer_id,
    partNumber: row.part_number,
    price: row.contract_price,
    validFrom: row.valid_from,
    validTo: row.valid_to,
  }));

const approverSchema = z
  .object({
    approver_id: z.string().min(1),
    name: z.string(),
    role: z.enum(["quote_specialist", "regional_manager", "sales_operations_director", "vp_sales"]),
    region: z.string().min(1),
    backup_approver_id: blankAsNull,
    out_of_office_from: optionalDaySchema,
    out_of_office_to: optionalDaySchema,
  })
  .transform((row) => ({
    approverId: row.approver_id,
    name: row.name,
    role: row.role,
    region: row.region,
    backupApproverId: row.backup_approver_id,
    outOfOfficeFrom: row.out_of_office_from,
    outOfOfficeTo: row.out_of_office_to,
  }));

const metadataSchema = z.object({ exported_at: z.iso.datetime({ offset: true }) });

/** Reads the files on every load, so a nightly refresh needs no restart. Never writes to them. */
export function createCsvReportingSource(directory: string): ReportingSource {
  function readRows<T>(fileName: string, schema: z.ZodType<T>): T[] {
    const rows: unknown = parse(readFileSync(join(directory, fileName), "utf8"), {
      columns: true,
      bom: true,
      skip_empty_lines: true,
    });
    return z.array(schema).parse(rows);
  }

  return {
    load() {
      try {
        const metadata = metadataSchema.parse(
          JSON.parse(readFileSync(join(directory, "export_metadata.json"), "utf8")),
        );
        return {
          exportedAt: new Date(metadata.exported_at),
          products: new Map(
            readRows("products.csv", productSchema).map((row) => [row.partNumber, row]),
          ),
          customers: new Map(
            readRows("customers.csv", customerSchema).map((row) => [row.customerId, row]),
          ),
          contracts: readRows("contract_prices.csv", contractSchema),
          approvers: readRows("approvers.csv", approverSchema),
        };
      } catch (error) {
        console.error("Cannot read the reporting data:", error);
        throw new ApplicationError(
          "REPORTING_UNAVAILABLE",
          "reporting data is missing or invalid; try again later",
        );
      }
    },
  };
}
