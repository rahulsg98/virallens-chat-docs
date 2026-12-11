import { defineConfig } from "vitest/config";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://docchat:docchat@localhost:5433/docchat_test";

export default defineConfig({
  test: {
    environment: "node",
    fileParallelism: false,
    testTimeout: 20000,
    globalSetup: ["./test/global-setup.ts"],
    env: {
      TEST_DATABASE_URL,
      DATABASE_URL: TEST_DATABASE_URL,
      STORAGE_DIR: "./.test-storage",
      INGEST_WORKER: "false",
    },
  },
});
