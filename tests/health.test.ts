import { expect, test } from "vitest";
import { startTestService } from "./test-service.js";

test("GET /health reports the missed nightly refresh even though the data is within limits", async () => {
  const service = await startTestService();
  const { status, body } = await service.request("GET", "/health");
  expect(status).toBe(200);
  expect(body).toEqual({
    status: "ok",
    reporting: { exported_at: "2026-10-11T07:00:00.000Z", age_hours: 31.5, is_refresh_missed: true },
    rules_version: "2026-10-12.1",
  });
});
