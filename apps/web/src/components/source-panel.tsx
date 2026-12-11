"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { CitationDTO } from "@docchat/shared";
import { AlertTriangle, ExternalLink, Quote } from "lucide-react";
import { api } from "@/lib/api";
import { pagesLabel } from "@/lib/format";
import { buttonClass } from "./ui";

export function SourcePanel({ citation }: { citation: CitationDTO | null }) {
  if (!citation) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-8 text-center text-sm text-zinc-500">
        <Quote className="mb-2 h-6 w-6 text-zinc-300" />
        Click a numbered citation in an answer to see the exact passage it comes from.
      </div>
    );
  }
  const pages = pagesLabel(citation.pageStart, citation.pageEnd);
  return (
    <div className="space-y-4 p-4">
      <div>
        <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Source {citation.marker}</p>
        <h3 className="mt-1 text-base font-semibold">{citation.documentTitle ?? "Deleted document"}</h3>
        <p className="mt-0.5 text-sm text-zinc-500">
          {[citation.versionNumber ? `Version ${citation.versionNumber}` : null, pages].filter(Boolean).join(" · ")}
        </p>
        {citation.section && <p className="mt-1 text-xs text-zinc-500">Section: {citation.section.split(" > ").join(" › ")}</p>}
      </div>

      {citation.sourceStatus === "old_version" && (
        <p className="flex gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          This quote is from version {citation.versionNumber}, which has been replaced. Ask again to get an answer from the current version.
        </p>
      )}

      {citation.quote?.trim().startsWith("|") ? (
        <div className="prose-answer overflow-x-auto rounded-xl border-l-4 border-accent bg-accent-soft px-4 py-2 text-sm text-zinc-800">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{citation.quote}</ReactMarkdown>
        </div>
      ) : citation.quote ? (
        <blockquote className="whitespace-pre-wrap rounded-xl border-l-4 border-accent bg-accent-soft px-4 py-3 text-sm leading-relaxed text-zinc-800">
          {citation.quote}
        </blockquote>
      ) : (
        <p className="text-sm text-zinc-500">The source of this citation has been deleted.</p>
      )}

      {citation.documentId && citation.sourceStatus === "current" && (
        <a href={api.fileUrl(citation.documentId, citation.pageStart)} target="_blank" rel="noreferrer" className={buttonClass()}>
          <ExternalLink className="h-3.5 w-3.5" /> Open original{citation.pageStart ? ` at page ${citation.pageStart}` : ""}
        </a>
      )}
      <p className="text-xs text-zinc-500">
        This quote was checked word for word against your document before the answer was shown.
      </p>
    </div>
  );
}
