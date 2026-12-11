import { createHash } from "node:crypto";
import request from "supertest";
import { like } from "drizzle-orm";
import type { Express } from "express";
import { EMBEDDING_DIMENSIONS } from "../src/config";
import { db, schema } from "../src/db/client";
import type { AiProvider } from "../src/ai";

export const run = `t${Date.now()}`;

/** Sign up a fresh user and return their session cookie. */
export async function newUser(app: Express, name: string) {
  const res = await request(app)
    .post("/api/auth/signup")
    .send({ name, email: `${run}-${name}@test.local`, password: "correct horse battery", confirmPassword: "correct horse battery" })
    .expect(201);
  const cookie = ([] as string[]).concat(res.headers["set-cookie"] ?? []).find((c) => c.startsWith("docchat_session="))!;
  return { cookie: cookie.split(";")[0]!, id: res.body.user.id as string };
}

export const cleanupUsers = () => db.delete(schema.users).where(like(schema.users.email, `${run}-%`));

/** Deterministic pseudo-embedding: same text, same vector. */
export function fakeVector(text: string): number[] {
  const v: number[] = [];
  let seed = createHash("sha256").update(text).digest();
  while (v.length < EMBEDDING_DIMENSIONS) {
    for (const byte of seed) v.push(byte / 255 - 0.5);
    seed = createHash("sha256").update(seed).digest();
  }
  return v.slice(0, EMBEDDING_DIMENSIONS);
}

export function fakeAi(overrides: Partial<AiProvider> = {}): AiProvider {
  return {
    embed: async (texts) => texts.map(fakeVector),
    transcribePdf: async () => {
      throw new Error("no transcription in tests");
    },
    describeDocument: async (title) => ({
      summary: `Summary of ${title}`,
      suggestedQuestions: ["What is this about?"],
      containsInstructionsToAi: false,
    }),
    rewriteQuery: async (_history, question) => question,
    rerank: async (_q, passages) => passages.map((p) => ({ id: p.id, score: 3 })),
    answer: async () => ({ status: "not_found", answer: "Not in the documents.", citations: [] }),
    ...overrides,
  };
}
