/** Small concurrency gate so we never flood the provider (free tiers have tight per-minute limits). */
export function createLimiter(max: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async function limit<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= max) await new Promise<void>((r) => queue.push(r));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}

export const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function statusOf(err: unknown): number | undefined {
  if (err && typeof err === "object" && "status" in err && typeof err.status === "number") return err.status;
  return undefined;
}

/** Gemini 429s carry a RetryInfo hint like "retryDelay":"23s". Respect it when present. */
export function hintedDelayMs(err: unknown): number | undefined {
  const m = /"retryDelay":\s*"(\d+(?:\.\d+)?)s"/.exec(String((err as Error)?.message ?? ""));
  return m ? Number(m[1]) * 1000 : undefined;
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  { attempts = 5, baseMs = 1500, maxWaitMs = 8_000, retrySlow = true, label = "AI call" } = {},
): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const status = statusOf(err);
      const retryable = status === undefined ? isNetworkError(err) : RETRYABLE.has(status);
      if (!retryable || i >= attempts) throw err;
      // A 504 or timeout means the model hung. Retrying the same model usually hangs again,
      // so callers with a fallback model pass retrySlow: false and move on instead.
      if (!retrySlow && (status === 504 || status === 408 || isTimeoutError(err))) throw err;
      // A long hint (e.g. a daily quota resetting in hours) means waiting won't help: let the caller fall back now.
      const hinted = hintedDelayMs(err);
      if (hinted !== undefined && hinted > maxWaitMs) throw err;
      const backoff = baseMs * 2 ** (i - 1) + Math.random() * 500;
      // Some 429s hint "0s": never retry faster than 1s, or we just burn the attempts.
      const wait = Math.min(Math.max(hinted ?? backoff, 1000), maxWaitMs);
      console.warn(`${label}: ${status ?? "network error"}, retry ${i}/${attempts - 1} in ${(wait / 1000).toFixed(1)}s`);
      await sleep(wait);
    }
  }
}

export function isTimeoutError(err: unknown) {
  return err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError" || /aborted|timed? ?out/i.test(err.message));
}

function isNetworkError(err: unknown) {
  const msg = String((err as Error)?.message ?? "");
  return /fetch failed|ECONNRESET|ETIMEDOUT|socket hang up/i.test(msg);
}
