import { sql } from "drizzle-orm";
import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";
import { DOCUMENT_STATUSES } from "@docchat/shared";
import { EMBEDDING_DIMENSIONS } from "../config";

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const users = pgTable("users", {
  id: id(),
  name: text("name").notNull().default(""),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  createdAt: createdAt(),
});

/** A logical document. Its content lives in versions; only one version is current. */
export const documents = pgTable(
  "documents",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("documents_user_idx").on(t.userId)],
);

export const documentStatus = pgEnum("document_status", DOCUMENT_STATUSES);

export const documentVersions = pgTable(
  "document_versions",
  {
    id: id(),
    documentId: uuid("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    versionNumber: integer("version_number").notNull(),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    status: documentStatus("status").notNull().default("pending"),
    error: text("error"),
    pageCount: integer("page_count"),
    isCurrent: boolean("is_current").notNull().default(false),
    summary: text("summary"),
    suggestedQuestions: jsonb("suggested_questions").$type<string[]>(),
    warnings: jsonb("warnings").$type<string[]>(),
    /** Human-readable progress, e.g. "Reading pages 9-16 of 40". */
    stage: text("stage"),
    attempts: integer("attempts").notNull().default(0),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("document_versions_queue_idx").on(t.status, t.createdAt),
    uniqueIndex("document_versions_doc_version_uq").on(t.documentId, t.versionNumber),
    // At most one current version per document.
    uniqueIndex("document_versions_one_current_uq").on(t.documentId).where(sql`${t.isCurrent}`),
    index("document_versions_user_idx").on(t.userId),
  ],
);

/**
 * The uploaded file itself. Kept in Postgres (not on disk) so it is deleted in the same
 * transaction as everything derived from it, and so hosts with ephemeral disks work.
 */
export const versionFiles = pgTable("version_files", {
  versionId: uuid("version_id")
    .primaryKey()
    .references(() => documentVersions.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  data: bytea("data").notNull(),
});

export const chunks = pgTable(
  "chunks",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    documentId: uuid("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
    versionId: uuid("version_id").notNull().references(() => documentVersions.id, { onDelete: "cascade" }),
    chunkIndex: integer("chunk_index").notNull(),
    pageStart: integer("page_start"),
    pageEnd: integer("page_end"),
    heading: text("heading"),
    content: text("content").notNull(),
    tokenCount: integer("token_count").notNull(),
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }),
    tsv: tsvector("tsv").generatedAlwaysAs(sql`to_tsvector('english', coalesce(heading, '') || ' ' || content)`),
    createdAt: createdAt(),
  },
  (t) => [
    index("chunks_user_idx").on(t.userId),
    index("chunks_version_idx").on(t.versionId),
    index("chunks_embedding_hnsw").using("hnsw", t.embedding.op("vector_cosine_ops")),
    index("chunks_tsv_gin").using("gin", t.tsv),
  ],
);

export const chats = pgTable(
  "chats",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull().default("New chat"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("chats_user_idx").on(t.userId)],
);

export const messageRole = pgEnum("message_role", ["user", "assistant"]);

export const messages = pgTable(
  "messages",
  {
    id: id(),
    chatId: uuid("chat_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    role: messageRole("role").notNull(),
    content: text("content").notNull(),
    /** "answered" | "not_found" | "error" for assistant messages. */
    outcome: text("outcome"),
    createdAt: createdAt(),
  },
  (t) => [index("messages_chat_idx").on(t.chatId, t.createdAt)],
);

/**
 * A source cited by an assistant message. When the source document is deleted,
 * chunk/document ids become null and the quote is wiped, so nothing derived survives.
 */
export const citations = pgTable(
  "citations",
  {
    id: id(),
    messageId: uuid("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    marker: integer("marker").notNull(),
    chunkId: uuid("chunk_id").references(() => chunks.id, { onDelete: "set null" }),
    documentId: uuid("document_id").references(() => documents.id, { onDelete: "set null" }),
    documentTitle: text("document_title"),
    versionNumber: integer("version_number"),
    pageStart: integer("page_start"),
    pageEnd: integer("page_end"),
    section: text("section"),
    quote: text("quote"),
    sourceDeleted: boolean("source_deleted").notNull().default(false),
  },
  (t) => [index("citations_message_idx").on(t.messageId), index("citations_document_idx").on(t.documentId)],
);
