# 0036 — Apps run a turn on the engine, with their own tools

Status: Accepted (2026-12). Preview: the wire contract may change for one minor
release while its first outside consumer (DocBlocks) is built against it.

## Context

An application that embeds Gezel for inference could do two things with a
model: ask for a reply (`/v1/chat/completions`), or run its own tool loop on
top of that route by passing `tools` and replaying the history after every
call. The second is how an app gives a model the ability to act on the app's
own data, and it left every app to rebuild what Gezel already has and keeps
improving: tool-call repair for small models, grammar fallbacks, the repeat
and failure trackers, shortening old tool results as the window fills,
watchdogs, and the per-model behaviors in the catalog. Apps that tried also
ran into the route's own edges. A tool result is followed by an empty user
message there, which small models read as a new turn. There is no way to keep
a conversation on the slot that holds its prefix.

The other way to get Gezel's loop was a project chat session with tools
registered through the relay ([0013](0013-app-tool-relay.md)). That is the
right shape for an app that wants a crew: a gezel with a role, memory, a
project and its history. It is the wrong shape for an app that only wants a
model to work on its own documents:

- It needs the product API, so a `product` grant (which reaches every project,
  gezel and conversation the person has) or a full daemon hosted by the app.
  The inference host an app embeds has neither, by design.
- The session keeps Gezel's built-in tools. An item-focused subject narrows
  them to ten, which still include web search, URL fetch and saving memories.
- The conversation lives in Gezel. An app whose conversations are its own
  files would hold two copies that can disagree.
- None of it exists on a phone.

DocBlocks, which keeps a person's notes as Markdown files and wants a local
model to read, search and propose edits to them, is the motivating case. It
embeds the inference host on desktops, runs inside the Mac App Store sandbox,
and runs on phones.

## Decision

**A turn is one request the engine runs to its end, and the app runs the
tools.** `POST /v1/turns` takes instructions, the conversation so far, the new
message and a tool roster. The engine opens an ordinary provider session with
a tool executor whose calls go to the app, runs every round of the model, and
streams events. `tool.started` carries a call; the turn waits for the app to
post the result to `/v1/turns/{turnId}/tool-results`. The contract is in
[core `schemas/app-turn.ts`](../../packages/core/src/schemas/app-turn.ts).

**One runner, three hosts.** The loop is driven by `runToolLoopTurn` in the
new `@bendyline/gezel/tool-loop` entry. A host supplies only a
`ToolLoopEngine`: the model, the window it runs with, and how to open a
session. The inference host and the full daemon serve the route from it;
a phone serves the same route from its in-process transport. An app therefore
writes one integration, and `app.runTurn` in the App SDK is that integration.

**The engine holds nothing about the conversation.** `done` returns the
entries to append to the transcript and the app sends them back as `messages`
next turn. The entries are the session's wire transcript, so replaying them
reproduces the prompt the engine last cached. This keeps the inference host's
promise (no projects, no chats) and lets the app's own storage stay the only
copy. Per-turn facts (`context`) travel inside the user entry, not the system
prompt, so they never invalidate the cached prefix.

**The roster is the app's, and only the app's.** A turn offers the tools in
the request and nothing else. No built-in tool is added, so there is nothing
to switch off.

**Tool names that mean something to the loop are refused.** The loop keys
behavior on bare tool names whoever registered them: it ends a turn on
`ask_user_question`, clamps one on `write_file`, treats `delegate_*` as a
consultation. A turn with a tool named like a built-in is refused with
`tool_name_reserved`, by the relay's own rule.

**One tool definition.** A turn takes the `AppToolDefinition` an app already
writes for the relay (`name`, `description`, `inputSchema`, `timeoutMs`), plus
`core` to mark what survives a shrunken roster. In the SDK the handler's
context is generic: a handler written against `AppToolBaseContext` serves a
project chat and a turn alike.

**The engine does the work an app should not have to.** Arguments a model
flattened to text are repaired against the schema and checked for required
fields and types before the app is called. Each call carries the characters
of result the window has room for, so a tool that can page returns a whole
first part. Results are capped to that room. A conversation that no longer
fits is cut in one step with margin (old tool results shortened first, then
whole exchanges), so the prefix holds for several turns between cuts. A
roster too large for the window is shown compact, then reduced to its `core`
tools, then refused, and the choice depends only on the roster and the window
so it is the same every turn.

**A conversation keeps its slot in memory only.** `conversationId` pins a
conversation to the slot that holds its prefix
(`LocalPromptCacheAdapter.pinInMemory`). Nothing is restored from disk or
saved to it under that key. The session cache that project chats use would
have written the conversation to the slot-save directory, which the "holds
nothing" decision above rules out.

**A model says whether it can.** A `/v1/models` entry carries top-level
`tool_loop` (`supported`, `transcript`, `max_tools`, `reliability`) and
`launch_context_window`, the window the model runs with on this machine as
opposed to the one it was trained with. They are top-level because clients
drop keys they do not know inside `capabilities`. `/api/health` lists
`turns.v1` in `features`.

## Alternatives considered

**Fix `/v1/chat/completions` and let apps keep their loops.** Worth doing on
its own (the empty user message after a tool result is a bug there), but it
leaves every app without the loop's trackers, repairs, budgets and per-model
behaviors, and each app's loop drifts from Gezel's.

**Widen the relay to the inference host.** The relay binds tools to project
chat sessions and uses the MCP bridge. The inference host has neither, and
giving it both would recreate the product daemon inside it.

**A narrower `product`-like scope for app sessions.** It solves the consent
problem and none of the others: built-in tools, a second copy of the
conversation, nothing on phones.

**Keep the conversation on the engine, keyed by an id.** Simpler for the
app, and it makes the engine a store an app must then reconcile with its own.

## Consequences

- `LLMProvider.supportsToolExecutor` marks providers whose sessions run a
  whole loop through an injected executor (llama.cpp, MLX, ds4, Apple's
  on-device model). Others answer `tool_loop_not_supported`: without the
  flag a turn would run with no tools and answer as if it had none.
- `LlamaCppSession` gains `getWireTranscript`, as MLX already had. A tool
  result can end the turn (`LocalToolOutputBudget.onEndTurn`), with or
  without a reply of its own; the llama.cpp, MLX and Apple sessions honor it.
- Apple's on-device model runs its loop itself and keeps only what was said,
  so its `tool_loop.transcript` is `text`: a later turn cannot see earlier
  tool results. Its `capabilities.tools` is now `false`, which is what it
  always meant for `/v1/chat/completions` (it answered 400).
- A handler that calls the model on the same engine waits behind its own
  turn until the tool's deadline: the turn holds the engine for its whole
  loop. An app that needs a model inside a tool must use another engine or
  do that work after the turn.
- The loop's own heuristics that read the person's words (the file-turn
  planner, ramble detection) were tuned with Gezel's tools in mind. Ramble
  detection is left out of turns for now, as it is for other caller-owned
  inference; the rest are to be audited as real app prompts arrive.
- A turn is inference an app asked for, accounted like `/v1/chat/completions`:
  its tokens count in Usage, a finished turn writes one `v1.chat.completion`
  History entry (`surface: 'turns'`), the Integrations switch for supporting
  behaviors applies, and a request is capped at 4 MiB on every host.
- On a desktop install whose local models run on the machine engine (the
  default packaged setup), the person's own Gezel reaches them through
  `RemoteGezelProvider`, which runs no app tools. That daemon serves no turns
  on them, and its `/v1/models` lists them without `tool_loop`
  (`ChatManager.runsAppToolLoop`). An app that needs turns there runs them on
  an engine it hosts: the inference host, or `connectOrHost` with
  `adoptUserDaemon: false`.
- Phones serve turns from the Capacitor transport (`packages/capacitor/src/turns.ts`)
  on `nativeToolLoopEngine`: the desktop's llama.cpp loop reaching the in-app
  engine through `nativeChatFetch`, with the phone watchdogs Gezel's own phone
  turns use. Only llama.cpp models with structured chat qualify, at a launch
  window of 8K or more, which in practice is the selected model; system
  models do not. The phone catalog snapshot now carries each model's tuning,
  style, behaviors and size, so a phone turn is sampled, templated and
  profiled as on a desktop. A phone has one text engine and every round of a
  turn is its own request, so a turn holds the engine from its first round to
  its last (`engine-lease.ts`): a chat started meanwhile is refused with
  `busy`, another turn with `turn_busy`.

## Follow-ups

- Rebase the phone's `runSharedLoopTurn` and the daemon's local chat turns on
  `runToolLoopTurn`, so Gezel's own products use the contract apps do.
- Set `continueFromToolResult` on `/v1/chat/completions`, as
  `/v1/responses` does.
- Offer summarising compaction as an option, for apps that prefer it to the
  cut described above.
- Report the fitness probe's tool round trip as `tool_loop.reliability` from
  the daemon.
- Serve turns through the machine engine, so the person's own Gezel can run
  them on a default desktop install.
