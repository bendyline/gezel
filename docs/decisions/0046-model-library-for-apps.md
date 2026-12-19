# 0046 — Apps get one model list, whatever the engine or source

Status: Accepted (2026-12). Preview, like the app kit.

## Context

Gezel's own Settings can pick an engine, import a GGUF file, add a model
server and remove a model. An app built on Gezel could only download the one
build Gezel suggested for a catalog model. It could not choose an engine,
remove anything, stop a download, or see that one was running. To tell a local
model from a hosted one, the app kit and DocBlocks read the prefix of its id,
which a model server or an imported file would have got wrong.

Linie needs all of that, and DocBlocks wants the same dialog with the detail
left out.

## Decision

**Every `/v1/models` entry says what an app needs to know.** `source`,
`runs_on`, `engine`, `group` (one model at several quantizations), `builds`
(its weights for each engine, with size, fit, and why one cannot run here),
`size_bytes`, `removable`, `shared` and `download`. No app has to read an id.

**New fields, never new values.** An older app validates the enums it knows,
so a new value in `locality` would fail its whole list. The new fields read an
unknown value as absent, so they can grow.

**One suggested entry per catalog model, as before.** Other builds are in
`builds`, and any of their ids can be passed to `/v1/models/ensure`. One that
was started is listed as an entry of its own. An app that carries only some
engines gets its own best build where Gezel suggests another one.

**An app manages the models of the host inside it, and no others.** `DELETE
/v1/models/:id` and `DELETE /v1/models/ensure/:jobId` exist only on the
embedded host. On the person's own Gezel, models and downloads are shared, so
they are not one app's to delete or stop. A model read from another store says
`shared` and is never deleted.

**A download that was cut off waits for the person.** It is listed as
`paused`, with what is already here. The embedded host does not continue it by
itself: connecting downloads nothing, and an app may have to record each
request it makes.

**The app kit has a `ModelLibrary` port of its own**, next to `AiHost`: `list`,
`add`, `cancel`, `remove` and `onChange`. Linie reaches models through a port
of its own in another process, as with the engine pill
([0043](0043-engine-pill-in-app-kit.md)). `AiHost.library` is optional, so
existing hosts stay valid. Downloads belong to the host: `add` answers once one
has started, and a window that closes or reloads changes nothing.

**One dialog, two modes.** `simple` shows each model once, as the download
that suits the computer, and never mentions engines or quantizations.
`advanced` has every version and says why one cannot be chosen.

**Models from outside the catalog go through the same review as in Gezel.**
The embedded host serves `/api/model-imports` and lists what was added, with
`source: file`. `ModelManager.imports` and `ModelLibrary.imports` put it in
front of an app. Nothing is added before it was looked at, and the host keeps
the review: a page names it by an id and cannot change what was checked. An app
reads the files a person picked and sends them, because the host opens no path
it is given.

## Alternatives considered

- **One entry per engine and quantization.** Simple, but an older app would
  suddenly show three times as many models, most of them alike.
- **Resume cut-off downloads at startup**, as the daemon does for its own.
  See above.
- **Extend `availableModels` and `installModel`.** Their parsers refuse keys
  they do not know, and an install there ends with the window that started it.

## Consequences

- `ModelManager.prepare` can run for several models at once on the embedded
  host. Elsewhere a second one is still refused as `busy`.
- `download_bytes` is the size of the build an entry stands for. It used to be
  the size the catalog gives for the model, which can be another engine's.
- Grouping uses the link to the model's page together with its size, because
  some pages cover several sizes.
- Model servers, command lines and the person's own Gezel can become more
  values of `source`. The list and the port do not change for them.
- The Electron bridge does not carry `imports` yet. Linie has a bridge of its
  own, and DocBlocks offers only the catalog.
