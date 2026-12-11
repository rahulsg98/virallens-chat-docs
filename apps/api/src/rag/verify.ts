import type { AnswerDraft } from "../ai";
import type { Candidate } from "./retrieve";

export interface VerifiedCitation {
  marker: number;
  source: Candidate;
  quote: string;
}

export interface VerifiedAnswer {
  outcome: "answered" | "partial" | "not_found";
  answer: string;
  citations: VerifiedCitation[];
  droppedCitations: number;
}

/** Compare text ignoring case, whitespace, markdown table pipes and emphasis, and quote styles. */
export const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[|*_`#>]/g, " ")
    .replace(/-{3,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Keep only citations whose quote really appears in the cited source, renumber them 1..n
 * in order of appearance, and strip markers that no longer point anywhere.
 */
export function verifyAnswer(draft: AnswerDraft, sources: Candidate[]): VerifiedAnswer {
  if (draft.status === "not_found") {
    return { outcome: "not_found", answer: draft.answer, citations: [], droppedCitations: 0 };
  }

  const valid = new Map<number, { source: Candidate; quote: string }>();
  let dropped = 0;
  for (const c of draft.citations) {
    const source = sources[c.sourceId - 1];
    const quote = c.quote.trim();
    if (source && normalize(quote).length >= 3 && normalize(source.content).includes(normalize(quote))) {
      if (!valid.has(c.id)) valid.set(c.id, { source, quote: withTableHeader(source.content, quote) });
    } else dropped++;
  }

  // Renumber markers by first appearance; drop markers with no valid citation.
  const renumber = new Map<number, number>();
  const citations: VerifiedCitation[] = [];
  const answer = draft.answer
    .replace(/\[(\d+)\]/g, (_m, n: string) => {
      const id = Number(n);
      const hit = valid.get(id);
      if (!hit) return "";
      if (!renumber.has(id)) {
        renumber.set(id, citations.length + 1);
        citations.push({ marker: citations.length + 1, ...hit });
      }
      return `[${renumber.get(id)}]`;
    })
    .replace(/[ \t]+([.,;:!?])/g, "$1")
    .trim();

  if (!citations.length) {
    return {
      outcome: "not_found",
      answer: "I couldn't find a verifiable answer to this in your documents.",
      citations: [],
      droppedCitations: dropped,
    };
  }
  // A cited answer with some unsupported claims removed is still shown, but marked partial.
  const outcome = dropped > 0 || hasUncitedFactLines(answer) ? "partial" : "answered";
  return { outcome, answer, citations, droppedCitations: dropped };
}

/** Paragraphs/bullets with substantive text but no citation marker. */
function hasUncitedFactLines(answer: string): boolean {
  return answer
    .split(/\n+/)
    .map((l) => l.trim())
    .filter((l) => l && !/^\|?\s*-{3}/.test(l) && !l.startsWith("|") && !l.endsWith(":"))
    .some((l) => l.replace(/[^\p{L}\p{N}]/gu, "").length > 40 && !/\[\d+\]/.test(l));
}

/**
 * A quoted table row ("| Tier 1 | 220 | 70 |") is unreadable without its header. If the quote sits
 * inside a markdown table in the source, return the header, separator and the quoted rows, all
 * copied verbatim from the source so the quote stays verifiable.
 */
export function withTableHeader(sourceText: string, quote: string): string {
  const nq = normalize(quote);
  const lines = sourceText.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]!.trim().startsWith("|")) continue;
    let end = i;
    while (end + 1 < lines.length && lines[end + 1]!.trim().startsWith("|")) end++;
    const table = lines.slice(i, end + 1);
    i = end;
    const hasHeader = /^\s*\|(\s*:?-{3,}:?\s*\|)+\s*$/.test(table[1] ?? "");
    if (!hasHeader || !normalize(table.join("\n")).includes(nq)) continue;
    const rows = table.slice(2).filter((r) => {
      const nr = normalize(r);
      return nr && (nq.includes(nr) || nr.includes(nq));
    });
    if (!rows.length || nq.includes(normalize(table[0]!))) return quote;
    return [table[0]!, table[1]!, ...rows].map((l) => l.trim()).join("\n");
  }
  return quote;
}

/**
 * The section a quote comes from. A chunk can span several small sections, so use the nearest
 * heading above the quoted text inside the chunk, keeping the chunk's outer heading path.
 */
export function sectionFor(content: string, chunkHeading: string | null, quote: string): string | null {
  const lines = content.split("\n");
  const probe = normalize(quote.split("\n").find((l) => normalize(l) && !/^\s*\|?\s*:?-{3,}/.test(l)) ?? quote).slice(0, 40);
  const at = lines.findIndex((l) => probe && normalize(l).includes(probe));
  if (at < 0) return chunkHeading;
  for (let i = at; i >= 0; i--) {
    const h = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(lines[i]!);
    if (!h) continue;
    const level = h[1]!.length;
    const outer = (chunkHeading?.split(" > ") ?? []).slice(0, level - 1);
    return [...outer, h[2]!.trim()].join(" > ");
  }
  return chunkHeading;
}
