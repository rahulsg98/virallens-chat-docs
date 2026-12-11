import { Router } from "express";
import multer from "multer";
import { rateLimit } from "express-rate-limit";
import { config } from "../config";
import { badRequest } from "../lib/errors";
import { getFile } from "../lib/storage";
import { requireUser, userIdOf } from "../middleware/auth";
import { kickWorker } from "../ingest/worker";
import {
  addVersion,
  createDocument,
  currentFile,
  deleteDocument,
  getDocument,
  listDocuments,
  retryVersion,
} from "../services/documents";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 5 },
}).single("file");

const uploadLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: config.NODE_ENV === "test" ? 1000 : 40,
  keyGenerator: (req) => userIdOf(req),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: { code: "rate_limited", message: "Too many uploads. Try again in a few minutes." } },
});

const requireFile = (file: Express.Multer.File | undefined) => {
  if (!file) throw badRequest("Attach a file in the 'file' field.");
  if (!file.size) throw badRequest("The file is empty.");
  return file;
};

export const documentsRouter = Router();
documentsRouter.use(requireUser);

documentsRouter.get("/", async (req, res) => {
  res.json({ documents: await listDocuments(userIdOf(req)) });
});

documentsRouter.post("/", uploadLimiter, upload, async (req, res) => {
  const file = requireFile(req.file);
  const doc = await createDocument(userIdOf(req), file, {
    title: typeof req.body?.title === "string" ? req.body.title : undefined,
    allowDuplicate: req.body?.asNew === "true",
  });
  kickWorker();
  res.status(201).json({ document: doc });
});

documentsRouter.get("/:id", async (req, res) => {
  res.json({ document: await getDocument(userIdOf(req), req.params.id) });
});

documentsRouter.post("/:id/versions", uploadLimiter, upload, async (req, res) => {
  const doc = await addVersion(userIdOf(req), String(req.params.id), requireFile(req.file));
  kickWorker();
  res.status(201).json({ document: doc });
});

documentsRouter.post("/:id/versions/:versionId/retry", async (req, res) => {
  const { id, versionId } = req.params as { id: string; versionId: string };
  const doc = await retryVersion(userIdOf(req), id, versionId);
  kickWorker();
  res.json({ document: doc });
});

documentsRouter.get("/:id/file", async (req, res) => {
  const v = await currentFile(userIdOf(req), req.params.id);
  const data = await getFile(v.storageKey);
  res.setHeader("Content-Type", v.mimeType);
  res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(v.filename)}`);
  res.setHeader("Cache-Control", "private, no-store");
  res.send(data);
});

documentsRouter.delete("/:id", async (req, res) => {
  res.json(await deleteDocument(userIdOf(req), req.params.id));
});
