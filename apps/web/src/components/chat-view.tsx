"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { CitationDTO, DocumentDTO, MessageDTO } from "@docchat/shared";
import { ArrowUp, Check, ChevronDown, FileSearch, Loader2 } from "lucide-react";
import { Message } from "./message";

export function ChatView({
  messages,
  pending,
  documents,
  scope,
  onScopeChange,
  onSend,
  activeCitation,
  onCitation,
}: {
  messages: MessageDTO[];
  pending: { question: string; stage: string; echoed: boolean } | null;
  documents: DocumentDTO[];
  scope: string[];
  onScopeChange: (ids: string[]) => void;
  onSend: (q: string) => void;
  activeCitation: { messageId: string; marker: number } | null;
  onCitation: (messageId: string, c: CitationDTO) => void;
}) {
  const [draft, setDraft] = useState("");
  const bottom = useRef<HTMLDivElement>(null);
  const ready = documents.filter((d) => d.current);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, pending?.stage]);

  function submit(e?: FormEvent) {
    e?.preventDefault();
    const q = draft.trim();
    if (!q || pending) return;
    setDraft("");
    onSend(q);
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const suggestions = ready.flatMap((d) => d.current!.suggestedQuestions.slice(0, 2)).slice(0, 4);

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-5 px-4 py-6">
          {messages.length === 0 && !pending && (
            <div className="flex flex-col items-center pt-16 text-center">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-soft text-accent">
                <FileSearch className="h-6 w-6" />
              </div>
              <h2 className="text-lg font-semibold">Ask your documents</h2>
              <p className="mt-1 max-w-md text-sm text-zinc-500">
                {ready.length
                  ? "Every answer cites the exact passage it comes from. If your documents don't say, you'll be told so instead of getting a guess."
                  : "Upload a document on the right to get started."}
              </p>
              {suggestions.length > 0 && (
                <div className="mt-6 grid w-full max-w-xl gap-2 sm:grid-cols-2">
                  {suggestions.map((q) => (
                    <button
                      key={q}
                      onClick={() => onSend(q)}
                      className="rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-left text-sm text-zinc-700 hover:border-accent hover:text-accent"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {messages.map((m) => (
            <Message key={m.id} message={m} activeCitation={activeCitation} onCitation={(c) => onCitation(m.id, c)} />
          ))}
          {pending && (
            <>
              {!pending.echoed && (
                <div className="flex justify-end">
                  <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-zinc-900 px-4 py-2.5 text-sm text-white">
                    {pending.question}
                  </div>
                </div>
              )}
              <div className="flex items-center gap-2 text-sm text-zinc-500">
                <Loader2 className="h-4 w-4 animate-spin text-accent" /> {pending.stage}…
              </div>
            </>
          )}
          <div ref={bottom} />
        </div>
      </div>

      <form onSubmit={submit} className="border-t border-zinc-200 bg-white/80 px-4 py-3 backdrop-blur">
        <div className="mx-auto max-w-3xl">
          <ScopePicker documents={ready} scope={scope} onChange={onScopeChange} />
          <div className="flex items-end gap-2 rounded-2xl border border-zinc-300 bg-white p-2 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/15">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKey}
              rows={1}
              maxLength={4000}
              placeholder={ready.length ? "Ask a question about your documents…" : "Upload a document first…"}
              className="max-h-40 min-h-[2.25rem] flex-1 resize-none bg-transparent px-2 py-1.5 text-sm outline-none field-sizing-content"
            />
            <button
              type="submit"
              disabled={!draft.trim() || !!pending}
              aria-label="Send"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent text-white disabled:opacity-40"
            >
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

function ScopePicker({ documents, scope, onChange }: { documents: DocumentDTO[]; scope: string[]; onChange: (ids: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  if (!documents.length) return null;
  const valid = scope.filter((id) => documents.some((d) => d.id === id));
  const label = valid.length === 0 ? `All documents (${documents.length})` : valid.length === 1 ? documents.find((d) => d.id === valid[0])!.title : `${valid.length} documents`;
  const toggle = (id: string) => onChange(valid.includes(id) ? valid.filter((x) => x !== id) : [...valid, id]);

  return (
    <div ref={ref} className="relative mb-2">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800">
        Searching: <span className="max-w-[16rem] truncate font-medium text-zinc-700">{label}</span>
        <ChevronDown className="h-3 w-3" />
      </button>
      {open && (
        <div className="absolute bottom-full left-0 z-20 mb-1 max-h-72 w-72 overflow-y-auto rounded-xl border border-zinc-200 bg-white p-1 shadow-lg">
          <button type="button" onClick={() => onChange([])} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-zinc-50">
            All documents {valid.length === 0 && <Check className="h-4 w-4 text-accent" />}
          </button>
          <div className="my-1 border-t border-zinc-100" />
          {documents.map((d) => (
            <button key={d.id} type="button" onClick={() => toggle(d.id)} className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-zinc-50">
              <span className="truncate">{d.title}</span>
              {valid.includes(d.id) && <Check className="h-4 w-4 shrink-0 text-accent" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
