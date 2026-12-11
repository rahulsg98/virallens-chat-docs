import type { NextFunction, Request, Response } from "express";
import multer from "multer";
import { ZodError } from "zod";
import { config } from "../config";
import { HttpError, UserFacingError } from "../lib/errors";

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) {
    const details = (err as HttpError & { details?: unknown }).details;
    return res.status(err.status).json({ error: { code: err.code, message: err.message, ...(details ? { details } : {}) } });
  }
  if (err instanceof UserFacingError) {
    return res.status(415).json({ error: { code: "unsupported_file", message: err.message } });
  }
  if (err instanceof multer.MulterError) {
    const tooBig = err.code === "LIMIT_FILE_SIZE";
    return res.status(tooBig ? 413 : 400).json({
      error: {
        code: tooBig ? "file_too_large" : "bad_upload",
        message: tooBig ? `Files can be up to ${config.MAX_UPLOAD_MB} MB.` : "Upload one file in the 'file' field.",
      },
    });
  }
  if (err instanceof ZodError) {
    const message = err.issues[0]?.message ?? "Invalid request";
    return res.status(400).json({ error: { code: "validation_error", message, issues: err.issues } });
  }
  if (err && typeof err === "object" && "type" in err && err.type === "entity.parse.failed") {
    return res.status(400).json({ error: { code: "bad_request", message: "Malformed JSON body" } });
  }
  console.error(err);
  // Never leak internals (or document text) in error responses.
  return res.status(500).json({ error: { code: "internal_error", message: "Something went wrong" } });
}
