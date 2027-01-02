# OpenRouter

One OpenRouter account reaches hundreds of hosted models. Gezel keeps the
conversation, the prompt and the tools; only the forward pass runs elsewhere.
Decision and rejected alternatives: [ADR 0051](decisions/0051-openrouter.md).
What people read: [Use Gezel with OpenRouter](handboek/technical/openrouter.md).

## Shape

| Piece | Where |
|---|---|
| Provider name `openrouter`; model ids exactly as OpenRouter writes them | core [schemas/gezel.ts](../packages/core/src/schemas/gezel.ts) |
| `config.openrouter`, status, sign-in and error schemas | core [schemas/openrouter.ts](../packages/core/src/schemas/openrouter.ts) |
| Wire profile, joined reasoning, cost per turn | core [local-loop/](../packages/core/src/local-loop/) `wire-profile.ts`, `reasoning-details.ts`, `billed-usage.ts` |
| Connection, provider view per model, model list, key status, sign-in, errors | service [providers/openrouter/](../packages/service/src/providers/openrouter/) |
| Pictures, speech, transcription | service `providers/image/openrouter-image.ts`, `providers/audio/openrouter-tts.ts`, `openrouter-stt.ts` |
| Routes `/api/openrouter` | service [http/routes/openrouter.ts](../packages/service/src/http/routes/openrouter.ts) |
| Settings → OpenRouter | ui [views/OpenRouterSettings.tsx](../packages/ui/src/views/OpenRouterSettings.tsx) |

`ChatManager` caches one `OpenRouterProvider` and asks it for a view per model
(`forModel`), because the context window belongs to the model. All views share
one `OpenRouterConnection`: the queue, the key and the model list.

A model id such as `openai/gpt-6.1-sol` looks like a provider and a model.
Write a qualified id as `openrouter:openai/gpt-6.1-sol`.

## Requests

`prepareOpenRouterBody` makes the last changes to a chat request:

1. The person's reasoning effort goes in OpenRouter's one `reasoning` field.
2. Fields the model does not list are dropped, and `max_tokens` is capped at
   what the model gives.
3. `require_parameters: true` is set. Without it, a company that cannot do tool
   calling may serve the request and ignore the tools. With it, one field the
   model does not take leaves nobody able to serve the request, so the trim
   comes first.
4. The privacy choices are added (below).
5. `session_id` is a random id made each time a conversation is opened. It
   keeps the conversation on the servers that have its prefix cached.
6. Claude caches only when asked, so its requests carry `cache_control` twice:
   once for the whole request, which covers the conversation so far, and once on
   the first system message, which covers the system prompt and the tools before
   it. Without the second, every new conversation pays full price for both. For
   the Meester that was about $0.08 on Sonnet.

**Reasoning goes back unchanged.** Claude signs its thinking, Gemini signs its
calls and GPT encrypts its reasoning. Each gets its own `reasoning_details`
back exactly as sent, for as long as the conversation stays open. They are never
saved, so they are gone after a model change or a restart.

**The working window is 256,000 tokens** (`OPENROUTER_WORKING_WINDOW`), however
much the model takes. Every tool round pays for the whole conversation again,
and some models charge double past 272,000.

**Model size.** A model the catalog knows uses its catalog size; one whose id
says its size uses that; anything else counts as `cloud`. Without the last rule
GPT and Claude would get the prompts and tools of a small local model.

## Attribution

`openRouterAttribution()` is the only source of the headers that name Gezel:
`HTTP-Referer: https://gezel.com`, the title, and two categories. The referer is
the app's identity on OpenRouter, so it must never change.

Only released builds send them. An unstamped checkout has version `0.0.0` and
sends none, so development, tests and evals never count as use of Gezel.
Nothing about the person, project or computer goes in a header or a label.

## Signing in

OAuth with PKCE ([sign-in.ts](../packages/service/src/providers/openrouter/sign-in.ts)):

- **From the desktop app,** Electron listens on `http://localhost:<port>` and
  OpenRouter returns there. `state` must match, and only a loopback return
  address is accepted. Each attempt has a port of its own, so an OpenRouter page
  left over from an earlier one cannot come back. Settings therefore shows the
  address, keeps one attempt at a time (`beginOpenRouterSignIn`, and `only` in
  [oauth-returns.ts](../packages/app/src/oauth-returns.ts)), and does not end it
  when the person leaves the screen. The port closes after 30 minutes, which is
  also how long the daemon keeps the attempt.
- **Without the desktop app,** no return address is sent, OpenRouter shows the
  code, and the person pastes it.

The service exchanges the code and stores the key as the provider credential
`openrouterApiKey`, pinned to `https://openrouter.ai`. The key never reaches a
page or a response. A pasted key is checked with OpenRouter before it is saved.
A key OpenRouter has just issued is saved first and checked after
(`keepIssuedKey`): its code is spent and OpenRouter shows a key once, so a
connection lost during the check would leave a live key nobody has. Settings then
shows the account as connected, with the reason its figures are missing.

The window keeps why the last sign-in failed (`useOpenRouterSignInFailure`)
until another one starts or a pasted key is saved, because the person has often
left Settings by the time the browser comes back.

Then the person is asked once: free models or credits
(`POST /api/openrouter/start`). The answer picks the first recommended model
their key can use. It becomes the default provider only when the current
default cannot answer.

All routes are first-party only, and no gezel, app or harness token may read or
change anything here. OpenRouter is also left out of `/v1` and the Ollama tags,
so another app's request never spends the person's credit.

## Privacy

Every chat, picture and audio request carries `data_collection: "deny"`, which
skips companies that train on what they receive. The one exception is a free
model while `allowTrainingOnFreeModels` is on. Only the person turns that on,
under Privacy; **Start free** does not. `zeroDataRetention` adds `zdr`.

At a security level without external chat, `assertOpenRouterAllowed` refuses
everything: chat at the provider gate, pictures and audio per request, and the
account's own figures. OpenRouter counts as cloud for
[kept-local data](kept-local-data.md). Speech and transcription ask
`speechStaysHere` before each request, and use the engine on this computer when

- the conversation or the file holds kept-local data,
- the file is a camera's, or
- the caller is neither the person nor a gezel.

If that check fails, the answer is to stay here. Background transcription,
cameras and lookouts never ask for a hosted engine.

## Money

- **Per reply.** `usage.cost` is added up over the tool rounds of a turn
  (`BilledUsage`), then stored as `costUsd` on the message (`TurnCosts`). Only
  providers that report dollars are in `DOLLAR_COSTS`: Copilot's `cost` counts
  premium requests and must never be shown as money.
- **A reply that is cut off** is still charged, but never gets to say how much.
  The turn loop notes each accepted request's `x-generation-id` and, for those
  without a usage chunk, asks `/generation` once the turn has ended. OpenRouter
  lists it some 5 to 15 seconds later. The cost arrives as usage with `lateFor` set,
  and `ChatManager` adds it to the saved reply. Stopping Gezel in those seconds
  loses it.
- **The key.** `OpenRouterAccount` reads `/key` at most once a minute. A
  spending limit, or the day's free requests, is reported as a quota bucket;
  the header meter and the night gate read it.
- **Night work.** With no limit on the key, paid night work is held (`no-limit`)
  until the key has one or the person allows it. This does not depend on the
  quota reserve settings. Tasks and the night index sweep ask the same
  `NightShiftQuotaGate`; the sweep names the model it is about to use, so a
  free one runs while the crew is on paid models. Background one-shots (memory
  extraction, summaries, the Meester status) do not ask it.
- **Free models** save up memory extraction, as slow local models do, because
  the account has a fixed number of free requests a day.

## Errors

`describeOpenRouterFailure` turns each failure into a message that says what
happened and what to do, with a `kind`. The fetch retries only `busy` and
`unavailable`, at most twice, and only when the wait is 15 seconds or less.
Failures that need the person (`openRouterErrorNeedsPerson`: refused key, no
credit, a limit, a block) pause a task at once instead of using its retries.

A failure can also arrive inside a stream that began with a 200. It goes
through the same function.

A prompt over the model's window is not one of these. The fetch hands that
answer to the turn loop, which shortens the conversation and asks again
(`tryParseContextOverflow`).

## Checking against the real service

`scripts/check-openrouter.mjs` asks OpenRouter what its documentation leaves
open, for a few cents, with a key from `OPENROUTER_API_KEY` or `--sign-in`:

- whether a key made through a `localhost` sign-in credits the app's address;
- whether Claude, Gemini, GPT and an open model take their reasoning back;
- whether pictures and audio are credited too;
- the sample rate of raw speech (Gezel assumes 24 kHz mono).

It uses a throwaway app address that is hidden from OpenRouter's public pages.
The first request from an address creates its page, so never run a check under
`https://gezel.com`.

Tests run against
[testing/fake-openrouter.ts](../packages/service/src/providers/openrouter/testing/fake-openrouter.ts),
written from OpenRouter's documentation and from what the live service sent on
2027-01-01. When the script finds a difference, change the fake first.

## Suggested models

`RECOMMENDED_PAID_MODELS` and `RECOMMENDED_FREE_MODELS` in
[models.ts](../packages/service/src/providers/openrouter/models.ts). The first
one a key can use is the default. The ids were checked against OpenRouter's list
on 2026-12-29; free models come and go, so check them again before a release.
A free model served only by companies that train goes in
`NEEDS_TRAINING_ALLOWED`, which keeps it from being the default for someone who
has not allowed that.
