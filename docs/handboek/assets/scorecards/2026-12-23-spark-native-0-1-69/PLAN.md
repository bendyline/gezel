# Seven-model scorecard, native 0.1.69, DGX Spark (started 2026-12-23)

Asked 2026-12-23: make sure the latest native builds are downloaded and the latest code is
built, then run the four scorecard suites (core, productivity, developer, complex-work) and
compare the performance and quality of seven models. Judge with Claude Sonnet 5.5. Fix
execution bugs found along the way and watch for regressions.

## Models

| Model | Catalog id (version) | Engine | Notes |
|---|---|---|---|
| DeepSeek V4.1 Flash 1214 | `deepseek-v4.1-flash-552b-q2` 1.1.0 | ds4 | IQ2_XXS/Q2_K, 82 GiB resident + SSD-streamed experts, ~9 t/s decode |
| Mistral 5 Nano | `mistral-5-nano-95b-a7b-mxfp4` 1.1.0 | llama.cpp | ggml-org NemoChonk-Nano-95B-A7B-Preview MXFP4, 53 GB; floor 1.99999 (dev builds bypass) |
| Muse Glimmer 1.5 | `muse-glimmer-1.5-30b-q4` 1.0.0 | llama.cpp | 15.7 GB |
| Qwen 3.8 27B | `qwen3.8-27b-q4` 1.0.7 | llama.cpp | baseline in every earlier Spark round |
| Qwen4 35B-A3B | `qwen4-35b-a3b-q4` 1.0.2 | llama.cpp | MTP sidecar n=2 |
| Inkling 2 Mini | `inkling2-mini-26b-nvfp4` 1.0.0 | llama.cpp | |
| Nemotron Cascade | `nemotron-cascade3-30b-q4` 1.0.0 | llama.cpp | 24.7 GB |

Every model runs its catalog defaults.

## Build and binaries

- Native: the checkout pins 0.1.69; `packages/app/native-bin` held 0.1.68. 0.1.68 tree copied to
  `~/gezel-backups/native-bin-0.1.68-2026-12-23/`, then `scripts/ensure-native-binaries.mjs`
  fetched 0.1.69 (linux-arm64, -cpu, -cuda), sha256-verified, and the verifier accepts all 47
  files. Every engine binary (llama-server, ds4-server, sd-server, whisper) is byte-identical to
  0.1.68; only `gezel-sandbox` changed, and `gezel-device-health` is new in the -cpu/-cuda
  trees. llama.cpp v1.2.0 build 13368 (7b923e60). 0.1.68's engines were validated on this box
  in `../native-0.1.68-2026-12-17/REPORT.md`.
- Code: `main` at e0129087d, clean tree; `pnpm build` passed 2026-12-23 23:24.
- Catalog: frozen copy of the pinned `@bendyline/gilde` 0.3.26 in `gilde/data` (matches
  `../gilde` HEAD 980ed7d34c for all seven model entries), passed via `GEZEL_GILDE_DATA_DIR`.
- Downloads: Muse Glimmer 1.5, Nemotron Cascade and Mistral 5 Nano through gezel's installer into
  `~/.gezel-eval-cache` (`logs/warm.log`). DeepSeek 1214 was already there (2026-12-17).

## Design

`run.sh all`: verify (one tictactoe per model), then 3 rounds x 4 suites x 7 models, count 1 per
cell, model order rotated by round and suite. Sonnet 5.5 judges each round in the background
(`eval:judge-sweep`). Round roots: `../scorecard-sevenmodel-2026-12-23-r<N>`.

DeepSeek decodes ~5x slower than the llama.cpp models. The harness stretches its ceilings by
decode rate (`throughputScale` in `evals/src/runner.ts`), so its cells take much longer but are
not cut short by the clock.

## Comparisons

- Pass rate and judge mean per model, paired by scenario; per suite.
- Decode speed and trial time per model.
- Regression check: Qwen 3.8 27B, Qwen4 Q4 and Inkling against the 2026-12-04 round (regraded,
  `../native0166-scorecard-2026-12-04/`) and the Qwen4 Q4 arm of the 2026-12-09 sizes round
  (`../qwen4-sizes-scorecard-2026-12-09/`). The harness has changed since, so compare by scenario
  and read the trial before calling a difference a regression.

## Control

`touch PAUSE` holds before the next cell. Never edit `run.sh` while it runs; copy it.

## Log

- 2026-12-23 23:26 `run.sh all` started (setsid nohup).
- 2026-12-23 23:33 verify passed for Qwen 3.8 27B, Qwen4, Inkling (tictactoe 1/1 each), all on native
  0.1.69 with their intended drafters (DFlash2, MTP sidecar, DSpark). Two launches planned smaller
  windows than in earlier rounds: Inkling capped 262,144 -> 65,536 ("keeping f16 KV by capping
  context") and Qwen 3.8 27B clamped to 238,592. `scripts/kv-plan-probe.mts` (the launch's own KV and
  admission math, outside a daemon) gives Inkling f16 at 262,144 with 112 GiB available, and a re-run
  of the same Qwen4 -> Inkling sequence (`probe-ctx/`, 23:36-23:41) planned f16 at the full 262,144.
  So it was a transient dip in available memory at 23:27-23:31, not a code change; the installed
  system service (`/var/lib/gezel`, unreadable without root) is the likely holder. From 23:36
  `scripts/memsample.sh` writes MemAvailable/MemFree/Cached and every engine process to
  `logs/meminfo.csv` every 5 s, so any later window cap can be matched to what held memory.
- 2026-12-23 23:45 ROOT CAUSE of the window caps found: the warm daemon (home = `~/.gezel-eval-cache`,
  a whole gezel home) booted at 23:24 inside the night window, its scheduled night shift dispatched
  the Meester's oversight task, the not-yet-installed Muse pin was repinned to Qwen4, and Qwen4
  (4 slots x 262K, ~52 GB reserved) stayed resident 23:25:35-23:32:42 until idle eviction, beside
  all three verify trials. A later warm daemon also runs the post-install fitness probe of the model
  the previous one installed (Muse, from 23:38). Harness fix (uncommitted, `evals/src/model-cache.ts`
  + test): warm daemons set nightShift/meesterStatus/digest/autoRecall off and run with background
  enrich and memory extraction disabled. Applied to the cache home's config now through the running
  warm daemon's `PUT /api/config`. Fitness probes have no switch; the driver's wait for "[warm] done"
  keeps every scored cell clear of them. The three small-model verifies stand (they pass either way);
  main-run cells start after the warm process exits.
- 2026-12-24 00:24 Muse Glimmer 1.5 and Nemotron Cascade verify passed (262K, f16, no drafter in
  their entries). **Mistral 5 Nano cannot load on native 0.1.69**: `unknown model architecture:
  'nemochonk'` (preflight excluded it, `../preflight/preflight-mistral-5-nano-...-vwwq`). The pinned
  llama.cpp is v1.2.0 / b13368 (7b923e60); upstream added NemoChonk on 2026-12-17 (#35028), built-in
  MTP (#35052, 12-18) and recurrent rollback (#35206, 12-19), after the pin. Gezel's own support
  tables list it for MLX (oMLX `mistral_large5`) only, and the catalog floors it at 1.99999. No
  released native build runs it on Linux.
- 00:25 stopped `run.sh` between cells (it would have retried Mistral, then paused the run) and
  started `run2.sh all` = the same driver without Mistral (6 models, same run roots and rotation
  over 6). DeepSeek verify started.
- 00:30 building upstream llama.cpp b13683 (d5805a31, 315 commits past the pin) for Mistral only,
  in `~/gezel-backups/llama-nemochonk-2026-12-24/` (a mirror of native/engines/llama-cpp + scripts,
  CUDA, `nice -n 19 taskset -c 0-4,10-14 -j10` to keep off the performance cores the trials use).
  Gezel's flash-attn-bias-fallback patch applies; the Muse patch does not (file moved upstream) and
  is left out, which affects only Muse. Plan: verify Mistral through gezel's own launch path with
  `GEZEL_LLAMA_SERVER_BIN`, then run its cells with `run-mistral.sh`, which takes the device lock at
  cell boundaries like run2.sh, so they interleave. Mistral's results are on an unreleased engine and
  are reported apart from the six.
- 00:33 DeepSeek V4.1 1214 verify passed (ds4, 6.1 min, ~9.3 t/s, peak 102 GB). VERIFY DONE: six of
  seven verified; round 1 started with Qwen 3.8 27B core. The Mistral llama.cpp build (nice 19,
  efficiency cores) overlaps the start of r1 core for Qwen 3.8 27B; check its speeds against r2/r3.
- 01:43 r1 core: Qwen 27B 11/11, Qwen4 11/11 (all at 262K), Inkling 10/11. Inkling schema-migration
  failed exactly as in the 2026-12-04 r2 trial: 3 `reasoningCharLimit` aborts on repair turns, then
  "File turn ended without a successful workspace mutation after 2 corrective nudge(s)". Known
  open Inkling issue (reasons past the constrained-turn budget), not new.
- 01:55 upstream llama.cpp b13683 built with gcc-14 (`~/gezel-backups/llama-nemochonk-2026-12-24/
  native/build/linux-arm64-cuda/gezel-llama-server`, "1.2.0 (build 13683, commit d5805a31)"; gcc-13
  failed on upstream's `+sme` CPU variant; patchelf step needs sudo, so RUNPATH points at the mirror's
  build tree, which must stay; CUDA0 GB10 listed). Driver swap: run3.sh (all seven, Mistral's cells
  only with `GEZEL_LLAMA_SERVER_BIN` set to that build) started 01:55; run2.sh stopped at 01:57 while
  its Muse r1 core cell ran on (run3 waits for the lock, then skips finished cells).
- 02:39 r1 core: Muse Glimmer 1.5 11/11 (56 min; dense, no drafter, ~13 t/s). Mistral 5 Nano verify
  passed on the upstream build (tictactoe 2.2 min, ~36 t/s, 262K, f16 KV, no speculation; launch
  stamp says `nativeRelease: 0.1.69` because that is the checkout pin, but `upstreamRevision` is
  d5805a31 = b13683, which is what the analysis keys on). All seven models now in the rotation.
- 02:55 Cascade r1 core petshop failed (soft stall): the Meester called `search_memory` 18 times
  (varied queries, then 5 identical), the repeat guard aborted the turn with a corrective naming
  `start_work`; after the harness nudge it called `search_history` 18 times and was aborted again;
  it never called `start_work`. Runtime behaved as designed (an aborted front-door turn waits for
  the person). Model behavior: Cascade's Meester turns run with thinking disabled
  (`enableThinking:false`, budget 2048). Watch for the same loop elsewhere before calling it tuning.
- 06:40 r1: Cascade core 10/11, Mistral core 11/11 (upstream engine on every trial), DeepSeek core
  11/11 (1 h 50 min), Qwen4 productivity 13/13 (20 min; one-read-one-write books checked, real
  10 KB annotated bibliography). Inkling productivity powerpoint-deck FAILED on "0 recognizable
  citations": its deck cites every slide `Source: source/brief.md.`, a form the citation reader
  did not count while the runtime treats the check as advisory (the open item from the sizes
  round). FIX (uncommitted, core src only, NOT rebuilt so the run stays on one build):
  `DEFAULT_CITATION_RE` in `packages/core/src/checks/grounding.ts` accepts a `Source:`/`Sources:`
  label (optionally bold) before a path with a slash and an extension; 4 tests added (45/45 pass).
  No saved outcome proof uses the form; 16 labeled citations sampled from recent trials all name
  real files. Affected trials get regraded at analysis (rule `labeled-source-citation`), by
  re-running the scenario's checks on the saved trial with the corrected source.
- 08:07 r1: Inkling productivity 12/13 (only the deck, above). Muse productivity 13/13 (75 min).
- 08:23 r1: Cascade productivity craftbook-spreadsheet-model FAILED (genuine): a 29.5 KB
  calculator that computes once on load and never wires an input event, so editing a number does
  nothing. The task ran `strategy=outcome procedure=none` (goal-only, medium tier); the outcome
  gate holds only the contract's checked criteria, and `live-flow` ("changing any assumption
  recomputes") is advisory with a judge rubric only, so nothing in the runtime could reject it
  (auto-advanced on "index.html 29500b, html-complete ok"). Not a regression or execution bug;
  a contract gap. Candidate gilde fix (not made; frozen catalog for this run): give
  spreadsheet-model's `live-flow` a checked rule for input-event wiring
  (`addEventListener|\bon(?:input|change|keyup)\b`), a class-level bar for any live calculator,
  after replaying its outcome proofs.
  Both saved outcome-proof answers for spreadsheet-model pass that pattern.
- 08:52 r1: Cascade productivity 12/13 (45 min; only the spreadsheet above). Mistral productivity started on the upstream engine.
- 09:26 r1: Mistral productivity 12/13. craftbook-research-to-document FAILED only on
  "documents/eval/report.md is 977 bytes, need >= 1000"; 9/10 test checks and the runtime
  contract passed. The report covers all five facts of the 405-byte brief, which says "Do not
  invent other metrics" (title, executive summary, metrics table, findings, the three actions).
  EVAL DEFECT: the book's contract (`complete-source`, enforced) floors the source at 500 bytes,
  while test.json's success deliverable floors it at 1000 (it mirrors the stepwise `write` step
  gate, not the contract the outcome run is held to) — the "length floor above what the contract
  asked for" class from docs/task-strategies.md. Other models wrote 1106-4548 bytes. Regrade
  candidate (rule `test-floor-above-contract`: fails only on this floor, size >= the contract's
  500, every other check passes); report raw and regraded. Gilde fix (not made, frozen catalog):
  research-to-document test.json `minBytes` 1000 -> 500 for documents/eval/report.md.
  DeepSeek productivity started 09:25.
- 13:34 r1: DeepSeek productivity 13/13 (4 h 08 min). Qwen 27B productivity started (last r1 productivity cell).
- 14:09 r1: Qwen 27B productivity 13/13 (35 min). r1 productivity done: Qwen27B 13, Qwen4 13, Inkling 12 (citation regrade candidate), Muse 13, Cascade 12, Mistral 12 (floor regrade candidate), DeepSeek 13. Developer suite started (Inkling first).
- 14:47 r1: Inkling developer 10/10 (38 min). Muse developer started.
- 15:43 r1: Muse developer: craftbook-deep-security-review FAILED (model-stuck, "stale no-write
  repair loop"). EXECUTION BUG (runtime), not model capability. Rae (lead) wrote both drawer
  deliverables, but REPORT.md lacked the "Systemic Themes"/"Verified Safe" sections. The harness
  had already ensured a Developer (Solange) at poll 24 while Rae was mid-turn ("no implementation
  specialist"), so every repair nudge went to Solange. The nudges say "re-emit with
  `write_artifact`, not `write_file`", but the `scenario-file-repair` clamp
  (`constrainAllowlistForScenarioFileRepair`, core role-tool-filter.ts) narrowed Solange to 13
  workspace tools with no drawer tools. Solange wrote a correct 5.8 KB REPORT.md WITH the missing
  sections three times via `write_file` into the workspace; the drawer copy the checker reads never
  changed. Same signature seen before: native0166 r3 minicpm author-fanout, qwen4-sizes r3 Qwen4
  export-generalize (that one still passed).
  FIX (uncommitted, core src only, NOT rebuilt): `fileRepairToolsWithExplicitDirectives` adds
  read_artifact/read_artifacts/replace_in_artifact/write_artifact when `promptMandatedTools` finds
  any of them in the repair message (shared by the scenario-repair, direct-file and source-edit
  clamps). 2 tests (verbatim trial messages; negated mention adds nothing); core prompt +
  local-loop suites 1463 pass, core tsc clean. Rule added to docs/engineering/prompts-and-turn-loop.md.
  PENDING after the run: rebuild core, run service tool-clamps / session-tool-surface tests.
  Scored raw as a fail; flagged as execution-bug in the report.
  Harness note (not changed): the missing-deliverable nudge recruits a Developer after 24 polls
  even while the lead is mid-turn on its first write; the lead wrote findings.json 68 s later.
- 16:26 r1: Muse developer 9/10 (1 h 39 min; only deep-security-review, execution bug above). Cascade developer started (dirty=7 from the uncommitted src/doc edits; dist timestamps unchanged).
- 16:46 r1: Cascade developer craftbook-code-review FAILED ("chat stalled for 303s", runtime
  repair policy, outcome strategy). EXECUTION BUG (runtime turn loop). The owner read every file,
  then three turns in a row (first try + the two stall re-prompts) each decoded exactly 2,050
  tokens against `reasoning_budget_tokens` 2048 (profile thinking-general) and stopped with no
  content and no call: llama-server forced the end of thinking at the budget and Cascade ended on
  the spot. The thinking-off retry existed only for a client-enforced budget or a reopened thinking
  block (> budget + 512), not for "stopped empty at the engine budget". The runtime then had no
  recovery inside 5 min (Meester nudge grace 10 min), so the eval's soft no-progress stall ended it.
  Only Cascade shows the budget wall in r1 (code-review 3x; tankcombat 1x at 4,098 with the coding
  profile, still passed).
  FIX (uncommitted, core src only, NOT rebuilt): `thinkingStoppedAtEngineBudget` (core
  local-loop/reasoning-budget.ts) + llama-cpp-session.ts route that case to the existing
  thinking-off retry and corrective. 2 tests; full core suite 6394 pass; tsc clean. Rule added to
  docs/engineering/prompts-and-turn-loop.md. Scored raw as a fail; flagged execution-bug.
- 16:52 r1: Cascade developer craftbook-deep-security-review FAILED (repair-exhausted). Two parts:
  (a) MODEL: its drawer findings.json flags src/profile.ts and src/reports.ts (both documented safe
  look-alikes), so the oracle's precision half fails; it also edited src/admin.ts unasked.
  (b) EVAL DEFECT (harness, evals/src/craftbooks/gates.ts): the book's test (gilde 1.1.6) now puts
  REPORT.md and findings.json in the artifacts DRAWER, but `nodeScriptPasses` ran the oracle in a
  copy of the WORKSPACE only. So the oracle could pass only for a model that also left a workspace
  copy, and Cascade (drawer only, as told) heard "findings.json does not exist" four times instead
  of the precision failure it could have fixed. Dec 4/Dec 9 runs had workspace deliverables
  (pre-1.1.6), so they never hit it. In r1, Inkling passed with both copies; Muse's oracle passed
  via the Developer's workspace copy.
  FIX (uncommitted, LIVE from the next cell since evals runs from source): the batch's
  artifact-flagged check files are laid into the script copy at their own paths, over a workspace
  copy (`drawerCheckedFiles`). 1 test (gates.test.ts 66 pass); evals tsc clean; outcome-proof +
  strategy suites 129 pass. Offline re-run of the oracle on r1's saved trials: Inkling pass (both
  copies), Muse oracle pass on the drawer copy (still fails on REPORT.md sections), Cascade
  precision failure on the drawer copy. So no r1 verdict changes; Cascade's repair path did see
  the wrong message (note in report). Cells from Mistral developer on use the fixed check.
- 17:07 r1: Cascade developer 8/10 (39 min; code-review = budget-wall execution bug, deep-security-review = precision miss + oracle feedback defect). Mistral developer started (first cell with the fixed oracle check).
- 17:45 r1: Mistral developer craftbook-codemod-sweep FAILED (task paused, step_stalled). The work
  was right (15/16 test checks, suite green, reviewer PASS). EXECUTION BUG (tool schema x llama.cpp
  grammar): `WriteTaskNoteInputSchema` declared `ref, text, note, content, stepId` (all optional
  but ref); Mistral writes `ref, stepId, text`, closes the string after `"text`, and the body is
  never generated, so `releaseSwallowedArguments` has nothing to release. Eleven failed saves held
  `advance_task_step` (unresolved-failure ledger) through both handoff retries -> paused. Across r1
  Mistral lost the body in 32 of 35 write_task_note calls (every scenario); other models' calls were
  fine. FIX (uncommitted, core src only, NOT rebuilt): `stepId` declared before the body fields;
  test pins the order; full core suite passes; tsc clean; doc rule 27 extended. Scored raw as a
  fail; flagged execution-bug.
- 17:54 r1: Mistral developer craftbook-refactor-module FAILED the same way (30 failed write_task_note saves, step_stalled pause; 9/10 test checks pass). Same execution bug and fix as codemod-sweep.
- 17:58 r1: Mistral developer 8/10 (51 min; both misses = write_task_note order bug). DeepSeek developer started.
- 21:38 r1: DeepSeek developer 10/10 (3 h 40 min; longest deep-security-review 49 min, large-pr-review 44 min). Qwen 27B developer started.
- 22:05 Regrade ledger: scripts/regrade.mts writes regrade.json (rules `labeled-source-citation`,
  `test-floor-above-contract`, plus hand-classified `flags`: execution-bug / grader-feedback).
  Citation re-count uses the core SOURCE reader (the run grades with the older dist). r1: both
  candidates regraded to pass (Inkling deck: source/brief.md resolves, 0 unresolved; Mistral
  report 977 >= 500). analyze.mjs reads it: pass table shows regraded, raw, and execution-bug
  fails; the failure list tags flagged trials. Re-run regrade.mts after each round (add FLAGS
  entries for new execution bugs first; it throws on a flag with no failed trial).
- 22:38 r1: Qwen 27B developer 10/10 (1 h). Qwen4 developer started (last r1 developer cell).
- 23:20 r1: Qwen4 developer 10/10 (42 min; books 1-2 min each, checks all real). r1 developer done: Qwen27B 10, Qwen4 10, Inkling 10, Muse 9, Cascade 8, Mistral 8, DeepSeek 10. complex-work started (Muse first).
- 23:35 r1 work-record reviews (Sonnet 5.5 via claude CLI, 21/21): means 6.3-8.3; DeepSeek highest (8.0/7.7/8.3), Qwen4 codemod lowest 6.3. Mistral's two execution-bug fails still reviewed 6.7/8.0 (work was right).
- 03:06 r1: Muse complex-work craftbook-author-gate-script FAILED (repair-aborted, 103 min; the
  other 7 so far pass). MODEL behavior + tool-ergonomics gap, not an execution bug. Muse wrote a
  correct gate script except its last line, `geozel.output(...)` (first attempt also had a stray
  `geozelOutputFix: {}`). The validator named it exactly ("`geozel` is never declared ... Did you
  mean `gezel`?"), Muse's reasoning said "correcting it to `gezel.output`" every time, and all 15
  craftbook_write calls re-emitted the 16 KB document with the line copied: 9x `geozel.output`,
  then 6x `geze l.output`. `gezel.input` and `workspaceFromGezel(gezel)` in the same script were
  right every time; no sampler penalty or logit bias is involved (catalog sets none, runtime adds
  none, no speculation on CUDA). Nothing was ever saved, so craftbook_replace had no document to
  patch: a rejected craftbook_write can only be fixed by re-sending the whole document.
  Candidate framework fix (not made; design decision, MCP + service): keep the last rejected
  document per session and let craftbook_replace (or a small `edits` list on craftbook_write)
  patch and re-validate it, so a near-miss is a one-line fix. New signature: no earlier
  author-gate-script trial has the repeated-rejection loop (earlier fails had other causes).
- 03:54 r1: Muse complex-work 8/9 (4 h 34 min; author-fanout 49 min). Cascade complex-work started.
- 04:24 r1: Cascade complex-work craftbook-edit-midtask FAILED (repair-aborted, 28 min). Two
  EVAL DEFECTS (harness, evals/src/craftbooks/authoring/edit-midtask.ts), one model slip:
  (a) The kickoff filled `{ref}` with a first-only `.replace`, so its last sentence read "Do all
  of this on task {ref} in THIS project" for every model in every round so far.
  (b) The grader judged `findTaskForCraftbook` (first complete, else newest task from the book),
  not the seeded task the kickoff names. Cascade fixed quarterly-brief/1 (prompt rewritten, a
  verify step, 3/4 checks at 12:00:19, only "still active" left), then invoked the recipe again
  (quarterly-brief/2), against "do not create ... a replacement task". From then on every check
  and nudge judged task 2's untouched 2-step craftbook; Reza-2 then called write_artifact 12x on
  the existing out/summary.md (refused each time) and the turn was stopped. Task 1 finished
  complete with all four checks met.
  FIX (uncommitted, LIVE from Mistral's complex-work cell on; Muse and Cascade r1 ran the old
  code): `editMidtaskKickoff` (replaceAll) and `seededTaskOf` (oldest task from the book); 2 tests
  (authoring 75 pass), evals tsc clean. Regrade rule `edit-midtask-seeded-task` in
  scripts/regrade.mts re-judges on the seeded task: Cascade r1 -> pass (note the extra task).
  Prior rounds checked: no Qwen 27B / Qwen4 / Inkling trial had a second task; Dec 4 minicpm5
  r1+r2 passed via a completed second task while the seeded one stayed active (the new grader
  would fail those; minicpm is not in this comparison).
  Harness note (not changed): the first sniff nudge is composed before the kickoff lands (11:56:13
  vs 11:56:15) and delivered after the first turn ends (12:06), so the model first hears "task 1
  still has 2 steps" six minutes after fixing it.
- 04:48 r1: Cascade complex-work craftbook-route-multi FAILED (chat stalled 301 s, 12 min). The
  meester's first turn read facts/announcement.md with read_artifact (a workspace file), got
  "not found" 5x and the turn was stopped (model slip). EVAL DEFECT (harness, evals/src/runner.ts):
  the re-engage nudge's meester fallback sent to `projectId: 'default'` always; route-multi's
  setup briefs the meester inside its own project, so the nudge opened a fresh meester chat in
  Default with no request in it (36 tool calls, a status note, "tell me the exact deliverable").
  The real conversation stayed idle until the soft stall. FIX (uncommitted, LIVE from Mistral's
  complex-work cell on): the fallback goes to the project of the gezel's latest chat
  (`latestSessionProjectId`, default when none); 2 tests (runner.test 224 pass), tsc clean.
  Only r1 trial affected (Cascade petshop's meester nudge was in Default, correctly). Verdict
  stands (flag `harness-nudge` in regrade.mts): the turn-stopping misreads were the model's.
- 06:06 r1: Cascade complex-work craftbook-author-params FAILED (retry loop, 26 min, 6/7: the
  reusable book exists, out/north-summary.md written, out/south-summary.md never). MODEL authoring
  error + framework gap. Cascade's book declared `region` correctly (south's prompts read
  data/south.csv) but gated compute-numbers on `{{workPath}}/numbers.md` without declaring
  `workPath`; craftbook_write accepted it, both launched tasks carried the literal token, and the
  south run's advance hit "Gate configuration error ... unresolved template placeholder ...
  Nothing you can do in this task will fix it". Inconsistency worth a fix: task-owned-paths
  already treats `workPath` as a convention defaulting to tasks/<num> when a book never names
  it, but interpolation (taskInterpolationContext) does not fill it. Candidate fixes (not made;
  launch semantics, needs a decision): (a) craftbook_write / document validation rejects a gate
  placeholder that is neither declared in paramSchema, nor a runtime token (task.*, diffpack.*),
  nor a spawn item field, while the author can still fix it; or (b) fill an undeclared
  `workPath` with task.dir, matching task-owned-paths.
- 06:42 r1: Cascade complex-work craftbook-author-gate-script FAILED (repair-exhausted, 37 min). MODEL: 22 craftbook_write calls in markdown format, each rejected for a different format fault (unclosed code fence, yaml step block, "no steps found", frontmatter `scripts`, gate with no check, script meta); the one accepted save (14:36) never gave a reusable 2-step book. No execution bug; unlike Muse it was not a copy loop.
- 07:13 r1 (12-25): Cascade complex-work 4/9 raw (edit-midtask regrades to pass -> 5/9).
- 09:13 r1 (12-25): Mistral complex-work 9/9 (2 h; first cell with the fixed edit-midtask kickoff,
  seeded-task grading and meester-nudge routing; kickoff verified to carry no `{ref}`). DeepSeek
  complex-work started.
- 10:11 (12-25): the machine SHUT DOWN cleanly (`last -x`: system down 10:11, not a crash; ds4
  still had ~27 GB MemAvailable). DeepSeek complex-work had passed find-vs-create and was 54 min
  into edit-midtask ("interrupted (SIGINT/SIGTERM); cleanup ran"). Off until 12-28 16:07.
- 16:10 (12-28) RESUMED: same HEAD e0129087d, same dist (12-23 23:2x), same 18 dirty files, native
  llama build 13368 and the Mistral upstream build 13683 both present, no device lock, GPU idle,
  137 GB disk free (a round is ~0.7 GB). The partial DeepSeek complex-work cell moved to
  interrupted-2026-12-25/deepseek-complex-work (a rerun would have duplicated find-vs-create).
  Relaunched `run3.sh all` (driver pid 55658, nohup-all4.out) and scripts/memsample.sh (pid
  55656); the driver skipped every complete cell and restarted DeepSeek complex-work.
- 16:20 (12-28) FIX by decision (user chose "fill an undeclared workPath with the task folder"):
  core `withDefaultWorkPath` (craftbook-params.ts) used by `taskInterpolationContext`, and the
  same rule inline in the service launch context (manager.ts; inline because the service reads
  core's dist, which stays unbuilt during the run). Not persisted as a launch param. A declared
  or supplied workPath still wins. Tests: core craftbook-params (+1), new service
  manager-workpath.test.ts (2; fails with the line disabled), core consumers 684 pass, service
  launch tests 94 pass, core + service tsc clean. Rule added to
  docs/engineering/tasks-and-craftbooks.md. Not in the run's build: Cascade r1 author-params stays
  a fail, flagged execution-bug in regrade.mts.
- 2026-12-29 (user decision): stop after round 2; the scorecard is 2 rounds x 4 suites x 7
  models. run3.sh's round loop is already parsed, so scripts/stop-after-r2.sh touches PAUSE once
  `cell start ...-r2 muse-glimmer-1.5-30b-q4 complex-work` (round 2's last cell) appears; round 3's
  first cell then holds in wait_gates. After `judge end ...-r2`, stop the driver (55658) and the
  sampler (55656) by pid. If that last cell exits rc 2/3 while PAUSE is set, its retry holds too:
  rm PAUSE until it completes. Run work-record judging with ROUNDS=r2.
- 2026-12-29 09:12: DeepSeek r1 complex-work 9/9 (restarted cell, 17 h). Longest: author-gate-script
  6.1 h, edit-midtask 2.6 h, author-linear 2.6 h, author-fanout 1.8 h. Qwen 27B complex-work next.
- 2026-12-29 14:14: Qwen 3.8 27B r1 complex-work 8/9 (5 h). Failed craftbook-author-fanout
  (repair-exhausted): the saved book had no `spawn` block. Its 21:51 draft declared the per-store
  work as `spawnsSteps`; craftbook_write's fix said `remove "spawnsSteps"` (nearestMatch's distance
  cap, 3, is under `spawn`'s 6), and the next save dropped the fan-out for a step that loops.
  Then 3 of 4 repair nudges went by role to Developer step gezel anu, who cannot edit the book.
  Fixes: core src craftbook-doc.ts FAN_OUT_KEY covers spawn-shaped keys (+1 test, fails without);
  evals author-fanout.ts pins recipe-shape repairs to kickoffWorkerId, as export-generalize does
  (new author-fanout.test.ts, 2 tests, one fails without). Live from Qwen 4 r1 complex-work
  (started 14:14; author-fanout is its last scenario). Flagged harness-nudge in regrade.mts.
- 2026-12-29 15:14: Qwen 4 r1 complex-work 7/8 so far, about 1 h (author-fanout running, with the
  live routing fix). Failed craftbook-author-gate-script (soft stall): its gate script called the
  SDK `gateResult(false, problems)` with a string array; GateScriptResultSchema wanted a string
  message, so every run faulted "invalid gate result (expected string, received array)" and paused
  the task (gate_infrastructure, attempt 0/3) seven times; nudges told step worker tim to advance
  the paused task, and the trial stalled. Flagged execution-bug. Fixes (src, not in the run build):
  core GateScriptResultSchema joins a string[] message one line each; sdk gateResult accepts
  `string | readonly string[]`; the invalid-result fault names the field (`message: ...`). Tests:
  core gate.test + gate-scripts.test (+2), sdk checks.test (+1); core tasks/schemas/runtime 1167
  pass, sdk 133 pass, both tsc clean. Not made (proposal): the gate-script scenario should route
  a task paused on gate_infrastructure to the author with the fault text, not the step worker;
  the task record exposes no pause reason, so it needs the task notes or question intent.
- 2026-12-29 15:26: Qwen 4 r1 complex-work 8/9 in 72 min (author-fanout passed, 12 min). Inkling
  complex-work started 15:26, the last cell of round 1.
- 2026-12-29 15:53: Inkling r1 complex-work: craftbook-edit-midtask failed (fast retry-loop, 8 m).
  Harness defect present in EVERY r1 edit-midtask trial: setup called ensureAuthoringWorker twice,
  and createGezel suffixes a repeated name, so `reza` owned the seeded task and `reza-2` got the
  kickoff (the code comment wants one actor). For Inkling both worked the task, swapping the one
  engine slot (disk restore none, full prefills); the trial was failed 45 s after the owner's
  advance_task_step on the last step. Five of seven passed anyway (Cascade's by regrade). Fix,
  live from round 2 (r1 has no edit-midtask cells left): ensureAuthoringWorker looks the worker
  up by name + its description before creating; edit-midtask setup uses one id. Tests: authoring
  +2 (the helper test fails without the lookup), 79 pass, evals tsc clean. Flagged harness-setup.

- 2026-12-29 17:19 — Inkling r1 complex-work 8/9 in 1 h 53 min; only fail is edit-midtask (duplicate-Reza harness-setup defect, flagged). ROUND 1 DONE 17:19; r1 judge sweep (Sonnet 5.5) started; round 2 began with Qwen 4 core.
- 2026-12-29 17:26 — r1 judge sweep done (Sonnet 5.5, 110 artifact reviews, 191 trials with no reviewable artifact). analyze.mjs gained ROUNDS=<n> (writes results-r<n>.md/.json); round-1 report is results-r1.md. Inkling's 14 constrained-turn aborts sit in the same scenarios as Dec 4 (route-multi 4, schema-migration 3) plus 6 in the duplicate-Reza edit-midtask trial; not a regression.
- 2026-12-29 22:25 — r2 core: Qwen4, Inkling, Muse, Cascade, Mistral, DeepSeek 11/11; Qwen 27B 10/11 (conflict-synthesis repair-exhausted, its first miss in 9 runs of that scenario). The draft kept 240,000 EUR and Priya under Open questions (against the kickoff's "everywhere outside that section, use only the winning values") plus a derived 30,000 EUR gap. The feedback deliberately echoes no values (pinned by a test), but it also never names the section holding the leak, so four repairs rewrote the Overview. Proposal for after the run: name the required section (Overview / Consolidated plan / Open questions) in the quarantine and unsupported-claim feedback, still without values. Confound: the Meester was randomly named Priya (MEESTER_NAMES in core runtime/meester.ts), the superseded DRI; scenarios that use fixture names from that pool (conflict-synthesis, meeting-followup, records-intake, decoy-research) could pin the eval Meester name. Flagged grader-feedback.
- 2026-12-29 23:33 — r2 Inkling productivity 13/13. r2 Muse craftbook-powerpoint-deck failed the eval's citation floor: every bullet cites "Source: source/brief.md" (no trailing period), the form fixed in source in core grounding.ts during r1 but not in the dist this run uses. Regrade rule labeled-source-citation re-counts it with the corrected reader: pass.
- 2026-12-30 00:10 — r2 Muse productivity 12/13 raw, 13/13 regraded (powerpoint-deck citation). r2 Cascade meeting-followup repair-exhausted in 161 s. Brief and CSV are right in substance; two wording-level grader defects: (1) the stale-proposal guard splits "at risk vs. original September 7 plan." at "vs." and the qualifier list lacks original/earlier/previous/initial/prior, while its message says the leak is "in the current decisions or assignments" (it was under Risks), so four repairs edited the already-correct Decisions; (2) A2 action "Migrate dry-run completed" fails /migration[\s-]*dry[\s-]*run/, and the CSV defect was never put to the model: every nudge targeted the brief ("patch only meeting-brief.md"). New regrade rule meeting-wording (extended qualifier; migrat(e|ion|ing) dry-run; every other signal re-checked by checkMeetingFollowup): pass. Also seen: the first missing-deliverable nudge offered "documents/About this library.md" as a misplaced action-items.csv. Proposals for after the run: locate (section) without echoing values in meeting-followup and conflict-synthesis feedback; surface CSV-owned misses once the brief plateaus; keep shared-library seed files out of the misplaced-deliverable search.
- 2026-12-30 00:16 — r2 Cascade craftbook-spreadsheet-model: genuine miss, same as r1. index.html has 15 number inputs and calculate(), but renders once in an IIFE with no input/change listener, so editing a box changes nothing. The book's runtime gates accepted it; only the scenario's live-update check caught it (the open gilde spreadsheet-model live-flow gate proposal would catch it in the product).
- 2026-12-30 00:28 — r2 Cascade craftbook-powerpoint-deck: genuine miss. deck.md cites "[1]" footnotes with a "## Sources / [1] ./source/brief.md" list; the book's write step asks for "(source: <exact path or URL>)" next to load-bearing claims (Muse's "Source: path" is that form; regraded pass, Cascade's is not). The eval's ≥1-citation floor follows the prompt, but the book's write gate is citationsResolve minCitations 0 on deck.md, so the task completed and the model never heard about it. Gilde proposal: write-step minCitations 1 when sources.md records a used source (keep 0 for the no-source branch).
- 2026-12-30 01:06 — r2 Mistral productivity conflict-synthesis repair-exhausted at 12/13: the only miss was claims-source-supported, from unsupportedDriClaim's `${name} owns the launch` pattern taking "Who" in the open question "Who owns the launch event and contractor workstreams?" for a person. Four nudges told the model to remove an owner claim it never made. New regrade rule dri-interrogative (applies only when that is the one failure; owner check re-run with question words / indefinite pronouns excluded): pass. Source fix (exclude those words in conflict-synthesis.ts + a test) deferred to after the run so r2 grades on one grader.

- 2026-12-30 04:31 r2 productivity DeepSeek 13/13 (3h03m, all pass, no regrade needed). Qwen 27B productivity started.
- 2026-12-30 05:18 r2 productivity Qwen 27B 13/13 (47m; per-scenario times match r1). Qwen4 productivity started.
- 2026-12-30 05:37 r2 productivity Qwen4 13/13 (20m). r2 productivity done: regraded 13/13 for all but Cascade 11/13 (raw: Muse 12, Cascade 10, Mistral 12). Developer suite started (Muse first).
- 2026-12-30 06:40 r2 Muse developer craftbook-deep-security-review FAILED (model-stuck, stale no-write loop at 9/11): the same execution bug as r1. Rae wrote the drawer REPORT.md; the harness-ensured Developer Araba got three nudges saying "use write_artifact, not write_file", but the scenario-file-repair clamp in this run's dist keeps no drawer tools, so it wrote the workspace copy each time (6067 B, has Systemic Themes + Verified Safe) while the drawer copy the checker reads never changed. Ran the source clamp (role-tool-filter fileRepairToolsWithExplicitDirectives, fixed after r1) on all three nudge texts: each now keeps write_artifact/read_artifact/replace_in_artifact. Flagged execution-bug in regrade.mts (12 flagged).
- 2026-12-30 07:13 r2 Muse developer 9/10 (1h36m; only deep-security-review, the flagged execution bug; same as r1). Cascade developer started.
- 2026-12-30 08:01 r2 Cascade developer 10/10 (48m; r1 was 8/10). code-review passed this time without the thinking-off retry fix (not in this dist), so the r1 budget-wall stop is intermittent; deep-security-review passed in 3m. Mistral developer started (nemochonk build 13683).
- 2026-12-30 08:35 r2 Mistral developer craftbook-deep-security-review FAILED (model-stuck at 9/11), same as Muse. Both r2 failures (and r1 Muse) have a second harness defect beside the clamp: freehand craftbook scenarios pass no targetGezelId to postMissingDeliverableFeedback, the setup worker Rae is a Reviewer that scores under the .json minimum (2), so after 24 polls (~2 min) the coordinator fallback ensures a Developer even while Rae is still mid-turn on the kickoff writing both drawer files. The extra Developer then gets every REPORT.md repair under the clamp that hides write_artifact. Trials with the ensured Developer: r1 DeepSeek (passed anyway), r1 Muse, r2 Muse, r2 Mistral; none of the fast-first-turn trials. Flagged Mistral execution-bug (13 flagged). Fix deferred to after the run so all of r2 runs on one harness: in craftbooks/scenario.ts keep the setup worker id and pass it as targetGezelId when there is no task graph, so the nudge waits on the in-flight turn and goes to Rae.
- 2026-12-30 08:47 r2 Mistral developer craftbook-codemod-sweep FAILED (task gate never accepted; workspace checks 15/16): the r1 write_task_note defect again. One save landed (body repaired from a flattened arg), then 14 saves arrived as ref+stepId with no text, some with grammar debris in stepId (`outcome" type="string"`); the failure ledger held advance_task_step three times and the task paused step_stalled. Schema-order fix is in source, not in the dist. Flagged execution-bug (14 flagged).
- 2026-12-30 09:03 r2 Mistral developer 8/10 raw (1h02m; both misses flagged execution bugs: deep-security-review fallback+clamp, codemod-sweep task-note schema order). DeepSeek developer started (r1 took 3h40m).
- 2026-12-30 12:46 r2 DeepSeek developer 10/10 (3h43m; deep-security-review 44m, large-pr-review 59m). Qwen 27B developer started.
  - DeepSeek r2 deep-security-review also got the fallback Developer (Ronan, 2 min in) and Ronan wrote only workspace copies, as in the two failures. It passed because Rae, still in its first turn (23 min on ds4), wrote the drawer REPORT.md/findings.json itself at 18:49 and corrected them later; Ronan's five write_file calls were noise. So the fallback fires on every slow first turn and is harmless only when the kickoff worker finishes the drawer copy itself.
- 2026-12-30 13:35 r2 Qwen 27B developer 10/10 (49m). Qwen4 developer started.
- 2026-12-30 13:54 r2 Qwen4 developer 10/10 (19m). Inkling developer started (last r2 developer cell).
- 2026-12-30 14:31 r2 Inkling developer 10/10 (37m). r2 developer done: raw 10/10 for Cascade, DeepSeek, Qwen 27B, Qwen4, Inkling; Muse 9/10, Mistral 8/10 (all misses flagged execution bugs). Complex-work started (Cascade first).
- 2026-12-30 14:45 r2 work-record judging done (21 trials, Sonnet 5.5): means DeepSeek 7.87, Qwen 27B 7.67, Inkling 7.47, Mistral 7.37, Cascade 7.23, Muse 7.20, Qwen4 6.77 (Qwen4 codemod-sweep 5.7). Log work-record-judging/r2.log.
- 2026-12-30 16:15 r2 Cascade complex-work craftbook-export-generalize FAILED (repair-aborted, 42m; r1 passed in 51m). Reza did Q1 with write_artifact into the drawer (out/q1-intake.md, out/q1-clean.json), saved the recipe on the 4th craftbook_write (2 JSON parse errors, 1 illegal gate kind "exists"), invoked it; the check step went to Nico, who looped (21 write_artifact of tasks/1/check-notes.md, 5x read_file aborts, write_task_note abort) until recovery ran out. Meanwhile three scenario checks told Reza "out/q1-*.* does not exist yet" and Reza rewrote the drawer copies 18 times; the feedback never said a drawer copy exists and the deliverable is a workspace file. Genuine miss (no Q2 outputs), flagged grader-feedback (15 flagged). Proposal: export-generalize reportFailure (and the other authoring scenarios that grade workspace paths) checks the drawer at the same path and says "you saved this in the artifacts drawer; it must be a project file — write it with write_file".
- 2026-12-30 17:50 r2 Cascade complex-work 7/9 raw (3h10m). craftbook-author-fanout FAILED (repair-aborted; r1 also failed). Reza saved store-health-writeup on the 3rd craftbook_write with no fanout (feedback said so at 01:32) and invoked it; the scope step's gate named {{workPath}} the book never declared, and this dist has no default, so the step paused gate_infrastructure at 01:37:23 (the source default from 2026-12-28 would have filled it with the task folder). Then a product bug: the retry re-activated the task, the status-change reconciliation queued a resumeExisting handoff first, and enqueueHandoff dropped the retry as a duplicate (handoffKey ignores kind), so Neema got "The service restarted while task ... was still active" with no restart (one daemon pid) instead of the retry seed. Neema then looped read_artifact tasks/1/scope.md until recovery ran out. FIXED in source: TaskRunner.enqueueHandoff upgrades a matching pending handoff to the retry (kind + the retry's resumeExisting choice); test in runner.test.ts; runner+retry tests 87 pass, service tsc clean. Flagged execution-bug (16 flagged).
- 2026-12-30 18:05 r2 Mistral complex-work craftbook-edit-midtask FAILED (repair-exhausted, 18m; r1 passed in 11m). Genuine miss, not flagged: Reza diagnosed the gap correctly and said three times it had to repair "the live task recipe", read it once with craftbook_read({task}), yet all 30 craftbook_write calls passed craftbook: quarterly-brief-assembly (the template), never task: quarterly-brief/1; each returned "Saved craftbook ..." with no hint that the in-flight task keeps its own copy. Also: Mistral sent message_gezel with no target in every call in both rounds (r1 9/9, r2 11/11: keys message,project,expectedDeliverable), every other model passes gezel or gezelId; the target is optional in the schema because of the gezelId alias. Proposals (after the run): (1) craftbook_write saving a template while an active task in the project was created from it appends "task <ref> still runs its own embedded copy; to change that task pass task: "<ref>""; (2) advertise message_gezel's gezel as required and keep gezelId as a server-side alias only, then re-check Mistral.

- 2026-12-30 19:58 r2 Mistral complex-work done, rc=1, 2h17m: 8/9. Only edit-midtask failed (genuine miss logged at 18:05; not flagged). author-fanout 26m, author-gate-script 33m, author-linear 20m, author-params 12m, export-generalize 17m, find-vs-create 2m, invoice-run 4m, route-multi 5m. DeepSeek complex-work started 19:58.
- 2026-12-31 06:10 r2 DeepSeek complex-work craftbook-author-gate-script FAILED (retry loop fast-path at 157m; r1 passed). Flagged harness-nudge, partly genuine. Reza's embedded gate script called gateResult(checks) with an array; the SDK guard rejected ("gateResult expects a boolean first argument") and Leonor named the fix exactly, but could not edit the book. Reza fixed the template at 13:21. Both author nudges arrived one turn stale: the t=0 "no reusable craftbook exists" (queued at 11:32:13 before the first turn registered) was delivered at 12:35, and the 12:23 "no task has been created ... invoke the craftbook" was delivered at 12:57, 29 min after task /1 existed (INFLIGHT_FEEDBACK_DEFER_MS caps at 4 min; DeepSeek turns ran ~1h). Reza's reasoning: "The scenario check says ... — so they want invoke_craftbook to create a task" and "There's no tool to update a task's embedded craftbook directly except maybe craftbook_write? No, that's template" (wrong: craftbook_write takes task). It invoked task /2; set_task_status canceled on /1 was refused ("canceling a task needs the user to ask"); auto-answer retried /1 at gate_exhausted with the broken script; /1, /2, Reza and Leonor shared one ds4 slot; Reza reassigned /2 build to Filip at 14:04, killing Leonor's 26-min turn; fast path fired at 14:08.
  Proposals (after the run): (1) sniff-feedback: never nudge the author before its kickoff turn has completed once, and scale INFLIGHT_FEEDBACK_DEFER_MS by measured throughput like the trial ceiling; (2) craftbook-scenario author nudges carry a stale caveat ("if a task from this recipe already exists, do not invoke again; check list_tasks"), as the file nudges already do; (3) auto-answer: on a gate_exhausted pause, do not choose "Try again" when a newer active task from the same craftbook exists in the project; (4) recurs the Mistral edit-midtask proposal: craftbook_write on a template whose active task runs an embedded copy should say "task <ref> still runs its own copy; pass task to repair it".
- 2026-12-31 09:15 r2 DeepSeek complex-work done, rc=1, 13h17m: 8/9 raw (author-gate-script flagged harness-nudge; author-fanout passed in 187m). Qwen 27B complex-work started 09:15.
- 2026-12-31 13:19 r2 Qwen 27B complex-work 9/9 (4h04m). author-gate-script passed in 119m after two gate_exhausted pauses: Alex's step session hit "gateResult expects a boolean first argument" repeatedly until Reza re-saved and re-invoked.
  Cross-trial: the SDK gateResult guard fired in 7 of 11 author-gate-script trials so far (r1 DeepSeek, Mistral, Cascade, Qwen 27B; r2 DeepSeek, Mistral, Qwen 27B). Models consistently pass the array of check results. Proposal (after the run, strongest of the gate-script set): give packages/sdk/src/checks.ts gateResult an overload for a check array (approve iff every .ok, message = the failing checks' messages) and for a single {ok, message} result; it keeps the guard's purpose (no truthy non-boolean approves) and removes the trap. Test it alongside the existing gateResult tests.
- 2026-12-31 13:55 r2 Qwen4 complex-work 9/9 (36m; every scenario 1-8 min; r1 failed author-gate-script). Inkling complex-work started 13:55.
- 2026-12-31 15:33 r2 Inkling complex-work 9/9 (1h38m). Muse complex-work (last r2 cell) started 15:33; stop-after-r2.sh wrote PAUSE 15:33:58 and exited (it only pauses; I stop driver 55658 and sampler 55656 after 'judge end ...-r2').
- 2026-12-31 19:33 r2 Muse complex-work 9/9 (4h00m; author-gate-script 113m). ROUND 2 DONE 19:33; judge sweep r2 (Sonnet 5.5) started 19:33; PAUSE holds round 3.
  Final gateResult-guard tally, author-gate-script: 9 of 14 trials hit it (r1 DeepSeek, Mistral, Cascade, Qwen 27B; r2 DeepSeek, Inkling, Mistral, Muse, Qwen 27B); only Qwen4 never did. 2 of the 9 failed.
- 2026-12-31 19:41 judge end r2 (111 judged, rc 0). Stopped driver 55658 and sampler 55656 by pid; no r3 cell started; PAUSE removed.
- 2026-12-31 19:45 FINAL. Both rounds reported in results.md (results-r1.md, results-r2.md per round); regrade.json has 17 flagged trials. Regraded passes of 86: DeepSeek 85, Qwen4 85, Qwen 27B 84, Inkling 84, Muse 83, Mistral 81 (unreleased engine b13683), Cascade 74. Sonnet means: DeepSeek 7.23, Muse 7.00, Mistral 7.00, Qwen 27B 6.96, Qwen4 6.79, Inkling 6.77, Cascade 6.28. Regression check (Dec 4 regraded, Dec 9 sizes): no significant drop; each scenario-level drop read and explained. Inkling's r2 reasoningCharLimit aborts (10) sit in route-multi 5, schema-migration 3, author-fanout 1, conflict-synthesis 1, all passed; same scenarios as Dec 4.
- 2027-01-01 after-run fixes (user approved 2026-12-31; all source, uncommitted, tested):
  core rebuilt; service manager.ts imports withDefaultWorkPath (via tasks/craftbook-instantiation.ts re-export).
  SDK gateResult takes a check result or a list (approve iff every .ok; empty list or item without boolean ok rejects); script-runtime save-time check lets `{ ok, ... }` literals through; Help article writing-scripts-with-gezel-sdk.md documents it; sdk + script-runtime rebuilt.
  message_gezel / ask_gezel: `gezel` required and declared first, `gezelId` dropped from the advertised schema and mapped by new core wrapper gezel-target-arg-normalizer (registered in GEZEL_TOOL_WRAPPERS and the service's ALL_WRAPPERS); turn-loop doc rule extended.
  craftbook_write template save appends which active/paused tasks still run their own copy, how to change a running task (task: ref), and that checks/scripts reach only a fresh run.
  Harness: sniff-feedback holds author/worker feedback through the target's first turn (and before it answers its kickoff), stretches the ordinary and terminal in-flight holds and the missing-deliverable grace by ctx.throughputScale (new EvalContext field set by the runner); recipe nudges to the author carry an out-of-date line; auto-answer dismisses a paused task a newer run of the same recipe replaced (supersedingTaskRef); freehand craftbook missing-file feedback pins the briefed setup worker (state key craftbook-setup-worker-id).
  Pre-existing, not touched: evals mobile.test.ts canonical fixture hash for schema-migration.ts (file changed in 280f3031d after the fixtures were recorded 2026-12-16).
- 2027-01-01 publication (asked: a full scorecard summary for the model scorecard, plus a blog post). Two analysis defects fixed first, in analyze.mjs (results*.md/json regenerated):
  (1) the exact pass-rate test counted in thirds, the grain of a three-round round; with two rounds a difference is a multiple of 1/2 (1/6 against a three-round round), so 0.5 and 1.0 weighed 2:3 instead of 1:2. Now 1/lcm(rounds). Cascade's pass p moved 0.056 -> 0.011, the Dec 4 Inkling check 0.125 -> 0.219, the Dec 9 Qwen4 check 0.375 -> 0.50; nothing else changed.
  (2) the earlier-round review comparison paired this round's work-record reviews of the three code-change books with Dec 4's artifact reviews of them. Now both sides compare artifact rubrics only (16 scenarios). The apparent review gains against Dec 4 (Qwen 27B +0.38 p 0.033, Inkling +0.46 p 0.049) were that mismatch; like for like, no review moved (p 0.24-0.96).
  Also found: the r2 judge sweep skipped Mistral's craftbook-ab-test-readout with no log line; judge-sweep books a failed judge call as "no artifact", and the readout is at the same path as every other model's (19/19 checks). Published as an excluded review, not re-judged.
  Published as scorecard round `2026-12-23-spark-native-0-1-69` through scripts/import-spark-native-0169-scorecard.mjs (--check verifies; asserts the paired and earlier-round comparisons equal results.json). One run, all seven models; Mistral's row is labeled with its upstream build and its own engineBuilds entry; DeepSeek rows use engine ds4 with a 131,072 context. Readout REPORT.md (published as report.md); download notes, round note, core test spark-native-0169-publication.test.ts; the older publication tests that pinned Qwen 27B / Qwen4 / Inkling headlines now expect this round. Two rounds means the site quotes counts, not rates (MIN_TRIALS_FOR_RATE 3). Blog draft: docs/blog/2027-01-01-seven-local-models-on-a-dgx-spark.md.
