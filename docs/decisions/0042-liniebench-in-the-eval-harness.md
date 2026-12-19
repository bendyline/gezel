# 0042 — The eval harness runs Linie's task pack

Status: Accepted (2026-12). Scores are not published yet.

## Context

Linie, a security scanner built beside Gezel, reviews code with the models
Gezel serves. It needs to know which of them can do that work on a given
computer, and which way of asking them works best. docbench and meshbench
answer such questions for DocBlocks and Molen: the product owns a task pack,
and this harness owns models, frontier references, statistics and reports.

## Decision

**`eval:liniebench` runs Linie's pack** (`../linie/packages/bench`) over
version 2 of the bench-pack contract. Nothing in the contract changed.

**There is no judge.** Every case has an answer key: a program with a flaw, and
the same program with the flaw fixed. A model gets credit for finding the flaw
only if it makes no such claim about the fixed version. The pack decides that.

**It shares what exists.** Meshbench's runner for arms now takes its name,
window and flags from a profile, with meshbench's as the default. The score
and its range are docbench's, and arms are compared with `ab-stats.ts`.

**Arms of one model share answers.** The pack keeps them by the exact question,
and most arms repeat most questions.

**Every question gets 32,768 tokens**, which is what Linie asks for.

## Alternatives considered

**A runner of its own in Linie.** Linie has one for daily work, on models it
already holds. It has no trial daemon, no frontier references and no ranges.

**Publishing at once.** A score needs a place in the model catalog and in
`/v1/models`, as docbench has, and a round on the official cases. Both wait
until the way Linie asks has settled, because every change to it changes what
the score means.

## Consequences

- A change to Linie's prompts or cases is a new pack version, and a round never
  mixes two.
- Linie has to be built (`pnpm build`) before a round.
