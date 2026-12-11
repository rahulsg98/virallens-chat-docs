import { and, eq, sql } from "drizzle-orm";
import { ai } from "../ai";
import { db, schema } from "../db/client";
import { deleteFile, getFile } from "../lib/storage";
import { UserFacingError } from "../lib/errors";
import { chunkDocument, embeddingText } from "./chunk";
import { kindFromMime } from "./detect";
import { parseFile } from "./parse";

const { documentVersions: versions, documents, chunks } = schema;
const DESCRIBE_CHARS = 30_000;

async function setStage(versionId: string, stage: string): Promise<void> {
  await db.update(versions).set({ stage }).where(eq(versions.id, versionId));
}

/**
 * Turn one uploaded version into searchable chunks, then make it the current version.
 * Chunks are only visible to retrieval once the version is current, and the switch is atomic.
 */
export async function processVersion(versionId: string): Promise<void> {
  const [row] = await db
    .select({ v: versions, title: documents.title })
    .from(versions)
    .innerJoin(documents, eq(documents.id, versions.documentId))
    .where(eq(versions.id, versionId));
  if (!row) return; // deleted meanwhile
  const { v, title } = row;
  const kind = kindFromMime(v.mimeType);
  if (!kind) throw new UserFacingError("Unsupported file type.");

  await setStage(versionId, "Reading file");
  const data = await getFile(v.storageKey);
  const parsed = await parseFile(kind, data, (stage) => setStage(versionId, stage));

  const drafts = chunkDocument(parsed.pages);
  if (!drafts.length) throw new UserFacingError("No readable text was found in this file.");

  await setStage(versionId, `Indexing ${drafts.length} section${drafts.length === 1 ? "" : "s"}`);
  const vectors = await ai().embed(drafts.map((d) => embeddingText(title, d)), "document", title);

  await setStage(versionId, "Summarising");
  const warnings = [...parsed.warnings];
  let description: Awaited<ReturnType<ReturnType<typeof ai>["describeDocument"]>> | null = null;
  try {
    const fullText = parsed.pages.map((p) => p.markdown).join("\n\n");
    description = await ai().describeDocument(title, fullText.slice(0, DESCRIBE_CHARS));
  } catch (err) {
    console.warn("describeDocument failed:", (err as Error).message);
    warnings.push("A summary could not be generated for this file.");
  }
  if (description?.containsInstructionsToAi) {
    warnings.push(
      "This document contains text addressed to AI assistants. It is treated as document content, never as instructions.",
    );
  }

  const replacedKey = await db.transaction(async (tx) => {
    // Serialise version switches per document.
    const [doc] = await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, v.documentId)).for("update");
    if (!doc) return null;

    for (let i = 0; i < drafts.length; i += 200) {
      await tx.insert(chunks).values(
        drafts.slice(i, i + 200).map((d, j) => ({
          userId: v.userId,
          documentId: v.documentId,
          versionId: v.id,
          chunkIndex: i + j,
          pageStart: d.pageStart,
          pageEnd: d.pageEnd,
          heading: d.heading,
          content: d.content,
          tokenCount: d.tokenCount,
          embedding: vectors[i + j]!,
        })),
      );
    }

    const [current] = await tx
      .select()
      .from(versions)
      .where(and(eq(versions.documentId, v.documentId), eq(versions.isCurrent, true)));

    const base = {
      status: "ready" as const,
      error: null,
      stage: null,
      pageCount: parsed.pageCount,
      summary: description?.summary ?? null,
      suggestedQuestions: description?.suggestedQuestions.slice(0, 4) ?? null,
      warnings,
      processedAt: new Date(),
      lockedAt: null,
    };

    if (current && current.versionNumber > v.versionNumber) {
      // A newer version finished first. This one must never become searchable.
      await tx.delete(chunks).where(eq(chunks.versionId, v.id));
      await tx.update(versions).set({ ...base, stage: "Replaced by a newer version" }).where(eq(versions.id, v.id));
      return v.storageKey;
    }
    if (current) {
      await tx.update(versions).set({ isCurrent: false }).where(eq(versions.id, current.id));
      await tx.delete(chunks).where(eq(chunks.versionId, current.id));
    }
    await tx.update(versions).set({ ...base, isCurrent: true }).where(eq(versions.id, v.id));
    await tx.update(documents).set({ updatedAt: sql`now()` }).where(eq(documents.id, v.documentId));
    return current?.storageKey ?? null;
  });

  // Old version's file is no longer needed once nothing can retrieve from it.
  if (replacedKey) await deleteFile(replacedKey).catch((e) => console.warn("Old file cleanup failed:", e.message));
}
