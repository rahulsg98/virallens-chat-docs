import { z } from "zod";

export const askSchema = z.object({
  content: z.string().trim().min(1, "Type a question").max(4000, "Questions can be up to 4000 characters"),
  /** Limit the search to these documents. Omit or empty for all documents. */
  documentIds: z.array(z.uuid()).max(100).optional(),
});
export type AskInput = z.infer<typeof askSchema>;

export type MessageOutcome = "answered" | "partial" | "not_found" | "no_documents" | "error" | "source_deleted";

export interface CitationDTO {
  marker: number;
  documentId: string | null;
  documentTitle: string | null;
  versionNumber: number | null;
  pageStart: number | null;
  pageEnd: number | null;
  /** Section heading path the quote comes from, e.g. "Policy > 2. Annual leave". */
  section: string | null;
  quote: string | null;
  /** current: from the version answers use now; old_version: since replaced; deleted: document gone. */
  sourceStatus: "current" | "old_version" | "deleted";
}

export interface MessageDTO {
  id: string;
  role: "user" | "assistant";
  content: string;
  outcome: MessageOutcome | null;
  createdAt: string;
  citations: CitationDTO[];
}

export interface ChatDTO {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

/** Server-sent events while a question is answered. */
export type AskEvent =
  | { type: "user_message"; message: MessageDTO }
  | { type: "status"; stage: string }
  | { type: "assistant_message"; message: MessageDTO }
  | { type: "error"; message: string };
