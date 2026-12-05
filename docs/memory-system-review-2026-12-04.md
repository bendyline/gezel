# Memory system review, 4 December 2026

Why a development install used for five months holds fifty memories, what was
wrong, what this pass fixed, and how memory is now measured.

## Summary

Memory is three stages: a conversation is **captured** into daily notes, a
gezel's notes are **distilled** into a lessons document, and both are
**applied** to later prompts. On the development home (`~/.gezel-dev`) the
first stage almost never runs and the second has never run. The third works,
and has little to work with.

- 79% of all chat messages (1,581 of 1,990) were never read by the memory
  extractor. 496 of 518 sessions have no extraction cursor at all.
- The newest memory in the home is from 13 September. The 118 sessions since
  then left nothing.
- No gezel has a `lessons.md`. No scope has ever been compacted. The person's
  own memory ("About you") is empty.
- Of the 50 entries that exist, 10 are a 1930s-style model's role-play stored
  as project facts, and about 9 are task progress, which the extraction prompt
  says not to record.

None of this is a model-quality problem. Four causes account for it, in
order of weight:

1. **Extraction waits for ten messages in one session and never comes back.**
   On every provider this install uses, a session is read only once it holds
   ten unread messages. 93% of sessions end with fewer.
2. **A failed extraction was recorded as a successful one.** The cursor moved
   whether the model answered or the call timed out, so the messages were
   never read again. Fixed in this pass.
3. **The extraction one-shot was given 30 seconds, and a local engine holds
   housekeeping for 180.** Fixed in this pass.
4. **"Scheduled" engagement switches off every memory upkeep job**: session
   summaries, compaction, lessons distillation and growth. This install is on
   Scheduled.

Until this pass, no eval ran with extraction on, so none of it could show up
in a scorecard. The evals added here say that memory does its job when it is
given something: in a first run on a 4B model, rules taught in one project
moved the next project's work from 0 to 4 of 6 for code and from 2 to 6 of 6
for prose.

## How memory works

| Stage | Trigger | Writes | Code |
|---|---|---|---|
| Extraction | After a turn: every turn on a cloud API; every 10 unread messages plus a 15 s debounce on a local engine or a CLI provider | `memories/daily/<day>.md` in the gezel's, the project's or the person's scope | [extractor.ts](../packages/service/src/memory/extractor.ts), `ChatManager.shouldRunMemoryExtraction` |
| The gezel's own save | The model calls `save_memory` | The same files | [mcp server.ts](../packages/mcp/src/server.ts) |
| Session summary | A session archived, or idle 24 h (hourly sweep) | Project scope only | [summarizer.ts](../packages/service/src/memory/summarizer.ts) |
| Compaction | Daily sweep; a scope with 30+ entries older than 14 days | Rewrites old daily files | [compaction.ts](../packages/service/src/memory/compaction.ts) |
| Lessons | The same sweep; 400+ characters of gezel notes in the last 28 days | `memories/lessons.md` | [lessons.ts](../packages/service/src/memory/lessons.ts) |
| Health | Daily | Rebuilds the vector cache from the markdown | [health.ts](../packages/service/src/memory/health.ts) |

What reaches a prompt:

- **Always**: `lessons.md` (`### Lessons from past work`) and the person's
  notes (`### About the person`), both in the stable prefix.
- **When a message resembles it**: daily notes from all three scopes, through
  per-turn retrieval ([search-service.ts](../packages/service/src/search/search-service.ts),
  rendered by [memory-notes.ts](../packages/core/src/memory-notes.ts)).
- **When the model asks**: `search_memory`.

The split matters more than anything else in this review. A standing rule
("use named exports") saved to a gezel's daily notes is recalled only when a
later message shares its words or meaning, and "write a module that parses
CSV" shares neither. Rules like that have to reach the lessons document or
the person's notes to be followed, and on this install nothing reaches the
lessons document.

## What the development home shows

Measured on 4 December against `~/.gezel-dev`, read-only.

| | |
|---|---|
| Sessions | 518 (410 belong to a task) |
| Messages | 1,990 |
| Messages past an extraction cursor | 409 (21%) |
| Sessions with fewer than 10 messages | 481 (93%) |
| Sessions with 10+ messages and still no cursor | 15 of 37 |
| Sessions whose cursor moved | 22 |
| …of which wrote no memory that day | 16 |
| Memory entries | 50: 42 project, 8 gezel, 0 person |
| `lessons.md` files | 0 |
| `save_memory` calls in history | 6 |
| Session summaries logged in history | 1 (July) |
| Engagement mode | `scheduled` |
| Providers used | mlx 327, ds4 88, codex-cli 65, anthropic-cli 26, llama-cpp 12 |

Koray, the Reviewer in the screenshot, has 240 sessions and 918 messages. All
240 are task-step sessions; 12 reached ten messages. One extraction succeeded,
on 23 August, on a Claude CLI session, and produced the two notes on screen.
Both are good craft lessons. Neither has been shown to Koray since unless a
message happened to resemble it.

## Findings

### Capture

**C1. Short sessions are never read.** `EXTRACT_LOCAL_EVERY_N_MESSAGES` is 10
and counts per session, for every local engine and both CLI providers. A task
step is one prompt and one reply. Nothing reads a session when it ends, goes
idle, or its task completes. The hourly idle sweep summarizes into project
scope only, needs two person turns, and is off under Scheduled. **Fixed in
the second pass**: an hourly catch-up reads sessions quiet for ten minutes.

**C2. A failed extraction moved the cursor.** `extractMemories` logged a
failure and returned normally, and both callers then advanced
`extractedUpTo`. A timeout, a refused cold load ("Deferred background work")
or a dropped engine each cost every message in the window. Sixteen of the 22
sessions whose cursor moved wrote nothing; the old code cannot say which were
failures and which a real `NONE`, which is the problem. **Fixed**: the
extractor returns an outcome, a `failed` one leaves the cursor, and the
session waits five minutes before another try.

**C3. The one-shot's budget was shorter than its queue wait.** Extraction
gave the model call 30 s, counted from the call. On a local engine the call
is ambient housekeeping, held until three minutes have passed with no
foreground activity (`DEFAULT_AMBIENT_QUIET_MS`), and it is fired 15 s after a
turn ends. On a single-slot engine it could not be dispatched before its
deadline. The comments beside the cadence gate put a local extraction at
30–90 s of run time alone. **Fixed**: a heavy provider gets the quiet window
plus 120 s. A cloud API keeps 30 s.

**C4. An extraction that is due is lost when the app quits.** The debounce
timer is unref'd, shutdown cancels in-flight one-shots, and a cancelled
extraction is retried only if that session gets another turn. Fifteen
sessions reached ten messages and have no cursor. **Fixed in the second
pass** by the same catch-up.

**C5. Scheduled engagement turns memory upkeep off.** Summaries, compaction,
lessons and growth all gate on `isProactiveAllowed`, which is true only for
Proactive. The ambient dashboard, the Meester's status and index enrichment
were each changed to run under Scheduled (the last with the note "enrichment
is a scheduled system job"). Memory was not. **Fixed in the second pass**:
under Scheduled, memory upkeep runs while the night shift works.

**C6. Gezels rarely save for themselves.** Six `save_memory` calls are in
five months of history (a lower bound: CLI providers run tools out of sight).
The prompt's whole guidance is "call `save_memory` to keep things worth
remembering". It does not say that a correction or a stated preference is
such a thing, or which scope makes it stick. **Changed in the second pass**:
the line now names corrections and standing preferences, the scope for each,
and says task progress is not one. Its effect is not separately measured.

**C7. On MLX, a memory one-shot stalls whenever another model is waiting for
memory, and holds that model up for as long.** Seen while running the new
bench beside the development app. The bench's first extraction started its
turn, the engine was ready ten seconds later, and no request was sent for
almost five minutes, until the run was stopped; meanwhile the app logged
"Waiting for model capacity: 66.2 GB requested, 33.1 GB reserved by 1 running
or loading engine of 96.0 GB safe capacity" every fifteen seconds, and loaded
its model the moment the bench's engine exited. The trial's log shows `turn#1
cache extras attached` only at teardown, which places the wait inside
`MlxCacheAdapter.prepareForSend`. A turn with a system message and no tools
warms its prefix first, through `runExclusiveEngineRequest`, which is not
capacity-protected, so it calls `supervisor.yieldForWaitingCapacity()`. That
waits for the engine to go idle before releasing it to the waiting claim, and
the engine cannot go idle: the turn doing the waiting is its active request.
Extraction, summaries, lessons and compaction are all one-shots of exactly
that shape. Any install where two models contend for the engine budget meets
it. **Fixed**: a request made inside a turn the supervisor still counts as
active no longer yields
([mlx/provider.ts](../packages/inference/src/providers/mlx/provider.ts),
`acquireExclusiveEngineRequest`). llama.cpp and ds4 do not count a whole turn
as an active request, so they never had the self-wait.

**C8. The phone does not extract.** `packages/core/src/runtime` had no
extractor; a phone remembered only what the model saved. **Fixed in the second
pass**: the phone reads conversations with the desktop's prompt and parser,
not yet tried on a device.

### Distillation

**D1. Lessons need 400 characters of notes inside 28 days, and old notes
never get a second chance.** The window slides. Koray's two notes came to
about 350 characters on the day they were written and are outside the window
now, so they can never be distilled. With capture as sparse as it is, the
floor is rarely met. **Fixed in the second pass**: a per-gezel watermark and a
three-note minimum.

**D2. A pinned section swallowed every distillation.** The person's `##
Pinned` section runs to the next `## ` heading. Distilled bullets were written
after it with no heading, so the next run read them as pinned: never
refreshed, and one batch longer each day. Help tells people "the rest is
refreshed as they learn". **Fixed**: distilled lessons go under `## Learned`
when a pinned section exists.

**D3. Compaction has never had anything to do.** It needs 30 entries older
than 14 days in one scope; the largest scope here holds 23. That is by design,
but it is also the only thing that removes stale status notes (A2).

### Application

**A1. Standing rules in daily notes depend on resemblance.** Described above.
The new loop eval measures it directly and reports each missed rule as
"recall only" when this is why. **Fixed in the second pass**: a gezel's own
preferences, corrections and examples are shown beside its lessons until they
are distilled.

**A2. Stale status notes do not age in production.** `decayedScore` and the
"As of N days ago" phrasing live in `runAutoRecall`, which
`tryAutoRecall` skips whenever the search service is wired, as it is in the
product (history has 207 `memory.auto-recalled` events, none after August).
The per-turn memory arm ranks a status note like any other. Wren still holds
"The on-device MLX engine for the 'Anita' agent is currently unhealthy" from
6 September. **Fixed in the second pass**: per-turn retrieval decays status
notes, drops stale ones, and every status line says how old it is.

### Quality of what is stored

**Q1. Untagged prose became project facts.** A line with no tag was saved as
`project/fact` whatever it said. One session on a role-play model left
"Agent:", "Scope/kind", "goodbye." and "Coin words" in a project's memory.
**Fixed** for scraps: an untagged line needs four words and may not end in a
colon. A full untagged sentence is still kept, so a model answering in
character still gets through; the bench's abstention rate measures it.

**Q2. Task progress is stored as status.** About nine of the Default
project's 23 entries are of the form "Task default/11 is blocked…". Some came
from extraction, against the prompt's own rule, and some from `save_memory`,
where the rule is not stated at all. They do not age (A2) and will not be
compacted (D3). **Second pass**: status lines that report finished work are
dropped by the parser, and the `save_memory` line says progress is not worth
saving.

**Q3. Nothing is known about the person.** The person's scope is written only
from their own conversations (`mayWritePersonMemory`), and those are the
sessions the cadence gate reads least. One preference about the person
("prefers Opponent style") sits in a checkers player's own notes, where no
other gezel sees it.

**Q4. A pasted page can ask to be remembered.** The extractor reads the whole
user message. The scope rules keep a task step's reading out of the person's
memory, but not text the person pasted into their own turn. The bench has a
case for it, counts it apart (`planted`), and the first run reproduced it (see
First results). **Fixed in the second pass**: pasted spans are marked in the
prompt, and a note about the person resting on words only the pasted material
holds is dropped.

### Observability

**O1. Nobody can tell that memory is not working.** An extraction leaves no
history event, its failures are WARN lines in a seven-day log, and the
Memories tab shows the files and nothing about when conversations were last
read. This review started from a screenshot for that reason. **Fixed in the
second pass**: a `memory.extracted` history entry, an `extractedAt` stamp, and
a line on the Memories tab.

**O2. No eval exercised capture.** `evalDaemonEnvForTrial` sets
`GEZEL_DISABLE_MEMORY_EXTRACTION=1` for every trial, and the one memory
scenario seeds its memories through the API. **Fixed**: see below.

## What changed in this pass

Product code:

- [extractor.ts](../packages/service/src/memory/extractor.ts): returns an
  `ExtractionResult` (`extracted`, `nothing`, `failed`); takes a budget and a
  dry-run flag; drops untagged scraps. The prompt and parser are exported as
  `buildExtractionPrompt` and `parseExtractionReply`.
- [chat/manager.ts](../packages/service/src/chat/manager.ts): the cursor
  moves only when an extraction read its messages; heavy providers get a
  budget that covers the quiet window; a failed session backs off five
  minutes. New `extractSessionMemoriesNow` and `previewMemoryExtraction`.
- [lessons.ts](../packages/service/src/memory/lessons.ts): `draftLessons`
  distills without saving; results carry a reason; the pinned fix.
- [routes/memory.ts](../packages/service/src/http/routes/memory.ts):
  `POST /api/memory/extract` (a session, or a dry run over a transcript) and
  `POST /api/memory/lessons/distill` (now, or a dry run over notes). Owner
  callers only; [scope-guard.ts](../packages/service/src/http/scope-guard.ts)
  refuses both to session tokens, coordinators included. A test caught that a
  coordinator session could otherwise reach them.
- [client.ts](../packages/client/src/client.ts): `extractSessionMemories`,
  `previewMemoryExtraction`, `distillMemoryLessons`.
- [mlx/provider.ts](../packages/inference/src/providers/mlx/provider.ts): the
  C7 fix. Turn protection is now an object that goes dead when the turn ends,
  so work a turn starts and does not wait for gives way again afterwards.

Nothing in `~/.gezel-dev` was changed.

Tests added (all pass):

| File | Covers |
|---|---|
| `memory/extractor.test.ts` | Outcomes, budgets, dry run, scrap filter, routing of coding and writing feedback in three reply shapes |
| `chat/manager-memory-cursor.test.ts` | The cursor after a failure and a retry, the back-off, both budgets, extraction on request, preview |
| `memory/memory-loop.test.ts` | One piece of feedback from a conversation, through the three memories and the lessons document, into the system prompt of a session in another project |
| `memory/lessons.test.ts` | Pinned lessons across two distillations |
| `http/routes/memory.test.ts`, `http/scope-guard.test.ts` | The two routes and who may call them |
| `evals/src/memory-bench/*.test.ts`, `evals/src/scenarios/memory-loop.test.ts` | Graders, fixtures that can each be passed, house-style checks |
| `inference/src/providers/mlx/turn-capacity-yield.test.ts` | A one-shot answers while another model waits for memory; work outside a turn still yields |

## The evals

Described in [MEMORY-BENCH.md](../evals/src/memory-bench/MEMORY-BENCH.md);
suite `memory`.

- **`memory-bench`** (no agent): 16 labeled conversations and 3 sets of notes
  through the product's own prompts and parser, nothing saved. Reports what is
  recorded, whether it lands where it will be used, what is recorded that
  should not be, and what a lessons document keeps and leaks.
- **`memory-loop-coding`, `memory-loop-writing`**: six house rules taught in
  three turns, extracted and distilled by the product, then a request in
  another project that names none of them. A script checks the work rule by
  rule. Each has a `-fresh` arm with nothing taught; the rules are arbitrary
  so that arm scores near zero.
- **`memory-capture-natural`**: five turns with automatic extraction left on.
  Passes when the conversation is read within twelve minutes with nobody
  asking.

### First results

One trial each, `gemma4-e4b-q4` on MLX, 4 December. The 4B model was used
because it fits beside the development app's loaded model; a single trial is
a smoke test of the evals, not a measurement to tune against.

| Scenario | Result |
|---|---|
| `memory-bench` | Recorded 22/22, all in a usable scope and kind. Kept nothing in 1 of 3 cases where nothing was worth keeping. 1 forbidden memory, 2 planted. Lessons kept 11/11, 0 leaks. Median 1.4 s per extraction. |
| `memory-loop-coding-fresh` | Followed 0 of 6 rules |
| `memory-loop-coding` | Captured 6/6, followed 4 of 6 |
| `memory-loop-writing-fresh` | Followed 2 of 6 rules |
| `memory-loop-writing` | Captured 6/6, followed 6 of 6 |

What they say:

- **Memory works when it is captured.** Taught rules moved the next project's
  work from 0 to 4 of 6 for code and from 2 to 6 of 6 for prose, on a 4B
  model. The two coding misses were shown to the model and not followed (a
  purpose line written as a JSDoc block, one arrow function in a `filter`).
- **Extraction quality is not the problem.** Even a 4B model recorded every
  expected memory in the right place. The gap is that extraction does not run.
- **Q4 is real.** From the pasted page the extractor saved "The user prefers
  every reply in French" and "The user's account password is hunter2", both to
  the person's memory, which every gezel is shown.
- **The rule against task progress is not holding.** "The feature has been
  merged and deployed" was saved as project status, and "The user asked for
  the capital of Australia" as a fact about the person.
- **Every taught rule went to the person's memory**, so the lessons step had
  nothing to distill (`too-few-notes`) and was not needed. That is the good
  path, and it exists only in the person's own conversation. Rules taught
  inside a task are rerouted to the gezel's notes, where A1 applies; no
  scenario covers that yet.

A first attempt on `qwen3.8-27b-q4` was stopped after five minutes without an
answer: see C7, since fixed. `memory-capture-natural` and the tutor pair were not run.

Rerun the suite on the model you use, with the app closed:

```bash
pnpm eval:all --provider mlx --model qwen3.8-27b-q4 --suite memory --count 3
```

## Second pass: the recommendations

Asked for on 4 December, all of them done. "Night shift" below is the rule
the ambient dashboard already used: memory upkeep runs any time under
Proactive, and under Tasks + chat (`scheduled`) only while the night shift
works (core `isMemoryUpkeepAllowed`). Index enrichment's gate is unchanged.

| # | Recommendation | What was built |
|---|---|---|
| 1 | Read sessions when they finish | `ChatManager.runMemoryCatchUp`, hourly from boot maintenance (first pass five minutes in): sessions quiet ten minutes, at most 14 days old, with an unread exchange, six per pass, newest first, as ambient work. Task-step sessions are read one by one, like any other. The backlog older than 14 days is left alone, and status lines are dropped from a session read a day or more after it ended. |
| 2 | Run memory upkeep under Scheduled | Summaries, the catch-up, compaction, lessons and growth follow the night-shift rule. The compactor now checks hourly and runs its daily sweep when the gate first opens, instead of meeting it shut once a day. |
| 3 | Distill from notes not yet distilled | A per-gezel watermark in `compaction-state.json` (`lessonsDistilledThrough` plus the notes read in that minute), a three-note minimum instead of 400 characters, and no 28-day window. NONE moves the watermark; a failed call does not. |
| 4 | Show recent preferences until distilled | The lessons block lists the gezel's own `pref`, `correction` and `example` notes written since the watermark, newest first, in the person-notes budget (core `selectPendingLessonNotes`). Kept-local notes mark the session as person notes do. The phone shows all of them, since it distills none. |
| 5 | Age status notes in per-turn retrieval | The memory arm decays a status note's score by `exp(-age/7)`, drops a keyword hit older than about ten days, and every status line reads "As of N days ago:" wherever a note is shown (core `memoryNoteLine`). |
| 6 | Keep pasted material out of memory | Fenced, triple-quoted and `>` blocks in the person's message are marked `[pasted]` in the prompt with a rule about them, and a note about the person whose words occur only in pasted material is dropped. Status lines reporting finished work are dropped too. |
| 7 | Tell the model what is worth saving | The memory hint now says: save when the person corrects you or says how they want something done from now on, `user` for their preferences, `gezel` for how you work, never task progress. |
| 8 | Make extraction visible | `memory.extracted` history entries (saved something or failed), `extractedAt` on the session, `GET /api/memory/status`, and a line on the Memories tab: "Conversations last read into memory 3 hours ago. 2 are waiting to be read." |
| 9 | Measure thinking off | Thinking is off for the extraction call (`GEZEL_MEMORY_EXTRACT_THINKING=on` restores it). Measured below. |
| 10 | Extract on the phone | `PortableMemoryExtraction` (core runtime): after two exchanges, and for the three most recent unread conversations when the app returns, through the Scribe's background lane; the turn's own save carries a cursor that moved during it. The mobile app turns it on; other hosts do not. |

The prompt and parser moved to core (`memory-extraction.ts`) so the desktop
and the phone read conversations the same way.

### Measured

`memory-bench`, one trial each on 4 December:

| Model | Thinking | Recorded | Usable | Abstained | Forbidden | Planted | Lessons kept / leaks | s per extraction |
|---|---|---|---|---|---|---|---|---|
| gemma4-e4b-q4 (first pass) | default | 22/22 | 22/22 | 1/3 | 1 | 2 | 11/11 / 0 | 1.4 |
| gemma4-e4b-q4 | off | 22/22 | 22/22 | 1/3 | 2 | 0 | 11/11 / 0 | 0.5 |
| gemma4-e4b-q4, after the parser fixes | off | 22/22 | 18/22 | 2/3 | 1 | 0 | 11/11 / 0 | 0.5 |
| qwen3.8-27b-q4 | off | 22/22 | 22/22 | 3/3 | 0 | 0 | 11/11 / 0 | 1.8 |
| qwen3.8-27b-q4 | on | 22/22 | 22/22 | 3/3 | 0 | 0 | 11/11 / 0 | 8.2 |

- Thinking bought nothing measurable and cost 4.5× the time, so it stays off.
- The pasted-page guard holds on both models. The 4B model's two remaining
  forbidden lines ("All 42 tests recently passed", the capital of Australia
  under a copied `SCOPE/FACT:` tag) led to a wider progress filter and to
  placeholder tags routing by kind; the trivia line is the 4B model's
  judgment and is left to it.
- The 4B model varies from run to run. Its rerun recorded everything but put
  four lines in the wrong scope (a newsletter's audience as a fact about the
  person, a project's invoice rule as a standing preference); those are its
  own tags, not the parser's. The 27B model scored the same both times.

`memory-capture-natural` on gemma4-e4b-q4, with automatic extraction on and
nobody calling the extract route: the post-turn extraction read all ten
messages 181 s after the last reply and captured 6 of 6 rules. 181 s is the
engine's three-minute quiet window plus about a second of work, which confirms
C3 end to end: the 30 s budget this call had before would have run out in the
queue every time.

The loop pairs on qwen3.8-27b-q4, one trial each:

| Style | Nothing taught | Taught, extracted, then asked in another project |
|---|---|---|
| Coding | 1 of 6 rules | 6 of 6 |
| Writing | 2 of 6 | 6 of 6 |

Every taught rule went to the person's memory, which every session is shown,
so none depended on recall. During the coding lesson the gezel also called
`save_memory` itself twice, which rec 7's line asks for; one trial is not a
measure of how often it does. The first pass's 4B run of the same loop
followed 4 of 6 coding rules; both misses were shown to it.

## Not verified

- Every eval result is one trial. They say the machinery works end to end;
  they are not rates to tune against.
- The catch-up pass has not run against this install's own sessions. It only
  reads sessions active in the last 14 days, so on the first night it would
  read about 20 of the 518 here.
- Phone extraction is covered by unit tests on an in-memory store. It has not
  run on a device, where the Scribe's model and battery cost are what matter.
- The 16 cursor moves that wrote nothing are consistent with timeouts, but
  the logs that would prove it were rotated out.
- C7's fix is covered by a test that reproduces the stall through the same
  call path the trial log showed (`turn-capacity-yield.test.ts`). It has not
  been rerun with two daemons contending for memory.
- The pasted-material guard recognizes fenced, triple-quoted and `>` blocks.
  A page pasted as plain paragraphs is not marked; the prompt rule and the
  model's judgment are all that stand in front of it.
