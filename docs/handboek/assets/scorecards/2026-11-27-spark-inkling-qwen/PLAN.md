# Inkling 2 Mini vs Qwen 3.8 27B — plan (written before any scorecard data)

Owner's question (2026-11-26): how does Inkling 2 Mini compare against Qwen 3.8 27B
across all four scorecard suites, three runs each, judged by Claude Sonnet 5.5?

## Setup

- Device: DGX Spark (GB10, 121 GB unified), native 0.1.65 (llama.cpp v1.1.0, build
  12774, commit 17152752), gezel main f3e73d23 plus the uncommitted Inkling changes
  (looped-core KV pricing in inference, MLX geometry), built 2026-11-26.
- Models, each at its catalog default on CUDA:
  - `qwen3.8-27b-q4`: UD-Q4_K_M + DFlash2 drafter (`draft-dflash`, nMax 4), gilde 0.3.14 entry.
  - `inkling2-mini-26b-nvfp4`: ggml-org NVFP4 GGUF + mmproj Q8_0 + unsloth DSpark
    drafter, with the tuning the tuning pass settles on (recorded in
    `tune-inkling2-mini-26b-nvfp4/` and in the catalog copy's manifest).
- Catalog: one copy for both arms, `gilde/data` here (gilde checkout 63769bf1c data,
  whose Qwen entry is byte-identical to gilde 0.3.14, plus the Inkling entry),
  via `GEZEL_GILDE_DATA_DIR`.
- Suites: core (11), productivity (13), developer (10), complex-work (9) = 43
  scenarios; `--count 1 --count-strict` per cell; 3 rounds, model order alternating
  by round and suite (`run.sh`). Scenario default ceilings (no `--timeout`).
- Judge: `GEZEL_JUDGE_MODEL=claude-sonnet-5-5 pnpm eval:judge-sweep --run-id <round>`
  after each round. The rubric covers about 21 of the 43 scenarios.

## Endpoints

1. Pass rate per model, overall and per suite.
2. Paired by scenario, Inkling minus Qwen: pass-rate difference and Sonnet judge
   mean difference, with 95% bootstrap CIs over scenarios (`analyze.mjs`).
3. Throughput and cost: median generation t/s, draft acceptance, median trial
   minutes, total hours.
4. Secondary, descriptive only: Qwen here vs Qwen's DFlash2 arm of the spec-ab
   study (v0.9.0, native 0.1.62, gezel 9e5fd58f, 3 rounds). Engine and framework
   both changed, so a difference there is drift, not an engine-only effect.

## Validity checks

- Each trial must run its model's catalog speculation (llama-server's own
  `common_speculative_init_result` lines in daemon.log); others are excluded and listed.
- After each round: `find evals/runs/scorecard-inkling-qwen-2026-11-27-rN -name llm-judge.json | wc -l`
  must be near the rubric's coverage (the spec-ab round 2 judge pass silently judged 0).
- Wall-clock stops are reported; a bound with them left out is printed beside the estimate.
- Inkling's model card warns of repetitive reasoning loops: count `turn.ramble-detection`
  firings and `reasoning budget` stops per model.

## Not decided by this run

Whether Inkling ships as a default anywhere. This run ranks it against one model on one box.

## Deviation (2026-11-27 05:30, after round 1 core + productivity)

Inkling's round-1 productivity cell showed 23 constrained-turn aborts in 24 trials
(Qwen: 0 in 15), failing conflict-synthesis and wikipedia-research-brief outright.
Cause: a gezel integration gap, not the model. Constrained turns pin depth dials to
`low`; Inkling's template has no `enable_thinking` and still reasons at `low`, and even
at `none` it writes 1-3K chars of analysis before a hard repair, against a 1,024-char cut-off.
Fix (core `local-loop`, Inkling-only branches; Qwen's code path is unchanged):
`reasoning_effort: none` on constrained turns, plus LFM2.5-24B's engine-budgeted allowance
(1,024-token engine budget, 6,144-char guard). Verified on both scenarios
(`tune-inkling2-mini-26b-nvfp4/C-engine-budget/`: 2/2 pass). Core dist rebuilt 05:09/05:19
with the driver paused between cells. Inkling's round-1 core and productivity cells were
moved to `scorecard-…-r1/pre-fix/` and are re-run on the fixed build after round 3,
so every analyzed Inkling trial ran on the same code. Qwen's round-1 cells stand.

Also found, not fixed (affects both models): the file-turn planner classifies the
wikipedia prompt ("First call `search_wikipedia` ...") as an immediate write and offers
only `write_file`. Qwen survives by writing from memory and being refused by the
grounding ledger; Inkling first refuses to fabricate. Left for a separate change.

## Round 1 notes (2026-11-27 17:15)

- Round 1 ended 17:08. Complex-work: Qwen 9/9 (284 min, author-gate-script alone 133 min), Inkling 7/9 (232 min).
- Inkling craftbook-edit-midtask: every live-task `craftbook_write` changed the polish prompt AND its `next`
  (to route into a new verify step); the started-task guard refuses changing where a step leads, so the whole
  write failed and the prompt fix never landed. Qwen hit the same refusal once, then resent with routing
  unchanged and passed. Model adaptation failure; the refusal text could say the prompt may still change.
- Inkling craftbook-author-linear: authored a gate `contains` pattern `(?i)PASS`. `craftbook_write` accepted it
  (schema only requires a non-empty string, core `schemas/craftbook-test.ts`); at gate time `new RegExp`
  throws and `checks/files.ts` answers `invalid gate pattern` forever, and a started task's gate cannot be
  edited. Framework bug affecting any model: validate (or translate a leading `(?i)` to flag `i`) at authoring
  time. NOT fixed mid-run, to keep rounds 1-3 on one build for both models.
- f6fe5ac2 (owner's commit at 09:02) is exactly the uncommitted loopSpan + constrained-turn changes; dist unchanged.

## Round 2 notes (2026-11-28 07:00)

Round 2 ran 17:08 -> 06:54 (13 h 46 m). First round with Inkling core + productivity on the
constrained-turn fix: 24/24 (pre-fix r1 copies: 21/24).

| r2 | Qwen | Inkling |
|---|---|---|
| core | 11/11 | 11/11 |
| productivity | 12/13 | 13/13 |
| developer | 10/10 | 9/10 |
| complex-work | 8/9 | 5/9 |

Failures (all failureMode model-stuck):
- Inkling author-fanout: 5 rewrites without sniff movement (retry loop, 34 min).
- Inkling author-gate-script: left its task paused; 4 repair attempts unchanged.
- Inkling export-generalize: 39 tool calls, 3 rewrites, ignored the retry-loop nudge (53 min).
- Inkling edit-midtask: second miss in two rounds (stalled 18 min after 5 calls).
- Inkling codemod-sweep: sites.md had 0 recognizable citations, rewrote identical bytes.
- Qwen author-fanout: recipe repeated steps per store instead of declaring a fanout.
- Qwen constrained-comms: 135 words vs a 140-220 band, 4 attempts (1.3 min).

Judge coverage is by design: judge-sweep judges only trials with an artifact
(r1: 26 judged, 36 skipped "no artifact"; Qwen 19/43, the same as the November baseline).

## Round 3 notes (2026-11-29 01:20)

Round 3 ran 06:54 -> 01:11 (18 h 17 m; Qwen complex-work alone 6 h 46 m, with
author-gate-script 166 min and author-fanout 143 min, both passed).

| r3 | Qwen | Inkling |
|---|---|---|
| core | 10/11 | 11/11 |
| productivity | 12/13 | 11/13 |
| developer | 10/10 | 9/10 |
| complex-work | 9/9 | 6/9 |

Failures:
- Inkling author-fanout, author-gate-script (model-stuck, 10-12 min with no progress),
  export-generalize (chat stalled, ignored the re-engage nudge).
- Inkling bug-fix-tdd: rewrote repro.md with identical bytes after repair feedback.
- Inkling spreadsheet-model: hit the 60 min ceiling. Not a throughput artifact: for its
  last 20 min it only read and grepped (one call every ~165 s, ~6k reasoning tokens each,
  sniff fixed at 2143 B), 111k tokens generated at 40 t/s.
- Inkling plan-and-estimate: plan table missing a required row, 4 attempts unchanged.
- Qwen conflict-synthesis: kept a superseded value, 4 attempts.
- Qwen constrained-comms: 133 words vs 140-220 (r2 missed the band too, at
  135 words; r1 passed).
