import { providerName } from "./ai";
import { config } from "./config";
import { createApp } from "./app";
import { pool } from "./db/client";
import { startWorker, stopWorker } from "./ingest/worker";

const server = createApp().listen(config.API_PORT, () => {
  console.log(`API listening on http://localhost:${config.API_PORT} (AI: ${providerName})`);
});
if (config.INGEST_WORKER === "true") startWorker();

const shutdown = () => {
  stopWorker();
  server.close(() => void pool.end().then(() => process.exit(0)));
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
