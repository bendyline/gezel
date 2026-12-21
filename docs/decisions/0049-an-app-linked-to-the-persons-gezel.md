# 0049 — An app linked to the person's Gezel, beside its own engines

Status: Proposed (2026-12).

## Context

An app can host Gezel's engines in its own process, or connect to the Gezel
that the person has open. `connectOrHost` picks one of the two at the start.
Neither is enough for an app such as Linie, which has to work without Gezel and
wants what only the person's Gezel has: cloud models with the person's keys,
which an embedded host does not keep
([0046](0046-model-library-for-apps.md)), and models that are in memory already.

Gezel opens and closes while such an app runs. So the choice cannot be made once.

Reading what a connected app got showed two more gaps. Every OpenAI request
with `max_tokens`, a seed or a JSON schema failed, because `/v1` wrote the names
of the older Chat Completions API into a Responses request. And `/v1/models`
listed cloud models without the company, or whether a reply can follow a schema.

## Decision

**The app SDK has a link, `createGezelLink`.** It is off, connecting, connected
or away, and gives a reason for each kind of away. Only `connect()`, which the
app calls from the person's click, can raise a prompt. Everything else uses the
saved permission and otherwise says that Gezel is away. It looks again at most
every ten seconds, so an app may ask at every request.

**`createLinkedEmbedding` makes one set of models out of the link and the app's
own engines.** The place is chosen for each request, by the id of the model.
Gezel gets it if Gezel has the model with a large enough window. The app's own
engines get the rest, and start only when they are needed. The same id means
the same model in both, so an app stores one choice.

**A request can move, a turn cannot.** If Gezel closes before it answers, the
request is put again, to a Gezel that came back or to the app's engines. A turn
that began has run the app's tools, so its failure goes to the app. A cloud
model never becomes another model: without Gezel it fails with `gezel_away`, and
the app decides, since only the app knows what the person agreed to. An app that
must not move work unseen sets `staysInGezel`: then a model on this computer that
Gezel was running fails the same way, until the app prepares it again.

**Memory needs no new protocol.** Gezel and the app's engines already share a
ledger of memory, or the machine's engine. The link adds that a model that
Gezel has loaded is not loaded a second time.

**The app kit has the checkbox, `GezelLinkSetting`.** Like the engine pill, it
needs no provider, only a state.

**Requests to cloud models follow each API.** `/v1` writes the names that the
Responses API has. A JSON schema is enforced by OpenAI and Anthropic models that
can, and refused with a clear error where the model ended without one.
`/v1/models` names the company, and says which models can.

## Alternatives considered

- **Let `connectOrHost` switch.** Its callers rely on one connection with one
  mode, and on projects and chats that live in one place.
- **Keep keys in the app.** Then each app asks for each key again, and stores it.
- **Send downloads to Gezel too.** Its downloads belong to the person, and an app
  cannot stop or remove them. The app's engines can already read Gezel's models.

## Consequences

- An app with the `openai` scope can spend the person's money through their
  keys. It always could. Gezel's prompt now says so. A scope of its own for
  cloud models would be better, but would break connected apps, so it is open.
- Apps have to handle `gezel_away`, and must tell the person where a model runs.
- Gezel has no tool loop for cloud models, so turns on them are refused.
