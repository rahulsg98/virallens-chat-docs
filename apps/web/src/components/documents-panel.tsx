"use client";

import { useRef, useState, type DragEvent } from "react";
import type { DocumentDTO, VersionDTO } from "@docchat/shared";
import { AlertTriangle, ChevronDown, FileText, History, Loader2, RotateCw, Trash2, Upload, XCircle } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { formatBytes, formatDate } from "@/lib/format";
import { Button, Modal, buttonClass, cx, useToast } from "./ui";

const ACCEPT = ".pdf,.docx,.txt,.md,.markdown";

export function DocumentsPanel({
  documents,
  onChange,
  onAsk,
}: {
  documents: DocumentDTO[];
  onChange: () => Promise<void> | void;
  onAsk: (question: string, documentId: string) => void;
}) {
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [versionPrompt, setVersionPrompt] = useState<{ file: File; documentId: string; title: string } | null>(null);

  async function uploadOne(file: File, asNew = false) {
    setUploading((n) => n + 1);
    try {
      await api.upload(file, { asNew });
      await onChange();
    } catch (err) {
      if (err instanceof ApiError && err.code === "possible_new_version" && err.details) {
        setVersionPrompt({ file, documentId: err.details.documentId!, title: err.details.title! });
      } else toast(`${file.name}: ${err instanceof ApiError ? err.message : "upload failed"}`, "error");
    } finally {
      setUploading((n) => n - 1);
    }
  }

  async function uploadVersion(documentId: string, file: File) {
    setUploading((n) => n + 1);
    try {
      await api.uploadVersion(documentId, file);
      await onChange();
      toast("New version uploaded. Answers will use it as soon as it's processed.");
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Upload failed", "error");
    } finally {
      setUploading((n) => n - 1);
    }
  }

  const handleFiles = (files: FileList | null) => files && Array.from(files).forEach((f) => void uploadOne(f));
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    handleFiles(e.dataTransfer.files);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="p-4 pb-2">
        <div
          onDragOver={(e) => (e.preventDefault(), setDragging(true))}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          onClick={() => inputRef.current?.click()}
          className={cx(
            "flex cursor-pointer flex-col items-center gap-1 rounded-xl border-2 border-dashed px-4 py-5 text-center transition-colors",
            dragging ? "border-accent bg-accent-soft" : "border-zinc-300 hover:border-zinc-400 hover:bg-zinc-50",
          )}
        >
          {uploading ? <Loader2 className="h-5 w-5 animate-spin text-accent" /> : <Upload className="h-5 w-5 text-zinc-500" />}
          <p className="text-sm font-medium">{uploading ? "Uploading…" : "Drop files or click to upload"}</p>
          <p className="text-xs text-zinc-500">PDF, Word, text or markdown · up to 50 MB</p>
          <input ref={inputRef} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => (handleFiles(e.target.files), (e.target.value = ""))} />
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 pb-4">
        {documents.length === 0 && (
          <p className="px-2 py-6 text-center text-sm text-zinc-500">No documents yet. Upload one to start asking questions.</p>
        )}
        {documents.map((d) => (
          <DocumentCard key={d.id} doc={d} onChange={onChange} onAsk={onAsk} onNewVersion={(f) => uploadVersion(d.id, f)} />
        ))}
      </div>

      <Modal open={!!versionPrompt} onClose={() => setVersionPrompt(null)} title="Is this a new version?">
        {versionPrompt && (
          <>
            <p className="text-sm text-zinc-600">
              You already have <strong className="text-zinc-900">{versionPrompt.title}</strong>. If{" "}
              <strong className="text-zinc-900">{versionPrompt.file.name}</strong> replaces it, answers will come only from the new
              version once it’s processed.
            </p>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <Button
                onClick={() => {
                  const p = versionPrompt;
                  setVersionPrompt(null);
                  void uploadOne(p.file, true);
                }}
              >
                Keep both
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  const p = versionPrompt;
                  setVersionPrompt(null);
                  void uploadVersion(p.documentId, p.file);
                }}
              >
                Replace with new version
              </Button>
            </div>
          </>
        )}
      </Modal>
    </div>
  );
}

function StatusLine({ v }: { v: VersionDTO }) {
  if (v.status === "failed")
    return (
      <span className="flex items-center gap-1 text-red-700">
        <XCircle className="h-3.5 w-3.5 shrink-0" /> {v.error ?? "Processing failed"}
      </span>
    );
  if (v.status !== "ready")
    return (
      <span className="flex items-center gap-1 text-accent">
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" /> {v.stage ?? "Queued"}…
      </span>
    );
  return null;
}

function DocumentCard({
  doc,
  onChange,
  onAsk,
  onNewVersion,
}: {
  doc: DocumentDTO;
  onChange: () => Promise<void> | void;
  onAsk: (q: string, documentId: string) => void;
  onNewVersion: (f: File) => void;
}) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const versionInput = useRef<HTMLInputElement>(null);
  const shown = doc.current ?? doc.pending ?? doc.versions[0];
  const current = doc.current;

  async function remove() {
    setDeleting(true);
    try {
      const { redactedAnswers } = await api.deleteDocument(doc.id);
      setConfirmDelete(false);
      await onChange();
      toast(
        `Deleted "${doc.title}"${redactedAnswers ? ` and removed ${redactedAnswers} answer${redactedAnswers > 1 ? "s" : ""} based on it` : ""}.`,
      );
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Delete failed", "error");
    } finally {
      setDeleting(false);
    }
  }

  async function retry(v: VersionDTO) {
    try {
      await api.retry(doc.id, v.id);
      await onChange();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Retry failed", "error");
    }
  }

  return (
    <div className="rounded-xl border border-zinc-200 bg-white">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-start gap-3 p-3 text-left">
        <FileText className="mt-0.5 h-4 w-4 shrink-0 text-zinc-400" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="truncate text-sm font-medium">{doc.title}</p>
            {current && current.versionNumber > 1 && (
              <span className="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] font-medium text-zinc-600">v{current.versionNumber}</span>
            )}
            {current?.warnings.length ? <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-label="Has warnings" /> : null}
          </div>
          <div className="mt-0.5 text-xs text-zinc-500">
            {shown && <StatusLine v={shown} />}
            {current && (
              <span>
                {current.pageCount ? `${current.pageCount} page${current.pageCount > 1 ? "s" : ""} · ` : ""}
                {formatBytes(current.sizeBytes)} · {formatDate(current.processedAt ?? current.createdAt)}
              </span>
            )}
          </div>
          {doc.pending && doc.current && (
            <div className="mt-1 text-xs">
              <span className="text-zinc-500">New version v{doc.pending.versionNumber}: </span>
              <StatusLine v={doc.pending} />
              {doc.pending.status !== "failed" && (
                <span className="block text-zinc-500">Answers use v{doc.current.versionNumber} until it’s ready.</span>
              )}
            </div>
          )}
        </div>
        <ChevronDown className={cx("mt-0.5 h-4 w-4 shrink-0 text-zinc-400 transition-transform", open && "rotate-180")} />
      </button>

      {open && (
        <div className="space-y-3 border-t border-zinc-100 px-3 pb-3 pt-3 text-sm">
          {current?.summary && <p className="text-zinc-700">{current.summary}</p>}
          {current?.warnings.map((w) => (
            <p key={w} className="flex gap-2 rounded-lg bg-amber-50 px-2.5 py-2 text-xs text-amber-800">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {w}
            </p>
          ))}
          {current?.suggestedQuestions.length ? (
            <div>
              <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-zinc-500">Try asking</p>
              <div className="flex flex-col gap-1">
                {current.suggestedQuestions.map((q) => (
                  <button
                    key={q}
                    onClick={() => onAsk(q, doc.id)}
                    className="rounded-lg px-2 py-1.5 text-left text-xs text-accent hover:bg-accent-soft"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          {doc.versions.length > 1 && (
            <div>
              <p className="mb-1 flex items-center gap-1 text-xs font-medium uppercase tracking-wide text-zinc-500">
                <History className="h-3 w-3" /> Versions
              </p>
              <ul className="space-y-0.5 text-xs text-zinc-600">
                {doc.versions.map((v) => (
                  <li key={v.id} className="flex justify-between gap-2">
                    <span className="truncate">
                      v{v.versionNumber} · {v.filename}
                    </span>
                    <span className={cx("shrink-0", v.isCurrent && "font-medium text-emerald-700")}>
                      {v.isCurrent ? "in use" : v.status === "failed" ? "failed" : v.status === "ready" ? "replaced" : "processing"}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex flex-wrap gap-2 pt-1">
            {current && (
              <a href={api.fileUrl(doc.id)} target="_blank" rel="noreferrer" className={buttonClass()}>
                Open file
              </a>
            )}
            <Button onClick={() => versionInput.current?.click()}>
              <Upload className="h-3.5 w-3.5" /> New version
            </Button>
            {doc.versions.filter((v) => v.status === "failed").slice(0, 1).map((v) => (
              <Button key={v.id} onClick={() => retry(v)}>
                <RotateCw className="h-3.5 w-3.5" /> Retry
              </Button>
            ))}
            <Button variant="ghost" className="ml-auto text-red-600 hover:bg-red-50 hover:text-red-700" onClick={() => setConfirmDelete(true)}>
              <Trash2 className="h-3.5 w-3.5" /> Delete
            </Button>
            <input
              ref={versionInput}
              type="file"
              accept={ACCEPT}
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) onNewVersion(f);
              }}
            />
          </div>
        </div>
      )}

      <Modal open={confirmDelete} onClose={() => setConfirmDelete(false)} title={`Delete "${doc.title}"?`}>
        <p className="text-sm text-zinc-600">
          This permanently deletes the file and every version of it, and everything extracted from it. Answers that cited it will be
          removed from your chats. This can’t be undone.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={() => setConfirmDelete(false)}>Cancel</Button>
          <Button variant="danger" disabled={deleting} onClick={remove}>
            {deleting && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Delete permanently
          </Button>
        </div>
      </Modal>
    </div>
  );
}
