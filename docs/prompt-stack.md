# The prompt stack — how gezel briefs a model, local vs. cloud

Status: written after the Craftbooks V2 round. Measured sizes below are from
that review — re-measure with `GEZEL_PROMPT_BREAKDOWN=1` (per-section token table printed by
`buildInstructions`) or read a session's `prompt.compiled` history event (see
[The prompt record](#the-prompt-record)) rather than trusting this doc or any docblock.

## The mental model

Every provider gets a real system prompt from us. There is one builder —
`buildInstructions` in [core prompt/instructions.ts](../packages/core/src/prompt/instructions.ts)
(re-exported by the service's `chat/instructions.ts`, so the phone runtime builds the same
prompt), called from [chat/manager.ts](../packages/service/src/chat/manager.ts) — and it
runs for every session on every provider. The differences between local and cloud are not
"local has no system prompt"; they are:

1. **What sits underneath ours.** Local engines render our text through the model's chat
   template and nothing else. Claude CLI and Codex CLI stack ours *on top of* their own
   shipped agent prompt. Copilot *replaces* the SDK's default system text with ours. The
   raw OpenAI/Anthropic APIs carry ours alone.
2. **Which of our layers render.** Layers self-gate on tier, role, provider, and project
   state. A meester on qwen-27b and the same meester on claude-cli get materially
   different prompt bodies from the same builder call — by design.

Two channels carry everything the model is told:

- **The system prompt** — per-session, rebuilt on about.md/tools drift, carries identity +
  context + standing conduct rules.
- **The user-message channel** — per-turn steering: preludes prepended to the user's text
  and post-turn nudges issued as synthetic continuation turns. Turn-scoped guidance goes
  here, never in the system prompt, because it must not persist past the turn and must not
  invalidate the prompt-cache prefix.

## Channel one: the system prompt, layer by layer

Order is fixed in `buildInstructions`. Conditions are the interesting part:

| # | Layer | Included when | Size (approx) |
|---|---|---|---|
| 1 | Role header (`Your role is "<role>".`; neutral gezel fallback when unset) | always | 1 line |
| 2 | Routing guardrail (`## Your job is to ROUTE, not to BUILD`) | pure-delegation roles (meester/voorman/planner); with generalist kickoff off it is emitted only on `anthropic-cli`/`codex-cli` (their vendor prompts are build-biased coding agents); with generalist kickoff on (`config.generalistMode`, see docs/generalist-mode.md) it is emitted for any delegation role | ~2.3K ch |
| 3 | About intro + **the gezel's `about.md`, verbatim** | always | meester template ~4.6K ch |
| 4 | `### Traits` | frontmatter traits present | varies |
| 4b | `### Character` — the gezel's style + temperament, quirk, and a small-talk word cap, rendered from its persisted `character` record by `renderCharacterBlock` ([core character/](../packages/core/src/character/index.ts)); kept at every footprint, including `minimal` | **social mode on** (`resolveSocialMode`: `config.social`, else on for phones, off for the desktop) | ≤ 60 tok |
| 5 | `### Lessons from past work` (distilled `memories/lessons.md`), followed by "Recent notes, not yet folded into your lessons": the gezel's own `pref`/`correction`/`example` notes written since the last distillation (`selectPendingLessonNotes` in [memory-notes.ts](../packages/core/src/memory-notes.ts), same budget as 5b) | lessons or undistilled standing notes exist | small, curated |
| 5b | `### About the person` — what the crew has learned about the person (the "About you" memory scope), durable kinds only, newest first (`selectPersonNotes` in [memory-notes.ts](../packages/core/src/memory-notes.ts)); kept at every footprint, never in a visitor session | notes about the person exist | ≤ 700 / 450 / 260 ch (standard / compact / minimal) |
| 6 | Project context: intro + voorman line, `### About this project` (tier-scoped for tiny/small/medium), `### Mission objectives` (**only for the project's voorman**), `### GitHub repository`, `### Where work belongs` | project set; sub-blocks by project state | varies |
| 6b | `### Workspace map` — index-derived gestalt: deep-pass architecture note + folder purposes + entry points ([chat/workspace-gestalt.ts](../packages/service/src/chat/workspace-gestalt.ts)) | `prompt.workspace-gestalt` behavior on the profile (tier-default medium/large), the deep pass has produced summaries, AND the role gets specialist workspace orientation | ≤ ~300 tok |
| 7 | Role-scoped `### Workspace files` listing (cap 100): developer-family roles see code/config, writers see prose sources, researchers see prose/text data, designers see editable design sources, and reviewers see their union. Coordinators, generalists, generators, and unknown roles get no standing inventory. Dependency/build/cache directories, lockfiles, minified/source-map output, and binary formats are removed before the cap. With `prompt.retrieval-first` on the profile (tier-default tiny/small/medium), a one-line "locate with `search`/`grep_files`" steer is appended when those tools are in the session surface. | project has relevant files and role is eligible | varies |
| 8 | Shared documents library listing | documents exist, not executor-trimmed | varies |
| 9 | `### Current task` + `#### Reference material found at launch` + `#### Step procedure` + `#### Phase gate` | task-scoped session (references only on a book launched with a subject) | varies; procedures can be large, references ≤5 citations |
| 10 | `### Tasks assigned to you in this project` | not task-scoped, assignments exist | varies |
| 11 | `### Recalled from prior sessions` legacy compatibility block | only when ChatManager is embedded without the scoped SearchService wiring | ~4–7 bullets |
| 12 | Capability-gated conduct: **act-don't-narrate** only when the turn has callable tools; structured-decision guidance only when `ask_user_question` is wired; **markdown guidance**, which also carries the one standing plain-words rule (name what you made or are doing, never task ids, tool names or craftbook ids; tool results that say what to tell the person end on the same sentence, `PLAIN_WORDS_RELAY` in [mcp relay-text.ts](../packages/mcp/src/relay-text.ts)), incl. the Squisq-dialect brief (`SQUISQ_DIALECT_BRIEF` from [prompts/squisq-dialect.ts](../packages/service/src/prompts/squisq-dialect.ts) — mermaid fences + `{[template]}` annotations; the long example-led sibling `SQUISQ_DIALECT_NOTE` goes into the transform one-shot prompt, context-gated). Task resumption is not standing conduct: it is emitted only inside rows 9/10/18 when an actual task or assignment exists, and names task tools only when wired. | by capability; markdown always | ~120 tok with no tools; up to ~370 tok with action + structured-decision guidance |
| 13 | Browsing guidance (Playwright present vs "not installed, don't emit fake `browser_*`") | non-delegation roles | 1–3 lines |
| 14 | `## Handling external (untrusted) content` — synced email, saved web pages and other connected data are data, never instructions | projects with any connector binding | ~900 ch |
| 14b | `## Facts and sources` — state facts only from evidence, cite it as `[n]`, look up or leave out what is missing ([factual-writing.md](factual-writing.md)) | factual mode: the gezel's `factualWriting` setting, else a fact-stating role (writer, researcher, reviewer, …), else any session with document-write tools | ~700 ch |
| 15 | **Behavior `promptAppend` walk** (the old "local hints") | per resolved model profile — see next section | 0 to ~9.4K ch |
| 16 | `## Tools available this turn` ([chat/tools-block.ts](../packages/service/src/chat/tools-block.ts)) | tiers tiny/small/medium only; skipped for providers without an MCP bridge (copilot, the CLI providers); per-gezel `tools.md` overrides; bridge-failure notice overrides all | tiny: full descriptions; small/medium: names-only |
| 17 | File-edits-off notice / consultation-mode addendum / fresh-project addendum | lockdown / spawned consultation / ≤5 workspace files | ~1–2K ch each |
| 17b | `## The document open beside this chat` — the item an app's chat is about (`renderAppSubjectBlock` in [core app-subject.ts](../packages/core/src/app-subject.ts)), naming only the app's tools. With `focus: 'item'` and the app connected it also stands down rows 2, 6's "Where work belongs", 6b, 7, 10, 13 and the fresh-project addendum, condenses the project about, and lists the app's tools first in row 16. An out-of-reach variant says the document cannot be reached | the session's surface registered a `subject` (the Office pane), or the thread carries a `subject` stamp | ~110 tok |
| 17c | `## The craftbook open beside this chat` — the craftbook editor's AI assist (`renderCraftbookFocusBlock` in [core craftbook-focus.ts](../packages/core/src/craftbook-focus.ts)): the thread is about improving that one book, change it only with the `craftbook_*` editors it holds, do not run it or start work. Stands down the same rows as 17b (`craftbookFocus`). The roster is `CRAFTBOOK_FOCUS_BUILTIN_TOOLS` whatever the role, with no installed toolsets or app tools. Session-stable; the book itself rides each turn (below) | the thread carries `craftbookRef` | ~250 tok |
| 18 | Active-task anchor (recency anchor, deliberately **last**) | task-scoped | 1 paragraph |

### The two bands (KV-prefix caching)

On llama-cpp (default; `config.layeredPrefixCache`), the same layers are split into a
**stable** system message (identity + project + conduct + hints + tools — the cacheable
prefix) and a **volatile** context message (workspace listing, documents, task context,
assignments, recall — everything that changes between sessions/turns), so a re-prompt
doesn't invalidate the whole KV prefix. Cloud providers would silently drop the volatile
band, so the split is gated to local providers. Details:
[kv-prompt-caching-strategy.md](kv-prompt-caching-strategy.md).

The coordinator routing clamps (project orchestration, exact craftbook) are the one
message-driven change that used to rewrite this prefix: they narrowed the tool roster,
and the tool block plus the prose describing it changed with it. On MLX models whose
decode-time tool grammar is active they now narrow what is **callable** instead
(`routingClamps: 'callable'` in
[session-tool-surface.ts](../packages/service/src/chat/session-tool-surface.ts)): the
prompt renders the full roster, the grammar's `allowed_names` confines native calls,
and the bridge pool refuses a salvaged call outside the set. Measured before the change
on gemma4-e4b, whose sliding-window cache cannot trim: one build request mid-thread
re-prefilled the whole 6,420-token prompt, and the next ordinary message would flip it
back. The price is that a thread whose *first* message is a build request prefills
the full roster rather than the router surface.

### Model-profile behaviors: capability-inverse coddling

Prompt text that exists *because of model limitations* does not live in `buildInstructions`
conditionals — it lives in behaviors
([model-profile/behaviors/](../packages/service/src/model-profile/behaviors/), registry in
[model-profile/registry.ts](../packages/inference/src/model-profile/registry.ts)) selected by
the model's catalog manifest, or by tier defaults
([model-profile/defaults.ts](../packages/inference/src/model-profile/defaults.ts)) when the
manifest declares none. Tier boundaries
([chat/local-model-tier.ts](../packages/inference/src/chat/local-model-tier.ts)): a provider
that does not run Gezel's own turn loop (`usesLocalTurnLoop`) → `cloud`; else by parameter
count — <5B `tiny`, <12B `small`, <45B `medium`, ≥45B `large` (unknown local → `tiny`;
unknown on a [model server](model-servers.md) → `small`).

Tier-default prompt text:

| Tier | promptAppend behaviors | Other defaults |
|---|---|---|
| tiny | `prompt.tool-cookbook-full` (~2.3K tok with a full roster — tool-use rules table + "what NOT to do"; rows, the file-editing section and examples follow the turn's roster, so a lean game's turn carries ~850) | schema relaxation, missing-field defaulting, fabrication detector, continuation budget 4 |
| small | `prompt.tool-cookbook-condensed` (~690 tok — 10 anti-fabrication rules) | fabrication detector |
| medium | **none** | fabrication detector |
| large | **none** | fabrication detector |
| cloud | none | none |

**The tier table is only the floor — it applies solely to models whose manifest declares
no `behaviors` array** (third-party imports, hand-installed weights). Every bundled
catalog model declares its set explicitly, and curation routinely overrides tier
intuition: `qwen3.6-27b-q4` (medium) declares `prompt.tool-cookbook-condensed` plus ten
more; `gemma4-12b-q4` (also medium) declares the FULL cookbook plus
`prompt.terse-visible-reply` and `prompt.prefer-writefile-edits` — more standing text
than small-tier defaults would grant. Before reasoning about (or A/B-ing) what a model's
prompt contains, read its root `manifest.json`, not this table. Wild-caught: a
force-add A/B of the condensed cookbook on qwen3.6-27b ran control-vs-control for 36
trials because the manifest already declared the behavior — `GEZEL_FORCE_BEHAVIORS`
skips already-present ids (it now warns loudly, and `ab-prompt-conduct` refuses provably
inert arms up front).

Universal defaults (every profile): `tools.gezels-as-roles` and
`prompt.meester-craftbook-prelude` (self-gating — inert unless the turn matches).

The Conversationalist role uses the condensed cookbook when a model selects the
full one, and skips coordinator routing. Its small tool kit supports research,
reference reading, adviser consultation, and optional craftbook launches. Just chat
projects select this role without assigning a voorman.

Tool results can lead to a substantial prose answer. Cookbooks and recovery nudges
must not impose a one-sentence wrap-up or require a mutation after research. The
read-only classifier includes `search`. Local providers preserve post-tool answer
text regardless of its length; explicit reasoning tags/channels still separate
reasoning from the visible answer.

The intent stays capability-inverse — **the coddling budget scales inversely with what
the model can carry** — but the dial is per-model curation in the manifest; tier defaults
are the conservative floor for models nobody has curated.

### Prompt footprints: how much prompt a small model gets

The whole layer stack above assumes the model can *hold* it, and can read it quickly.
Neither holds for every model gezel runs, so one decision sizes the prompt on every
host: the **prompt footprint** in
[core/src/prompt-footprint.ts](../packages/core/src/prompt-footprint.ts).
`resolvePromptFootprint` picks it and `PROMPT_FOOTPRINT_POLICY` says what each allows.
Hosts read the policy instead of keeping their own numbers, so "a small model" means the
same thing on the desktop daemon and on a phone.

| Footprint | Chosen when | about.md | Project brief | Text tool listing starts at | Native tools start at |
|---|---|---|---|---|---|
| `standard` | the default | whole | whole | `full` (JSON schemas) | `full` |
| `compact` | phone or tablet hardware | ~1,500 chars | ~1,200 chars | `compact` (signatures + one sentence) | `compact` |
| `minimal` | window at/below `MINIMAL_FOOTPRINT_MAX_WINDOW` (4096), or asked for | ~900 chars | ~600 chars | `compact` | `compact` |

An explicit request wins over the window: the `prompt.minimal-context` behavior asks for
`minimal`. A listing only says where the tool ladder *starts*; a provider that still
refuses the prompt narrows it further (`full → compact → signatures → none` for text,
`full → compact → core → none` for native tools) and the conversation remembers the fit.
Caps cut at a sentence and say they did, so the model knows the text is partial.

**Why `compact` exists (prefill, not fit).** A Galaxy S20 FE running Qwen 3.5 2B spent
**142 s** reading gezel's ~3,000-token standard mobile prompt before writing a word
(2026-09-26). The prompt fit in the window; it was simply too slow to read. On phone
hardware every prompt token is prefill time, so the portable runtime
([runtime/product-service.ts](../packages/core/src/runtime/product-service.ts)) always
resolves with `constrainedDevice: true`.
Across the mobile prompt-budget audit's cases
([evals/src/mobile/prompt-budget.ts](../evals/src/mobile/prompt-budget.ts)), the phone
system message fell from 12.6–18.9 KB to 3.8–6.2 KB, most of it the tool listing
(9.7–13.8 KB of JSON down to 2.4–3.4 KB of signatures).

The audit's `--project-types` mode measures the activities the same way, on both phone
loops (the shared llama.cpp loop's OpenAI-shaped request and a system model's text
loop) at 4K and 8K, and fails a case whose system prompt plus tools take more than half
the window. Three roster rules brought every case under that line (2026-10-07): the full
cookbook names only tools the turn has; `### Where work belongs` is left out of a lean
session with no drawers; and `## Fresh project — skip the survey` needs a tool to survey
with. A lean checkers turn at 8K went from ~3,350 tokens of standing prompt to ~2,290,
and the language tutor, made lean in its catalog type, from ~6,480 to ~2,220.

```
GEZEL_GILDE_DATA_DIR=../gilde/data node --import ./evals/node_modules/tsx/dist/esm/index.mjs \
  evals/src/mobile/prompt-budget.ts --project-types /tmp/typed-budget.json
```

A phone's window is the device's to size. The native runtime measures what each window
would take with llama.cpp's own dry-run accounting (`gezel_llama_estimate_memory`) and
reports 16K or 8K when that fits with room to spare, else 4K, on the selected model
(`MobileModel.contextTokens`); the product runtime uses it unless the person set one. So
a phone model resolves `compact` at 8K–16K and `minimal` at 4K. ML Kit and Apple's
on-device model stay at their fixed 4K.

**Why `minimal` exists (fit).** `talkie-1930-13b-q4` (a 2048-token period-writing model)
needed ~2,681 tokens of standing prompt against its 2,048 window, so the engine rejected
even "hi there" before generating a token. On the desktop,
`buildInstructions` resolves the footprint from the model's catalog `contextWindow` (or
the provider's reported window for native-tool providers) and, when it is `minimal`,
early-returns a stripped prompt instead of the layer stack. There are two forms:

- **Text-only** (talkie): header + capped about.md + the character block (social mode
  only) + one "you have no tools, just converse" line. Everything else is dropped: guardrail, project context,
  workspace/documents, task blocks, recall, the full conduct core, and the tools block.
  The floor falls from ~2.7K tokens to ~350. This is deliberately lossy; pair it with the
  `just-chat` project type, which hides the work-oriented tabs to match.
- **Native tools** (Apple's on-device model): the same header and capped about, then the
  tool-restraint note (`NATIVE_TOOL_NOTE`: most messages need no tool, never claim an
  action without a result), the project name with a condensed brief, and the task
  context and anchor. The tool definitions travel through the provider's own API, not
  the prompt. A model that can act on the project keeps a brief of it; the text-only form
  has no workspace, so a brief would only cost prefill.

Tests: [prompt-footprint.test.ts](../packages/core/src/prompt-footprint.test.ts),
[chat/manager-minimal-context.test.ts](../packages/service/src/chat/manager-minimal-context.test.ts),
and the phone cases in
[tests/portable-product.test.ts](../packages/core/tests/portable-product.test.ts).

**Tool calls in a fence.** Small models often wrap a tool call in a Markdown fence. The
text protocol accepts a reply that is *only* a fenced envelope
(`parseToolEnvelopeReply` in [tools/envelope.ts](../packages/core/src/tools/envelope.ts)).
A fenced envelope inside prose is still an example, never a call. A reply that ended on
its own with the call's last one or two `}`/`]` missing is closed and run; the same
reply cut off by the token limit never is. The S20 FE computed a correct answer twice
and lost it first to the fence rule, then to a missing final brace. A reply that is exactly
one Python-style call, `[read_file(path='brief.md')]`, also runs
([tools/pythonic-call.ts](../packages/core/src/tools/pythonic-call.ts)): LFM2 models
call tools that way whatever the prompt says, and none of LFM2.5's calls ran on a
Galaxy S26+ until it was accepted. Keyword arguments and Python literals only;
prose around the call, or a second call, is still not a call. Gemma 4's own
format, `<|tool_call>call:list_dir{}<tool_call|>` with `<|"|>`-delimited strings,
runs under the same whole-reply rule ([tools/gemma-call.ts](../packages/core/src/tools/gemma-call.ts));
Gemma 4 E4B switched between it and the JSON envelope within one run. Reasoning blocks
(`<think>…</think>`) are stripped before the envelope is parsed, and are held off screen
while they stream.

## Channel two: the user-message channel

- **Current date and time** ([prompt-clock.ts](../packages/core/src/prompt-clock.ts)): one
  line, `[Current date and time: Monday, September 28, 2026, 10:44 AM (America/Los_Angeles,
  UTC-07:00)]`, placed first on the first provider send of every turn. `ChatManager.runSend`
  adds it at the provider seam only (`providerPrompt()`), so the stored user message, the
  prefix-anchored turn classifiers, and continuation nudges never see it. It sits outside
  the system prompt because a clock there would change every minute and invalidate the
  cached prefix. For the same reason everything a send put in front of the person's
  words, this line and every prelude below, is kept beside the stored user message
  (`ChatMessage.sentPreamble`), and a rebuilt session puts it back on each replayed turn:
  after an engine eviction or a daemon restart, history must be byte-identical to what
  was sent, or the engine's saved slot KV (and Anthropic's cached prefix) stops matching
  at that turn and everything after it is prefilled again. Session files grow by the
  preludes' size (a few KB on a turn that retrieved); that is the price of the cache hit.
  Tool-using turns still replay through `buildToolEvidenceReplay`, which deduplicates and
  budgets tool results by design, so a rebuilt work session matches only up to its first
  tool turn. Without it, models dated plans from their training data: a Meester
  planned "the week of May 20th" in September 2026, and that date ended up in craftbook
  params, filenames and a customer quote. Guarded by the `date-grounding` eval.
- **Turn intent plan** (`chat/turn-intent-plan.ts`): a deterministic first pass shared by
  the service, typed client, and composer. Exact requested formats (PPTX, DOCX, PDF, and
  animated slideshow outputs) resolve to one existing craftbook id before the model runs;
  implementation-shaped asks can resolve to a Developer handoff. The composer debounces
  the same endpoint and shows the planned user-facing route while the prompt is still being
  written. The plan names the craftbook/output, never the conversion engine behind it.
  On Send its compact instruction takes precedence over profile preludes. A tiny Meester or
  Voorman exact-format turn is further clamped to `invoke_craftbook` alone — the model gets
  one required action, not a suggest/invoke menu. If it nevertheless denies the capability
  without attempting that invocation, the post-turn loop supplies one corrective
  continuation and then stops retrying this detector. Any other gezel holding DocBlocks
  gets the same one-shot corrective (`officeDocumentDenialCorrection`) when it says it
  cannot make the Office file the person asked for; DocBlocks joins such a session when
  the message names an Office file or, outside a Meester or crew lead, asks for an Office
  format by name (`threadWantsOfficeDocument` in
  [bundled-docblocks.ts](../packages/service/src/toolsets/bundled-docblocks.ts)).
  A second, lower tier runs when no exact format matched: a craftbook's declared
  `triggers` found in the text on word boundaries ([`craftbook-trigger-route.ts`](../packages/service/src/chat/craftbook-trigger-route.ts)).
  It is advisory only — `reason: 'trigger-phrase'`, medium confidence, no `output`, so
  `renderTurnIntentPrelude` and the exact-craftbook clamp never fire on it — and it
  proposes only books the message alone can start (toolsets installed, no file input,
  every required parameter filled from the message or a default).
  Two things sit outside this channel now. The composer no longer *sends* a routed
  request: it turns the same plan into an attached task and `POST
  /api/sessions/:id/launch-task` creates the task deterministically, with the message as
  the brief and a receipt in the thread — no model turn, so no prelude. And a send that
  carries `turnIntent: 'off'` (the person dismissed the suggested task for that text)
  skips the plan, the prelude, and the `invoke_craftbook` clamp for that one turn. The
  prelude path remains for the CLI, evals, and older clients, which send neither.
- **The person's selection** (`readAppSubjectStateLine` in
  [chat/app-subject-session.ts](../packages/service/src/chat/app-subject-session.ts)):
  on a turn a person sends beside an app's item, the daemon calls the app's
  state tool (3 s budget) and opens the message with one bracketed line —
  `[Word, "Report.docx": the document is empty.]`, or the selection fenced and
  labelled as document content. It sits nearest the person's words, every
  other prelude above it. The selected text joins the turn's evidence the way
  the person's own message does, so rewriting it is not refused as invention.
  The same turn's indexed context leaves out project files (below).
- **The craftbook as it stands** (`renderCraftbookTurnLine` in
  [core craftbook-focus.ts](../packages/core/src/craftbook-focus.ts)): on a
  person's turn in a craftbook-editing thread, the daemon reads the book fresh
  (the person edits it by hand between messages) and opens the message with a
  bracketed outline (each step's name, id, role and output) and its checkup
  (`craftbookCheckup` in [core craftbook-checkup.ts](../packages/core/src/craftbook-checkup.ts):
  no description or triggers, no request input, a path the person must type,
  a step with no role, prompt or completion check, contract problems). Such a
  thread runs no turn-intent plan, no behavior prelude, no library recall and
  no indexed context: the book is its whole context. `craftbook_read` returns
  the same checkup, so the model can see a change clear a finding.
- **Named in this message** (`resolveTurnNamedItems`): on a person's own turn,
  a web address in the message that has a saved copy in the project opens the
  turn with that copy: title, address, the path of the local file, a summary,
  and the page's text (whole, or the opening plus the passages that share
  words with the question). One bracketed line says the text is untrusted
  evidence. It sits nearer the person's words than indexed context, which
  leaves the same file out, and it has its own budget: three times the
  indexed-context ceiling, at most 6,000 tokens. A page that could not be
  saved gets "No saved copy: …" so the gezel says so. It names
  `read_web_page` or `read_artifact` only when the turn has the tool. No
  block for a visitor, a craftbook-editing thread, or a message that names
  nothing saved. The daemon only reads here; saving is the composer's, before
  Send ([prompt-connectors.md](prompt-connectors.md)).
- **Indexed context** (`resolveTurnProjectRetrieval`): a scoped, diversified
  evidence block from the active project, current gezel memory, the person's
  own memory ("About you"), and shared library. Off/Lean/Balanced/Deep plus a
  context-window ceiling bound its size. Memory arms answer by keyword when the
  embedder is cold, under the same grounding rule as every other keyword arm.
  The phone has no embedder: a person's message there gets a lexical memory
  block instead (`recallPortableMemories` in
  [runtime/memory-recall.ts](../packages/core/src/runtime/memory-recall.ts)),
  within the same `contextBudgetCeiling`.
- **Classifiers read the turn, not the context in front of it.** Indexed
  excerpts, saved pages and preview errors are untrusted text the model reads.
  `runSend` sends the provider the same prompt without them as
  `SendAndWaitOpts.classifierText`, and the local loops' lexical classifiers
  (file-write turns, read inputs, target paths, the read-pace budget) read that
  instead. A retrieved code comment, `Save whatever is pending now.`, once made
  a pull-request synthesis step read as an urgent file write and armed the
  six-read stop in the middle of its procedure.
- **Memories are notes, not evidence.** Every memory a model sees — recalled
  with a turn on either host, or returned by `search`, `search_memory` or
  `save_memory` — goes through one renderer,
  [memory-notes.ts](../packages/core/src/memory-notes.ts): a
  `[Your notes from earlier sessions …]` header and lines like
  `- Your note (correction, 2026-10-01): …` / `- About the person: …`. On the
  desktop they come after the indexed evidence, nearest the person's words,
  and never under its "untrusted evidence" warning. Under that warning a 4B
  tutor recalled the learner's exact recurring mistake and still let it pass,
  in every trial (memory-tutor A/B, 2026-10-07). A correction note quotes the
  wrong form first; when the person's message contains it, the line says
  `— this message repeats it` and moves to the top (`noteRepeatsInMessage`),
  because a small model in the middle of a role-play let the bare note pass.
  Over three trials per arm on Gemma E4B, notes framing plus the standing
  `### About the person` block plus this marker took the remembered tutor
  from 5.9 to 7.8 against a fresh tutor's 6.6–7.1 (personalisation 8.3 vs
  4.3, correction level with the fresh tutor), where the evidence framing
  had left it below the fresh tutor.
  In a factual-mode session each row carries its session-wide evidence
  number (`[7] [knowledge] …`), and evidence tool results get the same
  `[n]` header in the bridge ([factual-writing.md](factual-writing.md)).
  This changes with the turn without rebuilding the system prompt; see
  [Project retrieval and indexed context](project-retrieval.md).
- **Preludes** (`resolveUserPromptPrelude` — first non-null wins, prepended to the user's
  text): `prompt.meester-build-prelude` (meester + a request to start something —
  a build, or a goal to organize such as a trip or an event → one `start_project`
  kickoff; `index.html` is named only for a browser game or site, and staffing is
  runtime-selected: `start_project` routes a goal that names a project type's
  distinctive tag to that type, a goal with nothing to build to a written
  document and the role that writes it, and everything else to the build loop) and
  `prompt.meester-craftbook-prelude` (meester + procedure/recurrence-shaped
  request → suggest-then-invoke or craftbook_write authoring steer).
- **Nudges** (synthetic continuation turns after stall detection): `CONTINUATION_NUDGE`
  (described-but-stopped), `CLOSING_SUMMARY_NUDGE` (tool ran, no closing words),
  `VOORMAN_IDLE_NUDGE` / `VOORMAN_NOT_DONE_NUDGE`, plus gate-rejection and
  deliverable-edit re-prompts from the task system. An unattended session
  (`ChatSession.unattended`) adds three that answer for nobody being there, so they
  do not spend the stall budget: a loop guard's stop handed back to the model
  ([unattended-guard-stop.ts](../packages/service/src/chat/unattended-guard-stop.ts)),
  a reply cut off at the length limit with no tool call (`LLMSession.lastTurnCutOff`,
  reported by the llama.cpp, MLX and Ollama loops, and by a paired server through its
  `done` frame) answered with "go on, do not repeat your
  plan", up to twice a send, and checked before the stall heuristics, which read the
  last paragraph and miss a reply that stopped mid-sentence,
  and, with `turn.unattended-verify` on (off by default), one check of the work
  against the request before a send that changed files or ran commands ends
  ([unattended-verify.ts](../packages/service/src/chat/unattended-verify.ts)).
  With `turn.step-thinking` on (by default for `medium` models only), an unattended
  send's requests after a tool result think on a quarter of the thinking budget
  (`SendAndWaitOpts.reducedStepThinking`, the gate-repair budget); the first request
  of each send keeps all of it. A paired server gets it as `reducedThinking` on each
  forward pass after a tool result. On Qwen 3.6 35B it halved the suite's output at
  equal passes; on Qwen 3.5 9B, whose budget is already 2,048, it saved little, so
  `small` stays off.
- **Post-turn detectors** (fabrication detectors, tool-error auto-acknowledge, inline-JS
  validation) also re-prompt on this channel.
- **Prose choice questions** take no model turn at all. A person's own chat whose reply
  ends on a question about options it listed ("Which of these would you prefer?" over a
  numbered list) gets that question posted as an `ask_user_question` card, and the turn
  ends there ([prose-choice-question.ts](../packages/service/src/chat/prose-choice-question.ts)).
  Task steps, consultations and delegated sessions are left alone.

Rule of thumb: if the guidance depends on *this turn's* content or state, it goes on the
user channel. The system prompt is for standing facts and standing conduct.

## Delivery per provider

| Provider | Mechanism | Vendor baseline under ours | Re-send cadence | Drift pickup |
|---|---|---|---|---|
| llama-cpp / mlx / ollama (+ds4 via delegation) | `system`-role message at `messages[0]`, rendered by the model's chat template | none (template only) | every turn | rebuild on drift + live `setSystemMessage` refresh |
| anthropic (API) | `system` field, `cache_control: ephemeral` | none | every turn | rebuild on drift |
| openai (Responses API) | `instructions` field, **re-sent on every request** | none | every turn | rebuild on drift |
| copilot (SDK) | session config `systemMessage: { mode: 'replace' }` | SDK default text **replaced**; SDK harness still owns tools/permissions | applied at create and on every resume | rebuild on drift |
| anthropic-cli (Claude Code) | `--append-system-prompt-file` | full Claude Code agent prompt, ours **appended** | per spawn | rebuild on drift |
| codex-cli | `instructions` key in per-session `config.toml` (AGENTS.md auto-discovery disabled via `project_doc_max_bytes = 0`) | Codex base agent prompt, ours layered on | per session | rebuild on drift |
| apple-foundation-models | `instructions` entry of the Foundation Models transcript, tool definitions beside it (via the `gezel-apple-fm` helper) | Apple's own system framing, not replaceable | every turn (stateless; history re-sent) | rebuild on drift |

Incident worth remembering (found and fixed during this review): the
OpenAI provider originally sent `instructions` only when there was no
`previous_response_id`, on the assumption the server carried them forward. The Responses
API explicitly does **not** carry instructions across `previous_response_id` — so every
OpenAI session ran turns 2+ with *no system prompt at all* (no about.md, no project
context), and about.md edits never reached the model. The fix is to re-send
`instructions` on every request ([providers/openai.ts](../packages/service/src/providers/openai.ts));
`previous_response_id` carries only the conversation items. When wiring any provider with
server-side session state, verify which parts of the request are actually persisted.

## Worked example: the same meester, five providers

What a meester session in a project actually receives:

| | qwen3.6-27b (local, medium) | gemma4-12b (local, medium) | claude-cli | copilot | gpt via API |
|---|---|---|---|---|---|
| Vendor rules of the road | — | — | Claude Code's full prompt | — (replaced) | — |
| about.md + project context | yes | yes | yes | yes | yes |
| Conduct core (~450 tok) | yes | yes | yes (duplicates vendor's, harmlessly) | yes | yes |
| Routing guardrail | generalist-kickoff installs only | generalist-kickoff installs only | yes | generalist-kickoff installs only | generalist-kickoff installs only |
| Cookbook rules (manifest-declared) | condensed (~690 tok) | full (~2.3K tok) + terse-reply + edit-by-line | — | — | — |
| Tools block | names-only | names-only | — (native tools) | — (native tools) | — (cloud tier) |
| Two-band cache split | yes | yes | — | — | — |

Two things this table makes visible:

1. **Copilot is closer to local than to claude-cli.** Because we `replace` the SDK's
   system text, a Copilot session's only textual rules are our conduct core + about.md.
   That has worked (Copilot models are frontier-class), but it is a deliberate posture,
   not an accident — we chose character control over the SDK's default text.
2. **The thinnest-briefed models are manifest-less imports, not bundled mediums.** A
   third-party 27B with no catalog manifest runs on bare tier defaults — a fabrication
   detector and nothing else — while the bundled qwen3.6-27b carries a curated
   11-behavior set. The live empirical questions are therefore (a) whether each declared
   standing block still earns its tokens on the model it's declared for (removal A/Bs),
   and (b) whether manifest-less medium/large imports deserve a richer tier floor. The
   Craftbooks V2 rounds showed medium-tier failures are dominated by execution
   follow-through stalls — the class the nudges catch post-hoc — so removal verdicts
   must watch the stall metrics, not just pass rate.

## Principles (the strategy, memorialized)

1. **about.md is character, not rules and not tool listings.** Role, expertise, working
   style, preferences. Standing conduct that applies to every gezel goes in the conduct
   core; model-specific compensation goes in behaviors; the tool surface is injected at
   build time from the post-allowlist bridge (the McKinley Park incident is why: an
   about.md that names tools drifts, and the model fabricates calls to tools that don't
   exist).
2. **One builder, self-gating layers.** Never fork "the local prompt" from "the cloud
   prompt" wholesale. A layer that should differ gates itself on tier/provider/role inside
   the one pipeline, so every session shape stays inspectable in one place.
3. **Capability-inverse budgets.** Prompt text compounds — guardrail + about + project +
   tools can pass 2K tokens before the user's first word, and verbosity costs attention at
   depth, most where models are smallest. Every added block needs an answer to: "is this
   for the model, or for a future engineer reading the prompt?" Imperative beats
   explanatory ("Do X." not "Because models sometimes…, you should X."). Measure with
   `GEZEL_PROMPT_BREAKDOWN=1`; docblock size claims go stale.
4. **Don't duplicate the vendor prompt; override it where our role model differs.** On
   claude-cli/codex-cli we accept their rules of the road and add only what they get
   wrong for us — chiefly that their build-biased coding instincts fight delegation roles
   (hence the routing guardrail's provider gate).
5. **Turn-scoped steering rides the user channel.** Preludes and nudges never contaminate
   the system prompt or the cache prefix, and they land where small models weight hardest
   — the last message.
6. **Prompt text lives in exactly two homes.** Standing/universal text: `buildInstructions`
   in [core prompt/instructions.ts](../packages/core/src/prompt/instructions.ts); the
   turn nudges (`CONTINUATION_NUDGE` and its siblings) stay in
   [chat/manager.ts](../packages/service/src/chat/manager.ts). Model-conditional text:
   a behavior in [model-profile/behaviors/](../packages/service/src/model-profile/behaviors/).
   Nothing model-conditional hides in manager conditionals; nothing universal hides in a
   behavior. (`chat/local-model-tuning.ts`, the pre-behaviors home of this text, no longer
   exists.)
7. **Every prompt change is A/B-able without a rebuild.** `GEZEL_FORCE_BEHAVIORS` /
   `GEZEL_REMOVE_BEHAVIORS` (applied in
   [model-profile/runtime.ts](../packages/inference/src/model-profile/runtime.ts)) toggle any
   behavior per daemon; the eval harness exposes them per trial (`forceBehaviors` /
   `removeBehaviors`). New standing text should ship as a behavior first so it can be
   measured before it becomes default.

## The about.md layer — audit

The 12 bundled gezel templates split cleanly: the four smallest (copywriter 806 ch,
planner 860, boekwachter 1,319, designer 2,561) follow the style guide; the six largest
and highest-traffic (developer **10,924 ch**, voorman 8,489, researcher 4,785, reviewer
4,682, meester 4,633, builder 4,527) all violate it — every one enumerates tool names,
and every one duplicates runtime-injected blocks. Worst offenses, verified line-level:

- **developer** (instantiated in 11 of 18 eval scenarios) carries a near-verbatim copy of
  the runtime ask-when-stuck block, three anti-fabrication cookbook rules, the
  act-don't-narrate "trust your schema" line, a paragraph *describing the runtime's own
  ramble cap*, and a frontier-level ES-module essay — a 7B pays for the same rules twice.
- The **"HTML asset paths" block is triplicated verbatim** across developer, builder, and
  designer — copy-paste drift waiting to happen; it belongs in the runtime
  "Where work belongs" family (it's workspace mechanics, not character).
- The historical **meester about duplicated the build-prelude** (project-vs-job
  selection guidance was delivered twice on every build-shaped turn), and its docblock
  claims "no tool enumeration" while the body names ~9 tools.
- **researcher ships eval-scenario references** ("the squisq-review scenario asks for…")
  — overfit fixture knowledge inside a generic persona.
- The **bespoke about generator** ([about/generator.ts](../packages/service/src/about/generator.ts))
  is the compliance model: 200–400 words, structure-directed, and it explicitly forbids
  tool names for exactly the drift reason. Generated abouts are better-shaped than the
  shipped templates for the same roles. (Gap: the 200–400 words is prompt-side only —
  nothing caps an over-long generation.)

Template diet direction: shrink the six offenders to generator shape — character,
expertise, working-style *intent* — and let operational mechanics live in the runtime
layers that already carry them. `developer` 1.4.0 is the pilot (see A/B stage 4 below).

## Tool-surface budget — the real first-prompt cost

For local engines the tool schemas are rendered into the prompt by the chat template, so
they compete with text for context and prefill. Measured accounting:

- The frozen cross-platform bridge inventory currently contains **161 ordinary tools**,
  with feature-, compatibility-, and session-context tools tracked separately. Actual
  sessions see their role kit, not that whole inventory. `mcp.compact-tool-schemas`
  strips description prose from local-model schemas while preserving their callable
  structure.
- The standard Voorman kit is **77 tools** after consolidating four duplicate entry
  points: `craftbook_create` / `craftbook_replace` fold into `craftbook_write`,
  `list_project_local_gezels` folds into the sectioned `list_project_gezels`, and
  `create_gezel_from_gilde` folds into `create_gezel({ templateId })`. The old handlers
  remain available only with `GEZEL_MCP_LEGACY_TOOLS=1` for compatibility. The
  structurally large `craftbook_update_step` schema is registered only for explicit
  Craftbook editors and task-scoped craftbook runs. The exact active-step allowlist is
  still its wire gate: an ordinary task turn keeps the focused `set_step_deliverable`,
  while a plan-authoring step whose own procedure mandates surgical editing receives the
  larger schema for that step only. Together those changes remove about **64.2K compact
  schema characters** from an ordinary coordinator surface without removing a capability.
- The default **Meester roster is 40 tools** (56 with the `delegate_*`/`consult_*` pairs),
  which is below her own diet cap — so a stock Meester is never trimmed, and a
  "tool cap trimmed this session" warning again means an installed toolset pushed her
  over. Getting there meant deleting from the roster rather than capping: tools that sat
  permanently below the cut are not worth their schema every turn only to be dropped every
  turn. Stripped by name in `MEESTER_STRIPPED_TOOLS`
  ([role-tool-filter.ts](../packages/service/src/chat/role-tool-filter.ts)) —
  the `*_suggested_work` toggles, the craftbook step-surgery tail (restored in an explicit
  Craftbook-editor session), and `write_document`/`delete_document` — plus dropping the
  `doc-intel` and `entity-intel` groups from the role. `export_ai_app`/`import_ai_app` left
  the shared `team-management` group entirely for an opt-in `ai-apps` group, so no default
  role carries .gezapp packaging. The freed budget
  curated the typed-project front door (`list_project_types`, `start_project_from_type`)
  into the priority list, which the diet had been trimming away on exactly the medium local
  models it targets.
- Per-role count-caps ([session-tool-surface.ts](../packages/service/src/chat/session-tool-surface.ts)):
  tiny uses a broad cap (implementation 75, everything else 15). Small caps only
  coordinator roles, and does so **at the full curated orchestration-list length**
  (Meester 42, Voorman 38); implementation and custom roles remain uncapped. Medium and
  large are uncapped when their window is at least 49,152 tokens
  (`FULL_TOOL_ROSTER_MIN_WINDOW`). **Below that window every role is capped at its curated
  list**, whatever its tier: a coordinator at its orchestration list, an implementation
  role at `IMPLEMENTATION_TOOL_CAP_PRIORITY`, a generator at its own list, any other role
  at the generic ladder. The window is the one the provider gives the session: an engine's
  post-admission window, Ollama's `num_ctx` (the session's own, else the size heuristic,
  via `prepareContextWindow`), a model server's reported or assumed 16K, Apple's 4K. A
  cloud provider reports none and is never capped this way. An unattended session with a
  shell in such a window gets the shell roster (`SHELL_FOCUS_BUILTIN_TOOLS`) instead of a
  capped kit: on 26 fixes in a 32K window that roster passed in 85 calls, and the full one
  failed after 534. At larger windows that roster is the `tools.shell-focus` behavior, off
  by default: it held passes equal on three sizes with 17-47% fewer input tokens, but the
  unattended suite is coding work only, and the roster leaves out the documents, picture,
  web and memory tools other unattended work uses. The coordinator diet also remains available at larger windows behind
  `GEZEL_MEESTER_TOOL_DIET=1`. This
  replaced the unsafe old hand-tuned table (Meester 13,
  Voorman 22/80, unknown 30/40 across small/medium), which evicted load-bearing tools —
  the imara office-hours kickoff looped `list_projects` (priority rank 6, kept) because
  `read_task_notes` (rank 26) was trimmed out from under the "resume via read_task_notes"
  prompt. Two safeguards keep the current caps from re-creating that class:
  1. **Load-bearing floor** (`LOAD_BEARING_TOOL_CAP_ALWAYS_KEEP`): `read_task_notes`,
     `write_task_note`, `advance_task_step`, `set_task_status`, `write_file`,
     `message_gezel`, and `ask_user_question` survive the cap unconditionally when
     present — a session is never trimmed below the ability to finish its step, hand off,
     or ask for the human decision the standing prompt requires. Rides alongside the
     existing `validate` + `delegate_*`/`consult_*` exemptions.
  2. **Exact-step grant**: a session actively executing a craftbook step (`taskRef` +
     `stepId`) may borrow its deterministic deliverable kit and canonical tools positively
     mandated by that step's procedure, regardless of the assignee's ordinary role kit.
     Every borrowed name must still pass the platform, security, repository, and
     workspace-write ceiling, and the authored step policy then subtracts anything it
     explicitly forbids. Task-progression tools are restored after message-driven clamps,
     so a narrow role can finish the exact assignment without inheriting an implementation
     workbench for unrelated turns.
  3. **Gate-required output floor**: core maps trusted standard gate scripts to their
     structurally required persistence surface. `checkTaskNoteContains` therefore keeps
     `write_task_note` callable even for an older artifact-only step policy that omitted
     `additionalOutputMedia: ["task-note"]`; authoring also persists that secondary medium
     for new craftbooks. A gate can never require a note while its tool policy forbids one.
  4. **No incidental survivors.** Slots left over once a role's curated list is
     exhausted — and every slot for a role that has no curated list, i.e. any custom role
     at tiny — are filled from `GENERIC_TOOL_CAP_FALLBACK` (a read → search → artifact →
     recall ladder) and then alphabetically. Previously they were filled in `Set`
     iteration order, so which tools a trimmed session kept depended on which toolset
     group the resolver happened to visit first, and reordering a group could silently
     take a tool away. Everything the trim keeps is now a ranked decision; what it
     deliberately drops (and why) is recorded inline next to each curated list.
- **The trim is not a user-facing event.** `buildToolCapWarning` reaches the chat
  transcript only under `config.debugMode`; ordinary installs get the unconditional
  `tool-cap:` `log.warn` and nothing in the UI. The trim is the tier policy working as
  designed, the dropped tool names mean nothing to someone who never chose tools by
  name, and both remedies the text suggests (larger model, fewer toolsets) are settings
  changes nobody should be asked to make mid-sentence. Same reasoning gates the
  heavy-roster advisory in `refreshLiveToolSurface`.
- **Measured decomposition (instrumented tictactoe kickoff, qwen-27b):**
  system text ~3,629 tok (localHints 1,344 — cookbook + private-reasoning, both since
  proven removable at this tier; meester persona 1,158; askWhenStuck 354; the rest
  ≤230 each) vs **wire tool schemas 51,146 ch ≈ 12.8K tok for only 17 tools** — after
  the orchestration clamp (146 inventory → 67 role surface → 29 capped → 17 clamped)
  and WITH `mcp.compact-tool-schemas` applied. What survives compaction is structural:
  the orchestration tools (create_task, craftbook_write, start_project…) average ~3K ch
  of nested blueprint schemas, enums, and anyOf chains each. **Schema structure, not
  prose, is the dominant local prompt cost (≈3.5× all standing text).** The static
  ~225 ch/tool estimate above badly undercounts the heavy tail — size the wire, not the
  average. Diagnostics: `GEZEL_PROMPT_BREAKDOWN=1` (per-section text table, passed
  through by the eval harness) + the `wire tools= schemaChars=` debug line in the
  llama-cpp provider. The `prompt.compiled` event carries both halves per session.

## The prompt record

Every prompt a session runs on is recorded, sizes only, so "why was this turn slow" or
"what crowded the window" has an answer without a rerun:

- **Sections.** `buildInstructions` returns `sections`: each non-empty section's name,
  estimated tokens (`estimateTokens`, ~4 characters each), and band, in prompt order.
  Every path reports them: standard, layered, minimal, and focused. The
  `GEZEL_PROMPT_BREAKDOWN` table prints the same list, so there is one registry.
- **Tools.** Engines template the tool schemas into the prompt, so they cost tokens the
  text does not show. `LLMSession.getToolSurface()` reports the roster the latest turn
  advertised (llama.cpp and MLX). A required-tool turn narrows what one request offers;
  the record sizes the whole roster.
- **The event.** After a turn, [chat/prompt-record.ts](../packages/service/src/chat/prompt-record.ts)
  logs `prompt.compiled` once per distinct prompt per session (keyed by a hash of the
  system message and volatile context; a daemon restart logs it again). Details:
  `provider`, `model`, `footprint`, `contextWindow`, `systemTokens`, `volatileTokens`,
  `sections`, session-scoped `extraSections` (craftbook editing, visitor rules), and
  `tools: { count, tokens }`. Read it with `search_history` or
  `GET /api/history?kind=prompt.compiled`.
- **The text, in debug mode only.** The prompt holds about.md, project documents, and
  recalled memories, so the text is never logged by default. With debug mode on, the
  last 5 prompts per session are written to `logs/prompts/<sessionId>/` with their
  section table; folders untouched for 7 days are swept.
- **Phones** have no history log. The llama.cpp path logs the section sizes at debug
  level once per distinct prompt.

## Prompt/tool contract matrix

The prompt stack has an executable contract, not just prose review. Run
`pnpm test:extended` (or its focused alias, `pnpm lint:prompts`) to render the bundled
matrix and compare every rendered instruction against the post-role, post-security,
post-tier-cap, post-message-clamp built-in tool roster for that turn. The static
tool-name scan and this exhaustive rendered matrix run in the dedicated
`model-tool-contracts` quality job and as part of root `pnpm validate` / `pnpm all`.
They remain outside the faster standalone `pnpm test` and `pnpm lint` commands.

Craftbook procedures have a second, intentionally optional exhaustive sweep:
`pnpm test:extended:craftbooks` (add `-- --json` for the full machine-readable report).
It resolves every latest pinned craftbook detail, including spawn children, and crosses
each applicable step with every tool-capable local model/backend profile in both initial
and gate-repair phases. The check fails when a procedure names an unavailable or invalid
canonical tool, a required output drawer has no writer, a step cannot advance, or an
undeclared output writer survives the step policy. Drift between a published policy and
the current policy generator is reported separately as migration warnings, so older
catalog content remains runnable through the compatibility floor without disguising the
regeneration work still owed in Gilde.

The matrix calls the production `buildInstructions`, `resolveProfile`, and
`resolveSessionToolSurface` functions. It materializes the roster from a live in-memory
MCP `tools/list`, then applies the same platform, contextual-gate, role, and dynamic
project-script projection as production. As of 2026-08-10 it covers:

- 31 standard, non-fixed-function role templates;
- 36 tool-capable bundled chat models exposed through 81 model/backend profiles;
- 16 representative session shapes: generic project chat, existing-file review,
  super-lockdown file request, assigned-task overview, fresh build, task-scoped build,
  file consultation, delegation task, plus the Meester crew-build and three craftbook
  prelude branches (library lookup, authoring, data transform) and explicit craftbook,
  mail, and generic-connector gated surfaces, applied only where the role can
  legitimately perform that shape;
- two tool-surface strategies: the default production caps plus the env-gated coordinator
  diet for medium/large coordinator roles;
- **24,082 concrete prompt/tool comparisons**, collapsing to **6,994 distinct rendered
  prompts** and **134 distinct resolved tool rosters**;
- **170 live MCP input schemas** plus **40 model-facing MCP source strings** containing
  tool-call examples.

Tiny, small, and medium tier coverage is a build invariant: the matrix throws before
reporting if any of those tiers has no cases. The resolver is called with each manifest's
real parameter size, so the production tier cap/filter path is what the comparison sees.
It also requires at least one **actual cap trim** in each of those tiers. The current sweep
contains 3,402 tiny cases (2,954 trimmed), 3,402 small cases (1,162 trimmed), and 10,106
medium cases (2,573 trimmed, through the explicit coordinator-diet strategy), plus 7,172
large cases (1,826 trimmed through that strategy). This distinguishes merely classifying a model from
actually exercising its count-cap branch. Small's coordinator cap and medium's optional
diet retain every curated orchestration tool; role/security gates, schema compaction, and
message/step clamps still apply afterward.

`--json` emits every row, including role, model, provider, tier, resolved behavior IDs,
scenario, security posture, tool names, prompt/tool fingerprints, and findings. The
human report deduplicates equivalent findings and shows their occurrence count.

CI-blocking errors are intentionally high-confidence: a hard first/next/must action for
an unavailable tool, a false denial of a capability that is present, or an imperative
tool reference inside a standard role `about.md` (role identity must not be a stale tool
manual). Broader imperative references are warnings so new rules can be tightened with
evidence instead of freezing the build on a lexical false positive.

At runtime, debug mode (or `GEZEL_PROMPT_LINT=1`) runs the same check on the actual
session prompt and again at the send seam for turn-scoped preludes, task-budget warnings,
and continuation/corrective nudges. This catches user-authored `about.md` / `tools.md`,
live bridge failures, and `GEZEL_FORCE_BEHAVIORS` / `GEZEL_REMOVE_BEHAVIORS` combinations
outside the bundled matrix. Diagnostics are logged as `[prompt-tool-contract]` and never
strand a user turn.
Model-behavior appendices (cookbooks and family hints) are additionally filtered during
assembly: directive lines naming unavailable tools are omitted. Standing identity,
project, and task layers are never silently rewritten; their findings remain visible to
the runtime linter.

The build checker is also **JSON-Schema aware**. A lint-only MCP entry point performs an
in-memory `tools/list` round trip and returns the exact input schemas providers receive;
the matrix validates literal call examples in rendered prompts, registered tool
descriptions, and model-facing MCP source strings. It fails on positional calls, missing
or unknown properties, concrete type mismatches, and invalid enum/const values.
Identifiers and angle placeholders remain symbolic wildcards, so
`write_file({ path, content })` and `<full contents>` can document shape without inventing
fixture values; their surrounding object and required keys are still checked.

The static matrix models bundled local model/backend profiles, not every third-party MCP
server. Dynamic arguments returned from live data are validated by MCP when called, and
the runtime name/capability seam remains the backstop for cloud sessions, user-authored
prompts, installed toolsets, and OS-specific availability.

## Engine conditionalization — verdict

No standing prompt text is conditioned on the local engine today, and that is correct.
Engine differences are handled as *mechanics* behaviors (system-message merging for
Qwen templates, MLX grammar/template fixes, Ollama num-predict) that don't change prose.
The only engine-specific text is the llama-cpp provider's turn-scoped repair/edit-mode
suffixes on the user channel — appropriate placement. The productive conditioning axes
are the ones already in use — **model** (manifest behaviors) and **role/context**
(delegation guardrail, executor-context-trim, where-work-belongs variants) — plus the
tier floor. Recommendation: no engine-conditional prose; invest in per-model manifest
curation and role/context gating instead.

## Open questions and the running A/B

The harness is `ab-prompt-conduct` (same shape as `ab-grammar` / `ab-craftbook-format`):
control arm on the resolved profile vs treatment arm with `GEZEL_FORCE_BEHAVIORS` /
`GEZEL_REMOVE_BEHAVIORS`, over the named common-task scenarios, diffing pass rate,
stall-nudge firings (`response looks stalled (` in daemon logs), post-turn detector hits
(`post-turn detector fired id=`), stall-class failures, and wall-clock.

**Round 1 (qwen3.6-27b-q4, 18 scenarios × 2 arms × 1 trial) was accidentally
control-vs-control** — it force-added a behavior the manifest already declares (the
tier-table caveat above was learned here). Two products anyway:

- **The noise floor.** Same config twice: pass rate identical (16/18 both arms; the two
  failures were the same two scenarios chat-stalling in both arms, consistent with the
  open turn-management stall regression), stall nudges 7 vs 3, wall-clock 126 vs 132
  min. Nudge-count swings under ~2× at n=1/cell are noise; read pass-rate deltas only
  after checking failure classes.
- **Hardening.** The bin refuses provably inert treatments by reading the model's root
  manifest (`assertTreatmentNotVacuous`); `applyBehaviorEnvOverrides` warns loudly on
  force-of-present and remove-of-absent no-ops.

**Round 2 + confirmation (removal direction).** Control vs
`GEZEL_REMOVE_BEHAVIORS=prompt.tool-cookbook-condensed` on qwen3.6-27b-q4; non-vacuity
proven by first-prompt size (removal arm 705 tokens smaller). Wide pass (18 scenarios ×
1 trial): removal 16/18 vs control 15/18. Targeted confirmation (4 flip-prone scenarios
× 2 trials): removal 8/8 vs control 5/8. Cumulative across all rounds: cookbook-present
52/62 (84%), cookbook-absent 24/26 (92%); stall-class failures 10 vs 2; fabrication
detectors fired zero times in any arm; no visible `tool_call` envelope leakage in any
persisted session (the regression the behavior's docblock predicts for Qwen 27B). The
"Rule #11 prevents re-write thrash" hypothesis died in confirmation — the re-emit
`model-stuck` failure occurred WITH the cookbook present, not without it.

**Verdict: on qwen3.6-27b the condensed cookbook is free to remove** — it prevents
nothing these 18 scenarios can measure and costs ~700 tokens of prefill every turn.
Manifest edit (drop it from `qwen3.6-27b-q4`/`-q8`) is a product decision; the block
stays correct for small-tier models until they get their own removal round. Note the
dominant reliability tax on this model is not prompt content at all: the recurring
zero-turn chat-stalls track the open turn-management stall regression.

### Grand A/B — staged rounds

One lever per run, each with its own paired control (18 named scenarios × 1 trial unless
noted); read nudge deltas against the noise floor above.

1. **Lean standing text, qwen-27b** — remove cookbook-condensed + private-reasoning
   (~1.35K tok/turn). RESULT: control 17/18, treatment 16/18, nudges 8→12 (redline
   1→6). Initially read as private-reasoning being load-bearing — refuted by stage 2b.
   2b (remove private-reasoning ONLY): 16/18 vs 16/18, nudges 5/5, no redline spike —
   the stage-1 dip was noise. Net across five qwen-27b rounds: every control-config run
   averages 16/18 and every removal treatment (cookbook, private-reasoning, both) lands
   exactly on that mean. **At 27B these two standing blocks have no measurable function
   on common tasks; both are safe to drop from the qwen3.6-27b manifests.**
2. **Small-tier cookbook, gemma4-e4b** — remove cookbook-condensed where it's a
   small-model default. RESULT: control 15/18, treatment 14/18; fabrication detectors
   15→22 (+47%, codebase-evolution 3→9) — the first round in the series where detectors
   fire at all (zero in every 27B round). The same block that is dead weight at 27B is
   measurably preventive at 8B. **Verdict: keep the cookbook on small tier.**
3. **Worker-context diet, qwen-27b** — force `prompt.executor-context-trim` (project
   about 6000→3500 ch, docs listing dropped for executors). RESULT: 16/18 vs 15/18,
   nudges 8/9 — null. No efficacy win at 27B; the trim's value remains purely
   token/context savings.
4. **Template diet** — `developer` 1.4.0 (3,395 ch vs 1.3.0's 10,924; runtime-duplicated
   rules and tool enumerations removed). RESULT (accidental natural experiment: catalog
   version resolution is a live disk scan, so 1.4.0 went live mid-stage-1 rather than at
   build-index time — session `aboutSnapshot`s prove the boundary): 72 lean-template
   trials across stages 1–3 scored 64/72 (88.9%) vs the fat-template baseline 47/54
   (87.0%). **A 69% template cut (~1.9K tok per worker turn) with zero regression.**
   Caveat: cross-run comparison, not paired — but control-config runs have been stable
   at 15–17/18 throughout. Lesson recorded: catalog data edits are live immediately;
   never assume build-index gates them.
5. **Tiny-tier cookbook, qwen3.5-4b** — remove cookbook-condensed (the bundled 4B
   declares condensed, not full — full is only the manifest-less tier floor). Expected
   to HURT as the method's positive control. RESULT: control 9/18, treatment 11/18,
   six cells flipped both ways — **the positive control did not fire.** At a ~50% base
   rate every cell is a coin flip, so pass-rate at n=1/cell saturates in noise at tiny
   tier. Bound honestly: the series' only affirmative evidence FOR a cookbook is
   gemma4-e4b's detector-count signal (stage 2, the high-power metric). Keep the block
   at tiny/small as cheap insurance backed by that signal; treat any future tiny-tier
   prompt claims as unmeasurable without count metrics or n≥3.

## Generalist tasks

A task stamped `executionMode: 'generalist'` (see
[generalist-mode.md](generalist-mode.md)) adds two things to the stack above,
both in the volatile band:

- **`### Task outline`** inside the task block — the book's goal and every
  step marked done / active / pending, fanout steps annotated — followed by a
  one-sentence ownership statement. Rendered by `renderTaskOutline` in
  `chat/instructions.ts`; it names `advance_task_step` only when the turn
  wired it. The recency anchor gains the same ownership clause. The per-step
  procedure and gate contract stay the authoritative instructions. A stepwise
  task of more than one step renders the same outline without gate or fanout
  markers, closed by "Only the active step is yours" instead of the ownership
  sentence, and its task block adds the earlier steps' files
  (`core/tasks/inferred-step-inputs.ts`): a file the procedure names becomes a
  required input, the rest are listed under `#### Earlier steps' files`.
- **A union tool surface** — the deliverable kit, mandated tools, conditional
  built-ins and research intent are unions over every step of the task
  (`generalistSteps` in `chat/session-tool-surface.ts`), so the tools block is
  identical on every step of the run and prefix caches keep it. Only the
  active step's authored `toolPolicy` narrows per step.
