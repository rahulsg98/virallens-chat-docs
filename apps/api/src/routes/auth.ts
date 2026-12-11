import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { eq } from "drizzle-orm";
import { credentialsSchema, signupSchema, type PublicUser } from "@docchat/shared";
import { db, schema } from "../db/client";
import {
  SESSION_COOKIE,
  getDummyHash,
  hashPassword,
  sessionCookieOptions,
  signSession,
  verifyPassword,
} from "../lib/auth";
import { HttpError } from "../lib/errors";
import { requireUser, userIdOf } from "../middleware/auth";
import { config } from "../config";

const toPublicUser = (u: typeof schema.users.$inferSelect): PublicUser => ({
  id: u.id,
  name: u.name,
  email: u.email,
  createdAt: u.createdAt.toISOString(),
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: config.NODE_ENV === "test" ? 1000 : 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: { code: "rate_limited", message: "Too many attempts. Try again in a few minutes." } },
});

export const authRouter = Router();

authRouter.post("/signup", authLimiter, async (req, res) => {
  // Confirm-password is checked here too, so the API never relies on the form alone.
  const { name, email, password } = signupSchema.parse(req.body);
  const passwordHash = await hashPassword(password);
  const [user] = await db
    .insert(schema.users)
    .values({ name, email, passwordHash })
    .onConflictDoNothing({ target: schema.users.email })
    .returning();
  if (!user) throw new HttpError(409, "email_taken", "An account with this email already exists");
  res.cookie(SESSION_COOKIE, await signSession(user.id), sessionCookieOptions);
  res.status(201).json({ user: toPublicUser(user) });
});

authRouter.post("/login", authLimiter, async (req, res) => {
  const { email, password } = credentialsSchema.parse(req.body);
  const user = await db.query.users.findFirst({ where: eq(schema.users.email, email) });
  // Verify against a dummy hash when the user is missing so response time doesn't reveal which emails exist.
  const ok = await verifyPassword(user?.passwordHash ?? (await getDummyHash()), password);
  if (!user || !ok) throw new HttpError(401, "invalid_credentials", "Incorrect email or password");
  res.cookie(SESSION_COOKIE, await signSession(user.id), sessionCookieOptions);
  res.json({ user: toPublicUser(user) });
});

authRouter.post("/logout", (_req, res) => {
  const { maxAge: _maxAge, ...clearOptions } = sessionCookieOptions;
  res.clearCookie(SESSION_COOKIE, clearOptions);
  res.status(204).end();
});

authRouter.get("/me", requireUser, async (req, res) => {
  const user = await db.query.users.findFirst({ where: eq(schema.users.id, userIdOf(req)) });
  if (!user) throw new HttpError(401, "unauthorized", "Please log in");
  res.json({ user: toPublicUser(user) });
});
