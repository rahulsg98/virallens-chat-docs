# AI notes

Places where the AI was wrong and how it was caught.

## 1. Batch embeddings silently collapsed into one vector

**What the AI did:** When it wrote the first embedding call, the AI assumed `ai.models.embedContent({ contents: string[] })` returns one embedding per string, which is how `gemini-embedding-001` and the OpenAI API behave.

**How we caught it:** A probe script embedded 3 strings and printed `embeddings.length`. With `gemini-embedding-2` it was **1**: the SDK treats a `string[]` as the parts of one multimodal input. Nothing errors. In the pipeline, every chunk of a document would have been stored with the same vector (or the insert would have mismatched), and retrieval would return arbitrary chunks.

**Fix:** pass `Content[]` (`{ role: "user", parts: [{ text }] }` per chunk), and the provider's `embed()` calls `assertEmbeddings()`, which throws if the number of vectors returned differs from the number of inputs. A unit test covers that check.

## 2. Ownership check placed after the response stream had started

**What the AI did:** In the chat endpoint, the check that "every document the question is scoped to belongs to you" was put inside the answering service, which runs *after* the SSE headers (`200 OK`) are written.

**How we caught it:** A privacy test asked Bob's question scoped to Alice's document and expected `404`. It got `200` with an error event. Nothing leaked (retrieval SQL filters by `user_id` anyway), but the API reported the wrong thing.

**Fix:** all ownership checks run in the route before `res.writeHead`. Rule added to CLAUDE.md: every user-data query filters by `user_id`, and the 404 is returned before any streaming.

## 3. Citation "section" taken from the wrong heading

**What the AI did:** It labelled each citation with the chunk's heading. A chunk can hold several small sections, and its heading is the *first* one.

**How we caught it:** Clicking a citation in the browser showed a hotel-allowance table under "Section: Flights".

**Fix:** `sectionFor()` finds the nearest heading above the quoted text inside the chunk. Unit-tested.

## 4. Tests and the dev server shared a database

**What the AI did:** It pointed the tests at the development database.

**How we caught it:** Reading the dev server log while testing the UI showed `ENOENT` ingestion errors for files that didn't exist. The dev server's background worker had claimed *test* uploads (it polls the shared queue) and looked for them in the dev storage folder.

**Fix:** tests run against their own `docchat_test` database, created and migrated by a Vitest global setup.

## 5. Trusting a provider's retry hint

**What the AI did:** The retry helper honoured Gemini's `RetryInfo` delay. On the free tier, 429s sometimes say `retryDelay: "0s"`, so all retries fired instantly and failed together.

**How we caught it:** In a live run every answer failed. The server log showed 503/429 responses with no gap between attempts.

**Fix:** waits are clamped to at least 1 s, each retry is logged, and generation falls back through a list of models when one is overloaded.
