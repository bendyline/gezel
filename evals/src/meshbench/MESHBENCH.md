# meshbench: can a model build a 3D model?

meshbench measures how well a language model authors a 3D model (a chair, a barn, a pickup, a
park corner) from a one-sentence request, and which supports help a local model do it. Every
answer, whatever its format, becomes a GLB, is drawn by one fixed renderer, and is judged from
pixels alone.

It sits beside docbench and follows its split:

- **The pack** (Molen, `scripts/meshbench`) owns what is tested: 48 cases and 12 dev cases, the
  primers each arm sends, the compilers that turn an answer into a GLB, the renderer, geometry
  lint, planted defects and reference models. Its fixture hash covers all of that; a round never
  mixes hashes.
- **The harness** (here) owns models, trial daemons, judges, statistics, human labels and
  reports. They meet through `@bendyline/gezel/eval` (bench-pack contract, schema version 2).

## Running it

```sh
# the whole campaign: dev formats, one-shot arms, feedback arms, exploratory arms, judging,
# pairwise comparisons, report
pnpm eval:meshbench --run-id 2026-11-29 \
  --models qwen3.8-27b-q4,inkling2-mini-26b-nvfp4,claude-opus-5-5,claude-sonnet-5-5,codex-gpt-6.1-sol \
  --llama-bin packages/app/native-bin/win32-x64-rocm/gezel-llama-server.exe \
  --source-home ~/.gezel-dev

pnpm eval:meshbench-validity --run-id 2026-11-29   # is the judge measuring anything?
pnpm eval:meshbench-label --run-id 2026-11-29      # label blind pairs in a browser
pnpm eval:meshbench-label --run-id 2026-11-29 --stats
pnpm eval:meshbench --run-id 2026-11-29 --stage report
```

Output: `evals/runs/meshbench-<id>/` holds `report.md`, `summary.json`, `compare/index.html`
(every case against every contestant), and one directory per contestant
(`<model>@<format>~<kind>/cases/<family>/<case>-t<n>/`) with each round's reply, source, GLB and
sheet. Every stage resumes where it stopped.

Build the pack's dependencies once (`pnpm -r build` in Molen). On an AMD machine pass the ROCm
llama-server with `--llama-bin`: the eval resolver prefers the Vulkan build, where NVFP4 models
(Inkling 2 Mini) are unmeasured.

## What a contestant is

A contestant is a model asked one way: an **arm**, `<format>/<kind>`.

| Format | The model writes | What runs |
| --- | --- | --- |
| `three` | a three.js `build(THREE)` function | in a headless page with every request outside it refused and a time limit |
| `parts` | a parts document: shapes, sizes, colors, and `on` / `against` / `under`, `mirror`, `repeat` | a compiler that does every coordinate; no model code runs |
| `obj` | raw OBJ mesh text | a parser; dev cases only, as a floor |

| Kind | What happens |
| --- | --- |
| `bare` | the output contract only (three.js only: nobody can write a parts document unprompted) |
| `guide` | plus building guidance and a real-world size card |
| `retry` | guide, then up to two "improve it if you can" rounds: the control for feedback |
| `check` | guide, then up to two rounds of compile errors and geometry lint as text |
| `look` | the same, plus five rendered views as images (a vision canary runs first) |
| `describe` | the same, plus a part table and character silhouettes, a text stand-in for sight |
| `plan` | a part table written first, then the model |
| `schema` | decoding constrained to the parts document's JSON schema |

A feedback arm keeps the last attempt that built, as a product with a checker would. A model may
answer `DONE` to stop early.

Three contrasts per local model are pre-registered and Holm-adjusted: **format**
(`parts/guide` − `three/guide`, 48 cases × 3 trials), **feedback** (`<best>/check` −
`<best>/retry`, 30 grid cases × 2 trials) and **sight** (`<best>/look` − `<best>/check`).
`<best>` is the model's better format on the dev cases, which are never reported. `describe`,
`plan` and `schema` run on 15 cases once and are exploratory.

## How an outcome is judged

1. **Usable**: the answer parsed, compiled, became a valid GLB within budget and drew. An
   unusable outcome scores zero and is not shown to a judge.
2. **Lint** (diagnostic, never in the headline): from the GLB alone, grounded, floating parts
   (a surface-voxel contact graph), parts hidden from 13 directions, real-world size, front
   orientation, symmetry and colors. Every check is opt-in per case.
3. **Identification**: a judge shown only the sheet picks what it is from eight shuffled
   choices or "none of these". Blind to the request, so chance is known.
4. **Verdict**: shown the request, the judge writes observations, names defects from a closed
   list, marks each checklist feature present, partial or absent, then scores proportions,
   construction and appearance on an anchored 0–4 scale.
5. **Pairwise**: two sheets for one request, blind, order randomized and balanced; 20% judged in
   both orders. Fitted with Bradley–Terry (with an order term) and reported as ratings.

Every sheet carries a random code the verdict must read back; a judge that did not open the
picture cannot know it. The judge runs from an empty directory with no settings, no MCP servers
and only the Read tool, and never sees the source, the model or the arm.

**Acceptable** = usable ∧ identified ∧ checklist ≥ 0.7 ∧ construction ≥ 2. The headline is the
share of acceptable outcomes; features, craft and the pairwise rating are reported beside it,
never blended. Intervals come from a bootstrap that resamples cases within family and trials
within case. Family and tier margins are reported; their cross (two cases a cell) is not.

## Trusting the judge

- **Validity study** (`eval:meshbench-validity`), on the pack's hand-built reference models:
  retest spread (≤ 0.7 on 0–10), agreement with a judge from another vendor (Krippendorff's
  alpha ≥ 0.6 for the composite, features and craft), planted part-level defects caught (≥ 90%:
  a component they target falls by an axis point, 0.15 of features, or identification, against
  the mean of the three clean judgments), and negative controls (rescaled, moved sideways,
  re-triangulated) that must not move (≥ 90%). Detection on any component is reported beside
  the gate, never instead of it. Each defect must break the case's request (three legs where four
  were asked for), so damage the request does not care about is not counted against a judge.
  Judge prompt v2 came from this study: v1 passed retest and agreement but missed three-legged
  chairs and tables and most whole models raised off the ground, so v2 counts what the checklist
  counts, checks the ground, and treats a part no view shows as absent. The v1 study is kept
  beside each round as `validity-v1/`. Neither version passed the targeted-detection gate on
  2026-11-29 (83% each; 91–94% noticed on some component), and both miss about half of whole
  models raised off the ground. Lint's `grounded` check catches every one of those, so read the
  judge and lint side by side. A negative control must stay invisible: the grid shows scale, so a
  control may rescale a model only within its real-world size (5%, not 30%).
- **Human labels** (`eval:meshbench-label`): about 180 blind pairs stratified by judged gap, at
  most four per case, one in ten repeated in the other order. The gate: Cohen's kappa ≥ 0.6 with
  its lower bound ≥ 0.45, direction agreement ≥ 80%.
- **Self-preference**: comparisons involving a frontier contestant are judged by both vendors'
  judges; the report shows each frontier contestant's win rate under each.

A report says at its top whether the judge has passed both. Only then are its numbers fit to
publish.

## Rules for changing it

- A prompt, case, primer or compiler change moves the pack's fixture hash: start a new round.
- A judge prompt or schema change bumps `MESHBENCH_JUDGE_PROMPT_VERSION`; cached verdicts from
  another version are never reused.
- Primer examples stay outside every case's subject (a test enforces it): a model shown a near
  example copies it.
- Lint must read only the GLB, so it can never favor the format that produced it.
