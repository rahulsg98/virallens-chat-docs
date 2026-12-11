import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { db, pool } from "./client";

// Works from src/db (tsx) and dist/db (built).
const here = dirname(fileURLToPath(import.meta.url));
const migrationsFolder = [resolve(here, "../../drizzle"), resolve(process.cwd(), "drizzle")].find(existsSync);

async function main() {
  if (!migrationsFolder) throw new Error("Migrations folder not found");
  await pool.query("CREATE EXTENSION IF NOT EXISTS vector");
  await migrate(db, { migrationsFolder });
  console.log("Migrations applied");
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
