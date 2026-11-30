# Inkling 2 Mini vs Qwen 3.8 27B: results

258 trials read; 0 excluded for running the wrong speculation mode.

| Arm | Trials | Passed | Pass % | core | productivity | developer | complex-work | Wall-clock stops | Judged | Judge mean | Median gen t/s | Draft acceptance | Median trial min | Total h |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| inkling2-mini-26b-nvfp4 | 129 | 116 | 89.9 | 33/33 | 37/39 | 28/30 | 18/27 | 1 | 57 | 6.41 | 43.7 | 75.4 | 4.2 | 22.9 |
| qwen3.8-27b-q4 | 129 | 124 | 96.1 | 32/33 | 37/39 | 29/30 | 26/27 | 0 | 57 | 6.61 | 37.0 | 57.7 | 3.4 | 24.0 |
| qwen3.8-27b-q4 (v0.9.0 spec-ab) | 129 | 123 | 95.3 | 33/33 | 37/39 | 29/30 | 24/27 | 0 | 57 | 6.59 | 33.0 | 59.4 | 4.3 | 24.2 |

## inkling2-mini-26b-nvfp4 minus qwen3.8-27b-q4, paired by scenario (95% bootstrap CI over scenarios)

| Scope | Scenarios | Pass-rate diff (pts) | CI | Judged scenarios | Judge diff | CI |
| --- | --- | --- | --- | --- | --- | --- |
| all | 43 | -6.2 | [-13.2, 0.8] | 19 | -0.21 | [-0.49, 0.07] |
| complex-work | 9 | -29.6 | [-48.1, -11.1] | 1 | 0.53 | [0.53, 0.53] |
| core | 11 | 3.0 | [0.0, 9.1] | 3 | 0.63 | [0.53, 0.77] |
| developer | 10 | -3.3 | [-10.0, 0.0] | 6 | -0.88 | [-1.16, -0.58] |
| productivity | 13 | 0.0 | [-10.3, 12.8] | 9 | -0.13 | [-0.35, 0.12] |

Wall-clock stops left out (a bound, not an estimate): -5.4 pts [-12.4, 0.8]

Scenarios whose pass rate differs by half or more:

- complex-work/craftbook-author-gate-script: 1/3 vs 3/3
- complex-work/craftbook-edit-midtask: 1/3 vs 3/3
- complex-work/craftbook-export-generalize: 1/3 vs 3/3
- productivity/constrained-comms: 3/3 vs 1/3

## qwen3.8-27b-q4 (v1.1.0) minus qwen3.8-27b-q4 (v0.9.0 spec-ab), paired by scenario (95% bootstrap CI over scenarios)

| Scope | Scenarios | Pass-rate diff (pts) | CI | Judged scenarios | Judge diff | CI |
| --- | --- | --- | --- | --- | --- | --- |
| all | 43 | 0.8 | [-3.1, 5.4] | 19 | 0.02 | [-0.15, 0.21] |
| complex-work | 9 | 7.4 | [0.0, 22.2] | 1 | -0.53 | [-0.53, -0.53] |
| core | 11 | -3.0 | [-9.1, 0.0] | 3 | -0.01 | [-0.17, 0.07] |
| developer | 10 | 0.0 | [-10.0, 10.0] | 6 | 0.11 | [-0.19, 0.42] |
| productivity | 13 | 0.0 | [-7.7, 7.7] | 9 | 0.04 | [-0.22, 0.35] |

Wall-clock stops left out (a bound, not an estimate): 0.8 pts [-3.1, 5.4]

Scenarios whose pass rate differs by half or more:

- complex-work/craftbook-export-generalize: 3/3 vs 1/3

## Failure modes

- inkling2-mini-26b-nvfp4: {"chat-stalled":3,"model-stuck":9,"timeout":1}
- qwen3.8-27b-q4: {"model-stuck":5}
- qwen3.8-27b-q4 (v0.9.0 spec-ab): {"model-stuck":6}

## Reasoning cut-offs

- inkling2-mini-26b-nvfp4: 42 constrained-turn aborts in 23 trials; 0 ramble aborts
- qwen3.8-27b-q4: 0 constrained-turn aborts in 0 trials; 0 ramble aborts
- qwen3.8-27b-q4 (v0.9.0 spec-ab): 0 constrained-turn aborts in 0 trials; 0 ramble aborts
