export const DOCUMENT_STATUSES = ["pending", "processing", "ready", "failed"] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const ACCEPTED_EXTENSIONS = [".pdf", ".docx", ".txt", ".md", ".markdown"] as const;

export interface VersionDTO {
  id: string;
  versionNumber: number;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  status: DocumentStatus;
  stage: string | null;
  error: string | null;
  pageCount: number | null;
  isCurrent: boolean;
  summary: string | null;
  suggestedQuestions: string[];
  warnings: string[];
  createdAt: string;
  processedAt: string | null;
}

export interface DocumentDTO {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** The version answers come from. Null until the first version is ready. */
  current: VersionDTO | null;
  /** The newest upload, when it isn't the current one (still processing, or failed). */
  pending: VersionDTO | null;
  versions: VersionDTO[];
}

/** Returned with 409 when an upload looks like a new version of an existing document. */
export interface PossibleNewVersion {
  code: "possible_new_version";
  documentId: string;
  title: string;
}
