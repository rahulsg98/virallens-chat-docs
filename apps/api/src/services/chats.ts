import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { AskEvent, ChatDTO, CitationDTO, MessageDTO, MessageOutcome } from "@docchat/shared";
import { ai } from "../ai";
import { db, schema } from "../db/client";
import { HttpError, notFound } from "../lib/errors";
import { config } from "../config";
import { citedCandidates, hybridSearch, mergeCandidates, rerank } from "../rag/retrieve";
import { sectionFor, verifyAnswer } from "../rag/verify";
import { REDACTED_ANSWER } from "./documents";

const { chats, messages, citations, documents, documentVersions: versions } = schema;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HISTORY_TURNS = 6;

export const NOT_FOUND_ANSWER =
  "I couldn't find this in your documents. Try rephrasing, or check that the right document is uploaded and finished processing.";
export const NO_DOCUMENTS_ANSWER = "There are no processed documents to search yet. Upload a document and wait until it shows as ready.";
const ERROR_ANSWER = "Something went wrong while answering. Please try again in a moment.";
const TIMEOUT_ANSWER =
  "This is taking longer than it should: the AI service is busy right now. Please try again in a minute.";

const toChatDTO = (c: typeof chats.$inferSelect): ChatDTO => ({
  id: c.id,
  title: c.title,
  createdAt: c.createdAt.toISOString(),
  updatedAt: c.updatedAt.toISOString(),
});

export async function getOwnedChat(userId: string, chatId: string) {
  if (!UUID_RE.test(chatId)) throw notFound("Chat");
  const chat = await db.query.chats.findFirst({ where: and(eq(chats.id, chatId), eq(chats.userId, userId)) });
  if (!chat) throw notFound("Chat");
  return chat;
}

export async function listChats(userId: string) {
  const rows = await db.select().from(chats).where(eq(chats.userId, userId)).orderBy(desc(chats.updatedAt));
  return rows.map(toChatDTO);
}

export async function createChat(userId: string) {
  const [chat] = await db.insert(chats).values({ userId }).returning();
  return toChatDTO(chat!);
}

export async function deleteChat(userId: string, chatId: string) {
  const chat = await getOwnedChat(userId, chatId);
  await db.delete(chats).where(and(eq(chats.id, chat.id), eq(chats.userId, userId)));
}

/** Messages with citations, marking sources that were replaced or deleted since. */
export async function getMessages(userId: string, chatId: string): Promise<MessageDTO[]> {
  const chat = await getOwnedChat(userId, chatId);
  const msgs = await db.select().from(messages).where(and(eq(messages.chatId, chat.id), eq(messages.userId, userId))).orderBy(asc(messages.createdAt));
  return attachCitations(userId, msgs);
}

async function attachCitations(userId: string, msgs: (typeof messages.$inferSelect)[]): Promise<MessageDTO[]> {
  const ids = msgs.filter((m) => m.role === "assistant").map((m) => m.id);
  const cites = ids.length
    ? await db
        .select({ c: citations, currentVersion: versions.versionNumber })
        .from(citations)
        .leftJoin(versions, and(eq(versions.documentId, citations.documentId), eq(versions.isCurrent, true)))
        .where(and(inArray(citations.messageId, ids), eq(citations.userId, userId)))
        .orderBy(asc(citations.marker))
    : [];
  return msgs.map((m) => ({
    id: m.id,
    role: m.role,
    content: m.content,
    outcome: (m.outcome as MessageOutcome | null) ?? null,
    createdAt: m.createdAt.toISOString(),
    citations: cites
      .filter(({ c }) => c.messageId === m.id)
      .map(({ c, currentVersion }): CitationDTO => ({
        marker: c.marker,
        documentId: c.documentId,
        documentTitle: c.documentTitle,
        versionNumber: c.versionNumber,
        pageStart: c.pageStart,
        pageEnd: c.pageEnd,
        section: c.section,
        quote: c.quote,
        sourceStatus: !c.documentId
          ? "deleted"
          : currentVersion !== null && c.versionNumber !== null && c.versionNumber < currentVersion
            ? "old_version"
            : "current",
      })),
  }));
}

/** Enforce DAILY_QUESTION_LIMIT (if set) before any work or streaming starts. */
export async function assertDailyQuota(userId: string) {
  if (!config.DAILY_QUESTION_LIMIT) return;
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(messages)
    .where(and(eq(messages.userId, userId), eq(messages.role, "user"), sql`${messages.createdAt} > now() - interval '24 hours'`));
  if ((row?.n ?? 0) >= config.DAILY_QUESTION_LIMIT) {
    throw new HttpError(429, "daily_limit", `This demo allows ${config.DAILY_QUESTION_LIMIT} questions per day per account. Please try again tomorrow.`);
  }
}

export async function assertOwnedDocuments(userId: string, documentIds: string[]) {
  if (!documentIds.length) return;
  const owned = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.userId, userId), inArray(documents.id, documentIds)));
  if (owned.length !== new Set(documentIds).size) throw notFound("Document");
}

async function hasSearchableDocuments(userId: string, documentIds: string[] | null) {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(versions)
    .where(
      and(
        eq(versions.userId, userId),
        eq(versions.isCurrent, true),
        documentIds?.length ? inArray(versions.documentId, documentIds) : undefined,
      ),
    );
  return (row?.n ?? 0) > 0;
}

async function saveAssistant(
  userId: string,
  chatId: string,
  content: string,
  outcome: MessageOutcome,
  cites: {
    marker: number;
    chunkId: string;
    documentId: string;
    documentTitle: string;
    versionNumber: number;
    pageStart: number | null;
    pageEnd: number | null;
    section: string | null;
    quote: string;
  }[] = [],
) {
  try {
    return await db.transaction(async (tx) => {
      const [msg] = await tx.insert(messages).values({ chatId, userId, role: "assistant", content, outcome }).returning();
      if (cites.length) await tx.insert(citations).values(cites.map((c) => ({ ...c, messageId: msg!.id, userId })));
      await tx.update(chats).set({ updatedAt: sql`now()` }).where(eq(chats.id, chatId));
      return msg!;
    });
  } catch (err) {
    // A cited document was deleted while we were answering: the answer must not survive it.
    if ((err as { code?: string }).code === "23503" && cites.length) {
      return saveAssistant(userId, chatId, REDACTED_ANSWER, "source_deleted");
    }
    throw err;
  }
}

/**
 * Answer a question from the user's documents. Emits progress events; the answer itself is sent
 * only after its citations have been checked against the sources.
 */
export async function ask(
  userId: string,
  chatId: string,
  input: { content: string; documentIds?: string[] },
  emit: (e: AskEvent) => void,
) {
  const chat = await getOwnedChat(userId, chatId);
  const scope = input.documentIds?.length ? [...new Set(input.documentIds)] : null;
  if (scope) await assertOwnedDocuments(userId, scope);

  const history = await db
    .select({ id: messages.id, role: messages.role, content: messages.content, outcome: messages.outcome })
    .from(messages)
    .where(and(eq(messages.chatId, chat.id), eq(messages.userId, userId)))
    .orderBy(desc(messages.createdAt))
    .limit(HISTORY_TURNS);

  const [userMsg] = await db.insert(messages).values({ chatId: chat.id, userId, role: "user", content: input.content }).returning();
  if (chat.title === "New chat") {
    const title = input.content.replace(/\s+/g, " ").slice(0, 60) + (input.content.length > 60 ? "…" : "");
    await db.update(chats).set({ title }).where(eq(chats.id, chat.id));
  }
  emit({ type: "user_message", message: (await attachCitations(userId, [userMsg!]))[0]! });

  // Exactly one assistant message per question, even if a timed-out attempt finishes later.
  let settled = false;
  const finish = async (content: string, outcome: MessageOutcome, cites?: Parameters<typeof saveAssistant>[4]) => {
    if (settled) return;
    settled = true;
    const msg = await saveAssistant(userId, chat.id, content, outcome, cites);
    emit({ type: "assistant_message", message: (await attachCitations(userId, [msg]))[0]! });
  };

  const work = async () => {
    if (!(await hasSearchableDocuments(userId, scope))) return await finish(NO_DOCUMENTS_ANSWER, "no_documents");

    let question = input.content;
    const usable = history.filter((h) => h.outcome !== "source_deleted" && h.outcome !== "error").reverse();
    if (usable.length) {
      emit({ type: "status", stage: "Understanding your question" });
      question = await ai().rewriteQuery(usable.map(({ role, content }) => ({ role, content })), input.content);
    }

    emit({ type: "status", stage: "Searching your documents" });
    // A follow-up reconsiders the passages the previous answer used, as well as what a new search finds.
    const lastAnswer = usable.findLast((h) => h.role === "assistant" && (h.outcome === "answered" || h.outcome === "partial"));
    const citedIds = lastAnswer
      ? (await db.select({ chunkId: citations.chunkId }).from(citations).where(and(eq(citations.messageId, lastAnswer.id), eq(citations.userId, userId))))
          .flatMap((c) => (c.chunkId ? [c.chunkId] : []))
      : [];
    const carried = await citedCandidates(userId, [...new Set(citedIds)], scope);
    const candidates = mergeCandidates(carried, await hybridSearch(userId, question, scope));
    emit({ type: "status", stage: `Reading ${candidates.length} passage${candidates.length === 1 ? "" : "s"}` });
    const sources = await rerank(question, candidates, new Set(carried.map((c) => c.chunkId)));
    if (!sources.length) return await finish(NOT_FOUND_ANSWER, "not_found");

    emit({ type: "status", stage: `Writing an answer from ${sources.length} passage${sources.length === 1 ? "" : "s"}` });
    const draft = await ai().answer(
      question,
      sources.map((s, i) => ({
        id: i + 1,
        documentTitle: s.documentTitle,
        versionNumber: s.versionNumber,
        pages: s.pageStart ? (s.pageEnd && s.pageEnd !== s.pageStart ? `${s.pageStart}-${s.pageEnd}` : `${s.pageStart}`) : null,
        section: s.heading,
        text: s.content,
      })),
    );

    emit({ type: "status", stage: "Checking citations" });
    const verified = verifyAnswer(draft, sources);
    if (verified.outcome === "not_found") {
      return await finish(draft.status === "not_found" && draft.answer.trim() ? draft.answer : NOT_FOUND_ANSWER, "not_found");
    }
    await finish(
      verified.answer,
      verified.outcome,
      verified.citations.map((c) => ({
        marker: c.marker,
        chunkId: c.source.chunkId,
        documentId: c.source.documentId,
        documentTitle: c.source.documentTitle,
        versionNumber: c.source.versionNumber,
        pageStart: c.source.pageStart,
        pageEnd: c.source.pageEnd,
        section: sectionFor(c.source.content, c.source.heading, c.quote),
        quote: c.quote,
      })),
    );
  };

  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AskTimeoutError()), config.ASK_TIMEOUT_MS);
  });
  try {
    await Promise.race([work(), deadline]);
  } catch (err) {
    if (err instanceof AskTimeoutError) {
      console.warn(`Answering timed out after ${config.ASK_TIMEOUT_MS / 1000}s`);
      await finish(TIMEOUT_ANSWER, "error");
    } else {
      console.error("Answering failed:", err);
      await finish(ERROR_ANSWER, "error");
    }
  } finally {
    clearTimeout(timer);
  }
}

class AskTimeoutError extends Error {}
