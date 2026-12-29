# 0051 — OpenRouter is a provider of its own

Status: Accepted (2026-12).

## Context

Many people have a computer that cannot run a strong local model, and no
account with a model company. OpenRouter gives them hundreds of hosted models,
some free, through one sign-in with a spending limit that OpenRouter enforces.
It also lists the apps that work with it, which needs a public guide, the
person's own key, and requests that name the app.

Gezel had two places it could have gone:

- **A model server entry** ([0038](0038-model-servers.md)). The connection would
  work. But a model server is an address the person runs, so the page asks for
  an address and a server type, lists every model as a row to test, and treats
  an unknown model as a small one. Sign-in, spending and privacy have no place
  there.
- **The OpenAI provider with another address.** It uses the Responses API and
  OpenAI's own state. 0038 already refused to give it another address.

## Decision

`openrouter` is a provider name beside `openai` and `anthropic`, with its own
Settings page. Inside, it runs on Gezel's turn loop with a wire profile, the
same machinery model servers use.

- **It is a cloud provider everywhere a check asks where data goes.** It is not
  in `LOCAL_PROVIDER_NAMES`. `usesLocalTurnLoop` includes it, for Gezel's own
  transcript and compaction. The delays that exist because local engines are
  slow ask `isSlowTurnProvider`, which does not.
- **Only released builds name Gezel to OpenRouter.** The public page should
  count people, not our tests.
- **Training is refused by default.** OpenRouter's own default lets any company
  serve a request. Gezel asks for companies that do not train on it, and the
  person can allow the others for free models only.
- **Night work needs a limit.** An unattended task on a key without one could
  spend all of the person's credit.
- **Other apps never reach it.** It is left out of `/v1` and the Ollama tags.
  Those apps would see several hundred models, spend the person's credit, and
  be counted as use of Gezel.
- **Pictures, speech and transcription are separate choices,** each local until
  the person changes it. Signing in for chat sends no recording anywhere.

## Consequences

- About thirty lists name the providers, and a missing name fails quietly: one
  of them turned an unknown provider into Copilot. `provider-lists.test.ts` now
  finds files that name the other cloud providers and not this one.
- OpenRouter's list of what a model takes decides what Gezel sends. When that
  list is wrong, a request is refused instead of served without tools.
- Suggested models need checking now and then, since free ones come and go.
- What the documentation leaves open is checked with a real key by a script,
  not by the test suite, so a change on OpenRouter's side shows up only when
  someone runs it.
