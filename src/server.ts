import { createApp } from "./app.js";
import { buildDependencies } from "./composition.js";
import { loadEnv } from "./infrastructure/env.js";

const env = loadEnv();
const dependencies = buildDependencies(env);

const server = createApp(dependencies).listen(env.PORT, "127.0.0.1", (error) => {
  if (error) throw error;
  console.log(`Listening on http://localhost:${env.PORT}`);
  if (env.BUSINESS_NOW) console.log(`Clock started at ${env.BUSINESS_NOW}`);
});

function stop() {
  server.close(() => dependencies.repository.close());
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
