# 0045 — An app turn streams only the reply, and sends what the model thinks apart

Status: Proposed (2026-12). Amends [0036](0036-app-turns.md) and [0044](0044-chat-runner-in-app-kit.md).

## Context

A local model sometimes writes a tool call as text, such as
`<tool_call><function=list_files><parameter=…>`, in place of calling the tool.
The provider session salvages that markup into a real call and commits a clean
message. What streams is the raw text, so every display scrubs it itself:
Gezel's chat UI with `strip-tool-call-markup.ts`, and the CLI with the
`ReplyPrinter` in `run-reply.ts`.

An app turn (`POST /v1/turns`, `runToolLoopTurn`) had no such scrub. Its
`delta` events, and the text of a stopped turn, carried the markup, so every
app showed it. Linie's Investigate tab, on Qwen 3.8 27B, showed a column of
`<function=…>` and `<parameter=…>` lines under "Used 8 tools".

A turn also dropped what a thinking model thinks. The session reported it,
and the turn turned it into a progress phase and nothing else, so an app
could say "reasoning" but not show it.

## Decision

**`delta` carries only what a person should read.** `runToolLoopTurn` passes
the session's text through the `ReplyPrinter` the CLI uses, which moves to
`@bendyline/gezel/tool-loop` (`visible-reply.ts`). A call written as text,
closed or not, never reaches `delta`, nor does a partial tag at the end of a
round. When a tool starts, an unclosed call at the end of the round is the
call that just ran, and is dropped. `done.text` is the visible reply, and a
stopped turn's text is what was shown. The transcript keeps the raw text, so
the model sees what it wrote and the cached prefix is unchanged.

**`reasoning` carries what the model thinks, apart from the reply.** A new
event, `{ type: 'reasoning', content }`. It is never in `delta`, in
`done.text` or in the transcript. A client that does not know it skips it, as
it skips any event it cannot parse.

**The kit draws a turn as parts, in the order they came.** `ChatTurn.parts`
holds text, thoughts and steps. A session builds them from events, through a
host or a runner; a runner may also send them whole, with `answer` or in its
outcome. Text parts are drawn by `renderText`, or else by `renderAnswer`.
Thoughts are a closed block that shows its latest line while the model
thinks. A turn without parts draws as before. The app kit's port gains the
`reasoning` event, and its host passes it on.

## Alternatives considered

**Each app scrubs its own deltas.** There are two copies already. Each app
would have to know every model's markup and would drift from the others.

**Scrub in the provider session.** The session commits what the transcript
replays. The transcript needs the raw text.

**Send thoughts as tagged text in `delta`.** Every app would parse tags
again, and an app that did not would show them.

## Consequences

- An app on an earlier SDK sees no `reasoning` events, and needs no change for
  clean deltas.
- Linie reads `reasoning` by its shape until it pins a release that has it,
  and keeps each turn's parts with the turn, so a conversation reads the same
  after a reload.
- The CLI imports `ReplyPrinter` from core; its behaviour is unchanged.
