import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { askSchema, type AskEvent } from "@docchat/shared";
import { config } from "../config";
import { requireUser, userIdOf } from "../middleware/auth";
import { ask, assertDailyQuota, assertOwnedDocuments, createChat, deleteChat, getMessages, getOwnedChat, listChats } from "../services/chats";

const askLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: config.NODE_ENV === "test" ? 1000 : 15,
  keyGenerator: (req) => userIdOf(req),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: { code: "rate_limited", message: "You're asking very quickly. Wait a moment and try again." } },
});

export const chatsRouter = Router();
chatsRouter.use(requireUser);

chatsRouter.get("/", async (req, res) => {
  res.json({ chats: await listChats(userIdOf(req)) });
});

chatsRouter.post("/", async (req, res) => {
  res.status(201).json({ chat: await createChat(userIdOf(req)) });
});

chatsRouter.get("/:id", async (req, res) => {
  const userId = userIdOf(req);
  const chat = await getOwnedChat(userId, req.params.id);
  res.json({ chat: { id: chat.id, title: chat.title }, messages: await getMessages(userId, chat.id) });
});

chatsRouter.delete("/:id", async (req, res) => {
  await deleteChat(userIdOf(req), req.params.id);
  res.status(204).end();
});

/** Ask a question. Responds with server-sent events (see AskEvent). */
chatsRouter.post("/:id/messages", askLimiter, async (req, res) => {
  const userId = userIdOf(req);
  const input = askSchema.parse(req.body);
  const chatId = String(req.params.id);
  // Ownership checks must happen before streaming starts, so they can return a real 404.
  await getOwnedChat(userId, chatId);
  if (input.documentIds?.length) await assertOwnedDocuments(userId, input.documentIds);
  await assertDailyQuota(userId);

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const emit = (e: AskEvent) => {
    if (!res.writableEnded) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  };
  const heartbeat = setInterval(() => !res.writableEnded && res.write(": keep-alive\n\n"), 15_000);
  try {
    await ask(userId, chatId, input, emit);
  } catch (err) {
    console.error(err);
    emit({ type: "error", message: "Something went wrong. Please try again." });
  } finally {
    clearInterval(heartbeat);
    res.end();
  }
});
