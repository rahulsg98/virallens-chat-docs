"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { ChatDTO, CitationDTO, DocumentDTO, MessageDTO, PublicUser } from "@docchat/shared";
import { FileSearch, FileText, LogOut, Menu, MessageSquarePlus, Quote, Trash2, X } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { ChatView } from "./chat-view";
import { DocumentsPanel } from "./documents-panel";
import { SourcePanel } from "./source-panel";
import { ToastProvider, cx, useToast } from "./ui";

export function Workspace() {
  return (
    <ToastProvider>
      <WorkspaceInner />
    </ToastProvider>
  );
}

type Pending = { question: string; stage: string; echoed: boolean };
type Active = { messageId: string; marker: number; citation: CitationDTO };

const chatFromUrl = () => (typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("chat"));
const setChatInUrl = (id: string | null) => window.history.replaceState(null, "", id ? `/?chat=${id}` : "/");

function WorkspaceInner() {
  const router = useRouter();
  const toast = useToast();
  const [user, setUser] = useState<PublicUser | null>(null);
  const [documents, setDocuments] = useState<DocumentDTO[]>([]);
  const [chats, setChats] = useState<ChatDTO[]>([]);
  const [chatId, setChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageDTO[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [scope, setScope] = useState<string[]>([]);
  const [active, setActive] = useState<Active | null>(null);
  const [tab, setTab] = useState<"documents" | "source">("documents");
  const [drawer, setDrawer] = useState<"chats" | "panel" | null>(null);

  const loadDocuments = useCallback(async () => setDocuments((await api.documents()).documents), []);
  const loadChats = useCallback(async () => setChats((await api.chats()).chats), []);
  const openChat = useCallback(async (id: string | null) => {
    setChatId(id);
    setActive(null);
    setChatInUrl(id);
    setDrawer(null);
    if (!id) return setMessages([]);
    try {
      setMessages((await api.chat(id)).messages);
    } catch {
      setChatId(null);
      setChatInUrl(null);
      setMessages([]);
    }
  }, []);

  useEffect(() => {
    api
      .me()
      .then(async ({ user }) => {
        setUser(user);
        await Promise.all([loadDocuments(), loadChats(), openChat(chatFromUrl())]);
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) router.replace("/login");
      });
  }, [router, loadDocuments, loadChats, openChat]);

  // Poll while anything is processing so status and progress stay current.
  const processing = documents.some((d) => d.pending && d.pending.status !== "failed");
  useEffect(() => {
    if (!processing) return;
    const t = setInterval(() => void loadDocuments(), 2000);
    return () => clearInterval(t);
  }, [processing, loadDocuments]);

  // When processing finishes, a new version may now be current: refresh citation status in the open chat.
  const wasProcessing = useRef(false);
  useEffect(() => {
    if (wasProcessing.current && !processing && chatId) {
      api.chat(chatId).then((r) => setMessages(r.messages), () => {});
    }
    wasProcessing.current = processing;
  }, [processing, chatId]);

  async function send(question: string, scopeOverride?: string[]) {
    if (pending) return;
    const docIds = scopeOverride ?? scope;
    setPending({ question, stage: "Sending", echoed: false });
    try {
      let id = chatId;
      if (!id) {
        const { chat } = await api.createChat();
        id = chat.id;
        setChatId(id);
        setChatInUrl(id);
        setMessages([]);
      }
      await api.ask(id, question, docIds.length ? docIds : undefined, (e) => {
        if (e.type === "user_message") {
          setMessages((m) => [...m, e.message]);
          setPending((p) => p && { ...p, echoed: true, stage: "Thinking" });
          void loadChats();
        } else if (e.type === "status") setPending((p) => p && { ...p, stage: e.stage });
        else if (e.type === "assistant_message") setMessages((m) => [...m, e.message]);
        else if (e.type === "error") toast(e.message, "error");
      });
      void loadChats();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Couldn't send your question. Check your connection.", "error");
    } finally {
      setPending(null);
    }
  }

  function askAbout(question: string, documentId: string) {
    setScope([documentId]);
    setDrawer(null);
    void openChat(null).then(() => send(question, [documentId]));
  }

  async function removeChat(id: string) {
    try {
      await api.deleteChat(id);
      if (id === chatId) await openChat(null);
      await loadChats();
    } catch {
      toast("Couldn't delete the chat", "error");
    }
  }

  async function documentsChanged() {
    await loadDocuments();
    if (chatId) setMessages((await api.chat(chatId).catch(() => ({ messages: [] as MessageDTO[] }))).messages);
  }

  function showCitation(messageId: string, c: CitationDTO) {
    setActive({ messageId, marker: c.marker, citation: c });
    setTab("source");
    if (window.matchMedia("(max-width: 1023px)").matches) setDrawer("panel");
  }

  async function logout() {
    await api.logout();
    router.replace("/login");
  }

  if (!user) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-zinc-500">
        <FileSearch className="mr-2 h-5 w-5 animate-pulse text-accent" /> Loading…
      </div>
    );
  }

  const chatsSidebar = (
    <div className="flex h-full flex-col">
      <div className="p-3">
        <button
          onClick={() => void openChat(null)}
          className="flex w-full items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm font-medium hover:bg-zinc-50"
        >
          <MessageSquarePlus className="h-4 w-4" /> New chat
        </button>
      </div>
      <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-3">
        {chats.length === 0 && <p className="px-3 py-2 text-xs text-zinc-500">Your chats will appear here.</p>}
        {chats.map((c) => (
          <div key={c.id} className={cx("group flex items-center rounded-lg", c.id === chatId ? "bg-zinc-200/70" : "hover:bg-zinc-100")}>
            <button onClick={() => void openChat(c.id)} className="min-w-0 flex-1 truncate px-3 py-2 text-left text-sm">
              {c.title}
            </button>
            <button
              onClick={() => void removeChat(c.id)}
              aria-label={`Delete chat ${c.title}`}
              className="mr-1 rounded p-1 text-zinc-400 opacity-0 hover:bg-zinc-200 hover:text-red-600 focus:opacity-100 group-hover:opacity-100"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </nav>
      <div className="flex items-center gap-2 border-t border-zinc-200 p-3 text-xs text-zinc-500">
        <span className="min-w-0 flex-1 truncate" title={user.email}>
          {user.name ? <span className="font-medium text-zinc-700">{user.name}</span> : user.email}
        </span>
        <button onClick={logout} className="flex items-center gap-1 rounded px-1.5 py-1 hover:bg-zinc-100 hover:text-zinc-800">
          <LogOut className="h-3.5 w-3.5" /> Log out
        </button>
      </div>
    </div>
  );

  const rightPanel = (
    <div className="flex h-full flex-col">
      <div className="flex gap-1 border-b border-zinc-200 px-3 pt-2">
        {(
          [
            ["documents", FileText, `Documents${documents.length ? ` (${documents.length})` : ""}`],
            ["source", Quote, "Source"],
          ] as const
        ).map(([key, Icon, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={cx(
              "-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm",
              tab === key ? "border-accent font-medium text-zinc-900" : "border-transparent text-zinc-500 hover:text-zinc-800",
            )}
          >
            <Icon className="h-4 w-4" /> {label}
          </button>
        ))}
        <button onClick={() => setDrawer(null)} className="ml-auto self-center rounded p-1 text-zinc-400 lg:hidden" aria-label="Close panel">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === "documents" ? (
          <DocumentsPanel documents={documents} onChange={documentsChanged} onAsk={askAbout} />
        ) : (
          <SourcePanel citation={active?.citation ?? null} />
        )}
      </div>
    </div>
  );

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-zinc-200 bg-white px-3">
        <button onClick={() => setDrawer("chats")} className="rounded p-1.5 text-zinc-500 hover:bg-zinc-100 lg:hidden" aria-label="Chats">
          <Menu className="h-5 w-5" />
        </button>
        <div className="flex items-center gap-2 font-semibold">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent text-white">
            <FileSearch className="h-4 w-4" />
          </span>
          DocChat
        </div>
        <span className="ml-2 hidden truncate text-sm text-zinc-500 sm:block">{chats.find((c) => c.id === chatId)?.title}</span>
        <button onClick={() => setDrawer("panel")} className="ml-auto flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm text-zinc-600 hover:bg-zinc-100 lg:hidden">
          <FileText className="h-4 w-4" /> Documents
        </button>
      </header>

      <div className="relative flex min-h-0 flex-1">
        <aside className="hidden w-64 shrink-0 border-r border-zinc-200 bg-zinc-50 lg:block">{chatsSidebar}</aside>
        <main className="min-w-0 flex-1">
          <ChatView
            messages={messages}
            pending={pending}
            documents={documents}
            scope={scope}
            onScopeChange={setScope}
            onSend={(q) => void send(q)}
            activeCitation={active}
            onCitation={showCitation}
          />
        </main>
        <aside className="hidden w-[24rem] shrink-0 border-l border-zinc-200 bg-white lg:block">{rightPanel}</aside>

        {drawer && (
          <div className="fixed inset-0 z-30 lg:hidden">
            <div className="absolute inset-0 bg-black/30" onClick={() => setDrawer(null)} />
            <div className={cx("absolute inset-y-0 w-[min(24rem,90%)] bg-white shadow-xl", drawer === "chats" ? "left-0" : "right-0")}>
              {drawer === "chats" ? chatsSidebar : rightPanel}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
