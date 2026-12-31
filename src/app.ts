import { join } from "node:path";
import express from "express";
import { checkHealth } from "./application/check-health.js";
import type { Dependencies } from "./application/process-drafts.js";
import { handleError } from "./web/error-handler.js";
import { presentHealth } from "./web/presenters.js";
import { createRoutes } from "./web/routes.js";

const PROJECT_ROOT = join(import.meta.dirname, "..");

export function createApp(dependencies: Dependencies) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (_request, response) => {
    response.json(presentHealth(checkHealth(dependencies)));
  });
  app.use("/v1", createRoutes(dependencies));

  // Demo page. It uses the same API as any other client.
  app.use(express.static(join(PROJECT_ROOT, "public")));
  app.get("/demo/sample-drafts", (_request, response) => {
    response.sendFile(join(PROJECT_ROOT, "data/draft_quotes.json"));
  });

  app.use((_request, response) => {
    response.status(404).json({ error: { code: "NOT_FOUND", message: "unknown address" } });
  });
  app.use(handleError);
  return app;
}
