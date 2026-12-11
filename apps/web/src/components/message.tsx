"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { CitationDTO, MessageDTO } from "@docchat/shared";
import { AlertTriangle, FileQuestion, Trash2, XCircle } from "lucide-react";
import { cx } from "./ui";

/** Turn [n] markers into links the markdown renderer hands to CitationChip. */
const linkMarkers = (text: string) => text.replace(/\[(\d+)\](?!\()/g, "[$1](#cite-$1)");

function CitationChip({ n, citation, active, onClick }: { n: number; citation?: CitationDTO; active: boolean; onClick: () => void }) {
  if (!citation) return <sup>[{n}]</sup>;
  return (
    <button
      onClick={onClick}
      title={citation.documentTitle ?? "Source"}
      className={cx(
        "mx-0.5 inline-flex h-5 min-w-5 -translate-y-px items-center justify-center rounded-md px-1 align-middle text-[11px] font-semibold transition-colors",
        active ? "bg-accent text-white" : "bg-accent-soft text-accent hover:bg-indigo-100",
        citation.sourceStatus !== "current" && !active && "bg-zinc-100 text-zinc-500",
      )}
    >
      {n}
    </button>
  );
}

const outcomeNote: Partial<Record<NonNullable<MessageDTO["outcome"]>, { icon: typeof AlertTriangle; text: string; tone: string }>> = {
  partial: {
    icon: AlertTriangle,
    text: "Part of this couldn't be backed by a quote from your documents. Check the cited sources before relying on it.",
    tone: "bg-amber-50 text-amber-800",
  },
};

export function Message({
  message,
  activeCitation,
  onCitation,
}: {
  message: MessageDTO;
  activeCitation: { messageId: string; marker: number } | null;
  onCitation: (c: CitationDTO) => void;
}) {
  if (message.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-zinc-900 px-4 py-2.5 text-sm text-white">{message.content}</div>
      </div>
    );
  }

  const byMarker = new Map(message.citations.map((c) => [c.marker, c]));
  const plain = message.outcome === "not_found" || message.outcome === "no_documents" || message.outcome === "error" || message.outcome === "source_deleted";
  const Icon = message.outcome === "error" ? XCircle : message.outcome === "source_deleted" ? Trash2 : FileQuestion;
  const note = message.outcome ? outcomeNote[message.outcome] : undefined;
  const oldSources = message.citations.some((c) => c.sourceStatus === "old_version");
  const deletedSources = message.citations.some((c) => c.sourceStatus === "deleted");

  if (plain) {
    return (
      <div className={cx("flex max-w-[85%] gap-2.5 rounded-2xl border px-4 py-3 text-sm",
        message.outcome === "error" ? "border-red-200 bg-red-50 text-red-800" : "border-zinc-200 bg-white text-zinc-600")}>
        <Icon className="mt-0.5 h-4 w-4 shrink-0" />
        <p>{message.content}</p>
      </div>
    );
  }

  return (
    <div className="max-w-[92%] space-y-2">
      <div className="prose-answer rounded-2xl rounded-bl-md border border-zinc-200 bg-white px-4 py-3 text-sm leading-relaxed text-zinc-800">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            a: ({ href, children }) => {
              const m = /^#cite-(\d+)$/.exec(href ?? "");
              if (m) {
                const n = Number(m[1]);
                const c = byMarker.get(n);
                return (
                  <CitationChip
                    n={n}
                    citation={c}
                    active={activeCitation?.messageId === message.id && activeCitation.marker === n}
                    onClick={() => c && onCitation(c)}
                  />
                );
              }
              return (
                <a href={href} target="_blank" rel="noreferrer" className="text-accent underline">
                  {children}
                </a>
              );
            },
          }}
        >
          {linkMarkers(message.content)}
        </ReactMarkdown>
        {message.citations.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5 border-t border-zinc-100 pt-2.5">
            {message.citations.map((c) => (
              <button
                key={c.marker}
                onClick={() => onCitation(c)}
                className={cx(
                  "flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-xs",
                  activeCitation?.messageId === message.id && activeCitation.marker === c.marker
                    ? "border-accent bg-accent-soft text-accent"
                    : "border-zinc-200 text-zinc-600 hover:bg-zinc-50",
                )}
              >
                <span className="font-semibold">{c.marker}</span>
                <span className="truncate">
                  {c.documentTitle ?? "Deleted document"}
                  {c.pageStart ? `, p. ${c.pageStart}${c.pageEnd && c.pageEnd !== c.pageStart ? `–${c.pageEnd}` : ""}` : ""}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
      {note && (
        <p className={cx("flex gap-2 rounded-lg px-3 py-2 text-xs", note.tone)}>
          <note.icon className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {note.text}
        </p>
      )}
      {oldSources && (
        <p className="flex gap-2 rounded-lg bg-zinc-100 px-3 py-2 text-xs text-zinc-600">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> A newer version of a cited document has been uploaded since this answer. Ask
          again to get an answer from the current version.
        </p>
      )}
      {deletedSources && (
        <p className="flex gap-2 rounded-lg bg-zinc-100 px-3 py-2 text-xs text-zinc-600">
          <Trash2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> A document cited here has been deleted.
        </p>
      )}
    </div>
  );
}
