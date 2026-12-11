/** Everything the app needs from an AI provider. Tests swap in a fake via setAi(). */
export interface AiProvider {
  /** One vector per input, in order. kind picks the retrieval task type. */
  embed(texts: string[], kind: "document" | "query", title?: string): Promise<number[][]>;
  /** Transcribe a (small) PDF into markdown, one string per page, in page order. */
  transcribePdf(pdf: Uint8Array, pageCount: number): Promise<string[]>;
  /** Summarise a document for the library view. Text is untrusted. */
  describeDocument(title: string, text: string): Promise<DocumentDescription>;
}

export interface DocumentDescription {
  summary: string;
  suggestedQuestions: string[];
  /** True when the document contains text that tries to instruct an AI system. */
  containsInstructionsToAi: boolean;
}

export class AiUnavailableError extends Error {}
