import { sql } from "drizzle-orm";
import pgvector from "pgvector";
import { ai } from "../ai";
import { db } from "../db/client";

export interface Candidate {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  versionNumber: number;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  content: string;
  /** Fused rank score (higher is better). */
  rrf: number;
  /** Reranker score 0-3, set after reranking. */
  score?: number;
}

const PER_METHOD = 40; // candidates from each of vector and keyword search
const RERANK_POOL = 20; // fused candidates sent to the reranker
const MAX_SOURCES = 8; // passages given to the answer model
const MIN_SCORE = 2; // reranker score needed to count as relevant
const RRF_K = 60;

/** Words for an OR keyword query. to_tsquery syntax is built only from [\p{L}\p{N}] runs, so input can't inject operators. */
function keywordQuery(text: string): string | null {
  const words = [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])].slice(0, 30);
  return words.length ? words.join(" | ") : null;
}

/**
 * Hybrid search over the user's CURRENT document versions only.
 * Ownership and currency are enforced in SQL, not in application code after the fact.
 */
export async function hybridSearch(userId: string, query: string, documentIds: string[] | null): Promise<Candidate[]> {
  const [vector] = await ai().embed([query], "query");
  const vec = pgvector.toSql(vector!);
  const kw = keywordQuery(query);
  const scope = documentIds?.length ? sql`AND c.document_id IN (${sql.join(documentIds.map((id) => sql`${id}::uuid`), sql`, `)})` : sql``;

  const rows = await db.execute<Omit<Candidate, "rrf"> & { rrf: string }>(sql`
    WITH eligible AS (
      SELECT c.id, c.embedding, c.tsv
      FROM chunks c
      JOIN document_versions v ON v.id = c.version_id AND v.is_current AND v.user_id = ${userId}
      WHERE c.user_id = ${userId} ${scope}
    ),
    semantic AS (
      SELECT id, row_number() OVER (ORDER BY embedding <=> ${vec}::vector) AS rank
      FROM eligible
      ORDER BY embedding <=> ${vec}::vector
      LIMIT ${PER_METHOD}
    ),
    keyword AS (
      SELECT id, row_number() OVER (ORDER BY ts_rank_cd(tsv, q) DESC) AS rank
      FROM eligible, to_tsquery('english', ${kw ?? ""}) q
      WHERE ${kw !== null} AND tsv @@ q
      ORDER BY ts_rank_cd(tsv, q) DESC
      LIMIT ${PER_METHOD}
    ),
    fused AS (
      SELECT id, sum(1.0 / (${RRF_K} + rank)) AS rrf
      FROM (SELECT * FROM semantic UNION ALL SELECT * FROM keyword) r
      GROUP BY id
    )
    SELECT c.id AS "chunkId", c.document_id AS "documentId", d.title AS "documentTitle",
           v.version_number AS "versionNumber", c.page_start AS "pageStart", c.page_end AS "pageEnd",
           c.heading, c.content, f.rrf
    FROM fused f
    JOIN chunks c ON c.id = f.id
    JOIN documents d ON d.id = c.document_id
    JOIN document_versions v ON v.id = c.version_id
    ORDER BY f.rrf DESC
    LIMIT ${RERANK_POOL}
  `);
  return rows.rows.map((r) => ({ ...r, rrf: Number(r.rrf) }));
}

/** Keep only passages the reranker judges useful. An empty result means "not in your documents". */
export async function rerank(question: string, candidates: Candidate[]): Promise<Candidate[]> {
  if (!candidates.length) return [];
  const scores = await ai().rerank(
    question,
    candidates.map((c, i) => ({
      id: i + 1,
      text: `[${c.documentTitle}${c.heading ? ` > ${c.heading}` : ""}]\n${c.content.slice(0, 1500)}`,
    })),
  );
  const byId = new Map(scores.map((s) => [s.id, s.score]));
  return candidates
    .map((c, i) => ({ ...c, score: byId.get(i + 1) ?? 0 }))
    .filter((c) => c.score >= MIN_SCORE)
    .sort((a, b) => b.score! - a.score! || b.rrf - a.rrf)
    .slice(0, MAX_SOURCES);
}
