# 0043 — The app kit has an engine pill, fed by the app's own engines

Status: Accepted (2026-12). Preview, like the rest of the kit.

## Context

Gezel's title bar has an engine pill: how hot the local engines run, and on a
click, which models are in memory. An app that hosts Gezel inside itself has
the same question to answer. Linie, a security scanner, reviews files with a
local model for hours, and the person sees a slow computer without a reason.

Gezel's pill cannot be shared as it is. It reads a dozen product endpoints and
the chat event stream, and it manages engines as well as showing them. The app
SDK had nothing an app could ask instead.

## Decision

**`EnginePill` is in `@bendyline/gezel-app-kit/react`.** Closed, it is a light
and a bar: the share of memory this app's models hold. Open, it lists that
memory against everything else, and each model with its state, its slots and
what waits. It only looks. Choosing, loading and stopping models stay where
the app has them.

**It takes one function, `read`, not `AiHost`.** Linie talks to models through
a port of its own, and a status light should not decide that for an app. Null
means the app cannot know, and then nothing is drawn.

**The inference host answers `GET /v1/activity`, and `GezelApp.activity()`
asks it.** Asking starts nothing: it reads the engine pool that is there. So
polling is fine.

**What others use shows without a model too** (changed later in 2026-12; at
first nothing was measured then). A person wants to see that a game holds the
graphics card before a model has to fit beside it. Measuring runs the graphics
driver's own tool, which wakes the sleeping card of a laptop, so while no model
is in memory one measurement stands for a minute.

**`readAiActivity(app | null)` in the app SDK answers before there is a host.**
An app should not start one to draw a light, nor know about graphics cards. So
the same sampler runs without it, and decides which memory counts: a graphics
card's own, or the one pool that processor and graphics share. An RTX Spark
under Windows has a fixed share for its GPU, so it counts as a card. Where only
an engine knows the card, as with most AMD and Intel ones, the memory is null
until a host runs. Main memory would be the wrong bar. This reading never sets
the memory budget, which a host must work out with its engine at hand.

**It counts this host's engines only.** Memory is summed over the engine
processes this host started. The machine-wide sample counts every Gezel as
one, so the person's own Gezel would show up as the app's. Where the system
does not report memory by process, the figure is what the pool set aside for
loaded models, marked `approximate`. It is never more than is in use, less
what others held when it was last measured without a model.

On Windows only `gezel-device-health` reports it by process; `nvidia-smi` says
`[N/A]`. The helper is in a platform's general archive, not in the one with an
engine, so a host that downloads its engines has to guess. An app that ships
the general archive, as DocBlocks does, gets the exact figure.

**Gezel's daemon does not serve it.** A connected app has no business knowing
which models other apps run. `activity()` answers null there.

## Alternatives considered

**Let the app read `/api/engines/status`.** It is there, but it is the shape of
a settings page, has reservations only, and says nothing about requests.

**Add `activity` to `AiHost`.** Every host and the Electron bridge would have
to carry it. It can be added when an app on `AiHost` wants the pill; the shape
would stay the same.

## Consequences

- The sampling behind `/api/system/memory/usage` moved to the inference
  package, so that the daemon and the embedded host measure alike.
- `NativeEngineLifecycleSnapshot` says when an engine is still `starting`.
- Embeddings and image generation are not in the list. They hold little, or
  run briefly, and have no pool to ask.
