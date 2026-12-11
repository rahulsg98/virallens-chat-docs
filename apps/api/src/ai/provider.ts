/** Everything the app needs from an AI provider. Tests swap in a fake via setAi(). */
export interface AiProvider {
  /** One vector per input, in order. kind picks the retrieval task type. */
  embed(texts: string[], kind: "document" | "query", title?: string): Promise<number[][]>;
  /** Transcribe a (small) PDF into markdown, one string per page, in page order. */
  transcribePdf(pdf: Uint8Array, pageCount: number): Promise<string[]>;
  /** Summarise a document for the library view. Text is untrusted. */
  describeDocument(title: string, text: string): Promise<DocumentDescription>;
  /** Turn a follow-up ("what about Germany?") into a standalone search query. */
  rewriteQuery(history: ChatTurn[], question: string): Promise<string>;
  /** Score how well each passage helps answer the question: 0 irrelevant .. 3 directly answers. */
  rerank(question: string, passages: { id: number; text: string }[]): Promise<{ id: number; score: number }[]>;
  /** Write an answer using only the numbered sources, citing exact quotes. */
  answer(question: string, sources: AnswerSource[]): Promise<AnswerDraft>;
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface AnswerSource {
  id: number;
  documentTitle: string;
  versionNumber: number;
  pages: string | null;
  section: string | null;
  text: string;
}

export interface AnswerDraft {
  status: "answered" | "not_found";
  /** Markdown. Each claim ends with markers like [1] that refer to citations[].id. */
  answer: string;
  citations: { id: number; sourceId: number; quote: string }[];
}

export interface DocumentDescription {
  summary: string;
  suggestedQuestions: string[];
  /** True when the document contains text that tries to instruct an AI system. */
  containsInstructionsToAi: boolean;
}

export class AiUnavailableError extends Error {}
