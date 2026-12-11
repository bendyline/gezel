# Model servers

A model server is an OpenAI-compatible server the person adds by address:
LM Studio, vLLM, llama.cpp's server, or a gateway in front of one, on this
computer or elsewhere on their network. Gezel keeps the conversation, the
prompt and the tools; only the forward pass runs on the server. Decision and
rejected alternatives: [ADR 0038](decisions/0038-model-servers.md).

## Shape

| Piece | Where |
|---|---|
| Provider name `openai-compatible`; model ids `<serverId>/<modelId>` | core [schemas/gezel.ts](../packages/core/src/schemas/gezel.ts), [model-servers.ts](../packages/core/src/model-servers.ts) |
| `config.modelServers` | core [schemas/model-servers.ts](../packages/core/src/schemas/model-servers.ts) |
| Wire profiles | core [local-loop/wire-profile.ts](../packages/core/src/local-loop/wire-profile.ts) |
| Flavors, connection, provider, fetch, certificate reader | inference [providers/openai-compatible/](../packages/inference/src/providers/openai-compatible/) |
| Registry (the only writer), Test | service [providers/openai-compatible/](../packages/service/src/providers/openai-compatible/) |
| Routes `/api/model-servers` | service [http/routes/model-servers.ts](../packages/service/src/http/routes/model-servers.ts) |
| Settings → Model servers | ui [views/ModelServersSettings.tsx](../packages/ui/src/views/ModelServersSettings.tsx) |

`ChatManager` resolves the provider beside `remote`: `ensureProviderForSession`,
`getProviderForModel` (which one-shots use) and `listModelsForProvider` ask the
registry. `ensureProvider` refuses the name, since there is no singleton.

## Model ids

`<serverId>/<modelId>`, split on the first slash; the rest is the server's own
id verbatim (`ghost/ghost-local/qwen3.8:27b`). The server id is made from the
name when the server is added (`^[a-z0-9][a-z0-9-]{0,31}$`) and never changes;
the name is a label. A catalog lookup tries the whole id, then the text after
the last slash, so a server's `qwen3.8:27b` finds its catalog entry by Ollama
tag and gets its tuning and behaviors.

When neither matches, the model borrows the settings of the catalog entry for
the same model by name (`resolveSettingsCatalogEntry` in inference
`catalog-model-config.ts`, `findSettingsDonorByName` in core
`model-import/manifest.ts`). Both names are reduced to the model: last path
segment, lowercased, `:` and `_` read as `-`, and build endings such as
`-gguf`, `-fp8`, `-awq`, `-4bit` or `-q4_k_m` dropped. Size and variant stay,
so `Qwen/Qwen4-35B-A3B` gets `qwen4-35b-a3b-q4`'s sampling, reply cap and
reasoning setup, while `Qwen4-Coder-35B-A3B` or `Qwen4-14B` get nothing. Two
entries from different upstream repos that share a name, or entries for
different sizes, lend nothing. Only this provider borrows by name, and never
engine launch settings. Before this, an id the catalog did not spell exactly
ran with no settings at all: no sampling, no reply cap, no thinking setup.

Builds of one model do not always share settings: in Gilde 0.3.18 Qwen 3.8
27B's Q4 runs at low reasoning effort with a measured task strategy, its Q8 at
xhigh and its other builds at medium. So the build the name states wins
(`modelBuildBits`: `Q8_0`, `FP8` and `8bit` are 8 bits), else the Q4, the
standard build the catalog measures; before this the alphabetically first
build lent its settings, which gave `qwen3.8:27b` the 1-bit build's.

Settings → Model servers says under each model which entry it borrows from,
or that Gezel has none and the server's defaults decide its sampling and how
long a reply may be (`modelSettingsFrom` on the server view). A session on a
model that matches nothing says so once per daemon ("Gezel has no settings
for …").

Removing a server deletes its key, clears `defaultModel['openai-compatible']`
when it named that server, and drops its `modelTuning` entries. A gezel still
pinned to it gets "The model server … is no longer set up".

## The address

`baseUrl` is the API root as the OpenAI SDK takes it (`http://host:1234/v1`,
or whatever path the server uses: the test device answers under
`/v1/openai`). Gezel appends `/models` and `/chat/completions`. Credentials in
the address are refused, and so is an address that resolves to cloud instance
metadata or link-local. Loopback is allowed: LM Studio on this computer is the
common case.

## Flavors

A flavor is data: the wire profile its chat requests use, what its model list
reports, whether it is a gateway to hosted models, and whether it refuses an
oversized prompt before processing it.

| Flavor | Sends | Context window from | Finding the size by Test |
|---|---|---|---|
| `generic` | only the public API's fields (an allow-list applied where the body is serialized) | `max_model_len`, when listed | not offered |
| `llama-cpp` | llama.cpp's samplers, `cache_prompt`, `timings_per_token` | Test, or a refusal | offered: refuses before processing |
| `lm-studio` | the public fields plus `top_k`, `repeat_penalty` | `/api/v1/models` (0.4+), else `/api/v0/models` (0.3.6+) `loaded_context_length` | not offered: its default trims a long prompt instead of refusing it |
| `vllm` | the public fields plus `top_k`, `min_p`, `repetition_penalty`, `chat_template_kwargs`, `thinking_token_budget` | `max_model_len` in its model list | offered: refuses before processing |

A session's reasoning effort reaches a server model two ways. When the model
has a catalog entry, the resolved tuning writes it onto the template's depth
variable (`reasoning_effort`, `reasoning_strength`) as the nearest level the
entry lists in `reasoning.effortLevels`, turning `enable_thinking` off for a
level that means none; `llama-cpp` and `vllm` send it in
`chat_template_kwargs` (`withReasoningEffort` in core `tuning-resolve.ts`).
Where the request carries no depth variable (no catalog entry, or a flavor
that does not send `chat_template_kwargs`), a flavor whose tuning map writes
OpenAI's top-level `reasoning_effort` (`generic`, `lm-studio`, `vllm`) gets
the effort there,
clamped to `low`, `medium` or `high` (the session's `openai` effort shape);
`llama-cpp` has no such field and sends nothing.

Every flavor reads reasoning from `reasoning_content` and `reasoning` (vLLM
renamed it in v0.11.1; LM Studio uses either) and cached tokens from
`usage.prompt_tokens_details`. A vLLM started without tool calling refuses
every request that carries tools; Gezel answers with how to start it
(`--enable-auto-tool-choice` and a `--tool-call-parser`).

`llama-cpp` was measured against a running server; `lm-studio` and `vllm`
were written from their docs and source (LM Studio's developer docs and
changelog, vLLM v0.34.0) on 2026-12-06 and are not yet measured. Adding a
flavor is a table entry in `flavors.ts` plus a fixture in
`__fixtures__/<flavor>/`; a test fails without one, and the fixtures' README
says which are recordings. Gezel's own engines pass no profile and get
`LLAMA_SERVER_WIRE_PROFILE`, which is what they sent before profiles existed;
`wire-shapes-golden.test.ts` pins it.

## Test

Staged, stopping at the first failure with a plain sentence, every request to
the configured origin only. The result is stored on the server (`probe`).

1. **Reach and certificate.** A self-signed certificate is read without being
   trusted, and shown with its fingerprint; nothing, the key included, is
   sent until the person confirms it.
2. **API root.** `GET {root}/models`. A 404 on an address with no path tries
   `/v1` and offers the corrected address.
3. **Key.** Refused, accepted, or not needed.
4. **Models.**
5. **Server type.** Suggested from llama.cpp's build fingerprint or
   `timings`, `owned_by`, or vLLM's `max_model_len`.

Two more stages run a model, so they run only when pressed, per model, on a
saved server, under the same security level as a turn:

6. **A short reply.** One streamed request with one tool: whether the model
   calls it through tool calling or writes it as text, which field carries its
   reasoning, whether token counts and reused prompt tokens are reported, and
   how long the first token took (a slow first token is usually the server
   loading the model).
7. **Find context size.** One prompt of 300,000 words with `max_tokens: 1`;
   the window is read from the refusal and saved for the model
   (`contextWindowSource: 'test'`). A server that starts on the prompt
   instead is hung up on at once. Offered only for flavors that refuse before
   processing (`refusesOversizedPrompt`), never where the prompt could be
   trimmed or billed.

## Context window

Per model, in order: what the person set; what the server reported (its model
list, or Test); what the server's own refusal of a longer prompt stated; else
16,384, shown as assumed. A refusal replaces any larger value, the person's
included, because the server enforces its own window; it is saved with
`contextWindowSource: 'overflow'`. The refusal is recognized in three shapes:
llama-server's (`exceed_context_size_error` with or without its counts), and
OpenAI's "maximum context length is N tokens … requested M tokens", and vLLM's
"… your prompt contains M input tokens" (and, up to v0.14, "your request has
M input tokens").

## Images

Per model, in order: what the person set (`models[<id>].images`, from the
checkbox in Settings or `gezel run --images` / `--no-images`); what the
server's model list says (`architecture.input_modalities` on each entry, which
llama-server reports: `["text"]` without its vision projector, with `"image"`
once started with `--mmproj`); else off, because a text model sent an image
fails the whole request. `ModelServerConnection.imagesFor` is the one reader.
The answer decides `visionEnabled` when the session is built (the provider
reads the model list first), and the session reports it as
`supportsImageInput`, which the chat layer's image plan reads (`VISION_NATIVE`
is `per-model`). So pasted images and `read_image_as_base64` reach the model
as `image_url` parts, and a model that cannot take them gets the local reader's
description instead. Test records the models the list says take images
(`probe.imageModelIds`) for Settings to show.

`read_image_as_base64` is one of the ordinary workspace read tools, so any gezel
that reads the folder can look at a picture in it, and `read_file` on a PNG,
JPEG, GIF, WebP or BMP names it. A session whose model cannot take images never
sees it: the provider withholds it from the roster and from the tool server's
authorized list (`withoutImageInspection` in
[tool-executor.ts](../packages/inference/src/providers/tool-executor.ts)), and
`read_file` then says only that the file is not text. The same holds for
llama.cpp without a projector and a text-only MLX model. Before this, a Builder
on Qwen4 with its projector loaded had no picture reader at all, and
`read_file` told it a chess board's bytes carried nothing it could use
(Terminal-Bench chess-best-move, 2026-12-08).

A per-model change merges field by field: a `null` field clears that field,
a `null` model removes all its settings, so clearing the context size keeps an
images choice.

## Keys and certificates

- The key is in the secret store as `{ kind: 'modelServer', serverId }`,
  never in config, never in a response (`hasKey` only), and included in
  outbound secret screening.
- It is sent as `Authorization: Bearer <key>` only to the configured origin;
  any other origin's request has the header removed. Redirects are refused.
- Changing the address to another origin needs the key again (or cleared),
  and clears the confirmed certificate, the last Test and the restriction
  choice.
- A confirmed self-signed certificate is pinned through `createPinnedFetch`:
  only it is trusted for that server, with no hostname check. A different one
  fails as "presented a different certificate".

## Privacy and the security level

"Restrict personal or cloud data from being sent to this server" is the one
rule for what a server may be shown. Unset, it follows the address: off for an
address on this computer, on otherwise. The person's choice wins; a change of
origin clears it. Restricted, the server is a cloud
model to every rule that keeps data here; unrestricted, it is this computer.
Read it through `modelServerRestrictsPersonalData`, never the field.

The security level is separate: at the strictest level, only a server on this
computer is usable, whatever the switch says
(`ModelServerRegistry.allowedByPolicy`).

## Turn behavior

The name is not in `LOCAL_PROVIDER_NAMES`, so every check that has not been
considered treats a model server as cloud. `usesLocalTurnLoop` opts it into
what Gezel's own transcript needs: the prompt is rebuilt from the local
history, compaction before and during a turn, the long turn limit, throttled
memory extraction, local prompt style and tool-call idiom, and size tiers
(an unsized model is `small`, not `tiny`). It runs stepwise under `auto`.
Images follow the per-model rule above.

## Routes

All first-party only (`requireFirstParty`; session and harness tokens are
denied by `route-authority.json`). `PUT /api/config` refuses `modelServers`.

| Route | |
|---|---|
| `GET /api/model-servers` | servers (no key, no PEM) and the flavor list |
| `POST /api/model-servers` | add |
| `PUT /api/model-servers/:id` | change; `apiKey: null` clears the key, `restrictPersonalData: null` returns the switch to its default, `confirmCertificate` stores a certificate read again from the server |
| `DELETE /api/model-servers/:id` | remove |
| `POST /api/model-servers/test` | Test an address before saving; the key in the body is used once |
| `POST /api/model-servers/:id/test` | Test a saved server and store the result |

## From the command line

`gezel run --server <url> --model <id>` ([run-model.ts](../packages/cli/src/run-model.ts))
adds the server through the same routes, named after the address's host, or
reuses the one already at that address, updating its key from
`GEZEL_SERVER_KEY`, the model's window from `--context-window`
(`contextWindowSource: 'person'`) and whether it takes images from
`--images` / `--no-images`. The run's session is then created with
`model: 'openai-compatible:<serverId>/<id>'`, which pins it as a *chosen*
model (`ChatSession.modelSource: 'chosen'`): the gezel's own model, the
default and the reachability fallback do not move it. Setting `model`,
`reasoningEffort` or `recordTrajectory` on `POST /api/sessions` is owner-only.
This is how a benchmark harness points Gezel at its metered endpoint; the
Harbor adapter is [evals/harbor/](../evals/harbor/).

## Not built

Phones; falling back to the on-device engine when a server is unreachable
(the turn fails with "Can't reach the model server …"); the Efficiency
route; the public `/v1` facade; queue meter rows and engine speed stats.
