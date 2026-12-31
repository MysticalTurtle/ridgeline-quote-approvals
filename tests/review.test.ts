import { expect, test } from "vitest";
import { getSampleDraft, readSampleDrafts, startTestService } from "./test-service.js";

async function startWithSamples() {
  const service = await startTestService();
  await service.submit(readSampleDrafts());
  return service;
}

test("a specialist alone completes a quote under the thresholds", async () => {
  const service = await startWithSamples();
  // DQ-24108 was prepared by S02.
  const { status, body } = await service.approve("DQ-24108", "S01");
  expect(status).toBe(200);
  expect(body).toMatchObject({ status: "approved", approver_id: null });
});

test("a manager quote needs the specialist first and then the routed manager", async () => {
  const service = await startWithSamples();
  expect((await service.approve("DQ-24102", "U01")).status).toBe(403);

  expect((await service.approve("DQ-24102", "S01")).body.status).toBe("pending_approver");
  expect((await service.approve("DQ-24102", "S03")).status).toBe(403);
  expect((await service.approve("DQ-24102", "U05")).status).toBe(403);

  expect((await service.approve("DQ-24102", "U01")).body.status).toBe("approved");
  expect((await service.approve("DQ-24102", "U01")).status).toBe(409);

  const audit = await service.getAudit("DQ-24102");
  expect(audit.map((e: any) => [e.actor_id, e.action, e.status_before, e.status_after])).toEqual([
    ["system", "draft_routed", null, "pending_specialist"],
    ["S01", "specialist_signed_off", "pending_specialist", "pending_approver"],
    ["U01", "approver_approved", "pending_approver", "approved"],
  ]);
  expect(audit[2].at).toBe("2026-10-12T14:30:00.000Z");
});

test("specialists cannot sign off a quote they prepared", async () => {
  const service = await startWithSamples();
  const { status, body } = await service.approve("DQ-24101", "S01");
  expect([status, body.error.code]).toEqual([403, "NOT_ALLOWED"]);
  expect((await service.getQuote("DQ-24101")).status).toBe("pending_specialist");
});

test("flags must be acknowledged before sign-off", async () => {
  const service = await startWithSamples();
  const { status, body } = await service.approve("DQ-24108", "S01", {});
  expect([status, body.error.code]).toEqual([422, "FLAGS_NOT_ACKNOWLEDGED"]);
});

test("two approvals at the same moment count once", async () => {
  const service = await startWithSamples();
  const answers = await Promise.all([
    service.approve("DQ-24108", "S01"),
    service.approve("DQ-24108", "S03"),
  ]);
  expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
  expect(await service.getAudit("DQ-24108")).toHaveLength(2);
});

test("a rejection needs a reason, keeps it, and is final", async () => {
  const service = await startWithSamples();
  expect((await service.reject("DQ-24108", "S01", { reason: " " })).status).toBe(400);
  expect((await service.reject("DQ-24108", "S01")).body.status).toBe("rejected");
  expect((await service.getAudit("DQ-24108"))[1]).toMatchObject({
    actor_id: "S01",
    action: "rejected",
    comment: "Price too low",
  });
  expect((await service.approve("DQ-24108", "S01")).status).toBe(409);
});

test("the approver is chosen again at sign-off, because availability changes", async () => {
  const service = await startWithSamples();
  expect((await service.getQuote("DQ-24109")).approver_id).toBe("U04");
  // Tom Becker (U02) is back on October 17.
  service.setNow("2026-10-17T09:00:00-05:00");
  expect((await service.approve("DQ-24109", "S01")).body.approver_id).toBe("U02");
  expect((await service.getAudit("DQ-24109"))[1].changes).toEqual({
    approver_id: { before: "U04", after: "U02" },
    flags_acknowledged: { before: false, after: true },
  });
});

test("a waiting quote moves to the backup if its approver goes out", async () => {
  const service = await startTestService();
  service.setNow("2026-10-11T09:00:00-05:00");
  await service.submit([getSampleDraft("DQ-24106")]);
  await service.approve("DQ-24106", "S01");
  expect((await service.getQuote("DQ-24106")).approver_id).toBe("U02");

  service.setNow("2026-10-12T09:00:00-05:00");
  expect((await service.approve("DQ-24106", "U02")).status).toBe(403);
  expect((await service.getAudit("DQ-24106"))[2]).toMatchObject({
    actor_id: "system",
    action: "approver_reassigned",
    changes: { approver_id: { before: "U02", after: "U04" } },
  });
  expect((await service.approve("DQ-24106", "U04")).body.status).toBe("approved");
});

test("a quote waiting over two hours is overdue and keeps its approver", async () => {
  const service = await startWithSamples();
  await service.approve("DQ-24102", "S01");
  service.setNow("2026-10-12T11:30:00-05:00");
  expect((await service.getQuote("DQ-24102")).is_overdue).toBe(false);
  service.setNow("2026-10-12T11:31:00-05:00");
  expect(await service.getQuote("DQ-24102")).toMatchObject({ is_overdue: true, approver_id: "U01" });
});

test("lists quotes by status and approver", async () => {
  const service = await startWithSamples();
  const { body } = await service.request("GET", "/v1/quotes?approver_id=U05", "U05");
  expect(body.quotes.map((q: any) => q.draft_id)).toEqual(["DQ-24103", "DQ-24104"]);
  expect((await service.request("GET", "/v1/quotes?status=nope", "S01")).status).toBe(400);
});

test("unknown users, unknown quotes and edits get clear answers", async () => {
  const service = await startWithSamples();
  expect((await service.request("GET", "/v1/quotes")).status).toBe(401);
  expect((await service.request("GET", "/v1/quotes", "NOBODY")).status).toBe(401);
  expect((await service.request("GET", "/v1/quotes/NOPE", "S01")).status).toBe(404);
  const edit = await service.request("PATCH", "/v1/quotes/DQ-24101", "S01", {});
  expect([edit.status, edit.body.error.code]).toEqual([501, "NOT_IMPLEMENTED"]);
});
