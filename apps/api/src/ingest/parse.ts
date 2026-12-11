import mammoth from "mammoth";
import TurndownService from "turndown";
import { tables } from "@joplin/turndown-plugin-gfm";
import { PDFDocument } from "pdf-lib";
import { extractText, getDocumentProxy } from "unpdf";
import { ai } from "../ai";
import { config } from "../config";
import { UserFacingError } from "../lib/errors";
import type { FileKind, ParsedDocument, ParsedPage, ProgressFn } from "./types";
import { verifyTranscription } from "./verify";

const PDF_BATCH_PAGES = 8;

export async function parseFile(kind: FileKind, data: Buffer, onProgress: ProgressFn): Promise<ParsedDocument> {
  switch (kind) {
    case "pdf":
      return parsePdf(data, onProgress);
    case "docx":
      return parseDocx(data);
    case "txt":
    case "md":
      return { pages: [{ page: null, markdown: data.toString("utf8") }], pageCount: null, warnings: [] };
  }
}

const formatPages = (pages: number[]) =>
  pages.length > 12 ? `${pages.slice(0, 12).join(", ")} and ${pages.length - 12} more` : pages.join(", ");

async function parsePdf(data: Buffer, onProgress: ProgressFn): Promise<ParsedDocument> {
  let textLayer: string[];
  let pageCount: number;
  try {
    const proxy = await getDocumentProxy(new Uint8Array(data));
    const res = await extractText(proxy, { mergePages: false });
    textLayer = res.text;
    pageCount = res.totalPages;
  } catch (err) {
    if (/password/i.test(String(err))) throw new UserFacingError("This PDF is password-protected. Remove the password and upload it again.");
    throw new UserFacingError("This file could not be read as a PDF. It may be damaged.");
  }
  if (pageCount > config.MAX_PDF_PAGES) {
    throw new UserFacingError(`This PDF has ${pageCount} pages; the limit is ${config.MAX_PDF_PAGES}.`);
  }

  const source = await PDFDocument.load(data, { ignoreEncryption: true });
  const plainFallback: number[] = []; // AI unavailable or batch malformed
  const mismatched: number[] = []; // AI output failed verification
  const ocrOnly: number[] = []; // no text layer; AI read the page image
  const pages: ParsedPage[] = [];

  for (let start = 0; start < pageCount; start += PDF_BATCH_PAGES) {
    const indices = Array.from({ length: Math.min(PDF_BATCH_PAGES, pageCount - start) }, (_, i) => start + i);
    await onProgress(`Reading pages ${start + 1}-${start + indices.length} of ${pageCount}`);

    let transcribed: string[] | null = null;
    try {
      const subset = await PDFDocument.create();
      for (const p of await subset.copyPages(source, indices)) subset.addPage(p);
      transcribed = await ai().transcribePdf(await subset.save(), indices.length);
      if (transcribed.length !== indices.length) transcribed = null;
    } catch (err) {
      console.warn(`PDF transcription failed for pages ${start + 1}-${start + indices.length}:`, (err as Error).message);
      transcribed = null;
    }

    indices.forEach((pageIndex, i) => {
      const page = pageIndex + 1;
      const text = textLayer[pageIndex] ?? "";
      const md = transcribed?.[i];
      if (md === undefined) {
        plainFallback.push(page);
        pages.push({ page, markdown: text });
        return;
      }
      const check = verifyTranscription(text, md);
      if (check.status === "verified") pages.push({ page, markdown: md });
      else if (check.status === "no_text_layer") {
        if (md.trim()) ocrOnly.push(page);
        pages.push({ page, markdown: md });
      } else {
        mismatched.push(page);
        pages.push({ page, markdown: text });
      }
    });
  }

  const warnings: string[] = [];
  if (plainFallback.length) warnings.push(`Page${plainFallback.length > 1 ? "s" : ""} ${formatPages(plainFallback)}: layout extraction was unavailable, so tables may have lost their structure.`);
  if (mismatched.length) warnings.push(`Page${mismatched.length > 1 ? "s" : ""} ${formatPages(mismatched)}: the table layout could not be verified against the page text, so plain text was used instead.`);
  if (ocrOnly.length) warnings.push(`Page${ocrOnly.length > 1 ? "s" : ""} ${formatPages(ocrOnly)} had no text layer (scanned?). Text was read from the image and may contain errors.`);

  const empty = pages.filter((p) => !p.markdown.trim()).map((p) => p.page!);
  if (empty.length === pageCount) throw new UserFacingError("No readable text was found in this PDF.");
  if (empty.length) warnings.push(`Page${empty.length > 1 ? "s" : ""} ${formatPages(empty)}: no readable text.`);

  return { pages, pageCount, warnings };
}

async function parseDocx(data: Buffer): Promise<ParsedDocument> {
  let html: string;
  try {
    html = (await mammoth.convertToHtml({ buffer: data })).value;
  } catch {
    throw new UserFacingError("This file could not be read as a Word document. It may be damaged.");
  }
  const turndown = new TurndownService({ headingStyle: "atx", bulletListMarker: "-", codeBlockStyle: "fenced" });
  turndown.use(tables);
  turndown.remove(["img"]);
  const markdown = turndown.turndown(html);
  if (!markdown.trim()) throw new UserFacingError("No readable text was found in this document.");
  return { pages: [{ page: null, markdown }], pageCount: null, warnings: [] };
}
