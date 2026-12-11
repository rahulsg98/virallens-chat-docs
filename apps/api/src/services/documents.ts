import { createHash, randomUUID } from "node:crypto";
import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import type { DocumentDTO, VersionDTO } from "@docchat/shared";
import { config } from "../config";
import { db, schema } from "../db/client";
import { HttpError, notFound } from "../lib/errors";
import { deleteDocumentFiles, deleteFile, putFile, versionKey } from "../lib/storage";
import { MIME_BY_KIND, cleanFilename, detectKind, titleFromFilename } from "../ingest/detect";

const { documents, documentVersions: versions, citations, messages } = schema;
type VersionRow = typeof versions.$inferSelect;

export const REDACTED_ANSWER = "This answer was removed because a document it was based on was deleted.";

export function toVersionDTO(v: VersionRow): VersionDTO {
  return {
    id: v.id,
    versionNumber: v.versionNumber,
    filename: v.filename,
    mimeType: v.mimeType,
    sizeBytes: v.sizeBytes,
    status: v.status,
    stage: v.stage,
    error: v.error,
    pageCount: v.pageCount,
    isCurrent: v.isCurrent,
    summary: v.summary,
    suggestedQuestions: v.suggestedQuestions ?? [],
    warnings: v.warnings ?? [],
    createdAt: v.createdAt.toISOString(),
    processedAt: v.processedAt?.toISOString() ?? null,
  };
}

function toDocumentDTO(d: typeof documents.$inferSelect, vs: VersionRow[]): DocumentDTO {
  const sorted = [...vs].sort((a, b) => b.versionNumber - a.versionNumber);
  const current = sorted.find((v) => v.isCurrent) ?? null;
  const newest = sorted[0];
  const pending = newest && !newest.isCurrent && (!current || newest.versionNumber > current.versionNumber) ? newest : null;
  return {
    id: d.id,
    title: d.title,
    createdAt: d.createdAt.toISOString(),
    updatedAt: d.updatedAt.toISOString(),
    current: current && toVersionDTO(current),
    pending: pending && toVersionDTO(pending),
    versions: sorted.map(toVersionDTO),
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Load a document only if it belongs to this user. Anything else is a 404, never a 403. */
export async function getOwnedDocument(userId: string, documentId: string) {
  if (!UUID_RE.test(documentId)) throw notFound("Document");
  const doc = await db.query.documents.findFirst({
    where: and(eq(documents.id, documentId), eq(documents.userId, userId)),
  });
  if (!doc) throw notFound("Document");
  return doc;
}

export async function listDocuments(userId: string): Promise<DocumentDTO[]> {
  const docs = await db.select().from(documents).where(eq(documents.userId, userId)).orderBy(desc(documents.updatedAt));
  if (!docs.length) return [];
  const vs = await db.select().from(versions).where(eq(versions.userId, userId));
  return docs.map((d) => toDocumentDTO(d, vs.filter((v) => v.documentId === d.id)));
}

export async function getDocument(userId: string, documentId: string): Promise<DocumentDTO> {
  const doc = await getOwnedDocument(userId, documentId);
  const vs = await db.select().from(versions).where(and(eq(versions.documentId, doc.id), eq(versions.userId, userId)));
  return toDocumentDTO(doc, vs);
}

interface Upload {
  originalname: string;
  buffer: Buffer;
}

function inspect(file: Upload) {
  const filename = cleanFilename(file.originalname);
  const kind = detectKind(filename, file.buffer);
  const sha256 = createHash("sha256").update(file.buffer).digest("hex");
  return { filename, kind, sha256 };
}

/** A new upload that probably replaces an existing document (same title or file name). */
async function findLikelyPrevious(userId: string, filename: string, title: string) {
  const [match] = await db
    .select({ id: documents.id, title: documents.title })
    .from(documents)
    .leftJoin(versions, and(eq(versions.documentId, documents.id), eq(versions.isCurrent, true)))
    .where(
      and(
        eq(documents.userId, userId),
        sql`(lower(${documents.title}) = lower(${title}) OR lower(${versions.filename}) = lower(${filename}))`,
      ),
    )
    .limit(1);
  return match;
}

export async function createDocument(userId: string, file: Upload, opts: { title?: string; allowDuplicate?: boolean }) {
  const { filename, kind, sha256 } = inspect(file);
  const title = (opts.title?.trim() || titleFromFilename(filename)).slice(0, 200);

  const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(documents).where(eq(documents.userId, userId));
  if (n >= config.MAX_DOCUMENTS_PER_USER) {
    throw new HttpError(400, "document_limit", `You can have up to ${config.MAX_DOCUMENTS_PER_USER} documents.`);
  }
  if (!opts.allowDuplicate) {
    const previous = await findLikelyPrevious(userId, filename, title);
    if (previous) {
      const err = new HttpError(409, "possible_new_version", `"${previous.title}" already exists. Is this a new version of it?`);
      Object.assign(err, { details: { documentId: previous.id, title: previous.title } });
      throw err;
    }
  }

  const documentId = randomUUID();
  const versionId = randomUUID();
  const storageKey = versionKey(userId, documentId, versionId, kind);
  await putFile(storageKey, file.buffer);
  try {
    await db.transaction(async (tx) => {
      await tx.insert(documents).values({ id: documentId, userId, title });
      await tx.insert(versions).values({
        id: versionId,
        documentId,
        userId,
        versionNumber: 1,
        filename,
        mimeType: MIME_BY_KIND[kind],
        sizeBytes: file.buffer.length,
        sha256,
        storageKey,
        stage: "Queued",
      });
    });
  } catch (err) {
    await deleteDocumentFiles(userId, documentId);
    throw err;
  }
  return getDocument(userId, documentId);
}

export async function addVersion(userId: string, documentId: string, file: Upload) {
  const doc = await getOwnedDocument(userId, documentId);
  const { filename, kind, sha256 } = inspect(file);
  const versionId = randomUUID();
  const storageKey = versionKey(userId, doc.id, versionId, kind);
  await putFile(storageKey, file.buffer);
  try {
    await db.transaction(async (tx) => {
      await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, doc.id)).for("update");
      const existing = await tx.select().from(versions).where(eq(versions.documentId, doc.id));
      const current = existing.find((v) => v.isCurrent);
      if (current?.sha256 === sha256) {
        throw new HttpError(409, "identical_version", "This file is identical to the current version.");
      }
      const next = Math.max(0, ...existing.map((v) => v.versionNumber)) + 1;
      await tx.insert(versions).values({
        id: versionId,
        documentId: doc.id,
        userId,
        versionNumber: next,
        filename,
        mimeType: MIME_BY_KIND[kind],
        sizeBytes: file.buffer.length,
        sha256,
        storageKey,
        stage: "Queued",
      });
    });
  } catch (err) {
    await deleteFile(storageKey);
    throw err;
  }
  return getDocument(userId, doc.id);
}

export async function retryVersion(userId: string, documentId: string, versionId: string) {
  const doc = await getOwnedDocument(userId, documentId);
  if (!UUID_RE.test(versionId)) throw notFound("Version");
  const [updated] = await db
    .update(versions)
    .set({ status: "pending", error: null, stage: "Queued", attempts: 0, lockedAt: null })
    .where(and(eq(versions.id, versionId), eq(versions.documentId, doc.id), eq(versions.userId, userId), eq(versions.status, "failed")))
    .returning({ id: versions.id });
  if (!updated) throw new HttpError(409, "not_failed", "Only failed uploads can be retried.");
  return getDocument(userId, doc.id);
}

/**
 * Hard delete: the file, every version, every chunk and embedding. Any answer that cited this
 * document is redacted (its text was derived from the document), and its citations are removed.
 */
export async function deleteDocument(userId: string, documentId: string) {
  const doc = await getOwnedDocument(userId, documentId);
  const redacted = await db.transaction(async (tx) => {
    const affected = await tx
      .selectDistinct({ id: citations.messageId })
      .from(citations)
      .where(and(eq(citations.documentId, doc.id), eq(citations.userId, userId)));
    const ids = affected.map((r) => r.id);
    if (ids.length) {
      await tx.delete(citations).where(inArray(citations.messageId, ids));
      await tx
        .update(messages)
        .set({ content: REDACTED_ANSWER, outcome: "source_deleted" })
        .where(and(inArray(messages.id, ids), eq(messages.userId, userId)));
    }
    await tx.delete(documents).where(and(eq(documents.id, doc.id), eq(documents.userId, userId)));
    return ids.length;
  });
  await deleteDocumentFiles(userId, doc.id);
  return { redactedAnswers: redacted };
}

export async function currentFile(userId: string, documentId: string) {
  const doc = await getOwnedDocument(userId, documentId);
  const v = await db.query.documentVersions.findFirst({
    where: and(eq(versions.documentId, doc.id), eq(versions.userId, userId), eq(versions.isCurrent, true)),
  });
  if (!v) throw notFound("File");
  return v;
}
