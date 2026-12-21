# Retrieval and grounding

The shared library, factual writing, and what may be injected into a turn.

## The shared document library

Cross-project knowledge — mission, guidelines, policies, house style — lives in
the shared library, and **the library is a project**: a canonical `shared`
project whose `workingDir` IS the documents root. That is what gives it the
whole per-project stack (content index, office-doc shadow conversion,
embeddings + hybrid search, the fs watcher, idle enrichment) instead of a
second, thinner pipeline. The Documents area, `/api/documents/*`, and the
`*_document` MCP tools are a facade over it.

Rules that bite if you miss them:

- **Identify it with `isSharedLibraryProject(project)`, never by id.** A user
  project can own the `shared` id first; the library then takes a different one
  and records it in `config.sharedProjectId`. `Store.sharedProjectId()` resolves
  the live id.
- **Nothing gezel-derived may be written into the library folder.** It is the
  user's, and often cloud-synced: the index is forced home-side and conversions
  land in the shared project's `artifacts/shadow/`. Outside-in editing twins
  (`report.docx_files/`) are the deliberate exception — they are the user's
  editable copy.
- **It is not a jobsite.** No voorman, no meester check-ins, no review tier;
  the Boekwachter is its resident gezel and the AI-tier opt-in.
- Undeletable, unarchivable, not git-linkable; its location moves through
  Settings → Folders, and `workingDir` is derived on every boot.

Full contract — indexing rules, freshness, audit, cloud-sync limitations, and
the per-project `documents/` stance — in [docs/documents-library.md](../documents-library.md);
the decision and its alternatives in [ADR 0006](../decisions/0006-shared-library-project.md).

## Factual writing

A gezel that states facts for people cites its evidence and does not fill
gaps from memory. Factual mode is resolved per session by
`resolveFactualWriting` ([core grounding/factual-writing.ts](../../packages/core/src/grounding/factual-writing.ts)):
the gezel's `factualWriting` setting, else a fact-stating role (writer,
researcher, reviewer, journalist, historian, …; fiction excluded), else any
session that can write into a person's document (the Office and LibreOffice
`doc_insert_text` / `doc_replace_selection` / `slide_insert`). The session's
[EvidenceLedger](../../packages/service/src/chat/evidence-ledger.ts) numbers every
retrieval row and evidence-tool result as `[n]` (session-wide, through the
bridge's `grounding` hooks). By default it refuses a document or prose-file
write once only for a citation that lies (a number not in the evidence, or
evidence that does not show the detail) and lists uncited details in the
reply's warning; a gezel set to "Always cite" (`setStrict`) also has writes
refused for a name, date, number or quote no evidence shows. Common knowledge
needs no source, and a contract criterion of citation checks alone is
advisory unless it says `enforce: 'gate'`: a fresh install's first deck
dead-ended on facts it had nothing to cite from (2026-12-05). It also stamps
`ChatMessage.grounding` on each reply.
A project that holds code checks no names, line locators or quoted spans
(`setCodeProject`): names there are identifiers, already skipped as code, and
Title Case is a label; a line number is counted from a diff, not read in one;
a quoted span is the reviewer's own wording. A refusal sends a writer back to
a source file only while part of it is unread.
The check is literal and model-free ([core grounding/citations.ts](../../packages/core/src/grounding/citations.ts)):
it catches invention, not a wrong source copied faithfully. Never put this
guidance in about.md. It is runtime text, gated by role like the other
layers. Contract in [docs/factual-writing.md](../factual-writing.md).

## Rules from past failures

- **A keyword arm's `relevance` is derived from RANK, not from match quality — so the injection floor cannot be tuned to fix retrieval noise.** RRF scores a rank-0 hit at its arm weight (0.9–1.0) in [index-store.ts](../../packages/service/src/index-store/index-store.ts)'s `searchCode`, and `ftsRankRelevance(0)` is 0.6, against `INJECTION_MIN_RELEVANCE` floors of 0.18–0.29. The top rows of any arm that returned anything at all clear the floor unconditionally, and raising it just moves which rank survives. "Can you create a PowerPoint about France" injected a heading called "All About DocBlocks" at relevance 0.95 and `strong` tier whose only matched token was `about` — because the sentence reached FTS5 as `"can"* OR "create"* OR "powerpoint"* OR "about"* OR "france"*`, where `france` matched zero rows and the filler matched 25–66 each. Two defenses, and neither is the floor: `queryTerms` drops generic vocabulary before the query is built, and `isGrounded` ([project-retrieval.ts](../../packages/service/src/search/project-retrieval.ts)) requires a keyword hit to contain a term the user typed in the text it is about to inject. Vector hits are exempt by design — they share no words by nature and have their own cosine floor. If you add a corpus arm, label it `arm: 'vector' | 'fts'` or it is silently exempt from grounding. Knowledge catalogs are the stricter case: grounding is useless against an encyclopedia ("Olive Oil Times" grounds "What is 17 times 23?"), so an unjudged catalog hit is injected only when it is `vector`, and `vector` means it cleared its catalog's measured cosine floor in [knowledge/vector-floors.ts](../../packages/inference/src/knowledge/vector-floors.ts) — keyed by catalog, then embedding profile, because bge-small's genuine matches sit at 0.57 in project docs and 0.69 in the Handboek. A new catalog or embedder gets measured with `pnpm --filter @bendyline/gezel-evals run knowledge-calibration`, not guessed. The optional relevance model ([search/relevance-stage.ts](../../packages/inference/src/search/relevance-stage.ts), [ADR 0017](../decisions/0017-relevance-model.md)) is the one absolute score in retrieval: a candidate a *calibrated* model scored is kept or dropped on that score and skips the floor and grounding (a knowledge passage must reach `KNOWLEDGE_FILTER_MIN_RELEVANCE`, 0.5, on filter surfaces), and a model without thresholds may reorder but never drop. Its score maps to relevance in logit space between drop and strong; mapped linearly, every raw score from 3e-5 to 0.05 landed on 0.30–0.32. Off or cold must stay identical to no model — `relevance-stage.test.ts` pins it.
