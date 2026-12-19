# 0044 — The app kit's chat can run its turns outside the page

Status: Proposed (2026-12). Preview, like the rest of the kit.

## Context

`useChatSession` runs a chat in the page: it holds the conversation's
transcript, calls `AiHost.runTurn`, and runs the app's tools in the page when
the model calls them. That suits an app whose tools are safe in a renderer.

Linie, a security scanner, wants a chat about one project, with files such as
logs attached. Its tools read the project and the attachments from its own
store, in a process of their own, and its security model does not let a page
hold them (Linie's decisions 0003 and 0011). The page may show text and send
text; nothing more. So the session's model of who runs what does not fit.

The kit's chat also showed tool calls only as a count, had no attachments, no
place for an app's own parts, and did not follow an answer as it arrived. A
long conversation could send more history than the port takes, and a message
cut to the port's length was cut silently.

## Decision

**A session takes a `ChatRunner` in place of a host.** The runner starts a
turn from a conversation id, what the person wrote and its attachments, and
reports what happens: text, the whole answer so far, progress, steps, and data
of the app's. A turn can be stopped, or left running when the person opens
another conversation (`detach`). `join` picks up a conversation's running turn,
such as after a reload. With a runner, the session needs no `AiHost`, sends no
history, and runs no tools: the app keeps the conversation where it runs the
turn. `ChatStore` still lists, loads and removes conversations.

**Additions to the shapes are optional.** `ChatTurn` gains `attachments`,
`inputCut` and an opaque `data`, which the kit only hands back to the app's
slots. `ChatStep` gains an `id`, a `state` (running, done or error), a
`summary`, a `detail` and the characters of its result. Apps that build these
shapes keep working.

**The components gain props, not behavior an app must take.** `ChatComposer`
shows attachments and an attach button, takes dropped files, has an
`accessory` slot, can be controlled, and says why it is disabled. The kit opens
no file picker and reads no dropped file: it passes the `File` objects to the
app. `ChatTranscript` shows steps as a list that opens from the count, with
`renderStep` and `renderTurnFooter`, marks the arriving answer `aria-live`, and
keeps the end in view unless the person scrolled away.

**Fixes on the way.** The history a session sends is cut to what the port
takes (`fitHistory`), from a person's message on, so no tool result is left
without its call. A message cut to the port's length says so. The end of a
turn the person has left no longer clears the state of the turn that runs
now.

## Alternatives considered

**An `AiHost` whose `runTurn` forwards to the app's process.** The session
would still keep the transcript in the page and expect to run the tools there.
The app would have to fake both.

**Linie's own chat components.** They would repeat the transcript, the
composer and the conversation list, and drift from the kit's.

**Gezel's chat UI in the kit.** It is tied to Gezel's product API, for the
reasons in [0041](0041-catalog-viewer-in-app-kit.md).

## Consequences

- Linie's Investigate tab uses the kit's transcript and composer with a runner
  over its desktop host. Until a release carries this, Linie builds with
  `pnpm link:gezel`, as for the engine pill.
- A runner must make `join` safe to call for any conversation: it answers null
  when nothing runs.
