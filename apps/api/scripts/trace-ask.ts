// Dev-only: run questions through ask() in a fresh chat (for the newest chat's user) and print a timeline,
// including the rewritten query and which passages were kept. Usage: tsx scripts/trace-ask.ts "Q1" ["Q2" ...]
import { desc } from "drizzle-orm";
import { ai, setAi } from "../src/ai";
import { db, pool, schema } from "../src/db/client";
import { ask } from "../src/services/chats";

const questions = process.argv.slice(2);
const [latest] = await db.select().from(schema.chats).orderBy(desc(schema.chats.createdAt)).limit(1);
const [chat] = await db.insert(schema.chats).values({ userId: latest!.userId }).returning();
const t0 = Date.now();
const at = () => `${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s`;
const log = console.log;
console.info = (...a: unknown[]) => log(at(), ...a);
console.warn = (...a: unknown[]) => log(at(), "WARN", ...a);

const real = ai();
setAi({
  ...real,
  rewriteQuery: async (h, q) => {
    const r = await real.rewriteQuery(h, q);
    log(at(), "rewrite →", JSON.stringify(r));
    return r;
  },
  rerank: async (q, passages) => {
    const r = await real.rerank(q, passages);
    log(at(), "rerank:", r.map((s) => `${s.id}:${s.score}`).join(" "), "|", passages.map((p) => `${p.id}=${p.text.split("\n")[0]}`).join(" "));
    return r;
  },
  answer: async (q, sources, ...rest) => {
    log(at(), "answer gets:", sources.map((s) => `${s.id}=${s.documentTitle} > ${s.section}`).join(" | "));
    return real.answer(q, sources, ...rest);
  },
});

for (const question of questions) {
  log(`\n=== ${question}`);
  await ask(chat!.userId, chat!.id, { content: question }, (e) => {
    if (e.type === "assistant_message") log(at(), `DONE [${e.message.outcome}]`, e.message.content.replace(/\s+/g, " ").slice(0, 500));
  });
}
await pool.end();
