import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { HttpError } from "../lib/errors";

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message } });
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
