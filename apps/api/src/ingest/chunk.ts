import type { ParsedPage } from "./types";

export interface ChunkDraft {
  content: string;
  /** Section path, e.g. "2. Annual leave entitlement". */
  heading: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  tokenCount: number;
}

interface Block {
  kind: "heading" | "table" | "text";
  text: string;
  level?: number;
  headingPath: string | null;
  pageStart: number | null;
  pageEnd: number | null;
}

const TARGET_CHARS = 1800; // ~450 tokens: small enough to be precise, big enough to keep context
const MAX_CHARS = 3200;
const MIN_SECTION_CHARS = 300;

export const estimateTokens = (s: string) => Math.ceil(s.length / 4);

const isTableLine = (l: string) => /^\s*\|.*\|\s*$/.test(l);
const isSeparator = (l: string) => /^\s*\|(\s*:?-{3,}:?\s*\|)+\s*$/.test(l);

/** Split markdown pages into structural blocks, tracking the heading path and page of each. */
function toBlocks(pages: ParsedPage[]): Block[] {
  const blocks: Block[] = [];
  const headings: string[] = [];
  const path = () => (headings.filter(Boolean).length ? headings.filter(Boolean).join(" > ") : null);

  for (const { page, markdown } of pages) {
    let buf: string[] = [];
    let bufKind: "table" | "text" | null = null;
    const flush = () => {
      const text = buf.join("\n").trim();
      if (text && bufKind) blocks.push({ kind: bufKind, text, headingPath: path(), pageStart: page, pageEnd: page });
      buf = [];
      bufKind = null;
    };

    for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
      const h = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (h) {
        flush();
        const level = h[1]!.length;
        headings.length = level;
        headings[level - 1] = h[2]!.trim();
        blocks.push({ kind: "heading", text: line.trim(), level, headingPath: path(), pageStart: page, pageEnd: page });
      } else if (isTableLine(line)) {
        if (bufKind !== "table") flush();
        bufKind = "table";
        buf.push(line.trim());
      } else if (!line.trim()) {
        if (bufKind === "text") flush();
      } else {
        if (bufKind === "table") flush();
        bufKind = "text";
        buf.push(line);
      }
    }
    flush();
  }
  return mergeContinuedTables(blocks);
}

/** A table that runs onto the next page arrives as a second, header-less table: join them. */
function mergeContinuedTables(blocks: Block[]): Block[] {
  const out: Block[] = [];
  for (const b of blocks) {
    const prev = out.at(-1);
    const lines = b.text.split("\n");
    const continues =
      prev?.kind === "table" && b.kind === "table" && prev.pageEnd !== b.pageStart && !isSeparator(lines[1] ?? "");
    if (continues && prev) {
      prev.text += "\n" + b.text;
      prev.pageEnd = b.pageEnd;
    } else out.push({ ...b });
  }
  return out;
}

/** Break an oversized block into pieces. Tables split by rows and repeat their header. */
function splitBlock(b: Block): Block[] {
  if (b.kind === "table") {
    const lines = b.text.split("\n");
    const hasHeader = isSeparator(lines[1] ?? "");
    const header = hasHeader ? lines.slice(0, 2) : [];
    const rows = hasHeader ? lines.slice(2) : lines;
    const pieces: Block[] = [];
    let cur: string[] = [];
    const headerLen = header.join("\n").length;
    for (const row of rows) {
      if (cur.length && headerLen + cur.join("\n").length + row.length > TARGET_CHARS) {
        pieces.push({ ...b, text: [...header, ...cur].join("\n") });
        cur = [];
      }
      cur.push(row);
    }
    if (cur.length) pieces.push({ ...b, text: [...header, ...cur].join("\n") });
    return pieces;
  }
  // Text: split on sentence boundaries, falling back to hard cuts for very long runs.
  const sentences = b.text.match(/[^.!?\n]+(?:[.!?]+|\n|$)\s*/g) ?? [b.text];
  const pieces: Block[] = [];
  let cur = "";
  for (const s of sentences) {
    if (cur && cur.length + s.length > TARGET_CHARS) {
      pieces.push({ ...b, text: cur.trim() });
      cur = "";
    }
    if (s.length > MAX_CHARS) {
      for (let i = 0; i < s.length; i += TARGET_CHARS) pieces.push({ ...b, text: s.slice(i, i + TARGET_CHARS).trim() });
    } else cur += s;
  }
  if (cur.trim()) pieces.push({ ...b, text: cur.trim() });
  return pieces;
}

export function chunkDocument(pages: ParsedPage[]): ChunkDraft[] {
  const chunks: ChunkDraft[] = [];
  let current: Block[] = [];
  const size = () => current.reduce((n, b) => n + b.text.length + 2, 0);

  const flush = () => {
    // Don't end a chunk on a heading: carry trailing headings into the next chunk.
    const carry: Block[] = [];
    while (current.at(-1)?.kind === "heading") carry.unshift(current.pop()!);
    if (current.length) {
      const content = current.map((b) => b.text).join("\n\n");
      const body = current.find((b) => b.kind !== "heading") ?? current[0]!;
      const pagesUsed = current.flatMap((b) => [b.pageStart, b.pageEnd]).filter((p): p is number => p !== null);
      chunks.push({
        content,
        heading: body.headingPath,
        pageStart: pagesUsed.length ? Math.min(...pagesUsed) : null,
        pageEnd: pagesUsed.length ? Math.max(...pagesUsed) : null,
        tokenCount: estimateTokens(content),
      });
    }
    current = carry;
  };

  for (const block of toBlocks(pages)) {
    if (block.kind === "heading" && (block.level ?? 9) <= 2 && size() >= MIN_SECTION_CHARS) flush();
    const pieces = block.text.length > MAX_CHARS ? splitBlock(block) : [block];
    for (const piece of pieces) {
      if (current.length && size() + piece.text.length > TARGET_CHARS) flush();
      current.push(piece);
    }
  }
  flush();
  // Leftover trailing headings have no body. Keep them only if they're all the document has.
  if (!chunks.length && current.length) {
    const content = current.map((b) => b.text).join("\n\n");
    chunks.push({
      content,
      heading: current[0]!.headingPath,
      pageStart: current[0]!.pageStart,
      pageEnd: current.at(-1)!.pageEnd,
      tokenCount: estimateTokens(content),
    });
  }
  return chunks;
}

/** Text sent to the embedding model: section context makes short chunks retrievable. */
export const embeddingText = (title: string, c: ChunkDraft) =>
  `Document: ${title}${c.heading ? `\nSection: ${c.heading}` : ""}\n\n${c.content}`;
