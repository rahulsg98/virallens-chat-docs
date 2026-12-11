import { eq, sql } from "drizzle-orm";
import { db, pool, schema } from "../db/client";
import { UserFacingError } from "../lib/errors";
import { processVersion } from "./pipeline";

const MAX_ATTEMPTS = 3;
const CONCURRENCY = 2;
const POLL_MS = 3000;
const STALE_MINUTES = 15;

/**
 * Claim the next pending version (or one whose worker died) with SKIP LOCKED,
 * so several API instances can share the queue without double-processing.
 */
async function claimNext(): Promise<{ id: string; attempts: number } | null> {
  const { rows } = await pool.query<{ id: string; attempts: number }>(`
    UPDATE document_versions SET status = 'processing', locked_at = now(), attempts = attempts + 1,
           stage = COALESCE(stage, 'Queued')
    WHERE id = (
      SELECT id FROM document_versions
      WHERE status = 'pending'
         OR (status = 'processing' AND locked_at < now() - interval '${STALE_MINUTES} minutes')
      ORDER BY created_at
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING id, attempts`);
  return rows[0] ?? null;
}

export async function runJob(job: { id: string; attempts: number }) {
  try {
    await processVersion(job.id);
  } catch (err) {
    const userFacing = err instanceof UserFacingError;
    const retry = !userFacing && job.attempts < MAX_ATTEMPTS;
    if (!userFacing) console.error(`Ingestion failed for version ${job.id} (attempt ${job.attempts}):`, err);
    // Drop any chunks a failed attempt left behind.
    await db.delete(schema.chunks).where(eq(schema.chunks.versionId, job.id));
    await db
      .update(schema.documentVersions)
      .set(
        retry
          ? { status: "pending", stage: "Retrying after an error", lockedAt: null }
          : {
              status: "failed",
              stage: null,
              lockedAt: null,
              error: err instanceof UserFacingError ? err.message : "Processing failed. Try again, or upload the file in another format.",
            },
      )
      .where(eq(schema.documentVersions.id, job.id));
  }
}

let running = 0;
let timer: NodeJS.Timeout | undefined;
let stopped = false;

async function tick() {
  while (!stopped && running < CONCURRENCY) {
    const job = await claimNext().catch((e) => (console.error("Queue poll failed:", e.message), null));
    if (!job) break;
    running++;
    void runJob(job).finally(() => {
      running--;
      void tick();
    });
  }
}

export function startWorker() {
  stopped = false;
  const loop = () => {
    timer = setTimeout(() => void tick().finally(loop), POLL_MS);
  };
  void tick();
  loop();
}

/** Check the queue now instead of waiting for the next poll (called after an upload). */
export const kickWorker = () => {
  if (timer) void tick();
};

export function stopWorker() {
  stopped = true;
  if (timer) clearTimeout(timer);
}

/** Has any pending work left (for tests/diagnostics). */
export const queueDepth = async () =>
  (await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM document_versions WHERE status IN ('pending','processing')`)).rows[0]?.n ?? 0;
