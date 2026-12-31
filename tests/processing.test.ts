import { describe, expect, test } from "vitest";
import { getSampleDraft, readSampleDrafts, startTestService } from "./test-service.js";

describe("the 10 sample drafts", () => {
  test("match the expected results in the PRD", async () => {
    const service = await startTestService();
    const { status, body } = await service.submit(readSampleDrafts());
    expect(status).toBe(200);

    const summary = body.results.map((r: any) => [
      r.draft_id,
      r.status,
      r.net_total,
      r.effective_discount_pct,
      r.approver_id,
      r.duplicate_of,
      r.specialist_review_flags.map((f: any) => f.line),
    ]);
    expect(summary).toEqual([
      ["DQ-24101", "specialist_only", 435.23, 8, null, null, [1]],
      ["DQ-24102", "approver_required", 132.46, 18, "U01", null, []],
      ["DQ-24103", "approver_required", 728.8, 26.22, "U05", null, [3]],
      ["DQ-24104", "approver_required", 2191, 30, "U05", null, [1]],
      ["DQ-24105", "specialist_only", 471.2, 5, null, null, [1, 3]],
      ["DQ-24106", "approver_required", 47652, 5, "U04", null, [1, 2, 3]],
      ["DQ-24107", "approver_required", 456.54, 15.38, "U01", null, [1]],
      ["DQ-24108", "specialist_only", 1517.4, 10, null, null, [1]],
      ["DQ-24109", "approver_required", 1409.86, 18.36, "U04", null, [3, 6]],
      ["DQ-24110", "duplicate", null, null, null, "DQ-24102", []],
    ]);
  });

  test("have exactly the fields in the brief", async () => {
    const service = await startTestService();
    const { body } = await service.submit([getSampleDraft("DQ-24101")]);
    expect(Object.keys(body.results[0])).toEqual([
      "draft_id",
      "status",
      "net_total",
      "effective_discount_pct",
      "approver_id",
      "specialist_review_flags",
      "duplicate_of",
    ]);
  });
});

describe("duplicates", () => {
  const original = getSampleDraft("DQ-24102");
  const originalTime = new Date(original.created_at).getTime();

  test.for([
    ["at 24 hours", 24, {}, "duplicate"],
    ["after 24 hours", 24.01, {}, "approver_required"],
    ["with a different discount", 1, { proposed_discount_pct: 16 }, "duplicate"],
    ["with another RFQ", 1, { rfq_id: "RFQ-9" }, "approver_required"],
  ] as const)("same lines %s", async ([, hoursLater, changes, expected]) => {
    const service = await startTestService();
    await service.submit([original]);
    const created_at = new Date(originalTime + hoursLater * 3_600_000).toISOString();
    const copy = { ...original, ...changes, draft_id: "DQ-COPY", created_at };
    expect((await service.submit([copy])).body.results[0].status).toBe(expected);
  });

  test("a rejected original still blocks a copy, and its status is shown", async () => {
    const service = await startTestService();
    await service.submit([original]);
    await service.reject("DQ-24102", "S01");
    await service.submit([getSampleDraft("DQ-24110")]);
    const copy = await service.getQuote("DQ-24110");
    expect(copy).toMatchObject({ status: "duplicate", original_status: "rejected" });
    expect((await service.approve("DQ-24110", "S01")).status).toBe(409);
  });

  test("copies that arrive at the same moment create one approval request", async () => {
    const service = await startTestService();
    await Promise.all([
      service.submit([original]),
      service.submit([getSampleDraft("DQ-24110")]),
    ]);
    const { body } = await service.request("GET", "/v1/quotes?status=pending_specialist", "S01");
    expect(body.quotes).toHaveLength(1);
  });

  test("sending the same draft again changes nothing", async () => {
    const service = await startTestService();
    const first = await service.submit([original]);
    const second = await service.submit([original]);
    expect(second.body).toEqual(first.body);
    expect(await service.getAudit("DQ-24102")).toHaveLength(1);
  });

  test("reusing a draft ID with other content is refused", async () => {
    const service = await startTestService();
    await service.submit([original]);
    const { status, body } = await service.submit([{ ...original, proposed_discount_pct: 1 }]);
    expect(status).toBe(409);
    expect(body.error.code).toBe("DRAFT_ID_CONFLICT");
  });
});

test("when stock is unavailable the quote is flagged and still routed", async () => {
  const service = await startTestService({
    stock: { fetchStock: async () => ({ isAvailable: false }) },
  });
  const { body } = await service.submit([getSampleDraft("DQ-24102")]);
  expect(body.results[0]).toMatchObject({
    status: "approver_required",
    approver_id: "U01",
    specialist_review_flags: [{ line: null, reason: "stock unavailable after retries" }],
  });
});

test("reporting data over 36 hours old is flagged on the whole quote", async () => {
  const service = await startTestService();
  service.setNow("2026-10-12T14:01:00-05:00");
  const { body } = await service.submit([getSampleDraft("DQ-24102")]);
  expect(body.results[0].specialist_review_flags).toEqual([
    { line: null, reason: "pricing data is 36.0 hours old (limit 36); confirm prices" },
  ]);
});

test.for([
  ["an unknown part", { lines: [{ ...getSampleDraft("DQ-24101").lines[0], part_number: "NOPE" }] }],
  ["an unknown customer", { customer_id: "C9999" }],
] as const)("a quote with %s is held and cannot be approved", async ([, changes]) => {
  const service = await startTestService();
  const { body } = await service.submit([{ ...getSampleDraft("DQ-24101"), ...changes }]);
  expect(body.results[0]).toMatchObject({
    status: "approver_required",
    net_total: null,
    approver_id: null,
  });
  const { status, body: refusal } = await service.approve("DQ-24101", "S02");
  expect([status, refusal.error.code]).toEqual([409, "QUOTE_ON_HOLD"]);
});

test("invalid drafts and unknown senders are refused", async () => {
  const service = await startTestService();
  const invalid = { ...getSampleDraft("DQ-24101"), proposed_discount_pct: 120 };
  expect((await service.submit([invalid])).status).toBe(400);
  const drafts = [getSampleDraft("DQ-24101")];
  expect((await service.request("POST", "/v1/drafts", undefined, { drafts })).status).toBe(401);
  expect((await service.request("POST", "/v1/drafts", "U01", { drafts })).status).toBe(403);
});
