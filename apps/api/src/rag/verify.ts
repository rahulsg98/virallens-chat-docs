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
      if (!valid.has(c.id)) valid.set(c.id, { source, quote });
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
