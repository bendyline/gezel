# 0038 — Model servers: OpenAI-compatible servers a person adds by address

Status: Accepted (2026-12).
Contract: [model-servers.md](../model-servers.md).

## Context

People run models on their own hardware with LM Studio, vLLM, llama.cpp's
server, or a gateway in front of one, often on a desktop or a GPU box
elsewhere on their network. Gezel could reach Ollama and paired Gezel
servers, and its own engines could be pointed at another address through
three unlisted settings (`llamaCppBaseUrl`, `mlxBaseUrl`, `ds4BaseUrl`) that
take no key and treat any address as this computer. Nothing let a person add
such a server, give it a key, and run gezels on it.

The turn loop Gezel runs for its own llama.cpp engine already speaks OpenAI
Chat Completions with native tool calls, streaming and Gezel's tool executor;
what differed between servers was a handful of request fields, the API's
path, how reasoning and cached tokens are reported, and how a server says a
prompt is too long.

## Decision

1. **One provider name, `openai-compatible`, fronts every server.** The
   model id is `<serverId>/<modelId>`, split on the first slash; the rest is
   the server's own id verbatim. The server id is made from the name once and
   never changes, so renaming a server breaks nothing.
2. **The session gains a wire profile, not branches.** `ChatWireProfile`
   (core `local-loop/wire-profile.ts`) says which tuning fields a server
   takes, which llama.cpp extras to send, where reasoning and cached tokens
   arrive, the chat path, and which top-level fields may go on the wire. Kinds
   of server ("flavors": generic, llama.cpp, LM Studio, vLLM) are table
   entries of these. Gezel's own engines pass none and send exactly what they
   sent before, pinned by the service's wire-shapes golden.
3. **Each server has its own connection, outside the provider cache.** A
   queue per server, a per-model provider view (the context window is per
   model), and a rebuild when anything it was built from changes; sessions on
   the old one rebind on their next send, as paired servers do.
4. **Privacy is a per-server switch, defaulting by address.** "Restrict
   personal or cloud data from being sent to this server" is off for a
   server on this computer and on for any other address. Restricted, the
   server is treated as a cloud model by every kept-local, camera, photo
   location, private memory and night-work rule; unrestricted, as this
   computer. Only the person can change it, each change is a history event,
   and moving the server to another origin returns it to the default.
5. **The strictest security level goes by address, whatever the switch
   says.** A server on this computer stays usable; any other is refused.
6. **The key is a bearer token sent only to the configured origin.** It
   lives in the secret store under its own kind (no credential name a grant
   can spell resolves to it), is never returned, is screened in outbound
   tool calls, must be entered again when the address moves to another
   origin, and is never sent after a redirect, which is refused.
7. **A self-signed certificate is pinned, after the person checks it.** Test
   reads the certificate without trusting it and without sending anything,
   shows its fingerprint, and only a confirmed certificate is trusted for
   that server from then on (no hostname check, since such certificates
   rarely name the host). A different certificate fails plainly.
8. **Test finds out what a server supports, in stages, and keeps the
   answer.** Reach and certificate, API root (offering `/v1` when the bare
   address has no model list), key, models, server type. The result is stored
   on the server. A model's context window comes from the person, the
   server, Test, or the server's own refusal of a longer prompt, and is
   otherwise a deliberately small 16,384.

## Alternatives rejected

- **Reuse the OpenAI provider with a base URL.** It speaks the Responses API,
  which these servers do not, and runs none of Gezel's local-loop recovery.
- **One provider instance holding every server.** Queue status, the context
  window and disposal all read one value per provider instance.
- **Count a LAN server as this computer by default.** It is not; a missed
  privacy site would then leak toward the network. Not adding the name to
  `LOCAL_PROVIDER_NAMES` makes every unconsidered site fail toward private.
- **Trust any certificate on the local network.** Anyone on that network
  could then receive the key.

## Consequences

- A person can run gezels on any OpenAI-compatible server, with Gezel's
  tools, memory, compaction and tasks.
- Gezel's own engines are unchanged on the wire.
- A new kind of server is a flavor entry with a recorded fixture of a real
  reply, not new session code.
- Not yet: phones, falling back to the on-device engine when a server is
  unreachable, images, the Efficiency route, the public `/v1` facade, queue
  meter rows.
