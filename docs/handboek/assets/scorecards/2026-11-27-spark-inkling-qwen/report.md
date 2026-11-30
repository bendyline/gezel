# Inkling 2 Mini vs Qwen 3.8 27B: scorecard (native 0.1.65, llama.cpp v1.1.0)

2026-11-29. DGX Spark (GB10, 121 GB unified). Four scorecard suites (43 scenarios), three
rounds, both models at their catalog defaults on CUDA (Qwen UD-Q4_K_M + DFlash2 nMax 4;
Inkling NVFP4 + DSpark nMax 2), Claude Sonnet 5.5 judging; one catalog copy for both arms.
Gezel f6fe5ac2 for every analyzed trial, with one exception: Qwen's round-1 core and
productivity ran f3e73d23 before the constrained-turn fix, whose branches apply only to
Inkling. Every llama.cpp launch used a micro-batch (ubatch) of 512, set by the harness's
device-safety guard, which outranks a model's own value: that is Qwen's default but
raised Inkling's catalog 128 (a larger attention compute buffer; prefill barely moves).
Plan, deviation and per-round notes are in `PLAN.md`; numbers come from `analyze.mjs`
(`results.md`, `results.json`).

## Verdict

Qwen 3.8 27B is still the stronger model here, though neither planned endpoint is
statistically significant: Inkling passed 6.2 points fewer (exact p = 0.14) and was
reviewed 0.21 points lower (p = 0.18). Inkling 2 Mini matches Qwen on the everyday suites
(core, productivity) and is reviewed higher on the judged builds (the games and the pet
shop). It falls behind on craftbook authoring and editing (complex-work 18/27 vs 26/27:
every one of the five scenarios that differed favored Qwen, p = 0.06, the smallest p five
scenarios can reach) and is reviewed lower on all six judged developer scenarios (-0.88
points, p = 0.03). Those two are per-suite views, not the plan's endpoints. Its faster
decode is offset by half Qwen's prefill speed, so it is not faster in practice except
where Qwen spends hours finishing work Inkling gives up on.

## Results

258 trials, none excluded (every trial ran its model's catalog speculation).

| | Inkling 2 Mini | Qwen 3.8 27B |
|---|---|---|
| **Passed** | **116/129 (89.9%)** | **124/129 (96.1%)** |
| core | 33/33 | 32/33 |
| productivity | 37/39 | 37/39 |
| developer | 28/30 | 29/30 |
| complex-work | 18/27 | 26/27 |
| By round | 41, 38, 37 of 43 | 42, 41, 41 of 43 |
| Sonnet judge mean (57 judged trials each) | 6.41 | 6.61 |
| Median generation speed | 43.7 t/s | 37.0 t/s |
| Draft acceptance | 75% | 58% |
| Median prefill speed | 421 t/s | 832 t/s |
| Median trial | 4.2 min | 3.4 min |
| Total time | 22.9 h | 24.0 h |

Paired by scenario, Inkling minus Qwen (95% bootstrap CI over scenarios; exact two-sided
sign-flip p over the scenarios whose models differ):

| Scope | Pass-rate difference | p | Judge difference (judged scenarios) | p |
|---|---|---|---|---|
| All 43 | -6.2 pts [-13.2, 0.8] | 0.14 | -0.21 [-0.49, 0.07] (19) | 0.18 |
| core | +3.0 [0.0, 9.1] | 1 | +0.63 [0.53, 0.77] (3) | 0.25 |
| productivity | 0.0 [-10.3, 12.8] | 1 | -0.13 [-0.35, 0.12] (9) | 0.35 |
| developer | -3.3 [-10.0, 0.0] | 1 | **-0.88 [-1.16, -0.58]** (6) | 0.03 |
| complex-work | **-29.6 [-48.1, -11.1]** | 0.06 | +0.53 (1) | 1 |

Leaving out the four speed-sensitive failures (three Inkling, one Qwen), which favors
Inkling, the pass-rate difference is -4.7 pts [-11.6, 1.6].

The judge rubric covers 19 of the 43 scenarios; the judge scores only trials that leave a
deliverable, the same coverage as the November baseline.

## Where the models differ

**Craftbook authoring and editing (complex-work).** Inkling failed 9 of 27; Qwen 1.
Scenarios Inkling missed in two of three rounds: author-fanout, author-gate-script,
export-generalize, edit-midtask. Every failure was a loop rather than a crash: rewriting
the same craftbook without progress, leaving its task paused, or ignoring the nudge to
continue. Qwen passes the same scenarios but slowly (author-gate-script took 133 and 166
min, author-fanout 143 min), which is why its complex-work suite cost 15.4 h against
Inkling's 11.7 h.

**Developer work.** Pass rates are close (28/30 vs 29/30), but Sonnet scores Inkling lower on
all six judged developer scenarios: codemod-sweep -1.40, deep-security-review -1.10,
refactor-module -1.07, bug-fix-tdd -0.87, code-review -0.50, api-contract-review -0.33.

**Builds.** Sonnet scores Inkling higher on every judged core build: tictactoe +0.77,
tankcombat +0.60, petshop +0.53.

**Productivity.** A tie on pass rate. Qwen's two misses are the same near-miss twice: the
constrained-comms notice came in at 135 and 133 words against a 140-220 band. Inkling's
two misses were a spreadsheet-model timeout (its last 20 minutes were reads and searches,
one call every ~165 s, with the spreadsheet unchanged) and a plan table missing a
required row.

All of Inkling's failures by scenario (rounds): author-fanout (2, 3), author-gate-script
(2, 3), author-linear (1), edit-midtask (1, 2), export-generalize (2, 3), bug-fix-tdd (3),
codemod-sweep (2), spreadsheet-model (3), plan-and-estimate (3). Qwen's: author-fanout (2),
conflict-synthesis (3), bug-fix-tdd (1), constrained-comms (2, 3).

## Speed

Inkling decodes 18% faster and its DSpark drafter is accepted far more often than Qwen's
DFlash2 (75% vs 58%), but it prefills at half Qwen's speed. On the three suites both models
mostly finish, Inkling took 11.2 h to Qwen's 8.6 h. Its total came out lower only because
Qwen kept working on complex-work trials that Inkling abandoned. Inkling also reads less
input (11.0M tokens vs 20.3M) and generates less output (1.38M vs 1.72M).

## Reasoning on constrained turns

Round 1 exposed an integration gap: Inkling's template has no `enable_thinking` and
still reasons at effort `low`, so gezel's 1,024-character reasoning limit on single-action
turns cut it off before it called the tool (23 cut-offs in 24 trials; 21/24 passed). The
fix in f6fe5ac2 pins Inkling to `none` on those turns and gives it LFM2.5-24B's
engine-budgeted allowance; the affected cells were rerun on it (24/24). Cut-offs fell to
18 in the same 72 core and productivity trials across three rounds (about three quarters
fewer per trial), 42 in 23 of Inkling's 129 trials overall, and none decided a trial:
plan-and-estimate (round 3) had two, but its repairs still landed and it failed on
content. The remaining ones hit the 6,144-character guard while the request carried
`reasoningEffort: "none"` and `reasoningBudgetTokens: 1024`: on v1.1.0 Inkling's `none`
still reasons, and the engine's reasoning budget did not stop it at 1,024 tokens. Qwen
had no reasoning cut-offs. Counting every kind of single-action abort instead (prose
where a tool call was forced, structured repairs), Inkling had 74 and Qwen 14. No ramble
aborts for either model.

## Qwen against November (descriptive only)

Against Qwen's DFlash2 arm of the November spec-ab study (llama.cpp v0.9.0, gezel
9e5fd58f): pass rate +0.8 pts [-3.1, 5.4] (124 vs 123 of 129), judge +0.02 [-0.15, 0.21].
No quality change. It is faster: median trial 3.4 vs 4.3 min, generation 37.0 vs 33.0 t/s.
Engine and framework both changed, so neither difference is an engine-only effect.

## Framework findings (not fixed during the run)

1. `craftbook_write` accepts a gate pattern JavaScript cannot compile. Inkling wrote
   `(?i)PASS` in author-linear (round 1); the schema checks only that the pattern is non-empty
   (`packages/core/src/schemas/craftbook-test.ts`), `containsPattern` in
   `packages/core/src/checks/files.ts` fails it on every attempt, and a started task's
   checks cannot be changed, so the run could never pass. Validate patterns at authoring
   time and translate a leading `(?i)` into the `i` flag.
2. The started-task guard refuses a whole `craftbook_write` when it changes where a step
   leads, without saying that the prompt edits alone would be accepted. Qwen recovered
   from that in edit-midtask. Inkling resent the same write four times.
3. The file-turn planner classifies "First call `search_wikipedia` ..." prompts as an
   immediate write and offers only `write_file` (both models; Qwen writes from memory and is
   refused by the factual-writing check, Inkling first declines to fabricate).
4. Inkling's `reasoning_effort: none` and `reasoning_budget_tokens` on v1.1.0 (above): worth
   a bare-engine check.

## Before shipping the Inkling entry

- Publish native-v0.1.65, then `node scripts/pin-native-release.mjs 0.1.65 --macos-notarized`.
- Set `minGezelVersion` in the gilde entry (placeholder 1.26365) to the first release that
  pins 0.1.65 and mlx-vlm 0.8.1, then commit the gilde entry.
- MLX is untested here; the Mac test of mlx-vlm 0.8.1 covers it. Its DSpark drafter needs
  dflash wiring in gezel's MLX sidecar.
