import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { and, eq, inArray } from "drizzle-orm";
import { createApp } from "../src/app";
import { db, pool, schema } from "../src/db/client";
import { setAi } from "../src/ai";
import { processVersion } from "../src/ingest/pipeline";
import { runJob } from "../src/ingest/worker";
import { REDACTED_ANSWER } from "../src/services/documents";
import { cleanupUsers, fakeAi, fakeVector, newUser } from "./helpers";

const app = createApp();
const md = (body: string) => Buffer.from(`# Handbook\n\n## Leave\n\n${body}\n`);
const filesOf = (versionIds: string[]) =>
  db.select({ id: schema.versionFiles.versionId }).from(schema.versionFiles).where(inArray(schema.versionFiles.versionId, versionIds));

async function upload(cookie: string, name: string, data: Buffer, fields: Record<string, string> = {}) {
  let req = request(app).post("/api/documents").set("Cookie", cookie);
  for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
  return req.attach("file", data, name);
}
const versionsOf = (documentId: string) =>
  db.select().from(schema.documentVersions).where(eq(schema.documentVersions.documentId, documentId));
const chunksOf = (documentId: string) => db.select().from(schema.chunks).where(eq(schema.chunks.documentId, documentId));

let alice: { cookie: string; id: string };
let bob: { cookie: string; id: string };

beforeAll(async () => {
  setAi(fakeAi());
  alice = await newUser(app, "alice");
  bob = await newUser(app, "bob");
});
afterAll(async () => {
  await cleanupUsers();
  await pool.end();
});

describe("upload and ingestion", () => {
  it("ingests a markdown file into chunks owned by the uploader", async () => {
    const res = await upload(alice.cookie, "handbook.md", md("Employees get 20 days of annual leave."));
    expect(res.status).toBe(201);
    const doc = res.body.document;
    expect(doc.title).toBe("handbook");
    expect(doc.current).toBeNull();
    expect(doc.pending.status).toBe("pending");

    await processVersion(doc.pending.id);
    const after = (await request(app).get(`/api/documents/${doc.id}`).set("Cookie", alice.cookie)).body.document;
    expect(after.current.status).toBe("ready");
    expect(after.current.summary).toBe("Summary of handbook");
    const chunks = await chunksOf(doc.id);
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((c) => c.userId === alice.id)).toBe(true);
    expect(chunks[0]!.heading).toBe("Handbook > Leave");
  });

  it("rejects unsupported, disguised and empty files", async () => {
    const exe = await upload(alice.cookie, "report.pdf", Buffer.from("MZ\x90\x00 not really a pdf"));
    expect(exe.status).toBe(415);
    const zip = await upload(alice.cookie, "data.xlsx", Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]));
    expect(zip.status).toBe(415);
    const empty = await upload(alice.cookie, "empty.txt", Buffer.alloc(0));
    expect(empty.status).toBe(400);
  });

  it("asks before creating a second document with the same name", async () => {
    const res = await upload(alice.cookie, "handbook.md", md("Something else."));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("possible_new_version");
    expect(res.body.error.details.title).toBe("handbook");
    const forced = await upload(alice.cookie, "handbook.md", md("Something else."), { asNew: "true", title: "Other handbook" });
    expect(forced.status).toBe(201);
  });

  it("parses a real PDF with plain text when transcription is unavailable, and says so", async () => {
    const pdf = readFileSync(resolve(__dirname, "fixtures/leave-policy-v1.pdf"));
    const res = await upload(alice.cookie, "leave-policy.pdf", pdf);
    await processVersion(res.body.document.pending.id);
    const doc = (await request(app).get(`/api/documents/${res.body.document.id}`).set("Cookie", alice.cookie)).body.document;
    expect(doc.current.pageCount).toBe(2);
    expect(doc.current.warnings.join(" ")).toMatch(/layout extraction was unavailable/);
    const text = (await chunksOf(doc.id)).map((c) => c.content).join("\n");
    expect(text).toContain("Primary caregiver");
  });

  it("falls back to page text when the AI transcription changes a number", async () => {
    setAi(fakeAi({ transcribePdf: async (_pdf, n) => Array.from({ length: n }, () => "Annual leave is 99 days for everyone.") }));
    try {
      const pdf = readFileSync(resolve(__dirname, "fixtures/leave-policy-v2.pdf"));
      const res = await upload(alice.cookie, "leave-v2-standalone.pdf", pdf);
      await processVersion(res.body.document.pending.id);
      const doc = (await request(app).get(`/api/documents/${res.body.document.id}`).set("Cookie", alice.cookie)).body.document;
      expect(doc.current.warnings.join(" ")).toMatch(/could not be verified/);
      const text = (await chunksOf(doc.id)).map((c) => c.content).join("\n");
      expect(text).not.toContain("99 days");
      expect(text).toContain("Adoption");
    } finally {
      setAi(fakeAi());
    }
  });

  it("marks a version failed with a useful message after repeated errors, and allows retry", async () => {
    setAi(fakeAi({ embed: async () => { throw new Error("provider down"); } }));
    try {
      const res = await upload(alice.cookie, "flaky.md", md("Text."));
      const versionId = res.body.document.pending.id;
      await runJob({ id: versionId, attempts: 1 });
      expect((await versionsOf(res.body.document.id))[0]!.status).toBe("pending"); // will retry
      await runJob({ id: versionId, attempts: 3 });
      const [v] = await versionsOf(res.body.document.id);
      expect(v!.status).toBe("failed");
      expect(v!.error).toMatch(/Processing failed/);
      expect(await chunksOf(res.body.document.id)).toHaveLength(0);

      const retry = await request(app)
        .post(`/api/documents/${res.body.document.id}/versions/${versionId}/retry`)
        .set("Cookie", alice.cookie);
      expect(retry.status).toBe(200);
      expect(retry.body.document.pending.status).toBe("pending");
    } finally {
      setAi(fakeAi());
    }
  });
});

describe("privacy", () => {
  it("never shows one user's documents to another", async () => {
    const res = await upload(alice.cookie, "private.md", md("Alice's salary is 123456."));
    const id = res.body.document.id;
    await processVersion(res.body.document.pending.id);

    const list = await request(app).get("/api/documents").set("Cookie", bob.cookie);
    expect(list.body.documents.map((d: { id: string }) => d.id)).not.toContain(id);

    for (const [method, path] of [
      ["get", `/api/documents/${id}`],
      ["get", `/api/documents/${id}/file`],
      ["delete", `/api/documents/${id}`],
      ["post", `/api/documents/${id}/versions/${res.body.document.pending.id}/retry`],
    ] as const) {
      const r = await request(app)[method](path).set("Cookie", bob.cookie);
      expect(r.status, `${method} ${path}`).toBe(404);
    }
    const ver = await request(app).post(`/api/documents/${id}/versions`).set("Cookie", bob.cookie).attach("file", md("x"), "x.md");
    expect(ver.status).toBe(404);
    expect(await chunksOf(id)).not.toHaveLength(0); // Bob's delete attempt did nothing
  });

  it("requires a session for every document route", async () => {
    await request(app).get("/api/documents").expect(401);
    await request(app).post("/api/documents").attach("file", md("x"), "x.md").expect(401);
  });

  it("returns 404 (not 500) for malformed ids", async () => {
    await request(app).get("/api/documents/not-a-uuid").set("Cookie", alice.cookie).expect(404);
  });

  it("serves the original file only to its owner", async () => {
    const res = await upload(alice.cookie, "download-me.md", md("Downloadable."));
    await processVersion(res.body.document.pending.id);
    const file = await request(app).get(`/api/documents/${res.body.document.id}/file`).set("Cookie", alice.cookie);
    expect(file.status).toBe(200);
    expect(file.headers["cache-control"]).toContain("no-store");
    expect(file.text).toContain("Downloadable.");
  });
});

describe("versions", () => {
  it("answers only from the newest version once it is ready", async () => {
    const v1 = await upload(alice.cookie, "policy.md", md("Annual leave is 18 days."));
    const id = v1.body.document.id;
    await processVersion(v1.body.document.pending.id);
    const v1Id = (await versionsOf(id))[0]!.id;

    const v2 = await request(app).post(`/api/documents/${id}/versions`).set("Cookie", alice.cookie)
      .attach("file", md("Annual leave is 20 days."), "policy-2026.md");
    expect(v2.status).toBe(201);
    // Until v2 is processed, v1 stays current and v2 shows as pending.
    expect(v2.body.document.current.versionNumber).toBe(1);
    expect(v2.body.document.pending.versionNumber).toBe(2);

    await processVersion(v2.body.document.pending.id);
    const vs = await versionsOf(id);
    expect(vs.find((v) => v.isCurrent)!.versionNumber).toBe(2);
    const text = (await chunksOf(id)).map((c) => c.content).join("\n");
    expect(text).toContain("20 days");
    expect(text).not.toContain("18 days");
    expect(await filesOf([v1Id])).toHaveLength(0); // replaced file is gone
    expect(await filesOf([vs.find((v) => v.isCurrent)!.id])).toHaveLength(1);
  });

  it("never lets an older version that finishes late replace a newer one", async () => {
    const v1 = await upload(alice.cookie, "race.md", md("Version one."));
    const id = v1.body.document.id;
    await processVersion(v1.body.document.pending.id);
    const v2 = await request(app).post(`/api/documents/${id}/versions`).set("Cookie", alice.cookie).attach("file", md("Version two."), "race.md");
    const v3 = await request(app).post(`/api/documents/${id}/versions`).set("Cookie", alice.cookie).attach("file", md("Version three."), "race.md");

    await processVersion(v3.body.document.pending.id); // v3 finishes first
    await processVersion(v2.body.document.versions.find((v: { versionNumber: number }) => v.versionNumber === 2).id);

    const current = (await versionsOf(id)).filter((v) => v.isCurrent);
    expect(current.map((v) => v.versionNumber)).toEqual([3]);
    const text = (await chunksOf(id)).map((c) => c.content).join("\n");
    expect(text).toContain("Version three.");
    expect(text).not.toMatch(/Version (one|two)\./);
  });

  it("rejects a new version identical to the current one", async () => {
    const data = md("Same bytes.");
    const v1 = await upload(alice.cookie, "same.md", data);
    await processVersion(v1.body.document.pending.id);
    const again = await request(app).post(`/api/documents/${v1.body.document.id}/versions`).set("Cookie", alice.cookie).attach("file", data, "same.md");
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("identical_version");
  });
});

describe("delete", () => {
  it("removes the file, versions, chunks, and redacts answers that cited it", async () => {
    const res = await upload(alice.cookie, "to-delete.md", md("Secret project codename is Bluebird."));
    const id = res.body.document.id;
    await processVersion(res.body.document.pending.id);
    const versionIds = (await versionsOf(id)).map((v) => v.id);
    const [chunk] = await chunksOf(id);

    // An answer that cited this document.
    const [chat] = await db.insert(schema.chats).values({ userId: alice.id }).returning();
    const [question] = await db.insert(schema.messages).values({ chatId: chat!.id, userId: alice.id, role: "user", content: "Codename?" }).returning();
    const [answer] = await db.insert(schema.messages).values({ chatId: chat!.id, userId: alice.id, role: "assistant", content: "It is Bluebird [1].", outcome: "answered" }).returning();
    await db.insert(schema.citations).values({ messageId: answer!.id, userId: alice.id, marker: 1, chunkId: chunk!.id, documentId: id, quote: "codename is Bluebird" });

    const del = await request(app).delete(`/api/documents/${id}`).set("Cookie", alice.cookie);
    expect(del.status).toBe(200);
    expect(del.body.redactedAnswers).toBe(1);

    expect(await versionsOf(id)).toHaveLength(0);
    expect(await chunksOf(id)).toHaveLength(0);
    expect(await filesOf(versionIds)).toHaveLength(0);
    const [a] = await db.select().from(schema.messages).where(eq(schema.messages.id, answer!.id));
    expect(a!.content).toBe(REDACTED_ANSWER);
    expect(a!.content).not.toContain("Bluebird");
    expect(await db.select().from(schema.citations).where(eq(schema.citations.messageId, answer!.id))).toHaveLength(0);
    // The user's own question is theirs, not derived from the document.
    const [q] = await db.select().from(schema.messages).where(eq(schema.messages.id, question!.id));
    expect(q!.content).toBe("Codename?");
    await request(app).get(`/api/documents/${id}`).set("Cookie", alice.cookie).expect(404);
  });

  it("drops chunks of a document deleted while it was processing", async () => {
    const res = await upload(alice.cookie, "deleted-midway.md", md("Text."));
    const versionId = res.body.document.pending.id;
    await request(app).delete(`/api/documents/${res.body.document.id}`).set("Cookie", alice.cookie).expect(200);
    await runJob({ id: versionId, attempts: 1 }); // must not throw or resurrect anything
    expect(await db.select().from(schema.chunks).where(and(eq(schema.chunks.versionId, versionId)))).toHaveLength(0);
  });
});

it("fake embeddings are deterministic (sanity check for the test helper)", () => {
  expect(fakeVector("a")).toEqual(fakeVector("a"));
  expect(fakeVector("a")).not.toEqual(fakeVector("b"));
});
