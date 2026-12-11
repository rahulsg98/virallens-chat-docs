// Dev-only: run one question through ask() for an existing chat and print a timeline.
import { desc } from "drizzle-orm";
import { db, pool, schema } from "../src/db/client";
import { ask } from "../src/services/chats";

const [, , question] = process.argv;
const [chat] = await db.select().from(schema.chats).orderBy(desc(schema.chats.createdAt)).limit(1);
const t0 = Date.now();
const at = () => `${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s`;
const origInfo = console.info;
console.info = (...a: unknown[]) => origInfo(at(), ...a);
console.warn = (...a: unknown[]) => origInfo(at(), "WARN", ...a);
await ask(chat!.userId, chat!.id, { content: question! }, (e) => {
  if (e.type === "status") origInfo(at(), "status:", e.stage);
  if (e.type === "assistant_message") origInfo(at(), `DONE [${e.message.outcome}]`, e.message.content.slice(0, 400));
});
await pool.end();
