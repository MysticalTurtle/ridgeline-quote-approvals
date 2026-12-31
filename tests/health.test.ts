import type { AddressInfo } from "node:net";
import { expect, test } from "vitest";
import { createApp } from "../src/app.js";

test("GET /health answers ok", async () => {
  const server = createApp().listen(0);
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  } finally {
    server.close();
  }
});
