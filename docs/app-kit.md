# App kit

The engineering contract for `@bendyline/gezel-app-kit`. Its
[README](../packages/app-kit/README.md) shows how to use it; this page says
what is promised and why it is shaped the way it is.

**Preview.** The surface may change between minor versions until DocBlocks
ships on it. DocBlocks pins the published kit: its React package and desktop
run on it, and its core package (`@bendyline/docblocks`) re-exports the port's
types, limits and parsers as its own. A change to the port's names, shapes or
what a parser accepts is therefore also a change to DocBlocks' published API;
DocBlocks' own tests of those parsers catch it when the pin moves.

## What it is for

Apps built *beside* Gezel (DocBlocks, and separate Electron apps for
particular kinds of work) each need the same AI plumbing: switch AI on,
connect to the person's Gezel or run one privately, pick and download a model,
manage knowledge catalogs, chat with tools the app runs, and draw settings for
all of it. DocBlocks built that once, app-private; the
kit is that code extracted so the next app starts with it.

It is not Gezel's own UI. Gezel's React components read the product API and
share one query cache, event bus and stylesheet; they are built together with
the daemon and are not a library. The kit's components are small, new, and
talk only to the port below. Four take a source of their own instead:
`KnowledgeCatalogViewer` reads a catalog, which needs no AI, and `EnginePill`,
`GezelLinkSetting` and `ModelLibraryView` also serve apps that talk to models
without the port.

## The layers

| Entry | Contract | Runs in |
| --- | --- | --- |
| `.` | `AiHost` and its types, `AI_WIRE_LIMITS`, the wire parsers, `selectModel`, `chatOnce`, the catalog reference tools, citation helpers | Anywhere |
| `./host` | `createKitHost`: an `AiHost` over the connections an app's `KitConnector` makes; `buildChatCompletionBody` | Electron main, a Capacitor webview |
| `./electron-main`, `./electron-preload` | `registerAiHostIpc` and `createAiHostBridge`: an `AiHost` across Electron IPC | Electron |
| `./react` | `AiProvider`, `useAiSettings`, `AiSettings` and its pieces, `KnowledgeCatalogs`, `KnowledgeCatalogViewer`, `KnowledgeSources`, `useChatSession`, `Chat` and its pieces, `GenerationStatus`, `EnginePill`, `GezelLinkSetting`, `useAiKnowledge`, labels | A renderer |
| `./testing` | `createFakeAiHost`, `aiHostContract` | Tests |

**The port is the seam.** An app's interface talks only to `AiHost`. Its shape
is DocBlocks' `DocBlocksHostAiAPI`, so an implementation of that interface is
an implementation of this one, which is what lets DocBlocks move its
interface onto the kit before it moves its host. Every expected failure is an
`AiResult`, never a rejection.

**No runtime dependencies.** The kit imports neither the app SDK nor Electron.
`KitConnection` is the part of an SDK `DesktopEmbeddingConnection` the host
uses (`models`, `app` for chat and tool turns, `knowledge`), so an app's
connector returns `connectDesktopEmbedding(...)` as it stands
(`src/compat.test.ts` checks this with the SDK's own types). The host reuses
one SDK function, `knowledgeContext`, which it loads from
`@bendyline/gezel-app-sdk/browser` on first use; the SDK is an optional peer,
needed by `./host` only, and never bundled into the kit. Electron's
`ipcMain`, `ipcRenderer` and `webContents` are typed structurally for the few
members the bridge uses. React is an optional peer, needed by `./react` only.

**It loads from CommonJS too.** The kit is ESM, but unlike Gezel's other
packages every code entry also has a `default` condition, so `require()` works
(Node loads the ESM) and so do tools that compile ESM to CommonJS. An Electron
main or preload is often CommonJS, and DocBlocks' core re-exports the port: with
`import` alone, its CommonJS consumers could no longer resolve the kit.

## Rules the host keeps

Each has tests in `packages/app-kit/src/host/kit-host.test.ts`, and all three
were load-bearing in DocBlocks first:

- **Opt-out starts nothing.** While `enabled` is false, nothing is connected,
  detected for connecting, or hosted. `providerInstalled()` may still detect,
  so settings offer the connection only when it is relevant.
- **Only a gesture can prompt.** `start()`, switching AI on, a retry, and the
  reconnect after a lost provider all call the connector with
  `interactive: false` and no code handler. Only `connect()` passes
  `interactive: true`, and the interface calls it only from a click.
- **Every operation ends exactly once.** A model install, a chat and a tool
  turn each resolve their handle once, and a chat or turn sends exactly one
  `done` or `error` event, whether it finished, failed, was cancelled twice,
  timed out, or lost its provider. Switching AI off cancels everything in
  flight. The contract suite checks this of any host.

A provider call that proves the connection is gone (`provider-unavailable`,
`approval-required`) closes it and reconnects silently, which reuses a grant
or falls back to hosting.

## The bridge

Main checks every call's sender with the app's `isTrustedSender` before
reading its arguments, then parses each argument with the port's parsers.
The preload parses everything main sends back; a malformed answer ends the
operation with an error the page can show. Request ids are minted in the
preload and scoped by main to the sending `webContents`, so a page can
neither address nor cancel another page's download, chat or turn. A renderer
that navigates, crashes or closes has its downloads, chats, turns and
knowledge requests cancelled; a tool call it was running is answered "its
window was closed" first, so the model hears why.

A tool turn's tools run in the renderer, which holds what only the page has.
Main sends each call to the window that started the turn and waits for its
result; when the host stops waiting (the call's deadline, or the turn was
stopped) main tells the window, so the tool can stop too. A result that cannot
cross is reported to the model as a failed call.

## Preferences

`AiPreferences` is `{ enabled, model }`. An app may keep its own preferences
beside them (DocBlocks keeps `reviewMode`): the host merges a patch over what
it stored, and the bridge carries up to 16 extra keys whose values are short
strings, finite numbers, booleans or null.

The host reads the whole record, merges the patch and writes it back, so a
`KitPreferenceStore` must tell "nothing saved yet" from "could not read it".
`read()` answers the defaults, `{ enabled: false, model: null }`, for the
first and rejects for the second. When the rejection carries a file system code
that means the file is there (`EBUSY`, `EPERM`, `EACCES` and the like), the
host reads once more and then refuses the change. Any other rejection counts as
nothing saved. A screen that only shows preferences gets the defaults either
way.

## Model policy

`toAiModelList` and `toAiModelDownloadList` read Gezel's `/v1/models`
entries. What DocBlocks decided for itself is `ModelPolicy` here: `ranking:
'docbench'` orders downloads by measured document work instead of Gezel's
general rating, `neverRecommend` keeps a model family off the one-click
recommendation, and `docbenchFor` supplies a score Gezel does not send.

## Knowledge

`AiHost.knowledge` manages the person's catalogs (`state`, `update`) and
retrieves from them (`find` for a turn's passages, `search` and `read` for
the articles a turn may open). Installing or enabling a catalog also starts
the download of the model that finds its passages: without it a catalog finds
next to nothing. A connection that cannot offer catalogs leaves `knowledge`
out and says why in `knowledgeUnavailable`, which the settings show as an
explanation, not an error. The kit host's `knowledgeFor(owner)` and
`release(owner)` let the bridge give each window its own requests.

## Chat

`chat` streams one completion; `runTurn` runs one turn to its end with tools
the app runs. The host owns the request body: `buildChatCompletionBody` is
DocBlocks' evaluated policy (only `write` reasons, and `review` on an
on-device engine; a local writing request may use the whole window), and an
app that benchmarks its own requests passes the function its benchmark sends
as `chatBody`. A request's `purpose` is any short word; it never reaches the
model. Chats and turns share one budget, and a request's place in it is free
by the time its `done` or `error` arrives, so the next message is never
refused. A stream that stalls after its text starts times out, and a running
tool never counts against the model's stall limit. On a hosted provider the
host asks for a ready model only.

Whatever builds the body, the host keeps it within what the model's listing
says it accepts: an option missing from `supported_options` is dropped, and
`max_tokens` is capped at `max_output_tokens`. Desktop engines report neither,
so their requests go out as built; Gezel on a phone refuses both. A schema
(`response_format`) is never dropped: a model that cannot honor one fails
rather than answering in prose.

`useChatSession` is a chat for a new app: each message runs as a tool turn
where the host and model can, with the person's catalogs found first and
offered as numbered passages and readable articles, and as a plain chat
otherwise. Conversations persist through a `ChatStore` the app supplies;
`createMemoryChatStore` keeps them for the life of the page. `Chat`,
`ChatTranscript`, `ChatComposer` and `ChatList` draw it; `ChatPicker` is the
list in one line, with New and Delete, for a pane with no room for a list. The
history a turn sends is cut to what the port takes (`fitHistory`).

An app whose tools must not run in the page passes a `ChatRunner` in place of
a host ([0044](decisions/0044-chat-runner-in-app-kit.md)). The runner starts a
turn from the conversation id, the text and its attachments, reports text,
steps, progress and data of its own, and can stop a turn, leave it running, or
`join` one that runs. The session then sends no history and runs no tools.

A turn's `delta` is only what a person should read: a tool call a model
writes as text never reaches it, and what the model thinks arrives apart, as
`reasoning` ([0045](decisions/0045-app-turns-stream-the-reply.md)). The
transcript draws a turn's `parts` in the order they came: thoughts in a
closed block that shows the latest line while the model thinks and how many
words it thought once it has moved on (`thoughtWords`, counted by the
browser's word segmenter, so it holds across languages), text through
`renderText` (or else `renderAnswer`), and tool calls. A turn without parts
draws its answer and steps as before.

The transcript lists each turn's steps, opened from their count, which names
each kind of call once by its `label` (else its tool's name), and takes
`renderStep` and `renderTurnFooter`. When steps failed, the closed line says
how many (`stepsFailed`), and a failed step shows its `error` under its line.
Opened, a step shows its arguments as named `fields` when the app gives them,
such as a note and the files it is about, or else its `detail`. Thoughts and
steps fold behind a triangle. `assistantName` names who answered a turn, such as its model, and
reads as a label once something is under it. A question shows when it was
sent (`askedAt`, which a session sets) in its corner, as `formatTime` writes
it: by default the time, and the date unless it is today.

The composer is one frame: an app's `header`, such as a `ChatPicker`, on a
tint of its own, then attachments, the text, an `accessory`, and icon buttons
to attach, send and stop, named for screen readers by their labels. While the
person writes, the frame shows focus inside its edge. It passes dropped
`File`s to `onDropFiles`: the kit opens no picker and reads no file. Opening a picker, reading a file, and
deciding what may be attached stay with the app.

## Interface

`useAiSettings()` is the whole of the settings logic, ported from DocBlocks'
`AiSettingsControls`: status, preferences, listings, the shared download, and
every action. `AiSettings` draws it as DocBlocks does; the pieces
(`AiEnableControls`, `ModelPicker`, `ModelDownloads`, `ProviderSwitch`) take
its state so an app can lay them out itself.

A download outlives the component that started it: `modelDownloadsFor(host)`
keeps one session per host for the life of the page, so closing Settings
neither stops it nor loses its progress.

`ModelLibraryView` shows the models that are here or on their way, and opens
`AddModelDialog` for the rest ([0046](decisions/0046-model-library-for-apps.md)).
Both take a `ModelLibrary`, and need no `<AiProvider>`. `createModelLibrary` in
`./host` makes one from the SDK's model manager, `createKitHost` offers it as
`AiHost.library`, and the Electron bridge carries it. `<AiSettings models="simple">`
draws it in place of `ModelPicker` and `ModelDownloads`. In `simple` mode each
model appears once, without engines or quantizations; `advanced` offers every
version. The first model a person adds becomes the one in use; after that they
choose. The model in use cannot be removed.

With `commandLines: true`, `createModelLibrary` also offers models of Claude
Code and Codex ([0047](decisions/0047-command-lines-as-text-only-models.md)),
in a tab of the advanced dialog. The connection has to be made with
`host.commandLines`. Opening the tab starts those programs. Their models say
`runsOn: 'cloud'` and name the `company` that gets the questions, so an app can
ask before it uses one: in `onChoose`, and in `onReady`, where it should not
choose such a model by itself. The Electron bridge does not carry this yet.

`KnowledgeCatalogViewer` browses, searches and reads one catalog
([0041](decisions/0041-catalog-viewer-in-app-kit.md)). It needs no
`<AiProvider>`. The app supplies a `KnowledgeCatalogSource`, draws the article
and holds the open document. Document ids can come from a link in an article,
so a source must check them. A source with `fields` has the viewer show what an
article says of those [typed fields](knowledge-fields.md). The viewer follows `knowledge:` links and leaves
every other link to the app's renderer.

`EnginePill` shows what the app's own models do and the memory they hold
([0043](decisions/0043-engine-pill-in-app-kit.md)). Its `read` is asked every
five seconds, and every two while a model works or the panel is open, never
twice at once and not while the page is hidden. So `read` must not start
anything: `readAiActivity(app | null)` from the app SDK does not, and also says
what other programs use while no model is in memory. Null draws nothing.

`GezelLinkSetting` is the checkbox "Connect to Gezel" for an app with engines
of its own ([0049](decisions/0049-an-app-linked-to-the-persons-gezel.md)). The
app keeps the setting and passes on the state that `createGezelLink()` in the
app SDK reports; `parseAiGezelLinkState` checks one that crossed a process
boundary. The checkbox stays on while Gezel is closed, and the line under it
says who runs models then.

Every string is in a labels object (`AiKitLabels`, `ModelLibraryLabels`, `KnowledgeLabels`,
`KnowledgeViewerLabels`, `ChatLabels`, `GenerationLabels`, `EnginePillLabels`, `GezelLinkLabels`), with American English defaults that name
the app through `appName` and never name a provider on their own. The
add-catalog dialog is a render prop, so an app can draw it with its own
dialog stack; the default is a native `<dialog>`. Measured scores
and the low-score caution are off unless an app sets them. Styles are opt-in
(`./react/styles.css`) and read only `--gk-*` tokens.

## Verification

- `pnpm --filter @bendyline/gezel-app-kit run test`: wire parsers, model
  mapping, errors, the host's rules (connection, models, knowledge, chat and
  tool turns, including the stall limits, size bounds and failure paths
  DocBlocks pinned), the bridge over an in-memory IPC that structured-clones
  every message (including the tool-call round trip and a window closing
  mid-call), the components against the fake host, the contract against the
  fake host, the kit host, and the kit host over the bridge, the default chat
  body, and the pinned export surface.
- `kit-host-phone.test.ts` runs the host as a phone does: in one JavaScript
  context with no bridge, over the SDK's portable `GezelApp`, model manager and
  `knowledgeContext`, against an engine that refuses what Gezel's Capacitor
  transport refuses. It also checks that the port, host and React code use no
  Node or Electron API.
- `pnpm --filter @bendyline/gezel-app-kit run typecheck`, which includes the
  SDK compatibility checks for desktop and phone connections.
- DocBlocks' desktop tests run its connector, the kit's host and the real SDK
  together against a fake daemon and an in-process Gezel
  (`gezel-connector.test.ts`, `gezel-ask-turn.test.ts`), and its Electron
  end-to-end tests run the bridge for real.

## On a phone

The kit's host runs over a phone connection as it stands: an app returns
`connectEmbeddingRuntime(...)` from `@bendyline/gezel-capacitor`, marked
`mode: 'hosted'`, from a connector with no `detect`, and sets
`maxConcurrentChats: 1` for the phone's one engine. It runs in the webview
beside the React components, which take the host directly. Connecting loads
and downloads nothing; a catalog download reports the model it installed, whose
id differs from the catalog's; requests stay within what each model lists.

DocBlocks' mobile host still does more, and a phone app keeps its own host
until the kit has it:

- A second request while one runs waits its turn; the kit's host refuses it.
- AI stops and the connection closes when the app is suspended, and resumes
  with it. The kit's host should gain `suspend()` and `resume()`.
- A call the native engine refuses while it starts a download is retried, and
  a model iOS holds for a moment after the app returns is looked at again.
  Both belong in `@bendyline/gezel-capacitor`'s connection, so every app gets
  them, rather than in any host.
- A download that loses the network is retried while it still makes progress.
