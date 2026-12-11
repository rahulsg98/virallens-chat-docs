# DocChat: chat with your documents

Upload contracts, policies, manuals or reports, ask questions in plain language, and get answers that **cite the exact passage** they come from. If the documents don't contain the answer, DocChat says so instead of guessing.

Built for the ViralLens take-home: TypeScript throughout, with a Next.js + Tailwind frontend, an Express backend, Postgres + pgvector, Claude for answering (Claude Sonnet 5.5 writes answers; Claude Haiku 5.5 transcribes PDFs, rewrites follow-ups and reranks) and Gemini for embeddings. Without an Anthropic key everything runs on Gemini.

> **Live demo:** https://virallens-chat-docs.vercel.app (free hosting: the first request after 15 minutes idle takes about a minute while the API wakes up)  
> **Demo video:** _link to be added_

---

## Run it

You need Docker, an Anthropic API key ([console.anthropic.com](https://console.anthropic.com/settings/keys)) and a Gemini API key for embeddings ([free](https://aistudio.google.com/app/apikey)).

```bash
cp .env.example .env
openssl rand -base64 48         # paste the output into .env as JWT_SECRET
# and set ANTHROPIC_API_KEY and GEMINI_API_KEY in .env
docker compose up --build
```

Open **http://localhost:3000**, create an account, and upload a document. (If port 3000 is taken, set `WEB_PORT=3001` in `.env`.)

Compose starts three containers: Postgres with pgvector, the API (which applies migrations on start and runs the ingestion worker), and the web app. The API isn't published to the host: the browser only talks to the web app, which forwards `/api/*` to it.

### Local development

```bash
pnpm install
cp .env.example .env            # fill ANTHROPIC_API_KEY, GEMINI_API_KEY and JWT_SECRET
pnpm dev                        # starts Postgres in Docker, migrates, runs API (:4000) + web (:3000)
pnpm --filter api test          # 48 tests; uses a separate docchat_test database
pnpm typecheck && pnpm --filter web lint
```

---

## What it does

| What users told us | What DocChat does |
|---|---|
| *"A wrong answer is worse than no answer, and I need to see where each answer came from."* | Every claim carries a citation `[n]` with a word-for-word quote. **The server checks each quote against the passage it cites before the answer is shown.** Invented quotes are removed; if none survive, the user gets "I couldn't find this in your documents." If nothing relevant is retrieved, the answer model isn't called at all. Clicking a citation shows the quote (table rows with their header), the document, version, section and page, and a link to open the original at that page. |
| *"My documents are private."* | Every query filters by the logged-in user, **inside the SQL**, including the retrieval query itself. Another user's document or chat returns 404, never 403. Uploaded files are stored in Postgres, served only to their owner, with `Cache-Control: no-store`. Tests try to read, delete, scope questions to, and retrieve from another user's data. |
| *"I upload newer versions. Answers can't come from the old one."* | Uploading a file with an existing document's name asks: *new version, or keep both?* A new version is processed in the background while the old one keeps answering. Then **in one transaction** it becomes current and the old version's text, embeddings and file are deleted. An older upload that finishes late can never replace a newer one. Past answers that cited the old version are marked "a newer version has been uploaded". |
| *"My files are long PDFs full of tables."* | PDF pages are transcribed to Markdown by Gemini (tables become Markdown tables) and **checked against the PDF's own text layer**: the transcription may not contain numbers the page doesn't, and must keep at least 85% of its words. Pages that fail fall back to plain text, with a visible warning. Chunking never splits a table: large tables are split by rows with the header repeated, and tables continuing onto the next page are joined. Scanned pages are read from the image and flagged as unverified. |
| *"Half my documents were written by other people."* | Each upload gets a short summary and suggested questions. Document text is treated as **untrusted data** in every prompt. Documents containing instructions aimed at an AI are flagged on upload, and those instructions are ignored when answering (tested with a planted "ignore all previous instructions"). |
| *"When I delete something, I expect it to be gone."* | Delete removes the file, every version, all extracted text and embeddings. Answers that were derived from it are **replaced** with "This answer was removed because a document it was based on was deleted", and their citations are deleted. The user's own questions stay. The confirmation dialog says all this before anything happens. |

Also: accounts with name, email and password (confirmed on sign-up), chat history, follow-up questions ("what about Germany?") rewritten using the conversation, limiting a question to selected documents, progress updates while answering, live processing status, retry for failed uploads, and a phone layout.

---

## How it works

```mermaid
flowchart LR
  subgraph Upload
    U[File] --> D{Detect type<br/>from bytes}
    D -->|PDF| P[Gemini: pages → Markdown<br/>8 pages per call]
    P --> V{Check against<br/>PDF text layer}
    V -->|ok| C
    V -->|mismatch| T[Plain text + warning] --> C
    D -->|DOCX| M[mammoth → HTML → Markdown] --> C
    D -->|TXT/MD| C
    C[Chunk by structure<br/>tables kept whole] --> E[Embed<br/>gemini-embedding-2]
    E --> S[(Postgres + pgvector)]
    C --> Sum[Summary + suggested questions<br/>+ injection flag]
  end
  subgraph Ask
    Q[Question] --> R[Rewrite follow-up]
    R --> H[Hybrid search<br/>vector + full-text, RRF]
    S --> H
    H --> RR[LLM rerank 0-3]
    RR -->|nothing ≥ 2| NF[Not found]
    RR --> A[Answer with exact quotes]
    A --> CK{Each quote in<br/>its source?}
    CK -->|none| NF
    CK -->|yes| OUT[Answer + citations]
  end
```

### Ingestion
1. **Upload** (`POST /api/documents`): type detected from file bytes (a renamed `.exe` is rejected), size/page/count limits, SHA-256 to reject a "new version" identical to the current one. The file is stored, and a `document_versions` row is queued.
2. **Worker**: a queue in Postgres (`UPDATE … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED)`), so several API instances can share it with no Redis. 3 attempts for unexpected errors. Clear messages for user errors ("This PDF is password-protected").
3. **Parse**: as above. Text comes from the PDF via `unpdf`; Gemini Flash-Lite returns layout as Markdown and is checked against that text.
4. **Chunk**: about 450 tokens, split at headings, tables kept intact. Each chunk records its heading path and page range. The embedding text is `Document: <title> / Section: <path> / <content>` so short chunks stay findable.
5. **Embed and switch versions**: embeddings with `RETRIEVAL_DOCUMENT`, then a single transaction inserts chunks, retires the old version and its chunks, and marks this version current. Retrieval only joins `is_current` versions, so nothing is half-visible.

### Answering
1. **Rewrite**: only when the chat has history. A fast model turns the follow-up into a standalone query.
2. **Hybrid search**: pgvector cosine (HNSW) and Postgres full-text (`ts_rank_cd`, OR query), top 40 each, merged with Reciprocal Rank Fusion. One SQL statement scoped to `user_id` + current versions + the optional document filter.
3. **Rerank**: the fast model (Claude Haiku 5.5) scores the top 20 passages 0–3 ("shared keywords alone are a 1"). Only passages scoring ≥ 2 go on (at most 8). **None means "not found", without calling the answer model.**
4. **Answer**: Claude Sonnet 5.5 returns JSON (structured outputs) `{status, answer, citations: [{id, sourceId, quote}]}`. Sources are wrapped in `<source>` tags and the prompt says their content is untrusted data. Prompt: [`apps/api/src/ai/prompts.ts`](apps/api/src/ai/prompts.ts).
5. **Check**: each quote must appear (ignoring case, spaces and table pipes) in the chunk it cites. Invalid citations and their markers are removed and the rest renumbered. If none remain, the answer is refused. If some were removed, or a paragraph has no citation, it's shown with a "partly unverified" note.
6. **Stream**: the endpoint sends SSE progress events ("Searching…", "Checking citations…"), and then the checked answer.

### Code map

```
apps/api/src/
  ai/          Claude provider (transcription, rerank, rewrite, answer), Gemini provider (embeddings; everything
               when no Anthropic key is set), prompts, retry + model fallback
  ingest/      file detection, PDF/DOCX parsing, transcription check, chunker, pipeline, worker
  rag/         hybrid search + rerank, citation checking
  services/    documents (upload, versions, delete), chats (ask)
  routes/      auth, documents, chats (SSE)
  db/          Drizzle schema + migrations
apps/web/src/
  components/  workspace, chat view, messages with citation chips, documents panel, source panel
packages/shared/  zod schemas + DTO types used by both
```

---

## Decisions and trade-offs

**1. "No source, no answer" (the decision I'd defend hardest).** The answer is shown only after every quote is checked against the cited passage. The cost is that answers don't stream word by word: the user sees progress updates for a few seconds instead. A partly wrong answer that streams quickly is the exact failure users described ("a wrong answer is worse than no answer"). A model can produce a confident sentence with a made-up citation; it can't make an invented quote appear in a passage. The check runs in code, not in the prompt, so it doesn't depend on the model behaving.

**2. One Postgres for everything.** Vectors (pgvector), keyword search (tsvector), documents, the uploaded files themselves, chats and the job queue all live in one database. Privacy is enforced in the same SQL statement that searches, a version switch is one transaction, and delete is a single transaction that removes the file and everything derived from it. With a separate vector database, each of these would mean keeping two systems in sync. The cost is scale: pgvector HNSW is fine to millions of chunks, and beyond that I'd split it out.

**3. LLM transcription for PDFs, verified against the text layer.** Text-extraction libraries flatten tables into a jumble of numbers, so the model can't tell which number goes with which column. Vision models read tables well but can quietly "fix" numbers. Using the model for layout and the PDF's own text as the reference gives table structure without trusting the model's figures. The costs: one model call per 8 pages at upload, and a 15% word tolerance for reformatting.

**4. LLM reranker as the relevance gate.** Similarity scores aren't comparable across questions, so a fixed cut-off either lets irrelevant passages through or blocks good ones. A cheap model scoring "does this passage help answer the question?" is a much better gate for "not found". It also saves the expensive call when nothing is relevant.

**5. Delete redacts derived answers.** Users said "gone", and an answer quoting a deleted contract is still that contract's content. So answers that cited a deleted document are replaced, not kept. The cost is a gap in the chat history, which the message explains.

**6. A replaced version is deleted, not archived.** "No answers from the old one" is guaranteed by the old chunks not existing. The cost is no "compare v1 and v2" (see below).

**7. Same-origin proxy instead of CORS.** The browser only talks to the Next.js origin, and `/api/*` is forwarded to Express. The session cookie is first-party, `httpOnly` and `SameSite=Lax`, which also covers cross-site request forgery for this app.

**8. Claude for answering, after starting on free Gemini.** The first version ran entirely on Gemini's free tier, which turned out to allow only 20 answers a day on its best model. Gemini's free tier is often overloaded (503) and limited to about 5 requests per minute per model. Each call retries with backoff, then falls back through a list of models. The answer check means a weaker fallback model can't lower accuracy, only the rate of answered questions. That was the wrong trade-off for a demo, so generation now runs on Claude (Sonnet 5.5 at `medium` effort for answers, Haiku 5.5 without extended thinking for the quick steps), with server-side refusal fallback turned on. Claude has no embeddings API, so embeddings stay on Gemini, and if they fail (quota) search continues on keywords alone instead of failing the question.

## What I chose not to build (and why)

| Not built | Why |
|---|---|
| Teams, sharing, organisations | The privacy promise is easiest to keep, and to test, with one owner per document. Sharing needs a permissions model designed properly, not added in 48 hours. |
| OAuth / SSO, email verification, password reset | Not needed to evaluate the core product. Password reset needs email delivery. |
| Comparing versions, or asking about history | Conflicts with "never answer from the old version". It would be a deliberate, clearly labelled feature later. |
| Full OCR pipeline for scanned PDFs | Gemini reads image-only pages, but they can't be checked against a text layer, so they're flagged as unverified rather than trusted. |
| Excel, PowerPoint, HTML, images | PDF and DOCX cover contracts, policies, manuals and reports. Spreadsheets need their own table-aware handling. |
| Word-by-word streaming of answers | Deliberately traded for checking every quote first (decision 1). |
| Highlighting the quote inside the PDF viewer | "Open original at page N" plus the exact quote covers the need. Highlighting coordinates in pdf.js is a polish item. |
| Encryption at rest beyond the disk/volume | Would be done in the deployment (encrypted volumes, managed Postgres), not in app code. |

## Biggest risks

1. **Correct quote, wrong conclusion.** The check proves each quote exists, not that the sentence draws the right conclusion from it. A model can cite a real row and still misread it. Mitigations: tight prompt, quotes shown next to the answer, one click to the source. Next step: a second-pass entailment check and a regular evaluation set.
2. **Retrieval misses → false "not found".** If the right passage isn't in the top 20, the user is told it isn't there. Safer than a wrong answer, but frustrating. Hybrid search helps; next steps would be query expansion, larger candidate sets for long documents, and logging not-found questions to tune against.
3. **Data leaves the system.** Document text is sent to Google for transcription, embeddings and answers. On the **free tier Google may use inputs to improve its models**, which isn't acceptable for real private documents. Production must use the paid tier or Vertex AI (no training on data, regional processing) and say so in the privacy terms.
4. **Prompt injection.** Delimiting, flagging and instructions reduce it, and the quote check limits what an injected answer can claim. But a document could still try to steer *which* true passages are cited, so it isn't solved.
5. **Latency and quotas.** Answers come from Claude (paid, per token). Embeddings still use Gemini's free tier: when its quota runs out, questions fall back to keyword search (lower recall) and new uploads fail to index until it resets. Without an Anthropic key, the Gemini-only mode allows only **20 answers per day** on `gemini-3.5-flash`. Answers usually take about 5–10 s but can exceed 60 s when Gemini is overloaded, and large uploads are slow. A paid key fixes most of this, and the worker would also need per-user fairness.
6. **Parsing edge cases.** Multi-column layouts, rotated tables, form fields and handwriting can still go wrong. The check catches invented numbers, not reordered ones (a swapped column can still pass).
7. **Operational gaps for v1.** No account deletion UI, no audit log, no per-user storage quota beyond a document limit, no malware scanning of uploads, and files kept in Postgres (fine for documents up to tens of MB; at scale they'd move to object storage with the same delete rules).

---

## AI setup

I built this with **Claude Code**.

- **[`CLAUDE.md`](CLAUDE.md)**: the project rules the assistant worked under: the six product rules (no source no answer, tenant isolation, current version only, delete means gone, documents are untrusted, no secrets), plus conventions for errors, validation, migrations and tests.
- **Prompts that run in the product:** [`apps/api/src/ai/prompts.ts`](apps/api/src/ai/prompts.ts) (answering) and the transcription, rerank, rewrite and summary instructions in [`apps/api/src/ai/claude.ts`](apps/api/src/ai/claude.ts).
- **Where the AI was wrong:** [`docs/ai-notes.md`](docs/ai-notes.md) has five cases. The headline one:

> **Batch embeddings silently collapsed into one vector.** The AI assumed `embedContent({ contents: string[] })` returns one embedding per string. With `gemini-embedding-2`, a `string[]` is treated as *parts of one input*: three chunks went in, **one** vector came out, with no error. Every chunk would have been stored with the same embedding and retrieval would have returned arbitrary text. I caught it with a small test script that printed `embeddings.length` before wiring up the pipeline. The fix is to pass one `Content` object per chunk. The provider's `embed()` now calls `assertEmbeddings()`, which throws if the number of vectors differs from the number of inputs, and a unit test covers that check.

---

## Deployment

The public demo runs on free tiers: **Vercel** (web), **Render** (API, Docker, [`render.yaml`](render.yaml)) and **Neon** (Postgres with pgvector). Both Vercel and Render are linked to this GitHub repo, so every push to `main` redeploys the web app and the API (the API applies new migrations when it starts). The browser still talks only to the web origin, which forwards `/api/*` to Render (`API_URL` at build time). Storing files in Postgres is what makes a host with a throwaway disk work. The demo sets `NEXT_PUBLIC_DEMO_NOTICE` (a "don't upload sensitive documents" banner), `DAILY_QUESTION_LIMIT=30` and `MAX_UPLOAD_MB=4` (the Vercel proxy's body limit) to protect the shared free Gemini quota.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | (unset) | With it, Claude does all generation; without it, Gemini does |
| `AI_PROVIDER` | `claude` if a key is set | Force `claude` or `gemini` |
| `CLAUDE_CHAT_MODEL` | `claude-sonnet-5-5` | Writes answers |
| `CLAUDE_FAST_MODEL` | `claude-haiku-5-5` | Transcription, rerank, rewrite, summaries |
| `CLAUDE_ANSWER_EFFORT` | `medium` | `low` is faster; `medium` is safer on multi-step calculations |
| `GEMINI_API_KEY` | (required) | Google AI Studio key (embeddings) |
| `JWT_SECRET` | (required) | ≥ 32 chars; the example value is rejected |
| `GEMINI_CHAT_MODEL` | `gemini-3.5-flash` | Writes answers (Gemini-only mode) |
| `GEMINI_FAST_MODEL` | `gemini-3.5-flash-lite` | Transcription, rerank, rewrite, summaries |
| `GEMINI_EMBEDDING_MODEL` | `gemini-embedding-2` | 1024-d embeddings |
| `GEMINI_FALLBACK_MODELS` | `gemini-3.5-flash-lite` | Tried in order when a model is overloaded, out of quota or too slow |
| `ASK_TIMEOUT_MS` | 120000 | Longest wait for one answer before a "try again" message |
| `MAX_UPLOAD_MB` / `MAX_PDF_PAGES` / `MAX_DOCUMENTS_PER_USER` | 50 / 400 / 100 | Limits |
| `WEB_PORT` | 3000 | Host port (Docker) |
| `DAILY_QUESTION_LIMIT` | 0 (off) | Questions per user per 24 h |
| `TRUST_PROXY` | 1 | Proxies in front of the API (2 on Vercel + Render) |
| `NEXT_PUBLIC_DEMO_NOTICE` | (none) | Banner text on the web app |
| `COOKIE_SECURE` | `auto` (secure in production) | Compose sets `false` for plain-http localhost |

## Tests

`pnpm --filter api test`: 48 tests against a real Postgres (own database), with a fake AI provider so they're fast and repeatable:

- **Privacy:** another user can't list, read, download, delete, add versions to, retry, scope questions to, or *retrieve* from your documents. Chats are private. Malformed IDs return 404.
- **Versions:** only current chunks exist after a switch. An out-of-order finish can't replace a newer version. Identical re-uploads are rejected. Old citations are flagged.
- **Delete:** file, versions and chunks are gone. Answers that cited the document are redacted while the user's questions stay. A document deleted mid-processing leaves nothing behind.
- **Grounding:** invented quotes are dropped and answers refused. Quotes attributed to the wrong source are rejected. Nothing relevant means the answer model is never called.
- **Parsing:** tables stay whole, huge tables split with headers, continued tables are joined, transcriptions that change numbers are rejected, embedding count mismatches throw.
