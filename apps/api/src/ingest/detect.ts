import { extname } from "node:path";
import { UserFacingError } from "../lib/errors";
import type { FileKind } from "./types";

export const MIME_BY_KIND: Record<FileKind, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
  md: "text/markdown",
};

export const kindFromMime = (mime: string): FileKind | undefined =>
  (Object.entries(MIME_BY_KIND) as [FileKind, string][]).find(([, m]) => m === mime)?.[0];

/** Decide the file type from its bytes (and extension for text), never from the client's Content-Type. */
export function detectKind(filename: string, data: Buffer): FileKind {
  const ext = extname(filename).toLowerCase();
  if (data.subarray(0, 1024).includes("%PDF-")) return "pdf";
  if (data.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
    if (ext === ".docx") return "docx";
    throw new UserFacingError("Only .docx Word files are supported (not other ZIP-based formats).");
  }
  if ([".txt", ".md", ".markdown"].includes(ext)) {
    if (data.includes(0)) throw new UserFacingError("This text file contains binary data.");
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(data);
    } catch {
      throw new UserFacingError("Text files must be UTF-8 encoded.");
    }
    return ext === ".txt" ? "txt" : "md";
  }
  if (ext === ".doc") throw new UserFacingError("Old .doc files aren't supported. Save it as .docx or PDF.");
  throw new UserFacingError("Unsupported file type. Upload a PDF, Word (.docx), text or markdown file.");
}

export function cleanFilename(name: string): string {
  // Multer gives latin1-decoded names; re-decode as UTF-8 so non-ASCII names survive.
  const utf8 = Buffer.from(name, "latin1").toString("utf8");
  const base = utf8.split(/[\\/]/).pop() ?? "document";
  return base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200) || "document";
}

export const titleFromFilename = (name: string) => name.replace(/\.[^.]+$/, "").trim() || name;
