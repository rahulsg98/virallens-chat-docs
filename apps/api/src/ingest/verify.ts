/**
 * Checks an AI transcription of a PDF page against the page's own text layer.
 * The model may reformat (markdown, tables) but must not invent or change content.
 */
const numbersIn = (s: string) => new Set((s.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/,/g, "")));
const wordsIn = (s: string) => (s.toLowerCase().match(/\p{L}{3,}/gu) ?? []);

export type VerifyResult =
  | { status: "verified" }
  | { status: "no_text_layer" }
  | { status: "mismatch"; reason: string };

export function verifyTranscription(textLayer: string, markdown: string): VerifyResult {
  const sourceWords = wordsIn(textLayer);
  if (sourceWords.length < 15) return { status: "no_text_layer" };

  const sourceNumbers = numbersIn(textLayer);
  for (const n of numbersIn(markdown)) {
    if (!sourceNumbers.has(n)) return { status: "mismatch", reason: `number "${n}" is not in the page text` };
  }

  const mdWords = new Set(wordsIn(markdown));
  const found = sourceWords.filter((w) => mdWords.has(w)).length;
  const recall = found / sourceWords.length;
  if (recall < 0.85) return { status: "mismatch", reason: `only ${Math.round(recall * 100)}% of the page text was kept` };

  return { status: "verified" };
}
