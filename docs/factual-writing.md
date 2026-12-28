# Factual writing

A gezel that writes for people states facts from evidence and cites it. It
does not fill gaps from memory. This page is the contract: which sessions
it covers, what the model is told, how evidence is numbered, what is checked
and where, and what the check cannot do.

Local models get names, dates and relationships wrong fluently. A person
asked a writer in Word for George Washington's family tree and got several
wrong details. The answer was well formed and read as certain. Asking for
care in the prompt does not fix that. What helps is three things together:
give the model the evidence, make it point at the evidence for every fact,
and check that pointer mechanically before the text goes anywhere it will be
trusted.

## Who writes in factual mode

`resolveFactualWriting` in
[core grounding/factual-writing.ts](../packages/core/src/grounding/factual-writing.ts)
decides it once per session build. The order:

1. **The gezel's explicit setting.** `factualWriting: true | false` in
   `gezel.md` always wins. A person sets it on the gezel's page with the
   **Sources** keys: "By role", "Always cite" or "Off". The API is
   `POST /api/gezels/:id/settings` `{ factualWriting }`, with `null` to
   follow the role again. "Always cite" (reason `override`) is also the only
   way to the strict write check: see [the evidence ledger](#the-evidence-ledger).
2. **Fiction work.** A session working a task that asks for a story, a
   poem, a fable or the like is not factual, whatever the role. `asksForFiction`
   reads the task's title and its book's main subject (else the first line
   of its description), and only a request that leads with the piece and says
   what it is about or for: "A story about ponies and unicorns" is fiction,
   "the story of the Roman Empire" and "Story points for the sprint" are not.
   A task whose contract asks for grounded claims stays factual.
3. **The role.** Researchers, reviewers and copywriters are covered by
   canonical role. So are titles that state facts for a living: writer,
   author, editor, journalist, reporter, historian, biographer, genealogist,
   librarian, archivist, Boekwachter, fact checker. Fiction is excluded by
   title (novelist, poet, screenwriter, Schrijfmaat). Invention is that job.
   A task whose contract asks for grounded claims turns it on for whoever
   holds the work.
4. **The surface.** Any session that can write into a person's open
   document (`doc_insert_text`, `doc_replace_selection`, `slide_insert`) is
   factual whatever the role. Today that means the Office and LibreOffice
   add-ins. It is where an invented date does the most harm and is the
   least likely to be checked.

Document panes also default to a writer. When the person has not picked a
gezel for the document, the Office pane and the LibreOffice sidebar choose
one the daemon reports as `writesFactually` (`GezelSummary.writesFactually`,
computed by the daemon so no client keeps its own copy of the role rules).
They prefer the project's crew, then anyone, and only then fall back to the
lead or the Meester.

Visitor sessions are never factual. They have no tools.

A factual session keeps its lookups. Cloud models normally lose
`wikipedia_search` / `wikipedia_read` on the theory that they read Wikipedia
in training. But a memory cannot be cited, so `computeToolAllowlist({
factualWriting: true })` keeps both tools on every tier. The prompt and
bridge surfaces get the same flag.

## What the model is told

One standing block, `## Facts and sources`, rendered by
`factualWritingGuidance` into the stable band of the system prompt after the
markdown guidance (`factualWriting` layer in `GEZEL_PROMPT_BREAKDOWN`). It is
imperative and short:

- Memory of exact names, dates, numbers, places and quotes is often wrong,
  even when it feels certain. Use the evidence the conversation holds:
  indexed context, a tool result, or what the person said.
- Cite the evidence number after each sentence that uses it: `[3]`. Never
  make a number up.
- The numbers exist only in the conversation. In a file it writes (an
  artifact, a workspace file, a task deliverable) the gezel names the source
  itself, or follows the citation format its craftbook step gives. Otherwise a
  `citationsResolve` gate would see numbers it cannot resolve, and so would
  a reader.
- Unsure of a specific detail? Look it up. The line names only the lookup
  tools the session actually has (`search`, `wikipedia_search`,
  `wikipedia_read`, `web_search`, `fetch_url`, `read_document`), and is
  left out when it has none.
- Widely known facts the model is sure of need no source. A specific detail
  it cannot check is left out rather than guessed, and a source is never
  invented.
- Do not ask the person for sources to state common knowledge, and do not
  tag each sentence as unverified.
- Keep the source's certainty.

The middle three lines are the loosening of 1.26339.116. Before it, the block
said "state a specific fact only when evidence shows it" and "ask the person
for a source", and a fresh install's first PowerPoint, with no project files,
no knowledge catalog and no web at Lockdown, dead-ended: the writer asked the
person for source files twice, wrote "(not independently verified)" on every
bullet including the cover, and the task paused on its citation checks.
Common knowledge is what such a deck is made of; the guard is against
invented specifics.

Providers that run their own tool loop (Copilot, the CLI providers) never
reach gezel's bridge, so nothing is numbered for them. Their block asks for
a named source after each fact instead.

## `[n]`, not URIs

Evidence numbers are short integers the runtime assigns. A small model
copies `[3]` reliably. It mangles a 90-character `knowledge://` URI, and
worse, it composes plausible ones. A number either exists in the session's
evidence list or it does not, so a made-up citation is detectable in
microseconds.

## The evidence ledger

[chat/evidence-ledger.ts](../packages/service/src/chat/evidence-ledger.ts)
holds one session's evidence:

- **Retrieval rows.** Each indexed-context excerpt injected with a turn gets
  a number. The row header reads `[7] [knowledge] knowledge://… — Title`, and
  the block header says to cite by that number
  (`retrieveProjectContext({ citeHit })`).
- **Evidence tool results.** A successful result from a tool in
  `EVIDENCE_TOOLS` gets a header line before the text the model sees:
  ``[4] Evidence from `wikipedia_read` — Wikipedia: George Washington. Cite
  facts from it as [4].`` It is applied in `McpBridge.callToolRich` through the
  session's `grounding` hooks, after the output cap, so the ledger holds
  exactly what the model saw. The batch readers (`read_files`,
  `read_artifacts`) count like their single-file twins, numbered once per
  file section. `query_table` and `describe_table` count too: a number the
  engine calculated is checked against the query's result, and the reply's
  source reads "Calculated from <table>" with the SQL beside what it
  returned (`GroundingEvidence.query`). Left out, a correct sum the engine
  produced read as "not found in any source". `calculate` and `run_sql` count
  on one condition: the figures must come from project files, or from numbers
  the session had already been shown. A number the model typed into its own
  code proves nothing, so it is taken out of the evidence, and a sum of such
  numbers is not evidence at all
  ([calculation-evidence.ts](../packages/service/src/chat/calculation-evidence.ts)).
  The source reads "Worked out from <file>", with the code beside it. A
  third-party server's tools
  count when their names read as lookups (`search_*`, `read_*`, `get_*`, `fetch_*`, … and nothing that
  writes), through `isEvidenceTool`; gezel's own tools count only from the
  list, so a model cannot ground a claim by reading back its own task notes.
- **Refusal remedies follow the source.** When the session's evidence so far
  came from a workspace reader, or the person's messages name source files,
  a refused write is sent back to `read_file` on those files rather than to
  `search`. Searching for text a writer already read cost the core synthesis
  scenarios 3-5x their wall-clock on 2026-10-05/06.
- **A file is named for a re-read only while part of it is unread.** The
  ledger keeps each reader's own account of what it returned: the batch
  readers' `1 OK <path> lines=1-283 totalLines=283 complete` status line,
  `read_file`'s `[read_file … complete]` header, and `read_artifact`'s
  `[lines 401-800 of 900. …]` footer, which it leaves off when it returned
  the whole file. A file counts as read in full when one read returned it
  whole or its ranged reads cover it end to end. A result the bridge cut to
  its output budget counts for nothing, and neither does a rerouted read or
  a reader that gives no account (`read_document`, `read_file` in raw mode),
  so those files are still named for a re-read. When every source file was
  read in full, the refusal says so and tells the writer to remove the
  details or mark them unverified and save again, with no read first: the
  files cannot hold what is missing. A pull-request reviewer holding all five
  of its patch records in full was sent back to `read_artifact` six times in
  one run for line numbers no diff states, while its step gate told it to
  write next and read nothing (docblocks PR #58, 2026-11-17). The local turn
  loop makes the difference mechanical: a refusal that names a next tool
  narrows the next request to that tool alone
  (`ConstrainedWriteRecovery.lookupPending`), and one that names none leaves
  the roster as it was.
- **What the person said.** All of the person's messages in the session
  count as evidence that needs no citation. Restating someone's own facts
  back to them is not invention. So do today's date, the gezel's and the
  project's names, the project's about and mission, and, for a session
  working a task, the task's title and its book's and steps' names
  (`setSessionGiven`). The task part holds even when the runtime started the
  session and the person never wrote in it: the step-finished reply quotes
  the title ("A story about ponies and unicorns" is complete.).

Numbers are session-wide and never restart. The same text from the same
place keeps its number. After a daemon restart the ledger is rebuilt from
the transcript's `grounding` records. Numbers issued before the restart stay
valid, but their text is gone, so a sentence citing one is reported `cited`
rather than checked.

## What is checked

[core grounding/citations.ts](../packages/core/src/grounding/citations.ts)
splits text into prose sentences, attaches each `[n]`, and extracts the
details a person could check: years, numbers (thousands separators and
spelled small numbers match), months, quotations of three words or more, and
capitalized names. Every detail must appear in the text of the evidence the
sentence cites. A quotation is normalized like the evidence (case, line
breaks, thousands separators), loses the writer's punctuation at its edges,
and matches piece by piece across an ellipsis. Only a well-formed thousands
separator is folded ("1,426" matches "1426"); a CSV row keeps its columns. A
year or number must also sit near its name (the rarest word of the name
nearest it in the sentence, so "(Allen, 2022) and (Dunn, 2023)" pairs each
year with its author), but only in a source that states both: a number taken from a different source is a
synthesis the check cannot judge, and acronyms and code identifiers ("UTC",
"PaymentGateway") are never the name a number belongs to. A number the
sentence works out from two of its own sourced numbers (a sum or difference)
counts as sourced, and so does today's date. A decimal also matches the same
quantity stated a thousandfold ("5.18 s" for 5180 ms), a name matches its
plural or possessive, a month or weekday matches an ISO date that falls in
or on it ("September" for `2026-09-01`), a day written beside its month
matches the ISO date ("July 9, 2026" or "9 July" for `2026-07-09`, bound to
the year when the sentence gives one), common technical acronyms (HTTP, UTC, API) are
vocabulary rather than names, and a name inside a file attribution
("(timeline.md, Notes)") never anchors a number.

A project that holds code (`projectHoldsCode`) leaves three things unchecked,
all set together through `EvidenceLedger.setCodeProject`:

- **Names** (`GroundOptions.names`). What a writer names there is an
  identifier or a path, which is already skipped as code, and Title Case is a
  label: a Test Coverage Review's `**Current State**:` and
  `**Schema Validation**:` were refused as unsourced names on every step
  (squisq/38, 2026-11-09).
- **Line locators** (`GroundOptions.lineLocators`). A number that says where
  code sits is not a fact a source states: `src/a.ts:42`, `src/a.ts:42-57`,
  "line 179", "new-side lines 884–886", a list of ranges after "lines", `L123`
  and a hunk header (`@@ -613,16 +631,92 @@`). A reviewer works these out by
  counting from a diff's hunk headers, so no evidence shows them.
- **Quotation-mark spans** (`GroundOptions.quotes`). Code a reviewer quotes
  sits in backticks, already skipped; what sits in quotation marks is the
  reviewer's own label or proposed wording ("is this dark", "watcher expired
  / no notice element ever matched").

Every other number, date and month is still checked there: a count ("a
32-line addition"), a version, a status code. Both of the last two were found
on one pull-request review, where nine line numbers and three of the
reviewer's own phrases refused its observations file (docblocks PR #58,
2026-11-17). Every other project checks all of them as before. The
`claimsGrounded` contract check does not read this switch.

Each sentence ends up as one of:

| Status | Meaning |
|---|---|
| `supported` | Every detail is in the cited evidence, or in the person's own words. |
| `unattributed` | Every detail is in *some* evidence, just not what the sentence cites, or it cites nothing. A citation slip, not an invention. |
| `uncited` | States details no evidence shows, and cites nothing. |
| `unsupported` | Cites evidence, but states details that neither it nor any other evidence shows. |
| `bad-citation` | Cites a number that is not in the evidence list. |
| `cited` / `non-factual` | Nothing checkable: connective prose, opinion. |

**By default a write is refused only for a citation that lies.** Before
`doc_insert_text`, `doc_replace_selection` or `slide_insert` is forwarded to
the app, and before a prose file is saved, the text is checked. In a session
that is factual by role, task or document surface, a write is refused once
when a sentence cites a number that is not in the evidence list
(`bad-citation`) or cites evidence that does not show what it says
(`unsupported`); the refusal tells the model to fix the citation or drop it
and keep the sentence. Uncited details are not refused: they are listed in
the reply's warning, so the person knows what to check, and the write goes
through. `EvidenceLedger.refuseMisusedEvidence` is that path.

**"Always cite" refuses invented facts too.** A gezel set to "Always cite"
(`factualWriting: true`, reason `override`; `ChatManager` calls
`EvidenceLedger.setStrict`) gets the strict check. A write is refused when a sentence states a
year, number, month or quotation no evidence shows, sets a year beside the
wrong person, or cites a number that is not in the evidence list. The refusal
names each sentence and the detail no evidence shows, and the model is told
to look it up, drop it, or say it is unverified. A sentence whose only
unsourced details are names does not refuse a write by itself, because
capitalized-word heuristics are the noisiest part of the check; three or more
such sentences still do. After one refusal of a target in one turn the next
attempt goes through: each refusal costs a whole rewrite, and the writer has
already seen every problem. Whatever goes through unsourced is listed in the
reply's warning, which names how many statements went into the document
unverified. A turn that can never write anything is worse than one the person
is told to check. Passing text has its `[n]` markers removed before it
reaches the document. Indentation and Markdown links are kept.

**Prose files are checked too.** `write_file`, `write_artifact` and
`write_document` of a `.md`, `.txt`, `.rst` or similar file get the same
check, default or strict. `[n]` numbers do not bind inside a file, so each fact is checked
against all the evidence, not just what a marker names. A file that cites
`[n]` gets a `## Sources` list at its foot that maps each number to its
title and link, unless it already lists its own sources. A reviewer's verdict
gets one too, so the review gate's line reader skips a Sources or References
section; before it did, the list's `[1] ledger.json` lines read as criteria
with no decision and paused a review that passed every criterion. Code and
data files are never checked. This exists because a writer asked to "write a paragraph
about Martha Washington's children" saved one from memory with four wrong
facts, and its chat reply was a single line naming the file.

A strict refusal names the session's lookup tools and the call to make next. Told
only to "look it up", Gemma 4 31B instead told the person it had no sources
and asked for some, with `wikipedia_search` on its roster. The one refusal
that names no next call is the one where every source file was already read
in full: there the next call is the write itself, with the unsupported
details removed or marked unverified.

**Clamps keep the lookups.** "Write a paragraph about…" reads to the runtime
as an immediate file write, and that clamp narrows a turn to `write_file`
alone. In a factual session, `resolveSessionToolSurface` puts the lookup
tools back after every message-shaped clamp and protects them from the
tier cap. Without that, the factual rule asks for research the turn cannot
do.

**Replies are annotated, not blocked.** Every factual-mode reply gets a
`ChatMessage.grounding` record: the numbered evidence it cites plus whatever
the turn added (with a 600-character excerpt each), the status counts, and up
to 20 problem sentences, worst first. In the chat the markers become links
and a Sources row lists the evidence and the unsourced statements (see
[ux.md](ux.md)). The record keeps the session's numbers, which the ledger
rebuilds from after a restart; the chat shows a reply's sources counted and
numbered from what that reply cites, so its first source reads [1].

**Apps run the same check.** The citation checker is published on its own as
`@bendyline/gezel/grounding`: model-free, dependency-free and small enough to
run on every draft. An app asks the SDK for numbered passages
(`knowledgeContext({ citations: 'numbered' })`) and checks the model's text
with `groundText()`. DocBlocks does this for Add content and Rewrite; see
[DocBlocks text AI with Gezel](handboek/technical/docblocks-text-ai-with-gezel.md).

## What the check cannot do

It checks the text, not the world:

- A model that copies a wrong date out of a wrong source passes.
- A wrong *relationship* between true names passes: "Lawrence was George's
  son" when the evidence names both men.
- A sentence with no checkable detail is never `supported`, only `cited`.
- A number the writer computed without showing its inputs ("a 10× longer
  timeout") appears in no source, so it reads as invented.
- A fact the source wraps across more than 160 characters from its name
  reads as detached. The window is what catches the right relative with the
  wrong year, so it stays tight.

The answer to these is not a bigger regex. It is a narrow model check of the
flagged sentences, kept for later and measured with the factuality bench
first.

## Measuring it

`pnpm --filter @bendyline/gezel-evals run factuality -- --home <dir> --gezel <id>`
([evals/src/bin/factuality.ts](../evals/src/bin/factuality.ts)) asks 20
family-history questions about George Washington. Each reply is graded claim
by claim against a fixed answer key
([washington.ts](../evals/src/factuality/washington.ts)). Only a
contradiction of the key counts as an error. A claim the key does not cover
is reported as unverified. Run it once per arm: a gezel with
`factualWriting: false` against the same gezel with it on.
