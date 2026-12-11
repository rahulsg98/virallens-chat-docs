import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { resolve } from "node:path";

/**
 * Tests get their own database so a running dev server's ingestion worker can never pick up
 * (or interfere with) test data. Created and migrated on demand.
 */
export default async function setup() {
  const url = new URL(process.env.TEST_DATABASE_URL ?? "postgres://docchat:docchat@localhost:5433/docchat_test");
  const dbName = url.pathname.slice(1);
  const admin = new URL(url);
  admin.pathname = "/postgres";

  const adminClient = new pg.Client({ connectionString: admin.toString() });
  await adminClient.connect();
  const { rowCount } = await adminClient.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
  if (!rowCount) await adminClient.query(`CREATE DATABASE "${dbName.replace(/"/g, "")}"`);
  await adminClient.end();

  const pool = new pg.Pool({ connectionString: url.toString() });
  await pool.query("CREATE EXTENSION IF NOT EXISTS vector");
  await migrate(drizzle(pool), { migrationsFolder: resolve(import.meta.dirname, "../drizzle") });
  await pool.end();
}
