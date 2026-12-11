import { config } from "./config";
import { createApp } from "./app";
import { pool } from "./db/client";

const server = createApp().listen(config.API_PORT, () => {
  console.log(`API listening on http://localhost:${config.API_PORT}`);
});

const shutdown = () => {
  server.close(() => void pool.end().then(() => process.exit(0)));
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
