# AI notes

Places where the AI was wrong and how it was caught.

## 1. Batch embeddings silently collapsed into one vector

**What the AI did:** When it wrote the first embedding call, the AI assumed `ai.models.embedContent({ contents: string[] })` returns one embedding per string, which is how `gemini-embedding-001` and the OpenAI API behave.

**How we caught it:** A probe script embedded 3 strings and printed `embeddings.length`. With `gemini-embedding-2` it was **1**: the SDK treats a `string[]` as the parts of one multimodal input. Nothing errors. In the pipeline, every chunk of a document would have been stored with the same vector (or the insert would have mismatched), and retrieval would return arbitrary chunks.

**Fix:** pass `Content[]` (`{ role: "user", parts: [{ text }] }` per chunk), and `embedTexts()` now throws if the number of vectors returned differs from the number of inputs. A unit test covers that check.
