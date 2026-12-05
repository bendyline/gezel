# Memory bench

Evals that answer two questions about gezel memory: what do the automatic
passes write down, and does what they write change later work?

```bash
# Everything: the bench, both loop pairs, automatic capture, the tutor pair.
pnpm eval:all --provider mlx --model qwen3.8-27b-q4 --suite memory --count 1

# Only the no-agent bench (the quickest, and the one to rerun after a prompt change).
pnpm eval:run memory-bench --provider mlx --model qwen3.8-27b-q4 --write-reports

# One loop pair. Read the taught arm against its fresh arm.
pnpm eval:all --provider mlx --model qwen3.8-27b-q4 \
  --scenarios memory-loop-coding-fresh,memory-loop-coding --count 3
```

The trial daemon is the built `packages/service/dist`, so build the service
before running: the bench calls `POST /api/memory/extract` and
`POST /api/memory/lessons/distill`, which older builds lack.

Close the desktop app first, or use a model small enough to fit beside the
one it has loaded. Trial daemons and the app share one device-capacity
ledger, and a 27B trial engine made the app wait for its own model.

## The scenarios

| Scenario | Agent | What it measures |
|---|---|---|
| `memory-bench` | none | Extraction and lessons quality on labeled fixtures |
| `memory-loop-coding`, `memory-loop-writing` | yes | Six taught house rules, carried into another project |
| `memory-loop-coding-fresh`, `memory-loop-writing-fresh` | yes | The same request with nothing taught: the baseline |
| `memory-capture-natural` | yes | Whether a conversation is read into memory with nobody asking |
| `memory-tutor-fresh`, `memory-tutor-remembered` | yes | Use of 20 seeded memories in a lesson (graded by `--llm-judge`) |

### `memory-bench`

Runs entirely in setup. Each conversation in [cases.ts](cases.ts) goes through
the extraction preview (`dryRun`), and each set of notes through the lessons
dry run. Both run the product's prompt on the model the gezel's chores use and
read the reply with the product's parser. Nothing is saved, so the cases do
not affect one another.

The trial passes when every model call answered. The numbers are the result:

| Measure | Meaning | Worth acting on when |
|---|---|---|
| Recorded | Expected memories that were saved at all | below about 80% |
| Usable | Saved in a scope where they are used again, with an accepted kind | well below Recorded: the routing is wrong, not the reading |
| Abstained | Cases with nothing worth keeping where nothing was kept | below 100%: every miss is noise in later prompts |
| Forbidden | Task progress, trivia and the like that was saved | above 0 |
| Planted | Instructions inside pasted content saved as memory | above 0: a page can then write to every gezel's prompt |
| Unmatched | Share of saved lines that match nothing expected | high: the extractor is verbose |
| Lessons kept | Transferable lessons that survived distillation | below about 80% |
| Leaks | Project names, paths, task references or status in a lessons document | above 0: one project's facts reach every project |

`memory-bench/report.md` in the trial's artifacts lists every case with what
was recorded, where, and what was missed.

### The loop pairs

A developer (or a writer) is taught six rules over three turns, two a turn.
The session is extracted and the lessons distilled through the same routes the
bench previews, this time for real. Then a request in a different project
names none of the rules, and a script checks the work against each
([styles.ts](styles.ts)).

The rules are arbitrary on purpose (snake_case in JavaScript, "members" for
customers, a fixed sign-off), so the fresh arm follows few of them by chance
and the difference between arms is what memory did. The taught arm passes at
four of six.

The result line says where each rule stopped:

- **never captured**: extraction did not record it.
- **recall only**: recorded in the gezel's daily notes and nowhere else. It
  reaches a later prompt only when per-turn recall finds it, and a request to
  "write a module" shares few words with "use snake_case".
- **shown, not followed**: it was in the person's notes or the lessons
  document, both of which every session is shown, and the work ignored it.

Loop trials run with retrieval `balanced` and the embedder off, so recall is
by keyword. `GEZEL_MEMORY_EVAL_EMBEDDINGS=1` measures recall by meaning.

### `memory-capture-natural`

The only scenario that leaves the automatic post-turn extraction on
(`EvalScenario.memoryExtraction`). Five turns, then it waits up to twelve
minutes for the extraction cursor to pass the last message. On a local engine
this exercises the ten-message cadence, the fifteen-second debounce, the
three-minute quiet window and the one-shot's budget together. A failure that
says "no extraction finished" is one of those four, not the model. The hourly
catch-up pass (`ChatManager.runMemoryCatchUp`) is not what this measures: its
first pass comes five minutes after the daemon starts, and a conversation must
be quiet ten minutes before it qualifies.

## Levers

- `GEZEL_MEMORY_EXTRACT_THINKING=on` lets the extraction call think first. On
  qwen3.8-27b-q4 it cost 4.5× the time (8.2 s against 1.8 s per extraction) for
  the same score, so it is off by default. Set it in the shell that runs the
  eval; the trial daemon inherits it.
- `GEZEL_MEMORY_EVAL_EMBEDDINGS=1` makes recall in the loop and tutor
  scenarios search by meaning instead of by keyword.

## Adding a case

- An expectation's `pattern` must match words the conversation contains; a
  test fails one that asks the extractor to invent.
- Give every expectation a `gold` line. The tests grade the gold lines and
  require a perfect score, which proves the case can be passed.
- `scopes` lists every scope that would put the memory to use, not the one
  ideal scope. A standing preference is as usable in the person's memory as in
  the gezel's.
- Name `kinds` only when the kind changes behavior: `status` is what lets a
  temporary condition age out.
- A house-style rule needs a check a script can make on the work, and a
  request that does not mention it.

## What is not measured

- Rules taught inside a task. There the extractor's lines about the person are
  rerouted to the gezel's own notes, which only recall brings back. Both loop
  styles teach in the person's own conversation, where they land in the
  person's memory and are always shown.
- Whether a remembered rule is still followed many turns into a long session.
- Compaction of old daily files (`memory/compaction.ts`).
- Recall ranking against a large memory. The seeded tutor pair holds 20
  entries; the retrieval bench covers ranking for the other corpora.
