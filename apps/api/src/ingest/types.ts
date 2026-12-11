export type FileKind = "pdf" | "docx" | "txt" | "md";

/** One page of extracted markdown. page is null for formats without pages (DOCX, TXT). */
export interface ParsedPage {
  page: number | null;
  markdown: string;
}

export interface ParsedDocument {
  pages: ParsedPage[];
  pageCount: number | null;
  warnings: string[];
}

export type ProgressFn = (stage: string) => Promise<void> | void;
