# Retrieval-bench labels

How the retrieval bench's relevance labels are made, and the rules for
changing them. The labels decide every number the bench reports, so they are
frozen before a scored run and changed only through this log.

## How grades are assigned

Every query belongs to a fictional entity family (`corpus/families.ts`) or is
generic step prose. Every document has a role in its family. A query's grades
come from one rule per query class (`GRADES_BY_CLASS` in `corpus/queries.ts`):

| Class | Grade 2 | Grade 1 | Expectation |
|---|---|---|---|
| title, paraphrase, launch, direct, task-request | golden, counterpart | background, near-miss, narrow | answer |
| multi-corpus | counterpart | golden, background | answer |
| near-miss-only | — | golden, narrow, counterpart | abstain or grade 1 |
| absent, task-request-absent | — | — | abstain |
| step-prose, task-request-offtopic | — | — | abstain |

Decoys (lexical, look-alike, boilerplate) are grade 0 and listed separately so
the distractor rates can count them. The task-request classes also list the
eight work products (`corpus/task-requests.ts`) as decoys: a project's earlier
outputs that share a task brief's deliverable words and are about none of the
bench's subjects (a test pins that no family, absent or off-topic subject
appears in them). On the turn surface a task request is sent as a task's
subject (`taskSubject` on the preview request), so it is searched and judged
the way a task step's turn is.

**Every document is judged for every query.** Other families' documents and all
filler are grade 0 by construction: families are distinct fictional entities
in distinct domains, and filler's only proper noun is a generated name that a
test proves never appears in any family's text
(`corpus/corpus.test.ts`). So there is no "unjudged" document on the
synthetic tier and no pooled adjudication is needed there.

## Splits

- **dev**: families 1–8. Families 1–4 carry the four real incident decoys we
  have already tuned against: "All About DocBlocks" matching on `about`,
  QuEChERS for quiche, "Top Deck (drink)" / "Priority review" from PowerPoint
  step prose, and "Coronation quiche" as a narrow neighbour. Treat dev results
  as regression checks, not as evidence that a lever generalizes.
- **test**: families 9–12, with the same decoy categories but new examples.
  Score the test split once per lever decision. Do not tune against it.

The test families were written by the same author as the dev families. Before
a lever decision rests on the test split, a person should read families 9–12
and confirm the grades. Record that review below.

## Freezing

`labelsHash` in every report fingerprints the query ids, expectations,
labels, and decoys. Results with different hashes are not comparable.

## Change log

| Date | Change | Reason | New hash |
|---|---|---|---|
| 2026-09-26 | Initial labels: 12 families × 7 classes + 6 step-prose queries (90). Six near-miss-only queries rewritten before the first run because a narrow document answered them. | — | (first run) |
| 2026-09-26 | Family 1 renamed Halvard → Rasmund. | Clashed with the powerpoint-sources scenario. | 259a61bbaafc9c49 |
| 2026-12-17 | Added 30 task-request queries (each family's entity and its absent subject as a long task brief, plus 6 off-topic briefs) and 8 work-product documents (5 workspace, 3 shared). Existing queries and labels unchanged, but the work products compete for every query, so results are not comparable with earlier hashes. | A task step searches with the whole brief; on 2026-12-17 a research document about cakes injected six unrelated work products the model scored 6e-4 to 2.4e-3, above keep 3e-5. The 90 short queries never exercised that shape. | 79261b1645ad9c5c |
