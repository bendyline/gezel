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
in a scorecard.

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
scope only, needs two person turns, and is off under Scheduled. **Open: see
recommendation 1.**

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
sessions reached ten messages and have no cursor. **Open**: recommendation 1
covers it.

**C5. Scheduled engagement turns memory upkeep off.** Summaries, compaction,
lessons and growth all gate on `isProactiveAllowed`, which is true only for
Proactive. The ambient dashboard, the Meester's status and index enrichment
were each changed to run under Scheduled (the last with the note "enrichment
is a scheduled system job"). Memory was not. **Open: recommendation 2.**

**C6. Gezels rarely save for themselves.** Six `save_memory` calls are in
five months of history (a lower bound: CLI providers run tools out of sight).
The prompt's whole guidance is "call `save_memory` to keep things worth
remembering". It does not say that a correction or a stated preference is
such a thing, or which scope makes it stick. **Open: recommendation 6.**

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
it. **Open, and outside memory code**: see recommendation 10.

**C8. The phone does not extract.** `packages/core/src/runtime` has no
extractor; a phone remembers only what the model saves. Found by search, not
tested.

### Distillation

**D1. Lessons need 400 characters of notes inside 28 days, and old notes
never get a second chance.** The window slides. Koray's two notes came to
about 350 characters on the day they were written and are outside the window
now, so they can never be distilled. With capture as sparse as it is, the
floor is rarely met. **Open: recommendation 3.**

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
"recall only" when this is why.

**A2. Stale status notes do not age in production.** `decayedScore` and the
"As of N days ago" phrasing live in `runAutoRecall`, which
`tryAutoRecall` skips whenever the search service is wired, as it is in the
product (history has 207 `memory.auto-recalled` events, none after August).
The per-turn memory arm ranks a status note like any other. Wren still holds
"The on-device MLX engine for the 'Anita' agent is currently unhealthy" from
6 September. **Open: recommendation 5.**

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
compacted (D3).

**Q3. Nothing is known about the person.** The person's scope is written only
from their own conversations (`mayWritePersonMemory`), and those are the
sessions the cadence gate reads least. One preference about the person
("prefers Opponent style") sits in a checkers player's own notes, where no
other gezel sees it.

**Q4. A pasted page can ask to be remembered.** The extractor reads the whole
user message. The scope rules keep a task step's reading out of the person's
memory, but not text the person pasted into their own turn. The bench has a
case for it and counts it apart (`planted`).

### Observability

**O1. Nobody can tell that memory is not working.** An extraction leaves no
history event, its failures are WARN lines in a seven-day log, and the
Memories tab shows the files and nothing about when conversations were last
read. This review started from a screenshot for that reason.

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

**Not yet run against a model.** The trial daemon runs the built
`packages/service/dist`, which needs a rebuild to carry the new routes, and
the development app was running from this checkout during this work, so
nothing was rebuilt. Source-level tests cover the routes, graders and
fixtures. After the next `pnpm build`:

```bash
pnpm eval:all --provider mlx --model qwen3.8-27b-q4 --suite memory --count 1
```

## Recommendations

In order of how much each changes what gezels remember.

1. **Read sessions when they finish.** An hourly pass over sessions that
   have unread messages and have been idle a few minutes, calling the
   extraction this pass added, as ambient work, a few sessions at a time,
   recent sessions first. It closes C1 and C4. Two choices to make: whether
   task-step sessions are read one by one or once per finished task, and
   whether the pass reads the existing backlog or only sessions from now on.
   Reading 500 old sessions would also write months-old status notes dated
   today.
2. **Run memory upkeep under Scheduled.** Gate summaries, compaction and
   lessons on `isTaskWorkAllowed`, as enrichment does, or on the night shift,
   as the dashboard does.
3. **Distill from notes not yet distilled, not from the last 28 days.** Keep
   a watermark per gezel. Count notes (three, say) instead of characters.
4. **Show a gezel its own recent preferences and corrections until they are
   distilled.** `selectPersonNotes` already does this for the person's notes
   with a character budget and no model call. The same for gezel-scope `pref`
   and `correction` entries removes the dependence on resemblance (A1).
5. **Age status notes in per-turn retrieval.** Move `decayedScore` and the
   "as of" phrasing into the memory arm of the search service.
6. **Tell the model what is worth saving.** One line: a correction or a
   stated preference gets saved, to which scope, and task progress does not.
   Measure it with the loop eval before keeping it.
7. **Make extraction visible.** A `memory.extracted` history event with
   counts, and one line in the Memories tab: when conversations were last
   read, and how many are waiting.
8. **Measure extraction with thinking off.** The call is structured and
   short. `memory-bench` gives recall and seconds per call, so an A/B is one
   run each way.
9. **Extract on the phone**, once the desktop numbers are known.
10. **Do not let a turn wait for its own engine to go idle** (C7). A request
    made from inside a protected turn should skip the capacity yield, as the
    turn's own generation request already does (`capacityProtected`). The
    provider has `turnProtection` to tell. This is engine code with a long
    incident history, so it was left alone here.

The existing junk in `~/.gezel-dev/projects/just-chat/memories/` and the
stale status notes can be removed from the Memories tab; they were left as
found.

## Not verified

- No model has run the new evals, so there are no extraction-quality numbers
  in this document.
- The 16 cursor moves that wrote nothing are consistent with timeouts, but
  the logs that would prove it were rotated out.
- C3's "could not be dispatched" follows from the queue code for a
  single-slot engine. MLX with a batch width above one can dispatch ambient
  work sooner; `memory-capture-natural` is the check.
- C8 rests on a search of `packages/core/src/runtime`.
