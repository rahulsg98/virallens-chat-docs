import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    fileParallelism: false,
    testTimeout: 20000,
    env: { STORAGE_DIR: "./.test-storage", INGEST_WORKER: "false" },
  },
});
