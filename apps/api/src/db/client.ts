import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { config } from "../config";
import * as schema from "./schema";

export const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 10 });
// An idle connection can be closed by the server (Neon suspends idle databases; Postgres restarts).
// Without a listener that 'error' event crashes the whole process; the pool just opens a new one.
pool.on("error", (err) => console.warn("Idle database connection closed:", err.message));
export const db = drizzle(pool, { schema, casing: "snake_case" });
export type DB = typeof db;
export { schema };
