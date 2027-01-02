# gezel-evals — long-run eval suite

End-to-end evaluation harness for gezel. Each scenario spawns a fresh `gezeld` against an
isolated temp `GEZEL_HOME`, drives the Meester via `GezelClient`, polls for completion,
and writes a comprehensive per-trial log + final state snapshot to `evals/runs/`.

The whole harness is a thin orchestrator over the public service HTTP API — no production
code in `packages/service` or `packages/cli` is touched.

For the operational preflight, monitoring, scoring, and postmortem workflow, use the
[eval-run skill](../.agents/skills/eval-run/SKILL.md). Strategy and suite-design rules live
in [docs/eval-strategy.md](../docs/eval-strategy.md).

Trials run under `--repair-policy review` unless the scenario declares its own policy: the
harness still sends feedback, but only on what a reviewer without the answers could see. Pass
`--repair-policy harness` to send the grader's own findings, for diagnosis only, or `runtime` to
send nothing. See [What the harness may tell the model](../docs/eval-strategy.md#what-the-harness-may-tell-the-model).

## Qualify the API harness (Phase 0)

`--qualification` is available on `eval:run`, `eval:batch`, and `eval:all` for
`anthropic` and `openai`. It defaults to `--repair-policy runtime`,
`--user-simulation disabled`, and `--completion-timeout 2m`. Existing runs without
this flag retain their historical grading and auto-answering behavior.

With `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` already exported in your terminal,
start with one trial per provider:

```bash
pnpm eval:all --provider anthropic --model claude-sonnet-5-5 \
  --scenarios tictactoe --count 1 --timeout 10m --write-reports \
  --qualification --generalist on

pnpm eval:all --provider openai --model gpt-6-luna \
  --scenarios tictactoe --count 1 --timeout 10m --write-reports \
  --qualification --generalist on
```

The runner observes the artifact gate, waits for settled turn/task completion,
then grades the final artifact again. An artifact can pass while qualification
fails because work is still running, a question needs an answer, or provenance
is incomplete. Plain chats have no task execution mode; generalist treatment
must be verified on a scenario that actually creates tasks.

Qualification records:

- `measurement.json`: source revision and diff digest, service build and Gilde
  content digests, eval fixture source digest, exact scenario brief and user
  script, declared treatment and treatment hash.
- `api-requests.json`: each SDK request/result, requested and response model,
  session/task identity where available, effective generation settings,
  behavior IDs/config hashes, prompt section estimates, system/input hashes,
  tool names/schema hash, rounds, provider failures, and native token counters.
- `interventions.jsonl`: fixture actions, initial requests, simulated-user
  answers and evaluator mutations, including blocked attempts. The scenario
  client rejects non-read HTTP operations outside a declared origin under
  runtime repair. Nested client helpers and uploads use the same boundary.
- `runtime-interventions.json`: product prompt preparations, labeled separately
  from matching evaluator/user inputs. These are **prepared** prompts, not an
  assertion that every preparation reached the provider; API requests are the
  wire evidence.
- `lifecycle.json`, `tasks.json`, and `qualification.json`: natural completion,
  resolved task modes, artifact result, provenance, assistance and API totals.
  The result, batch summary, facts and postmortem carry the qualification result.
  `lifecycle-scope.json` records tasks already present before scenario setup;
  perpetual background jobs do not have to finish for an ordinary scenario to
  pass. Their API activity remains observable. Night-shift scenarios keep the
  existing tasks in scope. `questions.json` preserves user questions for review.

Lifecycle observation also runs after a failed artifact check, with at most five
seconds to collect settled evidence. A completed task can therefore coexist with
a failed artifact grade. Missing, interrupted, or unavailable lifecycle evidence
is reported separately from observed incomplete work; none qualifies a run.

API totals separate provider-declared `incompleteResponses` (with safe
`incompleteReasons`, including `max_messages`), `missingResults` (requests without
result telemetry), and `unterminatedStreams` (recorded streams without a terminal
event). The older `incomplete` field remains their aggregate for compatibility.
A later successful request does not erase an earlier incomplete response; the
campaign still stops for review, but reports the provider event rather than
claiming its telemetry is missing. Older reports without the breakdown remain
unknown in those categories.

Craftbook fixtures default to required source reads. Supporting execution fixtures
can declare `modelInput: false`: they are still seeded and all content, behavior,
and unchanged-file checks still apply, but opening them is not required. The pinned
`codemod-sweep@1.0.4` sidecar omitted that declaration for its unchanged `src/log.js`
helper. The evaluator applies a version-and-content-guarded metadata correction
in `src/craftbooks/fixture-inputs.ts`; the next Gilde sidecar should carry the flag
itself. This correction adds no repair instructions or provider-specific behavior.

Provider acquisition is restricted to the requested API inside qualification,
including background helpers. A different requested model is detected in API
records. Recorded execution-tool calls are checked for Claude/Codex CLI usage;
this is not an OS process audit and cannot prove that arbitrary scripts never
launch an obscured subprocess. API observations contain hashes and metadata,
not keys or full SDK payloads. Normal eval transcripts and workspace snapshots
remain local artifacts and can contain task data.

Missing usage is `null`, including SDK-internal retries, which are not exposed
by this observer. Token fields retain provider-native meanings: Anthropic's
input counter excludes cache reads/writes, reported separately. Do not compare
input counters or calculate costs without accounting for these differences.
Completion claims are checked against artifact/task state; semantic claims in
arbitrary final prose still need a scenario-specific grader.

For an interaction scenario, use `--user-simulation scripted --user-script path.json`.
The JSON array matches exact question text, kind and optional intent kind, with
each entry consumed at most once across daemon restarts:

```json
[
  {
    "kind": "structured",
    "prompt": "Allow the command?",
    "intentKind": "command-approval",
    "answer": { "choice": "Deny" }
  }
]
```

`answer` accepts exactly one `choice` (exact choice text) or `writeIn`. Inline
questions use `"kind": "inline"` with `writeIn`. An unmatched question receives
no answer and is recorded as assistance required. Task-finished notification
cards are ignored. Inline detection covers idle assistant replies ending in
`?`; it is a heuristic and cannot identify every possible request in prose.
`--user-simulation heuristic` or `--repair-policy harness` explicitly labels
the trial an **assisted diagnostic**, never independent qualification. Keep
those scores separate from the primary arm.

`craftbook-codemod-sweep` requests first-use permission for its `test` package
script (`node --test`). Use the frozen
[command-consent script](user-scripts/codemod-sweep-command-consent.json) for that
scenario, replacing `--user-simulation disabled` with:

```bash
--user-simulation scripted --user-script evals/user-scripts/codemod-sweep-command-consent.json
```

This script answers only the exact kickoff permission question for
`profile-cards/1`, including the command body and the fixture's package.json
fingerprint. It does not supply repair hints or approve other questions. Use the
same script in both provider and repair-policy arms. If the fixture or consent
prompt changes, review and update the frozen script before comparing runs;
there is no permissive fallback. Qualification disables the craftbook grader's
legacy automatic command approvals for every explicit user-simulation policy.

## Paired API campaign (Phase 1)

The campaign fixes `generalist on`, current product guidance/recovery, and the
same user-simulation policy in both repair arms. It compares OpenAI `gpt-6-luna`
and Anthropic `claude-sonnet-5-5` on `tictactoe`, `symptom-debug`, and
`craftbook-codemod-sweep`. Runtime is the independent primary arm; harness is an
assisted diagnostic. This does **not** turn product recovery off or test proposed
lean/targeted prompt profiles.

Prepare and inspect a 12-trial screen without API calls, then execute it:

```bash
pnpm eval:api-campaign --runs-dir evals/runs/api-phase1-2026-10-09
pnpm eval:api-campaign --runs-dir evals/runs/api-phase1-2026-10-09 --execute
```

If the screen is viable, extend the same campaign to three trials per cell:

```bash
pnpm eval:api-campaign --runs-dir evals/runs/api-phase1-2026-10-09 --count 3
pnpm eval:api-campaign --runs-dir evals/runs/api-phase1-2026-10-09 --count 3 --execute
```

That schedules **36 total, 24 additional**, skipping recorded attempts. Policy
pairs are adjacent, first-policy order is balanced, and provider order alternates.
Trials run sequentially in fresh processes and use the single-trial runner's
qualification, native API evidence, and postmortems. Each requests a 10-minute
execution limit and a 2-minute completion window; startup, cleanup and in-flight
grace add time. Charges depend on actual API usage; there is no dollar cap.

`plan.md` shows the schedule. `campaign.json` freezes eval inputs/build/catalog and
environment identity, settings, and the exact consent script, and journals each
attempt before launch. `summary.json` retains each trial's qualification, native
usage, interventions and failure class. `report.md` shows separate artifact,
lifecycle, independent qualification and paired outcome counts. A pair with no
evaluator repairs is explicitly uninformative about assistance. Results from an
identity-changing trial are flagged as invalid comparisons.

Campaigns check the files they execute: live evaluator code and fixtures,
consent scripts, launch helpers, the service and its workspace dependency builds,
installed dependency metadata, catalog content, and environment settings.
Repository docs, CI/release scripts, unit tests, temporary files, unbuilt app
source, and lockfile-only edits do not stop a campaign. Staging or committing
unchanged inputs is also safe; the commit remains provenance only. Python caches
are excluded only when their source exists. Real changes to executed inputs
still stop it. On drift, the message identifies the changed components and paths,
and `identity-drift-<phase>.json` saves the expected and observed hashes.
Environment values and API keys are never included in that evidence. Older
campaign identities are not silently reinterpreted. A reviewed recovery must
preserve the original journal and raw trial evidence and document the correction.

Reusing the execute command resumes pending cells; it never retries failed or
ambiguous attempts automatically. Unexpected user questions, provider/account or
measurement failures halt the campaign. Ordinary task failures remain observations
and do not halt it. A halted campaign requires review and a new campaign directory;
after changes to executed code, prepare a new baseline. Do not edit live eval
inputs, rebuild, update Gilde, or change ambient Gezel settings between planning
and completion of a frozen campaign. Source-only development and cleanup can
continue; concurrent builds need a separate checkout with its own dependencies.
A new runs directory alone does not isolate the code being tested. Behavior force/remove environment
overrides are rejected. The command-consent script is scoped to codemod only;
the other scenarios have user simulation disabled.

## Available scenarios

Run `pnpm eval:all --list` for the complete live registry. The standardized `core` scorecard
pins these 11 scenarios in run order:

- Frozen anchors: **`tictactoe`** (single-file interactive JS), **`petshop`** (multi-role + image-tool orchestration; defaults to `sdxl-lightning-4step`), and **`tankcombat`** (interactive game-loop execution).
- Coding/data axes: **`schema-migration`** (multi-file refactor), **`failing-tests-spec`** (tests as specification), **`symptom-debug`** (undocumented semantic bug), and **`data-wrangle`** (precision ETL).
- Grounded execution axes: **`incident-postmortem`** (dense read → cited structured write), **`ops-runbook-anomaly`** (procedure execution + stop on anomaly), **`plan-and-estimate`** (checkable planning), and **`conflict-synthesis`** (explicit multi-source reconciliation).

## Run a single trial

```bash
pnpm eval:run tictactoe
# or with options
pnpm eval:run tictactoe --model gemma4-e4b-q4 --timeout 20m

# Image-gen scenario; provider-specific chat default + SDXL Lightning. Override either:
pnpm eval:run petshop --image-model sdxl-lightning-4step --timeout 25m

# Slow model on a single scenario: scale the authored ceiling by measured decode rate.
pnpm eval:run conflict-synthesis --model qwen3.6-27b-q8 --decode-rate 4.8
```

Scenario `timeoutMs` values are hand-authored against a ~20 tok/s reference
machine, so a slower model can hit the wall while still making forward
progress — the capability verdict inverts with hardware. Batch and matrix
runs scale each ceiling automatically from the preflight probe's measured
throughput; a single `eval:run` has no probe, so pass `--decode-rate` when
the model is well under the reference. An explicit `--timeout` is absolute
and is never scaled.

Per-trial output lands at `evals/runs/<trialId>/`:

```
evals/runs/tictactoe-2026-05-04T22-13-09-abc1/
├── log.txt          human-readable timeline (chat turns, tool calls, status changes)
├── history.jsonl    full audit-log copy (all gezel/project/task/tool events)
├── daemon.log      chronological daemon stdout + stderr
├── result.json      { success, scenario, durationMs, reason, model }
├── sessions/        full ChatSession JSON dump for every gezel involved
└── artifacts/       snapshot of every project's artifacts/ directory
```

## Run a batch (one scenario × N trials)

```bash
pnpm eval:batch tictactoe --count 5
```

Writes a top-level `evals/runs/batch-<isoTs>/summary.json` plus per-trial dirs.

## Run a matrix (multiple scenarios × N trials)

`pnpm eval:batch` also accepts multiple positional scenarios — two or
more positionals trigger matrix mode:

```bash
pnpm eval:batch tictactoe petshop --count 5
```

For a standardized set, run a named suite from
[src/suites.ts](src/suites.ts) — `core` is the 11-scenario model
scorecard (3 frozen anchors + 8 diverse capability axes) and the default
answer to "evaluate this model"; `smoke` is a fast pulse check;
`extended-coding` / `extended-grounding` / `extended-retrieval` /
`extended-writing` are per-axis deep dives; `productivity` is the
office/knowledge-work scorecard (with `productivity-smoke` as its pulse
check); `headroom` holds the deliberately hard probes:

```bash
pnpm eval:all --suite core --count 3 --model gemma4-e4b-q4
```

**`productivity`** grades the artifacts a non-technical user would
recognize — communications, meeting follow-through, planning, a research
brief, an A/B readout, a spreadsheet model, a PowerPoint deck, a Word
document. It is fully hermetic: its Wikipedia, calendar, and DocBlocks
dependencies are deterministic local mocks, `webSearch` is pinned to a
mock backend, and the research scenario *asserts* that no live-retrieval
tool was called rather than trusting configuration.

Three kinds of gate carry the suite, and they are worth knowing apart:

- **Prose/structure gates** — ordered sections, word bands, required
  content. These mostly measure brief-compliance.
- **Arithmetic oracles** — `craftbook-ab-test-readout` and
  `craftbook-spreadsheet-model` write a locked-schema JSON of computed
  figures which is checked field-by-field against values derived from the
  seeded data. A structurally perfect readout with a wrong p-value fails.
- **Binary container gates** — the three DocBlocks members produce a real
  PPTX or DOCX through `convert_document` → `preview_document` →
  `save_artifact`, and the gate verifies the ZIP signature. Writing the
  Markdown source to the `.pptx` path no longer passes.

Two things to know before starting it. Worst case is **6h05m at
`--count 1`**, so a `--count 3` scorecard is a ~18h job — and below n=3
the harness refuses to quote a pass *rate* at all (it prints a raw count),
so `--count 1` is a spot check, not a score. And most members carry an
advisory judge, so `eval:judge-sweep` is where the qualitative signal lives.

```bash
# Full scorecard. Budget the wall-clock first.
pnpm eval:all --suite productivity --count 3 --model gemma4-e4b-q4

# ~1h15m pulse check instead — one of each gate kind (prose, arithmetic
# oracle, real DOCX through DocBlocks).
pnpm eval:all --suite productivity-smoke --count 1 --model gemma4-e4b-q4

# Or a named subset of any suite — runs in suite order, and an id that
# isn't a member of that suite is an error rather than a silent no-op.
pnpm eval:all --suite productivity --scenarios meeting-followup,wikipedia-research-brief \
  --count 3 --model gemma4-e4b-q4
```

## The two hard suites

`developer` and `complex-work` are written to a difficulty TARGET, not to a coverage
gap: a frontier cloud model should pass most of each, the best local model around
4/10, a small local model 1-2/10. Low numbers are the point. Read them as headroom
for a scorecard whose top half had saturated, never as a regression.

```bash
# Pulse checks first — one member per gate kind. ~2h35m and ~1h55m.
pnpm eval:all --suite developer-smoke --count 1 --model qwen3.8-27b-q4
pnpm eval:all --suite complex-work-smoke --count 1 --model qwen3.8-27b-q4

# The full suites. Budget 9h15m and 10h50m at --count 1.
pnpm eval:all --suite developer --count 3 --model qwen3.8-27b-q4
pnpm eval:all --suite complex-work --count 3 --model qwen3.8-27b-q4
```

Two operational notes that do not apply to `core`:

**Budget for 2x the authored ceiling, not 1x.** The runner extends a trial's deadline
in 15-minute steps whenever hard progress moved within the last 10 minutes, capped at
`maxDurationMs * 2` (`hardCeilingCapMs`, runner.ts). That rule exists so a converging
trial is never guillotined, and it almost never fires on `core`, where trials either
pass early or stall outright. A hard suite is precisely where it DOES fire: a model
that keeps making tool calls without converging looks like progress every ten minutes
and runs to the cap. Wild-caught on the inaugural frontier run, where
`craftbook-author-gate-script` sailed past its 45-minute ceiling still grinding.

So the honest planning number is **up to 18h30m and 21h40m at `--count 1`**, not the
9h15m and 10h50m of authored ceilings. `eval:scorecard --list` sums the authored
ceilings and is therefore also a 2x understatement in the worst case.

Those authored ceilings were **raised sharply on 2026-09-01** after the first real local
sweep. They had been set from frontier p95 durations, which calibrated the suites for the
wrong population: 5 of 6 passes exceeded their ceiling, 7 of 14 failures were the clock
rather than the model, and `developer` ranked two local models two members apart on a
decomposition showing one genuine failure each. Ceilings now come from the **max observed
pass across every measured model, plus headroom** — not from one model's leg, because the
wall-clock gap is per-(model, member) and swings both ways.

**Probe before committing a model to a full run.** A model far below the floor books
six hours of zeros. Run the smoke subset at `--count 1` first and skip the full suite
on 0/3, recording it as unmeasured. That is honest and it is cheap.

## Unattended work

`unattended` and `unattended-long` measure Gezel as `gezel run --unattended` uses it:
one request to a folder's Builder, a shell of its own (`run_command`), no person to
answer, graded by script on the files the run leaves. Each scenario stands for a way
such runs fail (claimed done without running the check, a hanging test runner, a
service that must stay up, a long write, a long turn in a small window); none copies a
benchmark task. They run natively on Windows, macOS and Linux.

```bash
# Six scenarios, a few minutes a trial on a medium model.
pnpm eval:all --suite unattended --count 2 --count-strict --model qwen3.6-35b-a3b-q4

# A 26-function module written from a spec, and 26 fixes in a 32k window.
# Up to an hour a trial on a small model, and the 2x ceiling rule above applies.
pnpm eval:all --suite unattended-long --count 2 --count-strict --model qwen3.6-35b-a3b-q4

# An A/B arm for an unattended behavior.
pnpm eval:all --suite unattended --count 2 --count-strict --model qwen3.5-9b-q4 \
  --force-behaviors tools.shell-focus

# The off arm of a behavior that is on by default for the model's tier
# (turn.step-thinking is, for medium models).
pnpm eval:all --suite unattended --count 2 --count-strict --model qwen3.6-35b-a3b-q4 \
  --remove-behaviors turn.step-thinking
```

Each experiment and its decision is one line in [harbor/LEVERS.md](harbor/LEVERS.md),
judged by the keep rule written at its top; [harbor/](harbor/) also holds the adapter
that runs the same setup on Terminal-Bench.

## Comparing CLI, API, and local providers

`eval:scorecard-campaign` runs a private, resumable comparison using the standard
scorecard gates and fixed rubric. The six-provider preset covers Claude Sonnet 5.5
via CLI/API, GPT-6 Luna via Codex CLI/OpenAI API, and Qwen 3.8 27B Q4/Gemma 4 31B Q4
via MLX. Its four suites have 43 entries (41 distinct scenarios; planning and
conflict synthesis belong to two suites). Three repetitions make **774 trials**.

```bash
# Prepare only — no inference calls, downloads, or published dataset changes.
pnpm eval:scorecard-campaign \
  --config evals/campaigns/scorecard-six-providers.json \
  --runs-dir evals/runs/scorecard-six-providers \
  --source-home "$HOME/.gezel-dev"

# Run from a terminal with OPENAI_API_KEY and ANTHROPIC_API_KEY exported.
# The preset's CLI arms use existing logins; API keys are removed from their env.
pnpm eval:scorecard-campaign \
  --config evals/campaigns/scorecard-six-providers.json \
  --runs-dir evals/runs/scorecard-six-providers \
  --source-home "$HOME/.gezel-dev" --execute
```

Repeat the same command to resume **pending** cells. `--limit 6` runs at most six
new trials and stops between them, allowing sittings without changing the plan.
Attempts are journaled before launch; missing/partial results are never retried
automatically. Source/build/catalog, local install metadata, device, and CLI
version changes stop the comparison. Keep this checkout and its runtime installs
stable until completion; use a new output directory after a change.

Trials run sequentially with target order rotated across scenarios/repetitions.
Generalist is on for all six; standard scenario repair policies and user simulation
remain in place. Local admission and throughput-scaled timeouts remain enabled.
Chromium is checked before execution and browser gates cannot fall back to a
static-only pass. Large model weights are tracked by install manifest, size and
modification time; small install files are content-hashed.
This compares complete integrations, including each CLI's own harness; it does
not replace the separate API independence/lifecycle qualification campaign.

Each cell retains raw evidence, `score.json`, and `postmortem.md`. The campaign
writes `plan.md`, `campaign.json`, `summary.json`, `trials.csv`, and `report.md`.
Capability excludes infra/operator/grader failures, which stop for review.
Performance reports duration (including a successful-only median), first action
and artifact latency, tool calls, usage/cost when reported, and actual local
decode/prefill/RAM/GPU measurements. Missing measurements remain unknown; CLI
subscription costs and provider cache accounting are not interchangeable with
API token billing. No dollar cap is enforced.

Use the eval-run skill after completion for advisory inline judging of declared
artifact axes; save `codex-inline-judge.json` separately from frozen raw evidence
and fixed scores. Nothing from this command is published into the shipped dataset.

## The published scorecard

`core` and `productivity` results ship inside the product: the handboek's
**How we test models** and **Model scorecard** articles render them for end
users. Use `eval:scorecard` rather than two `eval:all` invocations — it
stamps every model in one sweep with the same device, git sha, catalog pin,
and trial count, so the resulting table is comparable by construction.

```bash
# Plan first: which models are cached, and what the wall-clock ceiling is.
pnpm eval:scorecard --list

# The sweep. Both suites, every cached model, 3 trials (the floor for
# quoting a rate at all).
pnpm eval:scorecard --count 3

# A new model arrives later — join it to the SAME round so it lands in the
# same table rather than starting a fresh, incomparable one.
pnpm eval:scorecard --count 3 --run-id 2026-08-09-mac-apple-m4-max --models qwen3.6-27b-q4

# Rebuild the dataset from runs already on disk, without re-running anything.
pnpm eval:scorecard --ingest-only --run-id 2026-08-09-mac-apple-m4-max
```

It writes one `<run-id>.json` file per sweep in [packages/core/src/scorecard/data/runs/](../packages/core/src/scorecard/data/runs/).
Those checked-in files are the published record; the articles carry no numbers
of their own, so a re-run updates what ships with no article edits.

Reviewed private campaigns can be imported without starting new model calls:

```bash
pnpm scorecard:import-campaigns evals/campaigns/scorecard-six-providers-publication.json
node scripts/run-with-dependency-lease.mjs --direct-node scripts/gen-scorecard-barrel.mjs
```

The manifest pins each campaign hash, repeat count, coverage scope and any
evidence-backed failure-attribution corrections. The importer verifies the
journal against raw results and fixed scores, preserves unrun cells, and writes
one shard per original campaign. Focused reruns use `scope: subset`; their
source/build hashes and notes stay separate even when Git commits match.
`--check` verifies an existing import without rewriting it.

Two fields handle trials the evaluator broke before the model could act, such
as a test service the CLI could not connect to. `classificationCorrections`
keep the failure but attribute it away from the model. `excludedTrials` drop
it, leaving the cell unmeasured. A `harnessRerun` may fill excluded cells, but
only when the rerun started from the same commit with the same service build,
catalog, environment and CLI versions, and changed exactly the evaluator files
it lists in `harnessChanges`; anything else is a separate round. The
checked-in publication audit records published outcomes, fixed composites,
each exclusion's cell and reason, and input hashes; it does not contain
credentials or overwrite trial evidence. Inline judging remains in the
original advisory files, not a pooled published score.

Round notes render on every scorecard surface, so write them for the Handboek
reader: plain language, no flags or environment variables. The audit carries
the technical detail.

The ceiling `--list` prints is the sum of authored timeouts, not an
estimate — healthy models finish far inside them. For a full model set it is
normal to accumulate the sweep across several sittings under one `--run-id`.

Only `failureClass: 'model'` trials count toward a score. Infra, operator,
and grader failures show in a separate "not measured" column and are removed
from both sides of the ratio. See [docs/eval-strategy.md](../docs/eval-strategy.md)
for the full comparability rules and the judge-drift policy.

`--count <N>` is required for every `eval:all` run (except `--list`); there is no implicit
trial-count default. For "every registered scenario × N trials", omit `--suite` deliberately:

```bash
pnpm eval:all --count 5
# Optional: filter to an ad-hoc subset of the whole registry
pnpm eval:all --count 3 --scenarios tictactoe,petshop
# List scenarios and suites (suite descriptions carry their wall-clock budget)
pnpm eval:all --list
```

Both write a top-level `evals/runs/matrix-<isoTs>/`:

```
evals/runs/matrix-<ts>/
├── summary.json                 ← MatrixSummary (overall + per scenario)
├── tictactoe/
│   ├── summary.json             ← BatchSummary
│   └── tictactoe-<ts>-aaaa/     ← per-trial dir (log.txt, history.jsonl, …)
└── petshop/
    ├── summary.json
    └── petshop-<ts>-cccc/
```

Scenarios run sequentially even when `--parallel K > 1` is set —
`--parallel` applies *within* a single scenario's batch. Two large
models on the same box cross-saturate VRAM and the per-scenario
success rate would lie.

### Local-device exclusivity

Real eval CLIs reserve one user-scoped device lock before starting a local chat
or image engine. The default is `~/.gezel-eval-device.lock/owner.json`, outside
the cache and runs trees, so changing `--cache-root` or `--runs-dir` cannot
accidentally permit a second GPU workload. The owner record includes the PID,
start time, host, and command. A competing command fails immediately and prints
those details rather than waiting invisibly behind a multi-hour run.

The next command atomically recovers a stale lock only after the recorded PID is
proven dead. Recovery leaves a tiny owner-specific `.stale-*` tombstone beside
the lock; retaining it closes the delayed-two-reclaimer race and one is created
only after an abnormal exit. Normal completion and process exit remove the live
lock; SIGKILL or a machine crash is handled by stale-owner recovery. A
cloud-only text eval does not take the lock. A cloud chat eval that uses local
image generation does.

`GEZEL_EVAL_LOCK_PATH=/path/to/lock` overrides the coordination path for an
unusual shared-device setup. `GEZEL_EVAL_ALLOW_CONCURRENT=1` is the explicit
escape hatch, but is unsafe: concurrent native engines can invalidate timings,
exhaust shared VRAM, or interfere with lifecycle cleanup. Do not use it for
scorecard runs.

The aggregate `summary.json` carries one entry per scenario plus a
cross-scenario success rate, suitable for diff-against-yesterday
analysis:

```json
{
  "modelId": "gemma4-e4b-q4",
  "status": "complete",
  "count": 5,
  "requestedScenarios": [
    { "scenarioId": "tictactoe", "trials": 5 },
    { "scenarioId": "petshop", "trials": 5 }
  ],
  "scenarios": [
    { "scenarioId": "tictactoe", "trials": 5, "successes": 4, "successRate": 0.8, "summaryPath": "tictactoe/summary.json" },
    { "scenarioId": "petshop",   "trials": 5, "successes": 3, "successRate": 0.6, "summaryPath": "petshop/summary.json"   }
  ],
  "totalTrials": 10,
  "totalSuccesses": 7,
  "overallSuccessRate": 0.7
}
```

## docbench: prompt-pack benchmarks for DocBlocks

Every suite above drives the full agent. docbench measures something
narrower and more common: how well a model does the single-request AI work in
DocBlocks — reviewing a resume, drawing an SVG illustration, wording slides —
so the product can recommend the best model a machine can run.

The work is split by a process boundary. DocBlocks' **task pack**
(`../docblocks/packages/bench`, `docbench-pack`) knows what to test and runs
the product's own pipelines; this harness owns models, judging and scoring.
The contract is `packages/core/src/eval/bench-pack.ts`
(`@bendyline/gezel/eval`), validated on every line the pack writes.

```bash
# In DocBlocks: build the pack once (and after pulling)
npm run build:core && npm run build:react && npm run build:bench

# Here: generate, judge, score
pnpm eval:docbench --models qwen3.5-2b-q4,gemma4-12b-q4 --run-id my-round --allow-download
```

Per model it starts a trial gezeld with `GEZEL_LLAMA_NUM_CTX=32768` (the
constrained-laptop launch context), concurrency 1 and routing off, then runs
the pack against the daemon's own `/v1/chat/completions` with model
`llama-cpp:<id>` — the route DocBlocks' hosted mode uses, catalog tuning
applied. It never talks to llama-server directly and never overrides
`modelTuning`; either would measure a model the product does not run. The
pack trusts the daemon's per-launch certificate through `NODE_EXTRA_CA_CERTS`
and reads its token from the environment.

| Flag | Meaning |
| --- | --- |
| `--models a,b` | Catalog ids; default is the 21-model default set (27B and smaller); `slice` runs the Phase 1 four |
| `--codex-bin <path>` | The Codex CLI for `codex-<model>` references; default `GEZEL_CODEX_BIN`, then PATH |
| `--run-id <id>` | `runs/docbench-<id>/`; rerunning the same id resumes (cached verdicts are reused) |
| `--pack <dir>` | The built pack; default `GEZEL_DOCBENCH_PACK` or the sibling DocBlocks checkout |
| `--tasks`, `--cases` | Run a subset |
| `--judge <model>` | Default the official `claude-opus-5-5`; `none`; or `openai:<baseUrl>#<model>` for an unofficial local judge |
| `--claude-bin <path>` | The Claude CLI; default `GEZEL_CLAUDE_BIN`, PATH, then the VS Code extension's bundled copy |
| `--now <iso>` | The date every prompt states; kept with the run so a resume matches |
| `--source-home <dir>` | Borrow installed weights read-only (for example `~/.gezel-dev`) |
| `--allow-download` | Fetch weights the eval cache lacks |
| `--skip-generate`, `--skip-judge` | Run only the later phases |
| `--fixtures <dir>` | Run on another fixture set laid out like the pack's (a private holdout); the round records the set's hash |

Besides catalog models, `--models` takes two other kinds of contestant:

- `apple-foundation-models`: the model macOS runs, through the trial
  daemon's Apple provider and the `gezel-apple-fm` helper
  (`native/helpers/apple-fm/build.sh`, or `GEZEL_APPLE_FM_BIN`). It runs at
  Apple's own context window and reply cap, not the 32K launch context.
- Frontier references, `claude-<model>` (Claude CLI) and `codex-<model>`
  (Codex CLI), such as `claude-opus-5-5` or `codex-gpt-6.1-sol`. DocBlocks
  never routes to them; they show the ceiling. `src/docbench/cli-endpoint.ts`
  puts an OpenAI-compatible endpoint in front of the CLI and runs it as bare
  as the CLI allows: the request's system message as the whole system
  prompt, no tools, no user settings or memory, an empty working directory,
  structured output through the CLI's own schema flag. The CLIs ignore
  `temperature`, `seed` and `max_tokens` and cannot switch reasoning off, so
  requests that ask for none run at `low` effort and writing at `medium`.
  Codex keeps some agent framing it cannot drop. Every call is logged to
  `<model>/cli-calls.jsonl`. A Claude model newer than the CLI on PATH needs
  a newer CLI (`--claude-bin` or `GEZEL_CLAUDE_BIN`), which the judge then
  uses too. References are never publishable: they are not in the catalog.

Only on-device contestants take the eval device lock, so references can
generate in a second process on the same `--run-id` while local models run
(the run record is merged on every write). Judge afterwards in one
`--skip-generate` pass over every model.

Scoring (`src/docbench/score.ts`): a case scores 0 when the product would
have shown nothing; otherwise the pack's checks and the judge blend by the
task's weights. Review findings are matched against seeded defects and scored
by F1, so padding and non-findings earn nothing. Endpoint failures are retried
once and excluded. Task, family and docbench intervals come from one nested
bootstrap (cases, then trials within a case), and models whose intervals
overlap share a rank band. The judge (`src/docbench/judge.ts`) runs the Claude
CLI from an empty directory with no tools — only Read, for a picture, which
`src/docbench/render.ts` renders in a JavaScript-off headless browser.

Review tasks label every finding's complexity (low: mechanical; medium: a
sentence; high: the paragraph or document), and `report.md` has a review-depth
table: valid suggestions per document at each level, trivial and wrong ones,
and the share of seeded issues found at each level. Recall weights a high
issue three times a low one.

Judge validity, once per judge or prompt version, on a finished round:

```bash
pnpm eval:docbench-validity --run-id my-round --model gemma4-12b-q4
```

It re-judges a fixed sample (mean spread at most 0.7 on 0–10), has
`claude-sonnet-5-5` judge it too (Krippendorff's alpha at least 0.6), and
judges damaged copies of good outputs — findings swapped for "this sentence is
correct", text cut short, figures changed, a picture's labels removed — which
must score at least 2 points lower 90% of the time (`src/docbench/validity.ts`).
It writes `validity.json` and `validity.md` beside the round.

A round is **publishable** only when every family the pack declares has tasks,
every case that needs a verdict has one, the judge is the official one, and
that judge passed its validity tests; `report.md` says which of those a round
is missing.

To see *why* a model scored what it did, write the round's side-by-side case
pages. Every case gets every model's output, its failed checks, the judge's
axes and reasons, and the source and answer key. Pictures render in empty
sandboxed frames, so model output never runs:

```bash
pnpm eval:docbench-cases --run-id my-round   # runs/docbench-my-round/compare/index.html
```

Publishing a publishable round:

```bash
pnpm eval:docbench-publish --run-id my-round --dry-run   # show what would change
pnpm eval:docbench-publish --run-id my-round             # scorecard shard + Gilde
```

It refuses anything else, naming each failed condition
(`src/docbench/publish.ts`). It writes two things. The first is the scorecard
shard `packages/core/src/scorecard/data/runs/docbench-<run-id>.json` (suite
`docbench`) and the regenerated barrel, which the handboek's
`::handboek-docbench-scorecard`, the model catalog's Docbench column and each
model page's Docbench section render. The pass-rate tables, round pages and
results CSV leave docbench rows out, because a usable reply is not a pass. The
second is `benchmarks.docbench.<engine>` in each model's Gilde recipe and
identity manifest (`--gilde <dir>`, default `../gilde`; `--skip-gilde` to
leave Gilde alone). Gilde's `MEASURED_FIELDS` lets the recipe win on rebuild,
so a newer round replaces an older score. Each entry stamps the catalog
version generation measured. `/v1/models` serves a score only while the
catalog still ships that version (`docbenchScoreFor`), and ranks downloadable
models a second time by it (`docbench_recommendation`), which DocBlocks
prefers over the general ranking. Release Gilde and bump the pin before
scores reach users. Nothing here touches git.

To re-measure a few models after a fix, run them in a new round with the
same prompt date (`--now`), fixtures and judge. Add an unchanged anchor model
to show how far scores move between rounds. Then publish just those models
beside the published round:

```bash
pnpm eval:docbench-publish --run-id fixes-round --models a,b --against published-round
```

The re-run is scoped `subset`, so it never becomes the headline table: the
handboek lists it under the full round and marks the replaced rows "re-measured
below". Each model's band is its place in the published field. The command
refuses a re-run whose judge, fixtures, prompt date, launch context, machine or
pack line (`major.minor`) differs from the published round's.

## liniebench: security review for Linie

How well models find security flaws in code, asked the way Linie asks, and which
way of asking works best. Linie's pack (`../linie/packages/bench`) holds the
cases, their answer keys and the ways to review (arms). There is no judge.
[0042](../docs/decisions/0042-liniebench-in-the-eval-harness.md) says why, and
Linie's `docs/liniebench.md` describes the cases.

```bash
# In Linie: build the pack once, and after every pull
pnpm build

# Here
pnpm eval:liniebench --run-id my-round --models qwen4-35b-a3b-q4,claude-opus-5-5 --allow-download
pnpm eval:liniebench --run-id my-round --models qwen4-35b-a3b-q4 --arms product,bundles --fixtures dev
```

Without `--fixtures` it uses the official cases. `--fixtures dev` uses the ones
for tuning, and a folder the private holdout. `--tags quick` is the short run.
Local models run as often as the pack asks, references once. The same id
continues a round and can add models or arms; a changed pack is refused.

`runs/liniebench-<id>/report.md` has the score of each model and arm with its
95% range, and each arm against `product`, case by case. A frontier reference
also shows errors in the cases: read what it reports in a fixed version before
calling it a false alarm.

## The in-app runner (Settings → Benchmarks)

The app runs this same harness; it does not have its own copy of any scenario,
grader, or score. `packages/service/tsup.config.ts` compiles `bin/all.ts` and
`bin/catalog.ts` into the service's `dist/evals/`, so every install can run
evals. In a source checkout the daemon runs the live TypeScript through the same
dependency-lease wrapper `pnpm eval:all` uses (`GEZEL_EVAL_HARNESS=compiled`
forces the shipped copy). See `packages/service/src/eval/`.

A job is one selection × a trial count × one or more models. Each model is one
`eval:all` invocation, and the jobs run one at a time. Runs live under
`<gezel home>/eval-runs/jobs/<jobId>/`, each with a `job.json` and a
`harness.log`. The daemon launches the harness with:

| Flag / env | Why |
|---|---|
| `--source-home <home>` + `GEZEL_EVAL_MODEL_ROOTS` | Read the person's installed models, never download. A missing or stale install fails the trial with the fix in its reason. |
| `--write-reports` | Write `score.json` + `postmortem.md` as each trial ends. |
| `--events` | Print `[eval-event] {json}` progress lines (`EvalHarnessEventSchema` in core). |
| `--preflight-dir` | Keep the preflight cache beside the runs, not in a checkout. |
| `GEZEL_EVAL_REQUIRE_RUNTIME_LAYER=1` | A page Chromium could not open is a `grader` failure, not a pass. |
| `GEZEL_EVAL_CHROMIUM_PATH` | Drive the product's managed Chromium through `playwright-core`. |
| `GEZEL_EVAL_UV_CACHE` | One shared MLX venv when the source home has none. |
| `GEZEL_EVAL_VITEST_BIN` | The Vitest CLI for `failing-tests-spec`. Without one, that scenario ends as `grader`. |

`pnpm eval:all … --events --write-reports` works the same from a terminal, and
`tsx src/bin/catalog.ts --out catalog.json` prints the registry the app reads.

## Add a scenario

1. Create `evals/src/scenarios/<name>.ts` exporting an `EvalScenario`.
2. Register it in `evals/src/scenarios/index.ts`.

The scenario provides a `prompt` (sent to the Meester), a `successCheck` that the runner
polls every 5s, and a `timeoutMs`. If its grader needs something beyond a chat model —
Chromium, Vitest, the internet, a sibling checkout — declare it in `requires` so a runner
can say so before the trial starts. Image models, embeddings, and DocBlocks are read from
their own fields.

## Driving non-local providers

The harness ran against `llama-cpp` and `mlx` only for a long time. It now
accepts every chat provider gezel itself supports via `--provider <name>`
(the legacy `--engine` spelling still works as an alias):

```bash
pnpm eval:run tictactoe --provider codex-cli --model gpt-5.5
pnpm eval:run tictactoe --provider copilot   --model claude-sonnet-4.6
pnpm eval:run tictactoe --provider anthropic --model claude-sonnet-4-6
pnpm eval:run tictactoe --provider anthropic --model claude-sonnet-5-5 --write-reports
pnpm eval:run tictactoe --provider openai    --model gpt-5
pnpm eval:run tictactoe --provider anthropic-cli --model claude-sonnet-4.6
```

Providers fall into three categories ([providers.ts](src/providers.ts)),
each with its own trial-runner contract:

| Category | Providers | Warm cache? | Process / GPU perf? | Auth source |
|---|---|---|---|---|
| `local-engine` | `llama-cpp`, `mlx` | Yes (model weights on disk) | Yes (model runs inside the daemon) | None |
| `cli-wrapper` | `codex-cli`, `anthropic-cli` | No (model is remote) | No (per-turn subprocess, nothing meaningful to sample) | `~/.codex/auth.json` or `CODEX_API_KEY` / `OPENAI_API_KEY`; `~/.claude/.credentials.json` or `ANTHROPIC_API_KEY` |
| `cloud-sdk` | `copilot`, `anthropic`, `openai` | No | No | `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or `gh` login state (`GH_TOKEN` / `GITHUB_TOKEN`) |

The runner does a cheap pre-flight auth probe before warming anything,
so missing credentials fail in seconds with a clear message — not
fifteen minutes into a trial.

The image side is decoupled: any chat provider can drive scenarios
like `petshop` / `tool-routing-image`, since image generation goes through
the local `sd-cpp` sidecar regardless of which chat provider is
active. SDXL warm-cache still applies for image-using scenarios.

The postmortem's "Performance" section reports `n/a` for `peakRssMb`
and `peakGpuUtilPercent` on `cli-wrapper` and `cloud-sdk` providers —
those values would only reflect the daemon's idle footprint, not any
real model work.

## Prerequisites

- A built workspace: `pnpm deps:install && pnpm build`.
- **For llama.cpp trials only** — a `gezel-llama-server` binary (legacy
  `llama-server` also resolves) at `native/build/<platform>-<backend>/` or
  `packages/app/native-bin/<platform>-<backend>/` (CUDA preferred, then Vulkan,
  Metal, and CPU). The harness also checks an installed `Gezel.app` on macOS.
- **For llama.cpp trials only** — one-time `gemma4-e4b-q4` download (~8 GB).
  The first trial primes
  `~/.gezel-eval-cache/engines/llama-cpp/models/gemma4-e4b-q4/`; subsequent
  trials reuse it via filesystem links.
- **For Apple Silicon MLX trials** — the platform-aware default provider is
  MLX, and its complete `qwen3.5-4b-q4` source must already exist under
  `~/.gezel-dev/engines/mlx/models/qwen3.5-4b-q4/`; the eval runner links it
  into each trial.
- **For `petshop` / image-tool trials** — `sdxl-lightning-4step` may live in
  either `~/.gezel-dev/engines/sd-cpp/models/sdxl-lightning-4step/` or
  `~/.gezel-eval-cache/engines/sd-cpp/models/sdxl-lightning-4step/`. A first
  warm is about 7 GB.
- **Playwright Chromium** for the post-sniff runtime layer:
  `npx --prefix evals playwright install chromium` (one-time, ~100 MB).
  Without it, game-scenario trials fall back to sniff-only verification — the trial
  logs `BOOTSTRAP_FAIL` and the trial may be promoted despite the page being broken
  on actual interaction (`GEZEL_EVAL_REQUIRE_RUNTIME_LAYER=1` files it as a `grader`
  failure instead). Verify with `ls ~/.cache/ms-playwright/chromium_headless_shell-*/`.
- **For local-engine trials, GPU perf data** on Linux/Windows: `nvidia-smi`
  must be on `PATH`. Without it the `perf.gpu.available` field on every trial
  reads `false` and tokens/sec / VRAM peaks are blank in the postmortem (the
  trial still runs fine).
- **For cloud / CLI providers** — the matching credentials (see the
  table above). The pre-flight probe will tell you exactly which env var
  or login command is missing.
