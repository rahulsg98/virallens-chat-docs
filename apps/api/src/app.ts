import express from "express";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import { authRouter } from "./routes/auth";
import { documentsRouter } from "./routes/documents";
import { chatsRouter } from "./routes/chats";
import { errorHandler } from "./middleware/error";
import { config } from "./config";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.TRUST_PROXY);
  app.use(helmet());
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });
  app.use("/api/auth", authRouter);
  app.use("/api/documents", documentsRouter);
  app.use("/api/chats", chatsRouter);

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: { code: "not_found", message: "Route not found" } });
  });
  app.use(errorHandler);
  return app;
}
