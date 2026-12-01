# Spark-X2.6 4B and Ternary Bonsai 2.5 27B on a 12 GB laptop GPU

> **Not directly comparable with the November small-model round
> (`2026-11-11-windows-small-outcome-bare`).** Same laptop, suites, repetitions, task strategy and
> reviewer, but a newer stack: Gezel built from `f3e73d23`, native
> 0.1.63 with llama.cpp v1.0.0 (build 12359), and the catalog
> from a local Gilde checkout, because neither model is in a Gilde release.

Two models ran every scenario in core, productivity, developer and
complex-work three times on a Windows laptop with a 12 GB NVIDIA RTX 5070 Ti
Laptop GPU: 258 attempts, 196 passes,
61 model failures and 1
infrastructure exclusion. Trials ran one at a time from
2026-11-27 to 2026-12-01, from a checkout whose
daemon and packages were built from `f3e73d23`, with Gezel native
0.1.63 (llama.cpp v1.0.0 build 12359, CUDA 12.8) and Gilde
0.3.0+local.58019bd1b.

- [scorecard.json](scorecard.json) is the page dataset, validated against
  ScorecardDatasetSchema v1: pass counts per scenario, per-trial speed and
  memory medians, and review means by rubric.
- [scorecard-details.json](scorecard-details.json) keeps all 258
  trials: outcome and failure class, engine launch record, speeds, tokens,
  memory and GPU telemetry, the full Sonnet 5.5 review with its axes and
  rationale, and a hash of every evidence file read. Its `comparability`
  section lists what matches November and what does not.
- [trials.csv](trials.csv) is the same trials as one spreadsheet row each.
- [verification.json](verification.json) records the coverage checks, and
  [manifest.json](manifest.json) the file hashes and the commands that
  regenerate or check this export from the local archive.

## Results

| Model | Core | Productivity | Developer | Complex work | Total | Median output (tok/s) | Review mean (reviews) | Ran on |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| Spark-X2.6 (4B, Q4) | 24/33 | 32/39 | 24/30 | 17/27 | **97/129** (75%) | 86.45 | 5.7 (57) | GPU |
| Ternary Bonsai 2.5 27B (2-bit) | 31/33 | 31/39 | 18/30 | 19/27 | **99/129** (77%) | 15.43 | 6.32 (55) | GPU + CPU |

Passed counts every attempt, including infrastructure exclusions. Review
means are advisory, pooled here across rubrics for a quick read; the page and
the dataset keep each rubric separate, and a mean covers only trials that
produced a deliverable.

## What was run

Task strategy was `auto`, as in November. Each model used one slot with f16
KV cache. Spark-X2.6 4B fit entirely on the GPU, where the planner granted it
a 166,912-token context. Ternary Bonsai 2.5 27B did not fit
at the 65,536-token floor: in every trial the planner kept 35 of its 65 dense
feed-forward blocks and all other tensors on the GPU and ran the remaining 30
blocks on the CPU (`--n-cpu-ffn 30`). It decoded 10.82–22.24
tokens/s (median 15.43) with drafting from its own
multi-token-prediction head. Of its 29 model failures,
8 were stopped by the time limit, 7 of them after the
harness had extended it because the work was still advancing, so its results
are probably understated. Spark had 2 such stops in 32 model failures. Model weights match the catalog entries at
Gilde 58019bd1b byte for byte (SHA-256 recorded per model).

The offload plan is the planner as built from `f3e73d23`. The next
commit, f6fe5ac2, changed how the planner counts KV cache for hybrid
attention models such as Bonsai; it was not in the daemon that ran here.

## For context: November's totals

These ran on the older stack described above. Read them as a neighborhood,
not a ranking. A Gemma 4 E4B run on this round's stack is planned to measure
how much the stack itself moved results.

| November model | Passed |
|---|---:|
| Ornith 1.5 (9B, Q4) | 106/129 (82%) |
| Gemma 4 (12B, Q4) | 98/129 (76%) |
| Qwen 3.5 (9B, Q4) | 97/129 (75%) |
| Gemma 4 (E4B, Q4) | 92/129 (71%) |
| Qwen 3.5 (4B, Q4) | 84/129 (65%) |
| Nemotron 3.5 Bolt (E4B, Q4) | 79/129 (61%) |
| LFM3 (1.7B, Q4) | 58/129 (45%) |
| MiniCPM5 (2B, Q4) | 54/129 (42%) |
| Granite 4.2 (3B, Q4) | 52/129 (40%) |
| Granite 4.2 (8B, Q4) | 51/129 (40%) |
| Gemma 4 (E2B, Q4) | 40/129 (31%) |
| Qwen 3.5 (2B, Q4) | 29/129 (22%) |
| Qwen 3.5 (0.8B, Q4) | 5/129 (4%) |
| MiniCPM5 (1B, Q4) | 3/129 (2%) |

## Power

Every trial ran plugged in under G-Helper Turbo (about a 77 W GPU limit),
from 2026-11-27T15:31:47Z, an hour before the first trial. AC power dropped for eight
seconds on 2026-12-01 at 00:21Z, inside one 142-minute Bonsai complex-work
trial; it stays in the record, flagged `batteryBlip`. The Kernel-Power log
has no Modern Standby or sleep event during the run.

## Reviews

Claude Sonnet 5.5 reviewed each deliverable after the sweep, through the
Claude CLI (`anthropic-cli/claude-sonnet-5-5`), with up to 20 KiB of the
artifact. 114 trials had a rubric: 112 were
reviewed and 2 produced no deliverable. The other
144 trials have no qualitative rubric and are marked not
applicable. The three game anchors share the generic HTML rubric; every other
reviewed scenario has its own axes. Reviews never change pass/fail.

## Measurements

Speeds come from llama-server's own timings in each trial's engine log and
exclude tool and scheduling time. Wall time includes them. Memory fields are
MiB: system RSS covers the daemon and engine processes, GPU memory is the
card, and the two must not be added. The page's probe speeds are separate
admission probes, not task medians.

Regenerate or check this export with the commands in [manifest.json](manifest.json).
Nothing here required new inference.
