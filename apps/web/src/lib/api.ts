import type { AskEvent, ChatDTO, DocumentDTO, MessageDTO, PublicUser } from "@docchat/shared";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: Record<string, string>,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const isForm = init.body instanceof FormData;
  const res = await fetch(`/api${path}`, {
    ...init,
    credentials: "same-origin",
    headers: isForm || !init.body ? init.headers : { "Content-Type": "application/json", ...init.headers },
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const e = body?.error ?? {};
    throw new ApiError(res.status, e.code ?? "error", e.message ?? `Request failed (${res.status})`, e.details);
  }
  return body as T;
}

const json = (data: unknown) => JSON.stringify(data);

export const api = {
  me: () => request<{ user: PublicUser }>("/auth/me"),
  login: (email: string, password: string) => request<{ user: PublicUser }>("/auth/login", { method: "POST", body: json({ email, password }) }),
  signup: (email: string, password: string) => request<{ user: PublicUser }>("/auth/signup", { method: "POST", body: json({ email, password }) }),
  logout: () => request<void>("/auth/logout", { method: "POST" }),

  documents: () => request<{ documents: DocumentDTO[] }>("/documents"),
  upload: (file: File, opts: { asNew?: boolean } = {}) => {
    const form = new FormData();
    form.append("file", file);
    if (opts.asNew) form.append("asNew", "true");
    return request<{ document: DocumentDTO }>("/documents", { method: "POST", body: form });
  },
  uploadVersion: (documentId: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<{ document: DocumentDTO }>(`/documents/${documentId}/versions`, { method: "POST", body: form });
  },
  retry: (documentId: string, versionId: string) =>
    request<{ document: DocumentDTO }>(`/documents/${documentId}/versions/${versionId}/retry`, { method: "POST" }),
  deleteDocument: (id: string) => request<{ redactedAnswers: number }>(`/documents/${id}`, { method: "DELETE" }),
  fileUrl: (id: string, page?: number | null) => `/api/documents/${id}/file${page ? `#page=${page}` : ""}`,

  chats: () => request<{ chats: ChatDTO[] }>("/chats"),
  createChat: () => request<{ chat: ChatDTO }>("/chats", { method: "POST" }),
  chat: (id: string) => request<{ chat: { id: string; title: string }; messages: MessageDTO[] }>(`/chats/${id}`),
  deleteChat: (id: string) => request<void>(`/chats/${id}`, { method: "DELETE" }),

  /** Ask a question; calls onEvent for each server-sent event until the answer arrives. */
  async ask(chatId: string, content: string, documentIds: string[] | undefined, onEvent: (e: AskEvent) => void) {
    const res = await fetch(`/api/chats/${chatId}/messages`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: json({ content, documentIds }),
    });
    if (!res.ok || !res.body) {
      const e = (await res.json().catch(() => null))?.error ?? {};
      throw new ApiError(res.status, e.code ?? "error", e.message ?? "Could not send your question");
    }
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let idx;
      while ((idx = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const data = block.split("\n").find((l) => l.startsWith("data: "));
        if (data) onEvent(JSON.parse(data.slice(6)) as AskEvent);
      }
    }
  },
};
