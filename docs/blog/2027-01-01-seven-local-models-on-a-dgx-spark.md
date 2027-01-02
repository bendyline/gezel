---
title: Seven local models, one DGX Spark, 602 tasks
date: 2027-01-01
summary: We ran seven open models through the same 43 tasks on an NVIDIA DGX Spark. Six finished almost everything; what separates them is speed and polish.
---

# Seven local models, one DGX Spark, 602 tasks

Every few weeks a new open model comes out that promises to be the one you should run at
home. Over the holidays we put seven of them through the same work on the same machine, an
NVIDIA DGX Spark, to see which ones actually get things done inside Gezel.

The short version: six of the seven finished almost everything we gave them. What separates
them is how fast they work and how good the result looks.

## What we tested

Each model ran the same 43 tasks twice, 602 runs in all. The tasks come from Gezel's four
scorecard task sets:

- **General capability**: small games, a database migration, debugging from a symptom,
  cleaning up data, an incident write-up.
- **Office and knowledge work**: a research brief, a slide deck, a spreadsheet model, meeting
  follow-ups, an annotated bibliography.
- **Engineering work**: code reviews, a security review, refactoring, fixing a bug test-first.
- **Complex workflows**: writing a craftbook (a reusable, step-by-step recipe) from scratch,
  fixing one while it runs, and running a recipe over several stores at once.

A task passes when its result passes the task's own checks: the game runs, the tests pass,
the report covers what it must. Then Claude Sonnet 5.5 reviewed every deliverable a rubric
covers, scoring it out of 10 for things the checks can't see, like clarity and polish.

Each model ran at the settings Gezel ships for it. One caveat: when a task's checks failed,
the test program told the model which checks had failed and let it keep working, sometimes in
words that gave the answer away, and about a third of the passes came after a message like
that. We have since changed the tests so the model only hears what a reviewer without the
answers could see ([How we test models](https://gezel.com/docs/how-we-test-models/) explains
the change). Read these results against the other December rounds, not as what a model does
with no help at all.

## The results

| Model | Tasks passed (of 86) | Review (of 10) | Tokens a second | Time for all 86 |
|---|---|---|---|---|
| DeepSeek V4.1 Flash 1214 | 85 | 7.23 | 9 | 48.6 hours |
| Qwen4 35B-A3B | 85 | 6.79 | 82 | 3.8 hours |
| Qwen 3.8 27B | 84 | 6.96 | 37 | 13.0 hours |
| Inkling 2 Mini | 84 | 6.77 | 55 | 7.0 hours |
| Muse Glimmer 1.5 | 83 | 7.00 | 13 | 15.9 hours |
| Mistral 5 Nano (preview) | 81 | 7.00 | 36 | 8.5 hours |
| Nemotron Cascade 3 | 74 | 6.28 | 70 | 10.2 hours |

A token is a word or a piece of one, so tokens a second is roughly how fast a model writes.

## What we learned

**For most people on this machine, Qwen4 is the one to run.** It passed 85 of 86 tasks and did
all of it in under four hours, less than a third of the time Qwen 3.8 27B needed. It writes
about 82 tokens a second, thanks partly to a small helper model that drafts ahead and lets
the main model confirm several tokens at once. Its reviews were a little behind the best,
mostly on the games.

**DeepSeek writes the best work, if you can wait.** Its deliverables got the highest reviews,
and it passed 85 of 86. But it's a 552-billion-parameter model squeezed onto a desktop, reading
most of its 366 GB from disk as it goes. It writes about 9 tokens a second, and the whole run
took two days. It suits work where quality matters more than speed, like a job left to run overnight.

**Muse Glimmer 1.5 is good and slow on this machine.** Its work was reviewed just behind
DeepSeek's, but without a helper model on this hardware it writes 13 tokens a second.

**Nemotron Cascade 3 is the one to skip for this kind of work.** It's fast, but it passed 74 of
86 and was reviewed lowest on three of the four task sets. It built a spreadsheet that never
updated when you changed a number, twice, and struggled to write craftbooks.

**Mistral 5 Nano is a preview.** It needs a newer version of the engine than any Gezel release
ships today, so we built that engine ourselves for this test. It was reviewed as well as Muse,
and four of its five failures turned out to be bugs in Gezel, not in the model.

With two rounds per task, small gaps are within noise. The only difference we can call with
confidence is that Cascade trails the rest.

## What the test changed in Gezel

A test like this is also how we find our own bugs. New models use tools in ways older ones
don't, and several of them exposed problems we have now fixed:

- **Argument order.** Mistral writes a tool's arguments in a different order than other models.
  For some tools that meant its notes lost their text and its messages lost their recipient.
  Those tools now ask for the step or the recipient first.
- **Repairs with the wrong tools.** When a gezel was asked to fix a report saved as an
  artifact, the repair sometimes ran without the tools for artifacts, so it fixed a copy that
  nobody read. Repairs now keep the tools their instructions name.
- **Recipes with a missing setting.** A craftbook that used a folder setting it never declared
  got stuck. That setting now defaults to the task's own folder.
- **Stopped thinking.** When a model hit its thinking budget and stopped without answering,
  Gezel waited. It now tries again with thinking off.
- **Saving the wrong copy.** A running task keeps its own copy of the recipe it started from.
  Models kept fixing the original instead. Gezel now says which running tasks still use their
  own copy, and how to change one.

Six results were also regraded after we found mistakes in our own test checks, such as a
citation written as "Source: file" that the checker didn't count. We re-judged each from the
files it left behind, without running anything again, and both verdicts are published.

## See for yourself

Every number here comes from published data: each run's result, the reviews, the speeds, the
corrections and how to reproduce them. It's all on the
[model scorecard](https://gezel.com/docs/model-scorecard/), in the round named
"December 24–31 DGX Spark, seven models on native 0.1.69".

If you have a DGX Spark, or any machine with enough memory, all of these models except Mistral
5 Nano are in Gezel's catalog today. Add one to a gezel and try it on your own work. That's the
test that matters most.
