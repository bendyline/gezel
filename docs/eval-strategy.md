# Eval strategy

This is the perspective doc for everything in [evals/](../evals/). Read this **before** adding a new scenario, tuning an existing one, or changing the success criteria. Tactical advice for *running* an eval lives in the [evals README](../evals/README.md) and the [eval-run skill](../.agents/skills/eval-run/SKILL.md); strategy lives here.

For the proposed Anthropic/OpenAI API campaign on generalist execution, prompt guidance, product recovery, and evaluator assistance, see the [API harness guidance evaluation roadmap](api-harness-evaluation-roadmap.md). It separates product qualification from explicitly assisted diagnostics and defines the measurement work needed before changing defaults.

## The frame

The eval framework is a **coverage matrix, not a leaderboard**. Each scenario tests a specific *capability axis* — single-file JS generation, multi-tool routing, long-context handoff, self-correction. Adding scenarios fills coverage gaps; the goal is **never** "make this one model pass tankcombat."

Three things follow from that frame:

1. **The anchored scenarios stay frozen.** `tictactoe`, `petshop`, `tankcombat` keep their prompts + success criteria. They're the longitudinal "did anything regress?" signal across model bumps, native-bundle bumps, and framework upgrades. If a model fails one of them, the answer is **not** to make the scenario easier — but it's also **not** "use a bigger model." The answer is to identify and fix the specific tuning, prompt, or framework gap that's costing the points.
2. **Coverage is gained by adding scenarios, not relaxing existing ones.** If a current model can't do `tankcombat` but can do a hypothetical `tank-render-only` (no game-loop), that's a new scenario, not a tankcombat tuning.
3. **Strategy lives in cross-model comparison, not single-model runs.** A single-model trial is a debugging tool. A model decision (which tier ships to which device, which framework hosts which model) needs a matrix.

## The "medium model should pass" principle

The anchored scenarios are deliberately scoped to be within reach of medium-tier local models — Gemma 4 in the 26B–31B range, Qwen at comparable size, etc. **The product target is "this works well on a medium local model on a typical developer Mac"**, not "this works well on the largest hosted model." Every eval finding feeds back into one of three lanes:

1. **Catalog tuning** — temperature, repetition penalty, max-tokens, top-p, reasoning budget, and family-specific hints resolved by [model-profile/tuning.ts](../packages/inference/src/model-profile/tuning.ts) from the chat-model manifests in the external
[@bendyline/gilde](https://github.com/bendyline/gilde) content package
(`data/chat-models/`).
2. **Framework changes** — team composition (fewer/multimodal gezels), toolset ergonomics (file I/O surface, validation tools, replace-section APIs), salvage layer, role-tool-filter coverage, planner/voorman behavior, craftbook (about.md) tightening for roles that struggle.
3. **Hardware/hosting changes** — engine choice (llama.cpp vs MLX vs Ollama), GPU vs CPU, native variant.

"Recommend a stronger model" is **not** one of the lanes. It's the answer of last resort, only after every concrete tuning + framework hypothesis has been exhausted on the existing model. A postmortem that concludes "this model can't do it" without naming specific catalog + framework changes is producing low-value work — the eval matrix is here to *drive product improvement*, not to triage models into tiers.

## Capability axes the matrix should cover

Each scenario maps to one or more axes. New scenarios should explicitly state which axis they fill in their description.

| Core axis | What it tests | Core scenario |
|---|---|---|
| Single-file interactive JS | Produces a working offline page and closes the runtime loop | `tictactoe` |
| Multi-role + image-tool orchestration | Routes image work and assembles cross-role outputs | `petshop` |
| Interactive game loop | Implements rendering, state, keyboard input, and runtime behavior | `tankcombat` |
| Multi-file refactor | Evolves a typed codebase without breaking its compile contract | `schema-migration` |
| Tests as specification | Infers and implements behavior from a failing test suite | `failing-tests-spec` |
| Symptom-led debugging | Finds an undocumented semantic bug from observed output | `symptom-debug` |
| Precision ETL | Preserves records and derives exact checked data | `data-wrangle` |
| Dense read → cited structured write | Grounds a report in several source files | `incident-postmortem` |
| Runbook execution + anomaly stop | Follows a procedure and stops at the required boundary | `ops-runbook-anomaly` |
| Planning decomposition | Produces a checkable dependency-aware estimate | `plan-and-estimate` |
| Conflict synthesis | Reconciles sources while preserving explicit disagreement | `conflict-synthesis` |
| Recipe routing | Recognizes which library craftbook fits a plain brief and invokes it | `dev-craftbook-routing`, `craftbook-find-vs-create` |
| Route then execute | Carries a selected recipe through to a deliverable that holds up | `craftbook-route-multi` |
| Review precision | Reports the real defect without flagging correct code | `craftbook-deep-security-review`, `large-pr-review` |
| Craftbook authoring | Emits a valid, gated, reusable book and runs it | `craftbook-author-linear`, `craftbook-author-params` |
| Structural authoring | Expresses fanout or an embedded gate script in the document itself | `craftbook-author-fanout`, `craftbook-author-gate-script` |
| Recipe repair + generalization | Fixes a defective live book; turns one-off work into a reusable one | `craftbook-edit-midtask`, `craftbook-export-generalize` |

The extended suites add deeper probes for image/retrieval routing, real-codebase debugging, API authoring, requirement changes, grounding, and research verification. Long-context handoff and refusal correctness still lack isolated core probes; those remain deliberate signposts for future scenarios.

## Where a hard suite's difficulty comes from

`developer` and `complex-work` are the first suites written to a difficulty TARGET
rather than to a coverage gap, so the reasoning is worth recording.

Stacking more constraints onto one artifact does not work. If a scenario is a
conjunction of *k* independent sub-gates that a strong local model each clears with
probability *p ≈ 0.92*, reaching a 40% scenario pass rate needs
`ln(0.40)/ln(0.92) ≈ 11` gates. Eleven gates on one deliverable buys brittleness, not
difficulty — and tuning gates against a model's observed failures is forbidden below.

Difficulty has to come from axes where a good local model is *already* weak. Three
carry these suites: **routing** (qwen3.6-27b invoked the right recipe in 1 of 4 trials
even when steered — see `prompt-meester-craftbook-prelude.ts`), **authoring** (never
measured before these suites; the whole-document write has an anti-stub gate floor),
and **precision under decoys** (a review that flags safe code fails, which recall-only
gates never caught).

One corollary shapes every fixture: **the seeded defects should be obvious.** An
authorization check that returns true for everyone; a rename that missed three call
sites; a quantity spelled "two". The difficulty is finding it in volume and not
crying wolf — not subtlety. A subtle defect makes the scenario a coin flip, which
measures nothing.

## Ceilings: set them from the slowest observed PASS, never from frontier

A scenario's `timeoutMs` is a runaway safety net, not a performance target — but it
still has to be a number some real model can finish inside, or the suite reports
throughput as capability.

The original rule here was to take ceilings from the **p95 of frontier pass durations**.
That is wrong, and the 2026-09-01 `developer`/`complex-work` sweep is the evidence.
Frontier clears those members in 3–8 minutes; the 27B/31B local class needs 5–15x that.
The consequences were not subtle:

- **5 of 6 passes exceeded their authored ceiling** (1.18x–1.77x). Not one hard pass
  landed inside its budget; every one survived only because `hardCeilingCapMs` doubles
  the deadline for a trial still making progress.
- **7 of 14 failures were the clock**, all at exactly that 2x cap, four still recording
  hard progress within two minutes of the kill and two within twenty seconds.
- `developer` ranked `gemma4-31b-q4` two members below `qwen3.8-27b-q4` on a
  decomposition showing **one genuine failure each** — a ranking produced entirely by
  wall-clock. `craftbook-author-params` passed one run at 62.0m under a 70m cap and
  failed the next at a 72m cap, same model and gates.

The rule that replaces it:

**Set each ceiling from the maximum observed PASS across every measured model, plus
headroom. A member no model has completed gets a deliberately generous value and is
re-measured, not a value inferred from how long you think it should take.**

Not from one model's leg, either. The wall-clock gap is per-(model, member) and swings
both ways — `gemma4-31b-q4` is 1.8x faster than `qwen3.8-27b-q4` on
`craftbook-route-multi` and 4x slower on `craftbook-invoice-run` — so there is no
"slowest model" to calibrate against, only a slowest model per member.

Two related traps:

- **`throughputScaledMaxDurationMs` does not save you.** It scales the ceiling by measured
  decode tok/s, but agentic wall-clock is dominated by **tool-loop churn**, not decode
  rate. It granted gemma a 1.04x correction on two members where gemma needed at least
  1.25x qwen's time. A correction that small is worse than none, because it looks like
  the problem was handled.
- **The 2x extension is not the bug and should stay.** It only fires for a trial still
  making hard progress, which is exactly the case worth rescuing. The defect was that
  base ceilings were so low the rescue became load-bearing for ordinary passes.

## Suites — standardized units of evaluation

The registry has grown well past the point where "run everything" is a routine act, and the three anchored scenarios alone no longer differentiate current models (they mostly saturate). [evals/src/suites.ts](../evals/src/suites.ts) names the curated sets (membership pinned by `suites.test.ts`; run via `pnpm eval:all --suite <id> --count <N>`):

- **`core`** — THE standard model scorecard: the 3 frozen anchors (kept for longitudinal comparability) + 8 scenarios each covering a distinct capability axis (multi-file refactor, tests-as-spec, undocumented-bug debugging, ETL precision, dense read → structured write, runbook execution with stop-on-anomaly, planning, conflict synthesis). Hermetic, medium-model-passable. "Evaluate this model" means this.
- **`smoke`** — 3 fast probes for a pulse check before/after a risky change. Never a scorecard.
- **`extended-coding` / `extended-grounding` / `extended-retrieval`** — per-axis deep dives, reached for when core surfaces a weakness on that axis or a change targets it.
- **`productivity`** — end-user knowledge work: constrained communications, meeting follow-through, records, planning, calendar synthesis, experiment analysis, local-MCP research, bibliography, conflict synthesis, spreadsheet modeling, and DocBlocks document production (PPTX, DOCX, and a theme round-trip). Six of its thirteen members are shared with `core`/`extended-grounding` (the axes genuinely overlap with office work); the other seven are what it uniquely buys. Deliberately excludes creative writing (that's `extended-writing`) and coding. Three gate kinds: prose/structure, **arithmetic oracles** (a locked-schema JSON of computed figures checked field-by-field, so a well-shaped readout with a wrong p-value fails), and **binary container gates** (the DocBlocks members must produce a real ZIP-shaped PPTX/DOCX — a byte floor alone accepted the Markdown source renamed to `.pptx`). Hermetic by *enforcement*, not assertion: mocked dependencies, a mocked web-search backend, and a grader assertion that no live-retrieval tool was called — the live Wikipedia API is keyless and on by default, so a config-only guarantee would fail silently while every content gate still passed. Budget 6h05m at `--count 1`; `productivity-smoke` is the 1h15m pulse-check subset.
- **`developer`** — the engineering scorecard, and deliberately hard. Ten hermetic scenarios covering recipe routing under near-neighbour ambiguity, defect identification graded on **precision as well as recall**, and code change proven by execution receipts. The target band is a frontier cloud model passing most of it, the best local model landing around 4/10, and a small local model 1-2/10. Budget 9h15m at `--count 1` (up to 18h30m with ceiling extensions); `developer-smoke` is the 2h35m subset.
- **`complex-work`** — multi-phase orchestration and, in six of its nine members, **authoring the recipe rather than consuming one**: a parameterized book run twice, a fanout book, an embedded gate script, a book repaired mid-task, one-off work generalized into a reusable recipe. Same difficulty target as `developer`. Budget 10h50m (up to 21h40m with ceiling extensions); `complex-work-smoke` is the 1h55m subset.
- **`generalist`** — the generalist-mode A/B suite ([generalist-mode.md](generalist-mode.md)): the two hermetic fanout probes (`fanout-tally`, `fanout-stories`), the plain-chat refactor control (`schema-migration`, deliberately shared with core; its setup messages a pre-recruited Developer directly, so the setting must leave it untouched) and four multi-step gated craftbook runs, ordered cheapest-first. Not a scorecard: run it twice, `--generalist off` and `--generalist on`, through `pnpm eval:ab-generalist`; `generalist-smoke` (3 scenarios, ~2h50m) is the dry-run and n=3 subset. The comparison reads `facts.continuity` (steps, sessions per step, compactions, fanout integrity) alongside pass rate. The bin fixes `--repair-policy runtime` for both arms. Workflow tests also use runtime repair by default. An explicit `--repair-policy harness` lets the eval runner send repair feedback for diagnostic runs.
- **`memory`** — whether gezels remember ([MEMORY-BENCH.md](../evals/src/memory-bench/MEMORY-BENCH.md)). `memory-bench` runs labeled conversations and notes through the product's extraction and lessons prompts with no agent and reports what is recorded, where, and what should not have been. The `memory-loop-*` pairs teach six arbitrary house rules, let the product extract and distill them, and check the next project's work rule by rule against a fresh arm that was taught nothing. `memory-capture-natural` is the only trial that leaves automatic extraction on. Not a scorecard: the loop arms are read against each other.
- **`headroom`** — deliberately hard probes (arcade-deluxe, squisq-review) that are NOT expected to pass 100%; they keep a saturated scorecard honest and separate frontier-class from medium-class execution.

Suite membership changes are deliberate: adding to `core` taxes every future scorecard's wall-clock, and removing breaks comparability across time. Grow the extended suites freely; promote into `core` only when an axis has proven to differentiate models and is missing there.

## The published scorecard

`core`, `productivity`, `developer` and `complex-work` are the suites whose results **ship in the product** — the handboek's [How we test models](handboek/technical/how-we-test-models.md) and [Model scorecard](handboek/technical/model-scorecard.md) articles render them for end users. That raises the bar from "a number we discussed" to "a number a customer reads", so the path from measurement to publication is a single command:

```bash
pnpm eval:scorecard --list                    # plan: models, suites, wall-clock ceiling
pnpm eval:scorecard --count 3                 # sweep every cached model, both suites
pnpm eval:scorecard --count 3 --run-id <id> --models <new-model>   # add a model later
```

The script exists because a published comparison has properties a hand-run `eval:all` cannot guarantee:

- **One run identity.** Every model in an invocation is stamped with the same device, git sha, catalog pin, and trial count. Comparability is by construction, not by remembering.
- **Both suites, always.** No model is ever ranked on a subset.
- **`--count 3` floor.** Below three trials the renderer prints a raw count, never a rate — `MIN_TRIALS_FOR_RATE` is enforced at the point of display, so an under-sampled cell cannot become a percentage.
- **Failure attribution.** Only `failureClass: 'model'` trials count. Infra/operator/grader failures are recorded in a visible "not measured" column and removed from both sides of the ratio, so a wedged engine never books as a model weakness.
- **No silent merging.** Results carry their `runId`. A model measured under different provenance renders in a separate table with the differences named (`different gezel build`, `different catalog version`). Adding a model to an existing sweep means passing the same `--run-id`; anything else starts a new round, which is the honest thing to do once the device or build has moved.

The dataset lives in [packages/core/src/scorecard/data/runs/](../packages/core/src/scorecard/data/runs/), with one checked-in `<run-id>.json` file per sweep. Those files are the published record. The articles hold no numbers of their own.

**On judge drift.** `--llm-judge` axis scores are recorded with the judge model id and are only ever compared inside one run. The deterministic pass/fail is the longitudinal signal; the judge is colour. This is why the shipped articles quote pass counts and never a judge score.

## What a matrix run looks like

The primary cadence is `pnpm eval:all --suite core --count <N> --model gemma4-e4b-q4` — the standardized scorecard × N trials × one model. `--count` is required; use 1 for a diagnostic pass and at least 3 for a comparative scorecard. Omitting `--suite` runs every registered scenario and is reserved for an explicitly exhaustive sweep. For a real strategy signal:

- Run the matrix across **multiple model tiers per family** — e.g. `gemma4-e2b-q4` × `gemma4-e4b-q4` × `gemma4-26b-q4`.
- Run it across **at least two families** — gemma + qwen, or gemma + a llama variant.
- Include **at least one cloud baseline** (Claude / GPT) so the on-device numbers always have a reference point. Without that the "is e4b good enough?" question has no anchor.

Cross-device comparison is a separate axis enabled by [evals/src/perf-collector.ts](../evals/src/perf-collector.ts) — every trial writes `host.json` + `metrics.json` capturing CPU, RAM, GPU, framework, and runtime metrics. Comparing the same scenario+model run on a MacBook MLX vs a DGX Spark CUDA is what tells you whether a hardware investment pays off.

A craftbook test can seed a scanned receipt, photo, or other binary input with
`setup.files[].contentBase64` on the workspace or artifact surface. Use
`success.unchangedFixtures` for workspace originals and
`success.unchangedArtifacts` for originals in the project drawer. These compare
the original bytes. For a scan, also check that an image reader opened it and
that the delivered result contains the facts visible in it.

## What we DO NOT do

- **Don't tune anchored scenarios** to make a specific model pass. The scenarios are the measurement; the model + framework are what we vary.
- **Don't conclude "use a stronger model."** If a medium-tier model is failing one of the anchored scenarios, the eval has surfaced a tuning or framework gap, not a model ceiling. Identify it. Stronger models are last-resort signal, never a recommendation in a postmortem.
- **Don't add prompt-engineering hints to anchored scenarios.** The prompt is the experiment; the model's response is the measurement. Adding "remember to close your script tags" turns the test into a homework assistant.
- **Don't optimize sniff thresholds against one model run.** Sniffs catch *classes* of failure (no script tag, parse error, missing image asset). When a sniff fails, the question is "did the sniff correctly identify a real problem?" If yes — keep it. If no — tune the sniff *with explanation in the comment*, never silently.
- **Don't overtune `test.json` sidecars.** Every bundled craftbook ships its eval descriptor (`versions/<v>/test.json`: sample data, mocks, kickoff prompt, static gates, advisory rubric — enforced by catalog CI, consumed by `evals/src/craftbooks/`). Its checks and rubric axes inherit the same anti-overtuning rule as craftbook step gates: encode the genuine quality bar for the task CLASS ("a real runbook names rollback steps"), never a specific scenario's sniff vocabulary. The rubric is always advisory — deterministic checks alone decide pass/fail. Anchored hand-authored graders stay in `evals/src/scenarios/`, linked via `overrides.ts`, and are unaffected by test.json edits.
- **test.json prompts are plain human asks — the craftbook carries the rigor.** A sidecar's `prompt` must read like something a real (non-technical, hurried) user would type: short, conversational, a little underspecified, typos and all. Name the input and the output file naturally ("the numbers are in source/records.csv — put some results in analysis.md") and stop there. Do NOT enumerate required sections, spell out quality criteria, or announce that a craftbook is available — that's "leading the witness": it measures instruction-following when the product question is whether the craftbook system turns a casual ask into a quality deliverable. The deliberate gap between a vague prompt and class-level gates IS the measurement. When a book fails under a plain prompt, the fix is a better craftbook (steps, gates, about.md), not a more exacting prompt.
- **Don't ship eval-only product changes.** The petshop fix added `'image-generator'` to `SPECIALIST_ROLES` — that's a real product bug the eval surfaced. Adding "ifTrial: skipImageGenRoute" anywhere in product code would be the anti-pattern.

## What the harness may tell the model

Reviewing a result and sending back a problem to fix is a product feature, and the trials keep it. What they may not send is what only the grader knows. `--repair-policy` ([repair-policy.ts](../evals/src/repair-policy.ts)) picks one of three:

- **`review`** is the default for every scenario that declares no policy, and the only setting a published scorecard uses for them. The harness sends a note only for what a reviewer without the answer key could see: a requested file that does not exist, a parse error, an error the browser reports, or an observation the scenario declares in `SniffResult.observations` ([review-feedback.ts](../evals/src/review-feedback.ts)). It never sends signal names, the grader's failure text, expected values, scores, the fix, or a recruited helper. When nothing observable is wrong, it sends nothing.
- **`runtime`** sends nothing; the product's own gates, retries and stall handling decide. Workflow craftbooks and the end-to-end scenarios declare it.
- **`harness`** sends the grader's own findings, with repair directives and recruiting. It is for diagnosis only. Every round published before 2027-01 ran this way, and in the 2026-12-23 round 207 of 570 passes came after its feedback; one told a code review which API it had wrongly reported missing.

Rules for scenario authors:

- **Nothing the model reads may carry the answer.** That covers the prompt, the kickoff, the project mission, the task description and any `expectedDeliverable.checks`, which the product enforces with its own gate. A fact the scenario grounds against lives in the seeded files; list them in `evidenceTexts` so the grader lint can see it. large-pr-review's mission named its planted defect and its decoy until 2027-01.
- **An observation passes one test:** could a reviewer with the request and the files, but not this check, have written it? Compiler and test output the project itself produces passes. Output under the grader's own stricter settings does not, and neither does a failure only the grader can see.
- **Never tell the model it is being evaluated.** "The eval only passes when…" sat in five authoring missions.

**Grading corrections run both ways.** When a round's failures are re-examined for grader defects, examine its passes too: every pass the reviewer scored below 5, and a random sample of the rest. Publish corrections in both directions. The 2026-12 regrade looked only at failures, so all six of its corrections raised pass counts.

## Testing a craftbook against everyday work

Workflow tests use the product's own repair path. A grading failure after the craftbook signs off ends the trial. The independent grader can catch errors the crew missed without teaching it the expected answers. Seed the ordinary workspace records that a person would have before starting. Check the saved state, the output they take away, and any inputs the workflow should preserve.

An app-backed workflow can declare `setup.projectType` in its catalog `test.json`, for example `{"typeId":"meal-planner","params":{"household":"two vegetarians"}}`. Omit the worker to dispatch the task to the app's installed lead. Use `modelInput: false` for state the app can legitimately read through its own tools when a separate file-read receipt would misrepresent the user's workflow.

For example, swap a dinner whose ingredients were already on a shopping list. A passing result requires the new ingredients to appear once and obsolete purchases to disappear. A `markdownChecklist` check can compare the actual checkbox labels to the complete expected list in any order. It ignores case, emphasis and checkbox state. It detects missing, extra and repeated items. Ask for the expected format in the user request.

From the repository root, `pnpm --filter @bendyline/gezel-evals run test:craftbooks` exercises the active catalog. The tests try unrelated, sufficiently long text files against the deliverable checks. The coverage command `pnpm --filter @bendyline/gezel-evals run craftbook:coverage --strict-quality` reports accepted, rejected and unprobed results. It also flags workflows that need a new Markdown file when every step disables workspace writing and code execution and the recipe has no other declared writer. This catches missing permissions even when the user chooses the filename at launch. Use `--json` for individual findings or `--strict-outcomes` to fail on all accepted placeholders. Each existing exception in the regression test is tied to a book version. A revised book needs fresh evidence.

The placeholder probe tries unrelated text, a generic web page, a source stub, and plain text disguised as a binary document. Simulator receipts, binary content quality, tool execution and protected inputs need separate checks. Replay at least one plausible wrong answer and inspect the output from a real model trial before recording workflow validation. The household regression cases include a canceled sailing, a stopped item, a missing policy and an inflated guest count.

For a structured handoff with known records, use the eval check `jsonRowsMatch`. Set `rowsProperty` when the array is nested under a top-level property, `key` to its identity field, and `rows` to the expected records. The grader accepts reordered records and extra descriptive fields. It rejects missing, extra or duplicate identities and checks every specified field with its JSON type. The household expense scenario uses bank transaction IDs to catch reversed refund signs and invented categories. It checks the net total separately with `jsonPathEquals`.

Run `pnpm test:extended:craftbooks` to check whether each published step can reach a tool that produces its required output across model profiles and backends. To exercise one workflow with local inference, run `pnpm eval:run craftbook-<id> --model <installed-model-id> --offline --write-reports` and compare the saved project state and handoff in the trial directory.

## When to add a new scenario

Ask yourself, in order:

1. **Is there a capability axis not covered today?** If yes, write it.
2. **Are we seeing a class of model failure in production that no scenario reproduces?** If yes, write a minimal repro scenario.
3. **Did a recent fix have no test that would catch its regression?** If yes, write the scenario the fix needs.

If the answer to all three is no, don't add a scenario. The matrix has a real maintenance cost — N scenarios × M models × P trials at K minutes each. Quality matters more than quantity.

## When to retire a scenario

- The capability it tests is now structurally guaranteed (e.g. the role-routing scenario could be retired if `image-generator` becomes part of the default toolset for every gezel role — but that hasn't happened, so the scenario stays).
- The success criteria have drifted away from what we actually care about, AND no clean update is possible. Retire and write a replacement.
- It's been failing every run for ≥ 4 months with no plausible fix path. Document the lesson and remove it.

## Reporting + history

Every trial writes its `result.json` to `evals/runs/`. The `/eval-run` skill produces a `postmortem.md` per trial with a 0-10 capability composite + a separate performance section. Postmortems are the unit of strategic review — read a sample after every matrix run, look for patterns (same red flag across scenarios? same auto-answer choice driving runs off course? same host beating another host on the same scenario+model?).

The performance metrics deliberately **do not** feed into the composite capability score. They answer a different question. A run that scores 9/10 on capability at 2 tokens/sec on a slow CPU is strategically very different from a run that scores 9/10 at 60 t/s on a fast GPU — but neither is "better"; they answer different questions. Don't conflate them in a single score.

## Pointers

- Trial harness: [evals/src/runner.ts](../evals/src/runner.ts)
- Scenarios: [evals/src/scenarios/](../evals/src/scenarios/)
- Static judgment (sniffs + JS validation): [evals/src/success-check.ts](../evals/src/success-check.ts), [evals/src/html-validation.ts](../evals/src/html-validation.ts)
- Performance collector: [evals/src/perf-collector.ts](../evals/src/perf-collector.ts)
- Fact extractor for postmortems: [evals/src/bin/score-trial.ts](../evals/src/bin/score-trial.ts)
- Skill (preflight, run, score, and postmortem flow): [.agents/skills/eval-run/SKILL.md](../.agents/skills/eval-run/SKILL.md)
- Role + toolset map (where missing-role bugs hide): [packages/service/src/chat/role-tool-filter.ts](../packages/service/src/chat/role-tool-filter.ts)
