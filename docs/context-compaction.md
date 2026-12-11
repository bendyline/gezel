# Context compaction

What Gezel does when a conversation outgrows the model's context window, and
what the person and the model are each left with. This is the contract; the
decisions behind the numbers are at the end.

## Two views of one thread

A thread is one list of messages, and it is never shortened. Compaction
changes what the **model** is sent, not what the **person** has.

- When earlier turns are summarized, the summary is inserted into the thread
  after the turns it stands for, as a `compaction-summary` message. Nothing
  is removed.
- The model is shown the last summary in the thread and everything after it
  (`modelContextStart` / `modelContextMessages`,
  [core chat-context.ts](../packages/core/src/chat-context.ts)). Everything
  before it is the person's log.
- Any code that builds a prompt from a saved thread goes through
  `modelContextMessages`. Any code that shows the thread to a person reads the
  whole list.

A thread from a build that replaced what it summarized has its summary first,
and reads the same way.

## One limit

Every mechanism works to one number: the share of the window a prompt may
fill, with the rest kept for the reply
([core context-policy.ts](../packages/core/src/context-policy.ts)).
`contextCompactRatio()` is that share; `GEZEL_CONTEXT_COMPACT_RATIO` overrides
it for a daemon, which is how the eval sweep compares values.

| Mechanism | Acts when | Where |
|---|---|---|
| Tool-output budget | always: a result is sized to the room left under the limit | `computeToolBudgetChars` |
| Make room mid-turn | the next tool result would have less than one useful result of room | `makeRoomForToolResults` |
| Mid-turn fold | the prompt reaches the limit inside a turn | `compactLocalTurn` |
| Fold the turn's own steps | the room is still short after the two above, or the engine refuses the prompt | `foldTurnSteps` |
| Summary before a turn | the turn would start with less than one tool result of room | `checkContextPressure` |

The last row is deliberately the same point the second row reaches on a
turn's first step, checked first. Between turns the engine is free, which is
the only time a summary can run on a single-slot engine, so the summary gets
the first chance and the mid-turn fold handles only what grows inside a turn.

The context meter shows the last row's threshold for the thread's window
(`turnStartCompactRatio`), because that is where a person will see compaction
happen.

## Counting tokens

Prompt size is measured in the engine's own tokens wherever the session has
them. `estimatePromptTokens` anchors on the count the engine returned for the
last request and adds what has been appended since at a dense rate (3.2
characters per token). Before the first reply it is characters over four.

- llama.cpp and ds4 sessions anchor on `usage.prompt_tokens`, which includes
  cached tokens, and on the count in an overflow refusal.
- Anthropic sessions anchor on billed input (uncached, cache-read and
  cache-written together).
- MLX, Ollama, paired-server and machine-engine sessions still count
  characters over four. They are not anchored on purpose: whether MLX's
  reported count includes cached tokens has not been verified, a paired
  server may be running it, and a count that excludes them would under-read
  the prompt.

An anchor is refused when the pair is not believable (outside 1–8 characters
per token), and is not taken from a request sent with a narrowed tool
surface, since the estimate counts the full one.

A session with only characters to count admits tool output up to 88% of the
limit (`unmeasuredToolOutputLimitTokens`): dense output runs a third more
tokens than its characters suggest, and those sessions cannot shorten a
result the engine then refuses. This covers the machine engine, which is how
a packaged install reaches its local models.

## What each mechanism leaves

**Summary before a turn.** The session's own model writes it, from the turns
about to leave the model's view. Those turns are rendered by
`renderCompactionTranscript`: an earlier summary and the opening request are
always included; the rest share the budget evenly, so a short turn (a
decision, an instruction, an answer) is whole and only a long one (a paste, a
dump) is cut, in its middle; when even that share would say too little, the
oldest turns between the two ends are left out and the gap is marked. Each
turn carries a one-line digest of the tools it used and which failed. Input size and the deadline scale with the window. The newest
messages stay verbatim: up to six, fewer (never under three) when six would
take more than a fifth of the window (`compactionTailCount`), so a summary
always leaves room for the turn it ran for. The marker in the thread says how
many messages were summarized for the model and holds the summary behind a
disclosure.

**Mid-turn fold.** No model call: the turn holds the engine. Earlier turns
become one block of their text (tool results dropped), sized to leave the
prompt well under the limit and never more than a quarter of the window, with
the same always-kept ends. A fold that would free less than 5% of the window
is declined: it would cost the cached prefix, announce a compaction, and run
again next turn. The saved thread is untouched.

**Tool results inside a turn.** Older results the model has already read are
shortened; the newest two are kept whole. A shortened result keeps its first
and last lines and the passages that use the words of the turn's request
(`condensePresentedToolOutput`, about 400 characters of them), chosen by how
rare each matched word is in that result. The match is literal: a request
that shares no word with the passage it is after gets the head and tail only.
One shortening frees room for several more results, because each one costs a
re-read of everything after the first changed message. When the engine
refuses a prompt because the *newest* result is what does not fit, that
result is cut by the engine's own count and the request retried, at most
twice a turn.

**The turn's own older steps.** A turn of many short steps (a coding agent
running hundreds of commands for one request) grows past both layers above:
the fold stops at the request, and results under 400 characters are never
shortened. A 35B model on Terminal-Bench made 513 shell calls in one turn and
died at 262,339 of 262,144 tokens. So the older steps go, whole: each
assistant message with the results that answer it, so every tool result still
follows its call. The newest steps stay, at least three and as many as fit a
quarter of the limit. The request keeps its own text and gains a note naming
how many steps were removed, with one line per call: the command or path, and
the first and last lines of what came back, the middle left out past 8% of the
limit. A later fold rewrites that note; notes never stack. A fold of fewer
than four steps, or one that frees under 2,000 characters, is declined
([core turn-step-fold.ts](../packages/core/src/local-loop/turn-step-fold.ts)).
The llama.cpp loop shortens and folds when the room is still short or the
engine refuses the prompt. MLX, Ollama and paired-server sessions have neither
signal, so before each step, once the prompt at four characters a token is
within a turn's room of the limit, they shorten the results already sent to the
model and fold if that was not enough (`makeRoomInLongTurn` in
[core turn-step-fold.ts](../packages/core/src/local-loop/turn-step-fold.ts)).
A paired server sees the whole loop as earlier messages, so the computer
running the loop does both ([remote/turn-step-fold.ts](../packages/service/src/providers/remote/turn-step-fold.ts)).
No model call, and the saved thread is untouched: only what the model is sent
changes.

A model that reads a file again because its earlier read was shortened or
folded away is getting it back, not looping. So in every local loop
(llama.cpp, MLX, Ollama, paired server) the repeat guard forgets a call once
every earlier result for it is out of view (`ToolRepeatTracker.noteShown` and
`forgetIfOutOfView`). In a 32k window nearly every read was shortened by the
next call, and a turn fixing 26 functions was stopped four times for
re-reading files it could no longer see (2026-12-10).

**Forced fit.** When a summary cannot run (too few messages, the engine
unavailable) or the thread is still over after one, the largest earlier
messages are cut in the middle in what the model is sent. The cut is what the
prompt is measured to be over by, plus one turn's room, so the next message
does not need another; the message being sent is never counted, because no
fit can shorten it. The saved thread is not touched, and the reply says so.

**Compaction loop.** A second summary inside one send stops the turn with a
`context-loop-halt` marker rather than looping.

## Providers

| Provider | Transcript lives | Handling |
|---|---|---|
| llama.cpp, ds4, model servers | here | everything above |
| MLX, Ollama, paired server | here | everything above except recovery from a refused prompt: shortening results and folding a long turn's own steps run before each step, by a character count (`makeRoomInLongTurn`) |
| Anthropic (API) | here, replayed every turn | summary before a turn, tool budget, recovery from "prompt is too long" (compact and retry once). The window comes from the Models API |
| OpenAI (API) | server-side chain | `truncation: 'auto'`, so the server drops the oldest items instead of failing the turn |
| Copilot, Claude Code, Codex | inside their SDK or CLI | theirs; not shown in Gezel |
| Phone (in-app engines) | here | history trimmed per request; the reply says when early turns were left out |

"Compact now" in the context meter runs the summary on demand. It refuses a
provider that keeps its own history, because rewriting the thread there would
change nothing the model reads.

## What the person is told

One line under the reply for each adjustment, from
[core context-notices.ts](../packages/core/src/context-notices.ts): earlier
turns folded mid-turn, older tool output condensed, a long request's earlier
steps replaced by a record of them, a tool result cut to fit,
long messages shortened in what the model read, early turns left out on a
phone. They carry no warning glyph: nothing went wrong, and the thread is
unchanged. A summary and a stopped turn are markers in the thread itself. The
terminal UI shows the same texts as notes.

## Measuring it

`compaction-recall-*` in [evals/src/scenarios](../evals/src/scenarios/): four
facts given to the model, the context compacted, the facts asked for.

| Scenario | What compacts |
|---|---|
| `-control` | nothing; the ceiling |
| `-summary` | one summary, on demand |
| `-resummary` | a summary of a summary |
| `-pressure` | whatever the runtime does when the window fills |
| `-needles` | repeated compactions; the facts arrive mid-conversation |
| `-tools` | one turn that reads more than the window holds; the request names the lines it is after |
| `-tools-unnamed` | the same turn, with no word of the request in the sentences it is after |

Run them with `GEZEL_DISABLE_MEMORY_EXTRACTION=1` (a model that saves the
facts to memory passes without needing the conversation; the scenarios end
such a trial as inconclusive) and, for the last four,
`GEZEL_LLAMA_NUM_CTX=32768`. `GEZEL_CONTEXT_COMPACT_RATIO` sweeps the limit
and `GEZEL_COMPACTION_TAIL_SHARE` the verbatim tail (`0` is a plain count of
six messages). The tool arms ask a Developer gezel, not the Meester: a small
model's Meester has no file reader.

## Why these numbers

Measured 2026-12-02 on a 32K window (16K does not hold the Meester's tools),
llama.cpp on one GPU: `gemma4-e4b-q4`, with `gemma4-12b-q4` and
`qwen3.5-9b-q4` (a model that reasons before it answers) as checks. The cells
are small, two trials each on E4B and one or two elsewhere, so a difference of
one fact between two cells is not a finding. A difference in what the runtime
had to do is.

### The limit: 0.85

`-needles` on E4B (twelve long notes, four decisions between them):

| Limit | Recall | Summaries | Mid-turn folds | Forced fits | Seconds |
|---|---|---|---|---|---|
| 0.55 | 3/4, 4/4 | 10 | 11 | 6 to 7 | 256 |
| 0.70 | 4/4, 4/4 | 5 | 3 | 0 | 183 |
| 0.85 | 4/4, 4/4 | 4 | 0 | 0 | 180 |
| 0.95 | 4/4, 4/4 | 3 | 0 | 0 | 169 |
| 0.98 | 4/4, 4/4 | 3 | 0 | 0 | 166 |

**Too low costs work, then facts.** At 0.55 a conversation was summarized ten
times, folded eleven and cut to fit six, and lost a decision. At 0.70 a
13,000-token tool prefix leaves under 10,000 tokens of a 32K window for the
conversation; a summary's kept tail and one turn's room no longer fit under
the limit together, so the fold ran after most summaries.

**Why not 99%.** Nothing is gained past 0.95: 0.98 made the same three
summaries, because the check before a turn sits a turn's room under the limit
and messages arrive whole. Three things are lost on the way up.

1. *Summaries get worse.* A summary reads what it replaces inside the same
   window, in a quarter of it. The higher the limit, the more accumulates
   between summaries and the more of it that input has to cut. Qwen 3.5 9B
   recalled 4/4 at 0.85 (seven summaries), 2/4 at 0.95 and 3/4 at 0.98 (four
   each): at the higher limits the one-line decisions never reached the
   summarizer. Sharing its input evenly brought 0.95 back to 4/4 on both of
   two trials, but what has to be cut still grows with the limit.
2. *The reply runs out of room.* Inside a turn, tool results fill the prompt
   up to the limit and the reply gets what is left: about 5,400 tokens of a
   32K window at 0.85, 2,100 at 0.95, 800 at 0.99. Local models' output caps
   run from 4,096 to 16,384 tokens, and a model that reasons first spends
   part of that before its answer. A reply the window cuts is folded and
   generated again.
3. *The estimate has less slack.* Text added since the engine's last count is
   counted at 3.2 characters a token; dense tool output runs 2.6.

With the even share in place, recall no longer separates 0.85 from 0.95: all
three models recalled 4/4 at both. 0.95 does less work for it (three summaries
against four on E4B, four against seven on Qwen 3.5 9B, about a tenth less
time). 0.85 is kept for the second and third points, which no arm here
measures: a turn that reads up to the limit and then has to write at length.
That arm, run on a model that reasons first, is what would justify moving up.

### The verbatim tail: sized to the window

With a plain six-message tail at 0.85, E4B recalled 3/4 and 4/4 and the
mid-turn fold ran twice a trial: six large messages kept verbatim left the
next turn no room. Sized to a fifth of the window: 4/4 and 4/4, no folds.

### Shortened tool results keep the request's passages

`-tools` on E4B:

| Limit | A shortened result keeps | Recall | Shortening passes |
|---|---|---|---|
| 0.85 | head and tail | 1/4, 1/4 | 2 |
| 0.95 | head and tail | 2/4, 2/4 | 1 |
| 0.85 | head, tail, the request's passages | 4/4, 4/4 | 2 |
| 0.95 | head, tail, the request's passages | 4/4, 4/4 | 1 |

12B and Qwen 3.5 9B recalled 4/4 at both limits with the passages kept.

The match is by word. `-tools-unnamed` on E4B: 4/4 and 4/4 on a window the
files fit in, 0/4 and 0/4 at 0.85, 2/4 and 2/4 at 0.95. Every sentence in a
shortened file was lost and every one in a file still whole was found. That
gap is what a model noting what it needs before its results are shortened
would close. Nothing does that yet; this arm is the measure for it.

### With all of it in place

Sixteen of sixteen trials recalled 4/4 on the final code at 0.85 and 0.95:
E4B on `-needles`, `-tools` and `-pressure` at both limits, `-summary` twice
and `-resummary` twice (a summary of a summary, which lost facts in every
trial before this work); 12B on `-needles` and `-tools`; Qwen 3.5 9B on
`-needles` twice at each limit.

### Not measured

- Windows other than 32K. A 131K window holds back 19,600 tokens at 0.85,
  more than a reply needs; whether a small model reads a 110K-token prompt
  well enough to be worth filling it is a separate question.
- A turn that ends in a long file write at a nearly full window.
- MLX, Ollama, paired-server and machine-engine sessions, which count
  characters, and cloud providers.
- A batch of parallel reads larger than the room left is cut on delivery,
  not shortened afterwards: 12B lost two decisions that way in one trial, and
  no arm isolates it.
