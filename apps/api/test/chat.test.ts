import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import type { AskEvent } from "@docchat/shared";
import { createApp } from "../src/app";
import { config } from "../src/config";
import { pool } from "../src/db/client";
import { withRetry } from "../src/ai/retry";
import { setAi, type AnswerSource } from "../src/ai";
import { processVersion } from "../src/ingest/pipeline";
import { hybridSearch } from "../src/rag/retrieve";
import { verifyAnswer } from "../src/rag/verify";
import { NOT_FOUND_ANSWER, NO_DOCUMENTS_ANSWER } from "../src/services/chats";
import { cleanupUsers, fakeAi, newUser } from "./helpers";

const app = createApp();
let alice: { cookie: string; id: string };
let bob: { cookie: string; id: string };

const parseEvents = (text: string): AskEvent[] =>
  text
    .split("\n\n")
    .map((block) => block.split("\n").find((l) => l.startsWith("data: ")))
    .filter((l): l is string => !!l)
    .map((l) => JSON.parse(l.slice(6)));

async function uploadReady(cookie: string, name: string, body: string) {
  const res = await request(app).post("/api/documents").set("Cookie", cookie).field("asNew", "true")
    .attach("file", Buffer.from(body), name).expect(201);
  await processVersion(res.body.document.pending.id);
  return res.body.document.id as string;
}

async function askIn(cookie: string, chatId: string, content: string, documentIds?: string[]) {
  const res = await request(app).post(`/api/chats/${chatId}/messages`).set("Cookie", cookie).send({ content, documentIds });
  return { res, events: parseEvents(res.text) };
}

const newChat = async (cookie: string) =>
  (await request(app).post("/api/chats").set("Cookie", cookie).expect(201)).body.chat.id as string;

const answerOf = (events: AskEvent[]) => {
  const e = events.find((x) => x.type === "assistant_message");
  if (!e || e.type !== "assistant_message") throw new Error("no assistant message: " + JSON.stringify(events));
  return e.message;
};

/** Fake answer model that cites the first source with a quote of our choosing. */
const citing = (quote: string) =>
  async (_q: string, sources: AnswerSource[]) => ({
    status: "answered" as const,
    answer: `The answer is here [1].`,
    citations: [{ id: 1, sourceId: sources[0]!.id, quote }],
  });

beforeAll(async () => {
  setAi(fakeAi());
  alice = await newUser(app, "chat-alice");
  bob = await newUser(app, "chat-bob");
});
afterAll(async () => {
  await cleanupUsers();
  await pool.end();
});

describe("verifyAnswer", () => {
  const src = (content: string) => ({
    chunkId: "c", documentId: "d", documentTitle: "Doc", versionNumber: 1, pageStart: 1, pageEnd: 1, heading: null, content, rrf: 1,
  });
  const sources = [src("| 3-5 | 24 | 10 |\nAnnual leave accrues monthly."), src("Sick leave is 12 days per year.")];

  it("keeps quotes that appear in the source, ignoring table pipes and spacing", () => {
    const v = verifyAnswer({ status: "answered", answer: "24 days [1]. Sick leave 12 days [2].", citations: [
      { id: 1, sourceId: 1, quote: "3-5   24  10" }, { id: 2, sourceId: 2, quote: "Sick leave is 12 days" }] }, sources);
    expect(v.outcome).toBe("answered");
    expect(v.citations.map((c) => c.marker)).toEqual([1, 2]);
  });

  it("drops invented quotes and their markers, and renumbers the rest", () => {
    const v = verifyAnswer({ status: "answered", answer: "Leave is 30 days [1]. Sick leave is 12 days [2].", citations: [
      { id: 1, sourceId: 1, quote: "Annual leave is 30 days" }, { id: 2, sourceId: 2, quote: "Sick leave is 12 days" }] }, sources);
    expect(v.outcome).toBe("partial");
    expect(v.answer).toBe("Leave is 30 days. Sick leave is 12 days [1].");
    expect(v.citations).toHaveLength(1);
    expect(v.citations[0]!.source.content).toContain("Sick leave");
  });

  it("refuses when no citation survives", () => {
    const v = verifyAnswer({ status: "answered", answer: "It's 30 days [1].", citations: [{ id: 1, sourceId: 1, quote: "30 days" }] }, sources);
    expect(v.outcome).toBe("not_found");
    expect(v.citations).toHaveLength(0);
  });

  it("rejects a quote attributed to the wrong source", () => {
    const v = verifyAnswer({ status: "answered", answer: "12 days [1].", citations: [{ id: 1, sourceId: 1, quote: "Sick leave is 12 days" }] }, sources);
    expect(v.outcome).toBe("not_found");
  });
});

describe("asking questions", () => {
  it("says so when there is nothing to search", async () => {
    const { res, events } = await askIn(bob.cookie, await newChat(bob.cookie), "Anything?");
    expect(res.headers["content-type"]).toContain("text/event-stream");
    expect(events[0]!.type).toBe("user_message");
    expect(answerOf(events)).toMatchObject({ outcome: "no_documents", content: NO_DOCUMENTS_ANSWER });
  });

  it("answers with a verified citation to the right document, page and version", async () => {
    await uploadReady(alice.cookie, "leave.md", "# Leave\n\nAnnual leave is 20 days per year.");
    setAi(fakeAi({ answer: citing("Annual leave is 20 days per year") }));
    const chatId = await newChat(alice.cookie);
    const { events } = await askIn(alice.cookie, chatId, "How much annual leave?");
    expect(events.filter((e) => e.type === "status").map((e) => (e as { stage: string }).stage)).toContain("Checking citations");
    const msg = answerOf(events);
    expect(msg.outcome).toBe("answered");
    expect(msg.citations).toEqual([
      expect.objectContaining({ marker: 1, documentTitle: "leave", versionNumber: 1, quote: "Annual leave is 20 days per year", sourceStatus: "current" }),
    ]);
    // The chat is titled from the first question and the history reloads with citations.
    const chat = (await request(app).get(`/api/chats/${chatId}`).set("Cookie", alice.cookie)).body;
    expect(chat.chat.title).toBe("How much annual leave?");
    expect(chat.messages.map((m: { role: string }) => m.role)).toEqual(["user", "assistant"]);
    expect(chat.messages[1].citations).toHaveLength(1);
  });

  it("refuses rather than showing an answer whose quote isn't in the documents", async () => {
    setAi(fakeAi({ answer: citing("Annual leave is 35 days per year") }));
    const { events } = await askIn(alice.cookie, await newChat(alice.cookie), "How much annual leave?");
    const msg = answerOf(events);
    expect(msg.outcome).toBe("not_found");
    expect(msg.citations).toHaveLength(0);
    expect(msg.content).not.toContain("35");
  });

  it("doesn't call the answer model when nothing relevant was retrieved", async () => {
    let answered = false;
    setAi(fakeAi({
      rerank: async (_q, passages) => passages.map((p) => ({ id: p.id, score: 1 })),
      answer: async () => ((answered = true), { status: "answered", answer: "x [1]", citations: [] }),
    }));
    const { events } = await askIn(alice.cookie, await newChat(alice.cookie), "What is the dress code?");
    expect(answerOf(events)).toMatchObject({ outcome: "not_found", content: NOT_FOUND_ANSWER });
    expect(answered).toBe(false);
  });

  it("rewrites follow-ups using the conversation", async () => {
    const seen: string[] = [];
    setAi(fakeAi({
      rewriteQuery: async (history, q) => (seen.push(`${history.length}:${q}`), "annual leave for 3-5 years"),
      answer: citing("Annual leave is 20 days per year"),
    }));
    const chatId = await newChat(alice.cookie);
    await askIn(alice.cookie, chatId, "How much annual leave?");
    await askIn(alice.cookie, chatId, "And after 3 years?");
    expect(seen).toEqual(["2:And after 3 years?"]); // first question had no history, so no rewrite
  });
  it("keeps the passages the previous answer cited when a follow-up's search wouldn't find them", async () => {
    await uploadReady(alice.cookie, "mileage.md", "# Mileage\n\nPrivate cars are reimbursed at 0.30 EUR per km.");
    const chatId = await newChat(alice.cookie);
    setAi(fakeAi({ answer: citing("Annual leave is 20 days per year") }));
    await askIn(alice.cookie, chatId, "How much annual leave?");
    let seen: string[] = [];
    setAi(fakeAi({
      rewriteQuery: async () => "private car mileage rate",
      // The reranker only likes the mileage passage for the new wording.
      rerank: async (_q, p) => p.map((x) => ({ id: x.id, score: x.text.includes("0.30 EUR") ? 3 : 0 })),
      answer: async (q, sources) => ((seen = sources.map((x) => x.text)), citing("Annual leave is 20 days per year")(q, sources)),
    }));
    await askIn(alice.cookie, chatId, "And how much for 100 km by car, plus the leave?");
    expect(seen.some((t) => t.includes("0.30 EUR"))).toBe(true);
    expect(seen.some((t) => t.includes("Annual leave is 20 days per year"))).toBe(true);
  });

  it("still answers from keyword search when embeddings are unavailable", async () => {
    setAi(fakeAi({
      embed: async () => Promise.reject(Object.assign(new Error("quota exceeded"), { status: 429 })),
      answer: citing("Annual leave is 20 days per year"),
    }));
    const { events } = await askIn(alice.cookie, await newChat(alice.cookie), "How many days of annual leave?");
    expect(answerOf(events).outcome).toBe("answered");
  });

  it("gives up with a clear message when the AI is too slow, and saves exactly one answer", async () => {
    const original = config.ASK_TIMEOUT_MS;
    config.ASK_TIMEOUT_MS = 300;
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    setAi(fakeAi({ answer: async (...args) => (await slow, citing("Annual leave is 20 days per year")(...args)) }));
    try {
      const chatId = await newChat(alice.cookie);
      const { events } = await askIn(alice.cookie, chatId, "How much annual leave?");
      const msg = answerOf(events);
      expect(msg.outcome).toBe("error");
      expect(msg.content).toMatch(/taking longer than it should/);
      // The slow attempt finishing later must not add a second answer.
      release();
      await new Promise((r) => setTimeout(r, 200));
      const chat = (await request(app).get(`/api/chats/${chatId}`).set("Cookie", alice.cookie)).body;
      expect(chat.messages.map((m: { role: string }) => m.role)).toEqual(["user", "assistant"]);
    } finally {
      config.ASK_TIMEOUT_MS = original;
    }
  });
});

describe("AI retries", () => {
  const quotaError = (delay: string) =>
    Object.assign(new Error(`{"error":{"code":429,"details":[{"retryDelay":"${delay}"}]}}`), { status: 429 });

  it("retries short rate limits", async () => {
    let calls = 0;
    const result = await withRetry(async () => (++calls < 2 ? Promise.reject(quotaError("0s")) : "ok"), { label: "test" });
    expect(result).toBe("ok");
    expect(calls).toBe(2);
  });

  it("doesn't sleep through a long quota window (e.g. a daily limit); it fails fast so another model can be tried", async () => {
    let calls = 0;
    const started = Date.now();
    await expect(withRetry(async () => (calls++, Promise.reject(quotaError("68340s"))), { label: "test" })).rejects.toThrow();
    expect(calls).toBe(1);
    expect(Date.now() - started).toBeLessThan(1000);
  });
  it("doesn't retry a hung call (504) when a fallback model can take over", async () => {
    let calls = 0;
    const hung = Object.assign(new Error("Gateway timeout"), { status: 504 });
    await expect(withRetry(async () => (calls++, Promise.reject(hung)), { retrySlow: false, label: "test" })).rejects.toThrow();
    expect(calls).toBe(1);
  });
});

describe("privacy and versions in retrieval", () => {
  it("never retrieves another user's chunks", async () => {
    await uploadReady(alice.cookie, "secret.md", "# Secret\n\nProject Bluebird launches in March.");
    await uploadReady(bob.cookie, "bob.md", "# Bob's notes\n\nGroceries: milk and eggs.");
    const results = await hybridSearch(bob.id, "Project Bluebird launch", null);
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((r) => r.documentTitle === "bob")).toBe(true);

    const passagesSeen: string[] = [];
    setAi(fakeAi({ rerank: async (_q, p) => (passagesSeen.push(...p.map((x) => x.text)), p.map((x) => ({ id: x.id, score: 1 }))) }));
    await askIn(bob.cookie, await newChat(bob.cookie), "When does Project Bluebird launch?");
    expect(passagesSeen.join("\n")).not.toContain("Bluebird");
  });

  it("rejects scoping a question to someone else's document", async () => {
    const aliceDoc = await uploadReady(alice.cookie, "scoped.md", "# Scoped\n\nText.");
    const { res } = await askIn(bob.cookie, await newChat(bob.cookie), "What does it say?", [aliceDoc]);
    expect(res.status).toBe(404);
  });

  it("only searches the documents the question is scoped to", async () => {
    const a = await uploadReady(alice.cookie, "scope-a.md", "# A\n\nAlpha facts.");
    await uploadReady(alice.cookie, "scope-b.md", "# B\n\nBeta facts.");
    const results = await hybridSearch(alice.id, "facts", [a]);
    expect(new Set(results.map((r) => r.documentId))).toEqual(new Set([a]));
  });

  it("searches only the current version and flags citations from a replaced one", async () => {
    setAi(fakeAi({ answer: citing("Carry-over is 5 days") }));
    const id = await uploadReady(alice.cookie, "carry.md", "# Carry\n\nCarry-over is 5 days.");
    const chatId = await newChat(alice.cookie);
    const first = answerOf((await askIn(alice.cookie, chatId, "Carry-over?")).events);
    expect(first.citations[0]!.sourceStatus).toBe("current");

    const v2 = await request(app).post(`/api/documents/${id}/versions`).set("Cookie", alice.cookie)
      .attach("file", Buffer.from("# Carry\n\nCarry-over is 10 days."), "carry.md").expect(201);
    await processVersion(v2.body.document.pending.id);

    const results = await hybridSearch(alice.id, "carry-over days", [id]);
    expect(results.map((r) => r.content).join()).not.toContain("5 days");
    const history = (await request(app).get(`/api/chats/${chatId}`).set("Cookie", alice.cookie)).body.messages;
    expect(history[1].citations[0].sourceStatus).toBe("old_version");
  });

  it("keeps chats private", async () => {
    const chatId = await newChat(alice.cookie);
    await request(app).get(`/api/chats/${chatId}`).set("Cookie", bob.cookie).expect(404);
    await request(app).delete(`/api/chats/${chatId}`).set("Cookie", bob.cookie).expect(404);
    await request(app).post(`/api/chats/${chatId}/messages`).set("Cookie", bob.cookie).send({ content: "hi" }).expect(404);
    const list = (await request(app).get("/api/chats").set("Cookie", bob.cookie)).body.chats;
    expect(list.map((c: { id: string }) => c.id)).not.toContain(chatId);
  });
});

describe("withTableHeader", () => {
  it("adds the table header to a quoted row, verbatim from the source", async () => {
    const { withTableHeader } = await import("../src/rag/verify");
    const src = "Intro text.\n\n| Tier | Hotel | Meals |\n| --- | --- | --- |\n| Tier 1 | 220 | 70 |\n| Tier 2 | 160 | 55 |";
    expect(withTableHeader(src, "| Tier 1 | 220 | 70 |")).toBe("| Tier | Hotel | Meals |\n| --- | --- | --- |\n| Tier 1 | 220 | 70 |");
    expect(withTableHeader(src, "Intro text.")).toBe("Intro text.");
  });
});

describe("sectionFor", () => {
  it("uses the nearest heading above the quote, not the chunk's first section", async () => {
    const { sectionFor } = await import("../src/rag/verify");
    const content = "## Flights\n\nEconomy only.\n\n## Daily allowances\n\n| Tier | Meals |\n| --- | --- |\n| Tier 2 | 55 |";
    expect(sectionFor(content, "Travel Policy > Flights", "| Tier | Meals |\n| --- | --- |\n| Tier 2 | 55 |")).toBe("Travel Policy > Daily allowances");
    expect(sectionFor(content, "Travel Policy > Flights", "Economy only.")).toBe("Travel Policy > Flights");
    expect(sectionFor("No headings here.", null, "No headings")).toBeNull();
  });
});
