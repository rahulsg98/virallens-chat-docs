import type { NextFunction, Request, Response } from "express";
import { eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import { SESSION_COOKIE, verifySession } from "../lib/auth";
import { unauthorized } from "../lib/errors";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

/** Rejects the request unless it carries a valid session for an existing user. */
export async function requireUser(req: Request, _res: Response, next: NextFunction) {
  const token: unknown = req.cookies?.[SESSION_COOKIE];
  if (typeof token !== "string") throw unauthorized();
  const userId = await verifySession(token);
  if (!userId) throw unauthorized();
  const user = await db.query.users.findFirst({ where: eq(schema.users.id, userId), columns: { id: true } });
  if (!user) throw unauthorized();
  req.userId = user.id;
  next();
}

/** The authenticated user's id. Only call inside routes behind requireUser. */
export function userIdOf(req: Request): string {
  if (!req.userId) throw unauthorized();
  return req.userId;
}
