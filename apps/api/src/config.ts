import { resolve } from "node:path";
import dotenv from "dotenv";
import { z } from "zod";

// Load .env from the api folder or the repo root (whichever exists). Real env vars win.
dotenv.config({
  path: [resolve(process.cwd(), ".env"), resolve(process.cwd(), "../../.env")],
  quiet: true,
});

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().url(),
  JWT_SECRET: z
    .string()
    .min(32, "JWT_SECRET must be at least 32 characters")
    .refine((s) => !s.startsWith("change-me"), "JWT_SECRET is still the example value; generate one with: openssl rand -base64 48"),
  /** "auto" = secure cookies in production. Set "false" only for plain-http local runs. */
  COOKIE_SECURE: z.enum(["auto", "true", "false"]).default("auto"),
  // Render and similar hosts provide PORT.
  API_PORT: z.coerce.number().int().default(Number(process.env.PORT ?? 4000)),
  /** Number of proxies in front of the API (Vercel + Render = 2), so rate limits see the real client IP. */
  TRUST_PROXY: z.coerce.number().int().min(0).default(1),
  /** Questions per user per 24 h. 0 = unlimited. Protects a shared AI quota on public demos. */
  DAILY_QUESTION_LIMIT: z.coerce.number().int().min(0).default(0),
  WEB_ORIGIN: z.string().url().default("http://localhost:3000"),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(50),
  MAX_PDF_PAGES: z.coerce.number().int().positive().default(400),
  MAX_DOCUMENTS_PER_USER: z.coerce.number().int().positive().default(100),
  /** Set to "false" to skip background processing (tests drive the pipeline directly). */
  INGEST_WORKER: z.enum(["true", "false"]).default("true"),
  // Optional at boot so auth/tests run without a key; AI features check for it when called.
  GEMINI_API_KEY: z.string().trim().optional(),
  /** With a key set, Claude writes answers, reranks, rewrites and transcribes; Gemini only embeds. */
  ANTHROPIC_API_KEY: z.string().trim().optional(),
  AI_PROVIDER: z.enum(["claude", "gemini"]).optional(),
  CLAUDE_CHAT_MODEL: z.string().default("claude-sonnet-5-5"),
  CLAUDE_FAST_MODEL: z.string().default("claude-haiku-5-5"),
  /** How hard the answer model thinks: low is fastest; medium is safer on multi-step calculations. */
  CLAUDE_ANSWER_EFFORT: z.enum(["low", "medium", "high"]).default("medium"),
  GEMINI_CHAT_MODEL: z.string().default("gemini-3.5-flash"),
  GEMINI_FAST_MODEL: z.string().default("gemini-3.5-flash-lite"),
  GEMINI_EMBEDDING_MODEL: z.string().default("gemini-embedding-2"),
  /** Tried in order when a model is overloaded or rate-limited (comma-separated). */
  // gemini-2.5-flash is closed to new API keys, so it is not a default fallback.
  GEMINI_FALLBACK_MODELS: z.string().default("gemini-3.5-flash-lite"),
  /** Longest a user waits for one answer before getting a "try again" message. */
  ASK_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment configuration:");
  for (const issue of parsed.error.issues) console.error(`  ${issue.path.join(".")}: ${issue.message}`);
  process.exit(1);
}

export const config = parsed.data;
export const isProd = config.NODE_ENV === "production";
export const secureCookies = config.COOKIE_SECURE === "auto" ? isProd : config.COOKIE_SECURE === "true";

/** Fixed in the schema. Gemini embedding models are asked for 1024 dims via `outputDimensionality`. */
export const EMBEDDING_DIMENSIONS = 1024;
