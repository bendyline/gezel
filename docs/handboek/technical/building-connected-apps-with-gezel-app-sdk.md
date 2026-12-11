---
id: building-connected-apps-with-gezel-app-sdk
title: Building connected apps with gezel-app-sdk
order: 10
summary: Discover Gezel, ask for user consent, and use local models or product APIs from another app.
subcategory:
  id: developer
  title: Developer
  order: 3
---

# Building connected apps with gezel-app-sdk

`@bendyline/gezel-app-sdk` is for software that runs *beside* Gezel. It lets a desktop or Node application discover the logged-in user's daemon, trust its loopback TLS certificate, ask the user for a scoped connection, remember the issued token securely, and use OpenAI-shaped model APIs.

This differs from `@bendyline/gezel-sdk`, whose scripts run *inside* Gezel's sandbox. A connected app owns its own interface and process. Gezel owns model discovery and downloads, consent, revocation, and the local inference service.

If the experience should live inside a Gezel project as a custom crew, dashboard, craftbooks, scripts, and data, see [Building AI Apps inside Gezel](building-ai-apps-inside-gezel.md) instead.

The [Integrations](../conceptual/connected-apps.md) article explains what the user sees. This article covers the developer side.

For a worked editor integration, see [How DocBlocks uses Gezel for text AI](docblocks-text-ai-with-gezel.md), including private inference hosting, streamed drafts, reference knowledge, and opportunities to simplify the SDK boundary.

This article teaches the SDK. For what is promised rather than how to use it — which exports are stable, what cancellation guarantees, and what a store build must do differently — see the [App SDK surface](https://github.com/bendyline/gezel/blob/main/docs/app-sdk-surface.md) contract.

## Quick start with curl

You don't need the SDK to try Gezel's models. Any program that speaks the OpenAI chat API can reach them over plain HTTP, in three steps.

**1. Install the command line and download a model that fits this computer.** Skip this step if Gezel is already set up here.

```bash
npm install -g @bendyline/gezel-cli
gezel run --download "Say hello"
```

**2. Open the plain-HTTP port.**

```bash
gezel integrations ollama on
```

This is the port Ollama uses, `11434`, so tools that look for Ollama find Gezel too. It takes no key. While it is on, any program on this computer can use your models without asking, which is why it stays off until you turn it on. In the desktop app the same switch is **Settings → Integrations → Ollama**. Gezel leaves the port alone when Ollama itself is running.

**3. Ask.**

```bash
curl http://127.0.0.1:11434/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gezel",
    "reasoning_effort": "none",
    "messages": [{"role": "user", "content": "Say hello in five words."}]
  }'
```

The reply comes from your Meester, the first crew member you meet in Gezel, on the model your chats use. Gezel answers any model name it does not know that way, so code written for another OpenAI-style service runs without a change to its model name. `"reasoning_effort": "none"` skips the model's thinking step, which is what you want for a quick reply.

In PowerShell, send the same request with `Invoke-RestMethod`:

```powershell
$body = '{"model":"gezel","reasoning_effort":"none","messages":[{"role":"user","content":"Say hello in five words."}]}'
(Invoke-RestMethod http://127.0.0.1:11434/v1/chat/completions -Method Post -ContentType 'application/json' -Body $body).choices[0].message.content
```

### Choose who answers

```bash
curl http://127.0.0.1:11434/v1/models
```

The list holds your crew, as `gezel:<role>-<name>`, and the models in Gezel's catalog, as `<engine>:<model>`. A crew member answers in character on its own tuned model. A model answers plainly, and only one whose `availability` is `available` is downloaded and ready; the others need a download first. On an Apple-silicon Mac the engine is `mlx`, and elsewhere it is `llama-cpp`, for example `llama-cpp:qwen3.5-9b-q4`.

### Use an OpenAI client

Point the client at the same address. The port takes no key, but most clients insist on a value.

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:11434/v1", api_key="not-needed")

reply = client.chat.completions.create(
    model="gezel",
    reasoning_effort="none",
    messages=[{"role": "user", "content": "Say hello in five words."}],
)
print(reply.choices[0].message.content)
```

```js
import OpenAI from 'openai';

const client = new OpenAI({ baseURL: 'http://127.0.0.1:11434/v1', apiKey: 'not-needed' });

const reply = await client.chat.completions.create({
  model: 'gezel',
  reasoning_effort: 'none',
  messages: [{ role: 'user', content: 'Say hello in five words.' }],
});
console.log(reply.choices[0].message.content);
```

### When you ship an app

The open port is for trying things out and for tools that only know Ollama. An app other people install should connect with a key of its own, so the person can see it in **Settings → Integrations** and revoke it:

- `gezel integrations token create my-app` makes a key and prints the address to use it with. `gezel integrations address` prints every address at any time.
- Outside a container that address is served with Gezel's own certificate, which a program has to trust or skip checking. The SDK below does that for you, along with asking the person for consent and keeping the key.
- A [Gezel container](gezel-in-docker.md) answers keyed requests over plain HTTP at `http://localhost:6230/v1`.

## Install and connect

The Node entry requires Node.js 24 or newer:

```bash
npm install @bendyline/gezel-app-sdk
```

The normal third-party flow is: detect Gezel, request the narrowest scope, let the user approve in the desktop app, and store the resulting token in the operating system's credential store.

```ts
import { connect, detectGezel } from '@bendyline/gezel-app-sdk';

// Demo only: this lasts for one process. Replace it with Keychain,
// Credential Manager, libsecret, or your existing secure credential vault.
const demoTokens = new Map<string, string>();
const tokenStorage = {
  load: (appId: string) => demoTokens.get(appId) ?? null,
  save: (appId: string, token: string) => demoTokens.set(appId, token),
  delete: (appId: string) => demoTokens.delete(appId),
};

const status = await detectGezel();
if (!status.running) {
  throw new Error('Start Gezel, then connect this app again.');
}

const app = await connect({
  appId: 'acme.notes',
  appName: 'Acme Notes',
  scopes: ['openai'],
  tokenStorage,
});

const available = await app.models();
const model = available.data[0];
if (!model) throw new Error('No Gezel models are available.');

const stream = await app.chat({
  model: model.id,
  messages: [{ role: 'user', content: 'Give this note a short title.' }],
  stream: true,
});

for await (const chunk of stream) {
  process.stdout.write(chunk.choices[0]?.delta?.content ?? '');
}
```

The in-memory map keeps the quickstart self-contained, but a real application must replace it with secure operating-system storage; do not save the token in source code, a project file, or plain-text preferences. `connect()` verifies a stored token still has the requested scopes. If it was revoked or is too narrow, the SDK discards it and starts a fresh visible consent flow.

Call `app.models()` rather than hardcoding a model id. The response is the authoritative list available to this connection and can include both raw models and eligible crew members. Selecting a crew member gives the caller that crew member's character and tuned model, while your app keeps ownership of its interface and conversation loop.

## Consent and scopes

Every connection has a stable `appId`, a user-visible name, and one or more scopes. The user can review and revoke it under **Settings → Integrations**.

| Scope | Use it for | Approval |
| --- | --- | --- |
| `openai` | Model listing, chat, embeddings, and ensuring a local model is present | Click approval by default |
| `product` | The ordinary Gezel product API through `@bendyline/gezel-client` | Approval plus a requester-visible verification code |
| `remote-inference` | Gezel's paired-device inference surface | Click approval by default |
| `knowledge` | Searching the knowledge catalogs installed in Gezel | Approval plus a requester-visible verification code |
| `images` | Generating images on this computer and downloading image models (`app.images`) | Approval plus a requester-visible verification code |

An app that is already connected adds a scope without disconnecting: `app.requestScopes({ appId, appName, scopes: [...held, 'images'], onVerificationCode })` asks for the wider grant while the current token keeps working, then switches the client to the new token. Ask for `images` only from an explicit action, such as an "Allow image generation" button, and only when `app.images.support()` reports that this Gezel serves it; an older Gezel answers `images_unsupported` before anything changes.

Third-party applications should not request the first-party `cli` scope or call `authorizeLocalOwner()`. Those surfaces are reserved for Gezel's own command line and same-user clients. Ask for `product` only when the application truly needs projects, tasks, crew, or other product state; add `openai` only if that same application also performs inference.

Stateful scopes require `onVerificationCode`. Show the code in the requesting application so the user can type it into Gezel's approval dialog:

```ts
import { authorizeLocal } from '@bendyline/gezel-app-sdk';

const authorized = await authorizeLocal({
  appId: 'acme.editor',
  appName: 'Acme Editor',
  scopes: ['product'],
  tokenStorage,
  onVerificationCode(code) {
    showConnectionCode(code);
  },
});
```

The daemon generates the code and never sends it to the Gezel desktop approval surface. This proves that the person approving the grant can also see the application that requested it.

On a server, or anywhere Gezel runs without its window, the person answers from a terminal. `gezel integrations list` shows the apps waiting, `gezel integrations approve <appId>` lets one in (add `--code <code>` for a scope that shows a code), and `gezel integrations deny <appId>` turns it down. A request waits ten minutes.

## Use the full product API

The app SDK's `GezelApp` class deliberately stays focused on the OpenAI-compatible surface. When a connected app also needs projects, tasks, chats, scripts, or other Gezel state, use `authorizeLocal()` to obtain the approved transport and pass it to the typed client:

```ts
import { authorizeLocal } from '@bendyline/gezel-app-sdk';
import { GezelClient } from '@bendyline/gezel-client/node';

const authorized = await authorizeLocal({
  appId: 'acme.editor',
  appName: 'Acme Editor',
  scopes: ['product'],
  tokenStorage,
  onVerificationCode: showConnectionCode,
});

const client = new GezelClient(authorized);
const projects = await client.listProjects();
```

This pairing is the supported route for a rich integration: the app SDK owns discovery, pinned TLS, consent, and scoped credentials; `@bendyline/gezel-client` owns the typed product API. Avoid hand-written `/api` requests when the client already covers the endpoint.

## Model and inference methods

| Method | Purpose |
| --- | --- |
| `app.models()` | List the models and crew members exposed to this app |
| `app.chat()` | OpenAI-compatible chat completion, streaming or complete |
| `app.embeddings()` | OpenAI-compatible embeddings when the selected provider supports them |
| `app.ensureModel()` | Make sure a catalog model is installed and warm |
| `app.streamEnsureEvents()` | Follow model download progress and completion over SSE |
| `app.revokeMyToken()` | Let the app revoke its own connection |

Many local models think before they answer, and that thinking is not part of the reply. A short answer can take several seconds and use a few hundred tokens you never see. For quick replies such as a title, a label, or a yes or no, send `reasoning_effort: 'none'` (or `'minimal'`) with the chat request and the model answers straight away. On the Ollama-style endpoints the same switch is `think: false`. Neither turns thinking on for a model that runs without it. A cap you send with `max_tokens` (or `max_completion_tokens`) is for the reply. When thinking stays on, Gezel's on-device engines give the thinking its own budget outside the cap and end the reply at the cap, so `finish_reason: "length"` means the reply itself was cut. OpenAI counts reasoning inside `max_completion_tokens`; Gezel does not.

A model that thinks for a long time can go minutes without writing a word of its reply. So a streamed reply also carries an SSE comment line, `: keepalive`, after every 15 seconds without output. That keeps a client's idle timeout from ending the reply (Node's built-in `fetch` gives up after five silent minutes). A parser that reads only `data:` lines skips the comments, as the SSE standard asks. Stream a reply you expect to be slow: a reply you don't stream sends nothing at all until it is finished.

`detectGezel()` is a useful preflight, but it does not authorize anything. `connect()` returns a ready `GezelApp`; `authorize()` returns the generic base URL, token, and trusted `fetch`; `connectLocal()` combines the full Node-native local flow with non-sensitive daemon diagnostics.

Ordinary third-party apps should ask the user to start Gezel when discovery reports `daemon_not_running`. The optional start-if-missing path is only for native integrations that deliberately bundle the matching `gezeld` package.

## Host Gezel inside your app

The flow above needs a Gezel the person already runs. An application that must
work either way can host one itself: `@bendyline/gezel-app-sdk/host` connects to
their Gezel when it is running, and otherwise starts a daemon inside your own
process. Application code is the same afterwards.

```ts
import { connectOrHost } from '@bendyline/gezel-app-sdk/host';

const gezel = await connectOrHost({
  appId: 'acme.travel',
  appName: 'Acme Travel',
  host: { nodePath: bundledNodePath },
});

await gezel.ensureModel({ model: 'gemma4-e2b-q4' });
const project = await gezel.ensureProject({ package: shippedGezapp, folder: travelFolder });
const chat = await project.openChat({ role: 'travel-guide' });
```

`Gezel` is the central object — the connection, the models, the projects. Most
work happens in the `GezelProject` it hands back, because chats and tools are
both project-scoped, and an application that has the project never has to pass
its id back in. `gezel.openProject(id)` reaches a project that already exists.

A hosted daemon keeps its state under `~/.gezel/apps/<appId>/`, so the projects
and crew members an application creates for itself never appear among the person's
own, and the two daemons never contend for one runtime directory. Models
the person already installed are read from their home rather than downloaded
again.

Both `ensureModel` and `ensureProject` are idempotent and meant to run on every
launch. `ensureModel` uses an installed model first, then a `.gezmodel` bundle
the application ships, and only then the network — so a first run can work
offline. `ensureProject` keeps the person's edits to seeded files and reuses the
crew already on the roster.

Hosting requires `@bendyline/gezel-service` beside the SDK; it is an optional
peer dependency, so applications that only connect never download it. Under
Electron, pass a real Node binary as `host.nodePath`: Gezel runs its tool server
as a child process, and an Electron binary cannot stand in for Node. Without
one, the SDK uses the Node that a Gezel install keeps in its home, when there
is one.

By default the application hosts only when no Gezel is running; a person who
declines the connection in Gezel is not overridden. An application whose AI is
optional and switched on by the person inside it may pass
`hostWhenRefused: true` to host after a refusal too.

## Tools your application runs

An application can offer its own tools to the crew in its project. The model
sees them beside Gezel's built-in tools; when one is called, the handler runs in
the application's process and what it returns becomes the tool's output.

```ts
await project.registerTools({
  tools: [
    {
      name: 'add_travel_points',
      description: 'Award travel points to the traveler.',
      inputSchema: {
        type: 'object',
        properties: { points: { type: 'number' } },
        required: ['points'],
      },
      handler: async ({ points }) => awardPoints(Number(points)),
    },
  ],
});
```

The registration lives as long as the connection that made it. A brief
disconnection is held open for a grace window and reconnects on its own; a
closed application's tools are withdrawn, because a tool whose handler is gone
would accept a call and never answer it. Arguments are checked against the
declared schema before they leave the daemon, a handler that throws is reported
to the model as an ordinary tool failure, and each call has a timeout the
application sets. Tool calls appear in the transcript and the history log like
any other tool. This needs the `product` scope, or a daemon the application
hosts.

## TLS, browsers, and errors

The local daemon uses a per-launch self-signed certificate. The Node SDK reads the public certificate from Gezel's runtime directory and constructs a pinned `fetch`, so you should not disable TLS verification globally or replace the transport with an unpinned client.

A browser cannot read `~/.gezel/runtime/` and cannot perform this local trust setup itself. Use a desktop helper to complete discovery and consent, then pass the resolved address and scoped token to a renderer that imports `GezelApp` from `@bendyline/gezel-app-sdk/browser`. Pure websites should not attempt to bypass the browser's loopback TLS protections.

`registerAppTools` is exported from `./browser` too: it needs only `fetch` and streams, so a renderer that already holds a `product` token can offer tools of its own. Gezel's Office task pane is the worked example. The daemon serves that pane itself, on a stable HTTPS origin with a certificate the user trusts once, which is the one browser origin allowed to request a grant directly. It registers `doc_*`, `sheet_*`, and `slide_*` tools that run Office.js, and withdraws the write tools when the user turns edits off. The LibreOffice extension does the same from native Python, and the source of both lives in the Gezel repository (`packages/ui/src/office/`, `packages/libreoffice-extension/`).

Catch `GezelSdkError` and branch on its `code`. Common cases include `daemon_not_running`, `user_denied`, `approval_timeout`, `verification_code_handler_required`, `model_not_found`, `embeddings_not_supported`, `missing_scope:<scope>`, and `provider_error`. Treat denial as a normal user choice, and give timeouts and missing-daemon errors an obvious retry path.

The daemon publishes the current public OpenAPI document at unauthenticated `GET /v1/openapi.json`. Use it for route inspection or code generation; use the SDK types for ordinary application code.
