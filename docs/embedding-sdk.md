# Embedding Gezel in an application

The optional embedding wrapper owns AI lifecycle and model preparation across
Electron/Node and Capacitor. Applications keep their preferences, encrypted
credential storage, UI, document transactions, and result-review policy.
The existing `GezelApp`, `connectRuntime`, and `connectOrHost` APIs remain available.

## Small application adapter

```ts
// Capacitor
import { createMobileEmbedding, selectModel } from '@bendyline/gezel-capacitor';
const ai = createMobileEmbedding();

// Electron main process: use this factory instead of createMobileEmbedding.
// import { createDesktopEmbedding } from '@bendyline/gezel-app-sdk/host';
// const ai = createDesktopEmbedding({
//   appId: 'my-editor', appName: 'My editor', tokenStorage,
//   hostWhenRefused: true, // only if the app obtains its own AI consent
//   host: { home: privateHome, nativeBinDir: bundledEngines,
//           distributionProfile: 'store' },
//   onVerificationCode: showConnectionCode,
// });

await ai.setEnabled(savedPreferences.aiEnabled); // no connection or native calls
const choices = await ai.models.list();          // lazy, silent connection
const selected = selectModel(choices, {
  preferredId: savedPreferences.model,
  fallback: savedPreferences.model ? 'none' : 'prefer-system',
});
if (selected) {
  await ai.streamText({
    model: selected.id,
    messages: [{ role: 'user', content: 'Summarize this paragraph…' }],
    maxTokens: Math.min(512, selected.max_output_tokens ?? 512),
  }, { signal: requestController.signal, onEvent: renderDraft });
}
// From a Download/Prepare gesture only:
const installed = await ai.models.prepare(chosenId, {
  allowDownload: true, signal: downloadController.signal, onProgress: showProgress,
});
saveSelectedModel(installed.id);

await ai.suspend();       // background: abort requests/preparation, await disposal
ai.resume();             // foreground: reconnect on next use
await ai.setEnabled(false);
await ai.close();         // app teardown; await before destroying the host
```

`reconnect()` is the explicit Connect gesture and may display a verification
code. Initial connection and reconnection after suspension omit that handler
and require a code, so they can reuse a grant but cannot request new consent.
Configured remote failures and unhealthy daemons remain errors. The existing
`hostWhenRefused` policy determines whether a refused grant may use the app's
private service. Persist grants through an app-supplied secure `tokenStorage`.

The wrapper starts disabled. Reading preferences and constructing it do not
start Gezel. `list`, `inspect`, and `watch` never download weights or prepare
system models. `prepare` needs `allowDownload: true` for missing weights; its
promise resolves only after a terminal result and refreshed ready inventory.
Preparing an installed catalog alias returns its canonical installed ID without
downloading again. A hosted desktop connection still prepares the native engine
for available weights with weight downloads disabled. A saved selection never falls back unless the app explicitly
chooses a fallback policy.

`streamText` emits deltas followed by exactly one `done` or `error`. Cancellation
returns `done` with the partial text and `cancelled: true`; errors also reject
the promise. Observer exceptions cannot change operation outcome. Preserve
`finishReason`: `length` means the result may be truncated. The wrapper never
writes the result into a document automatically. `TextRequest` also accepts
`temperature`, `reasoningEffort`, and optional `knowledge` budgets; options that
inventory explicitly declares unsupported fail before inference. Events include
`progress`, and `done` carries the final `model` and `usage`. Missing option
metadata remains unknown rather than being guessed from the model's name.

`runTurn` (Preview) is for a model that works on the app's own data: the app
gives instructions, the conversation so far, the new message and a roster of
tools, and Gezel runs every round of the model while each tool call runs in
the app. It is the embedding's form of `GezelApp.runTurn`, bound to the same
lifecycle as `streamText`: it connects on first use, and `suspend()` and
`close()` stop it, after which it still resolves with what the turn had done.
Offer it only for a model whose listing has `tool_loop.supported`, and size
the roster to `launch_context_window`. The app keeps the transcript; nothing
is stored on Gezel's side. See "Turns: your tools, Gezel's loop" in the App
SDK README and [ADR 0036](decisions/0036-app-turns.md).

## Applications that already own their lifecycle

`connectDesktopEmbedding(options, { interactive })` returns an owned connection
with `app`, `models`, `mode`, `revoke`, and idempotent `close`. It shares the
factory's consent/hosting policy without adding enable/suspend state. DocBlocks
uses this surface beneath its provider-neutral `host.ai` state machine.
`revoke` forgets the supplied stored grant even if standalone revocation fails;
it does not stop a hosted connection. Await `close` before replacing a connection.

Pass `knowledge: true` to request exactly `openai` plus `knowledge`, with no
product authority. The factory exposes lifecycle-tracked `knowledge.state`,
`update`, and `retrieve`; calling those without authority fails
`knowledge_unavailable`. Constructing it still performs no connection.

Pass `images: true` to add `connection.images`: on-device image generation
(`generate`, with `onProgress` phases `queued`, `loading_model`, `sampling`
and `decoding`; aborting the signal stops the render) and its models
(`models`, `ensure`, `ensureEvents`, `cancelEnsure`, `remove`). It never adds
to the first consent. `images.access()` answers `granted`, `needs-approval`
(a standalone Gezel whose grant lacks `images`), `no-engine` or `unsupported`
(a Gezel that predates image generation for apps); `images.requestAccess({
onVerificationCode })` asks for the wider grant from an explicit action while
the current one keeps working. Hosted inference serves images whenever an
engine is present. Models are listed apart from chat models, as
`sd-cpp:<catalogId>`, each with its license, whether it draws legible text,
its hardware tier and how it fits this computer. Image models from a
standalone Gezel's home are reported `shared` and cannot be removed from the
app.

`withKnowledgeContext(app.knowledge, messages, options)` is also available from
the browser-safe SDK. Supply `maxPromptCharacters`, `maxMessages`, optional
`contextWindow`/`maxOutputTokens`, and `signal`. It uses up to four cited passages
and 12,000 passage characters by default, accounts for serialized evidence, and
keeps retrieval failures from blocking the original request. Cancellation still
propagates. The helper labels retrieved evidence as untrusted, never truncates
the task, and treats character-based context budgeting as advisory. Evidence
joins the request's leading system prompt, ahead of it, rather than adding a
second system message, which Qwen's chat template and the Capacitor runtime
refuse anywhere but first. Plain
`app.chat` never retrieves implicitly. `streamText` opts in per request through
its `knowledge` field, using the same budgets.

`knowledgeContext()` takes the same options and returns the messages together
with what happened: `status` is `used`, `none` (searched, nothing relevant) or
`skipped`, with a `reason` such as `no_room`, and `passages` lists what the
model was given. Two options serve apps that write for people. `query` searches
for what the person asked instead of the last user message, which in a
templated prompt is mostly document. `citations: 'numbered'` labels the passages
`[1]`, `[2]`, … and asks the model to cite them; `passages[i].n` is each label.
Check the output with `groundText()` from `@bendyline/gezel/grounding`, the
same model-free check Gezel's [factual writing](factual-writing.md) uses.

## The person's Gezel beside your own engines

`connectOrHost` decides once: the person's Gezel, or yours. An app that must
work either way, and wants the person's Gezel whenever it is open, holds both
([0049](decisions/0049-an-app-linked-to-the-persons-gezel.md)):

```ts
import {
  connectDesktopEmbedding,
  createGezelLink,
  createLinkedEmbedding,
} from '@bendyline/gezel-app-sdk/host';

const link = createGezelLink({
  appId: 'qualla',
  appName: 'Qualla',
  tokenStorage, // load, save and delete; the token is a secret
  onState: (state) => showInSettings(state),
});
if (settings.useGezel) await link.resume(); // never raises a prompt

const ai = createLinkedEmbedding({
  link,
  own: () => connectDesktopEmbedding(ownOptions, { interactive: false }),
  minContextWindow: 32_768,
  usesTurns: true, // if you call runTurn as well as chat
});

await ai.prepare(model);
const reply = await ai.chat({ model, messages });
```

- **Only `link.connect()` can raise a prompt in Gezel.** Call it from the
  person's click. `resume()` and `current()` use the permission that is saved.
- **A model goes to Gezel if Gezel has it**, with the window you need, and for a
  turn, the tool loop. Everything else goes to your own engines, which start
  when first needed. Downloads, imports and command lines are always yours. With
  `usesTurns`, a model that Gezel can only chat with stays yours for both, so it
  is not in memory twice.
- **When Gezel closes**, a model on this computer goes on in your own engines. A
  request without an answer is put again; a turn that began is not, because its
  tools ran. A cloud model has nowhere else to run and fails with `gezel_away`.
  With `staysInGezel`, so does a model on this computer that Gezel was running,
  until you call `prepare` again: for work that must not move unseen.
- **Cloud models are in the list**, with `runs_on: 'cloud'` and `company`. Tell
  the person who gets their data before you send any: Gezel's approval says
  only that the app may use these models. `capabilities.structuredOutput` says
  whether a reply can be held to a JSON schema.

`GezelLinkSetting` in the [app kit](app-kit.md) draws the checkbox.

## Models and readiness

`ModelManager` has the same contract on both platforms:

| Method | Behavior |
| --- | --- |
| `list({ signal })` | Installed models, system readiness, and available catalog entries |
| `inspect(id, { signal })` | One descriptor or `null`; accepts a catalog alias for installed weights |
| `prepare(id, { allowDownload, signal, onProgress })` | One explicit preparation operation. A model that is being prepared rejects `busy`; so does a second model, except on a Gezel hosted inside a desktop app |
| `cancelDownload(id)` | Stop a download. What it fetched stays, and `prepare` continues there. Only on a Gezel hosted inside a desktop app; absent elsewhere |
| `remove(id)` | Delete a model's files, or what a stopped download left. Absent like `cancelDownload` |
| `commandLines` | `look()` finds Claude Code and Codex, and `add(commandLine, model)` lists one of their models, which run in the cloud ([0047](decisions/0047-command-lines-as-text-only-models.md)). Only with `host.commandLines` |
| `watch(listener, { signal, intervalMs, onError })` | Read-only polling, initial `ready` barrier, changed snapshots only, awaited `dispose()` |
| `close()` | Abort owned preparation and watches and await completion; permanently closes this manager |

Use `connectEmbeddingRuntime(plugin).models`, `createMobileModelManager(plugin)`,
or `createHttpModelManager(app)` when managing connections yourself and needing
`watch`. Dispose the watch with its owning view. Polling errors stop the watch
and reach `onError`; restart explicitly after recovery.

Descriptors include labels, locality, availability, reason codes and recovery
actions, preparation owner, download size, effective context/output limits,
default output budget, and accepted options when the transport can report them.
Missing metadata from older HTTP servers stays unknown. In particular, the SDK
does not infer local execution from a model name. Mobile exposes native
capabilities separately as `native_capabilities`; `capabilities` describes what
this transport actually accepts. Portable text chat does not advertise tools,
images, structured output, or sampling controls it cannot execute.

Apple Foundation Models preparation belongs to system settings. Android ML Kit
preparation uses the native provider's explicit download API. Availability
reasons remain visible in the model picker; no silent substitution occurs.
`mobileCatalog` and `mobileCatalogVersion` expose the SDK's pinned Gilde
projection. Native source resolution must preserve the pinned model identity,
and native installation verifies the file hash. Apps need no repository imports
or separate catalog extraction script. Producer refresh uses
`pnpm mobile:catalog:refresh`.

Cancellation ownership is explicit: a native manager reports
`cancellation: 'download'`; the HTTP manager reports `'observation'`. HTTP ensure
jobs may be shared with other apps, and disconnecting a subscriber does **not**
stop that shared download. It does stop waiting and prevents success/default
pinning. Do not label this action "Cancel download" for an HTTP connection.

Mobile preparation uses an awake-time budget and owns its abort cleanup,
including cancellation while a native start has not returned its download ID.
Applications should call `suspend` on background transitions, and `close` before
teardown. Native runtime adapters can still report platform limitations.

## Packaging

Electron build scripts can call
`stageElectronNative({ platform, arch, destination, cache })` from
`@bendyline/gezel-service/packaging`. It uses the **installed service's pinned
release**, verifies archive hashes, bounds extraction, preserves notices and
existing native signatures, and replaces the prior payload only after staging
succeeds. Copy the resulting directory into app resources with electron-builder.
Keep Gezel's already-signed executables out of any blanket re-signing hook;
sign the enclosing application normally. Unsupported targets fail unless the
build explicitly passes `allowUnavailable` and disables hosted AI.

At runtime, `verifyNativeBinaries` is the side-effect-free service verifier. It
matches the payload's file set, sizes, and SHA-256 hashes against the service's
pins, and on macOS checks the enclosing app's signature and notarization. It
does not re-check each file's code signature: the native release verified those
when it signed them, and the pins bind those signed bytes.
In-process hosting invokes it before starting a service whenever a native
payload is configured, including explicit development payloads. Store mode clears ambient developer engine overrides
for the host lifetime and refuses executable downloads. The desktop factory
requires a bundled engine path when it actually starts a store host. Adopting a
standalone grant does not verify or load the unused private payload. Development can use the standard
profile. OS sandbox suitability, entitlements, architecture selection, and the
app's signing identity remain the application's release decisions.

Capacitor exports `@bendyline/gezel-capacitor/packaging`:

```js
import { verifyCapacitorPackage } from '@bendyline/gezel-capacitor/packaging';
const compatibility = await verifyCapacitorPackage();
```

The packaged `embedding-manifest.json` records SDK and native versions, ABI,
Capacitor compatibility, native toolchain/settings, privacy manifests, notices,
device qualification status, and hashes for shipped runtime files. The doctor
works in an installed package without the producer checkout. It verifies both
platforms, rejects unexpected native files, and never downloads or repairs
payloads. Trust the npm/release archive's external integrity first: an internal
manifest alone is not proof of origin. `stageNative` is also exported for build
pipelines. `configureCapacitorProject({ projectRoot, platform })` raises generated iOS/Android deployment floors to the SDK minimum after `cap sync`, preserving higher app requirements.

`@bendyline/gezel-capacitor` is published to npm with each release, carrying the
pinned native release's SDKs ([npm release](npm-release.md#the-capacitor-package-and-its-native-payload)).
Native packaging retains the release policy in
[`native/runtime/PUBLIC-DISTRIBUTION.md`](../native/runtime/PUBLIC-DISTRIBUTION.md).
Device qualification is reported as recorded by the native release, never
inferred from TypeScript tests or a successful build.

## DocBlocks migration

This layer moves the reusable work out of DocBlocks: mobile catalog merging,
provider labels, preparation/polling, source pin checks, download cancellation,
lazy connection, opt-out/background cleanup, terminal text delivery, desktop
consent connection policy, native verification, environment restoration, and
native archive staging. A consumer upgrade can replace `mobile/src/ai/install`,
most of `models`, and lifecycle machinery in `host` with the wrapper; the desktop
connector uses the desktop factory and service packaging helper. Keep DocBlocks'
`host.ai` wire validation, renderer ownership, settings, encrypted token store,
and editor transaction/review behavior in DocBlocks. This change supplies the
upstream APIs; the existing released dependency pins do not gain new exports
until upgraded to packages containing this change.

## Qualification

After building core, client, App SDK and Capacitor and staging both native runtime
payloads, run `pnpm check:embedding-consumers`. It packs the actual SDKs, installs
them into a temporary directory, and runs an Electron-main CommonJS consumer and
a Capacitor consumer using a synthetic native bridge. `--offline --keep` uses
cached npm dependencies and retains the fixture for inspection.

On a machine with Xcode and Android toolchains, add `--native-ios --native-android`
to compile fresh Capacitor apps against those same tarballs. The fixture uses
`com.bendyline.gezel.embedding.tests`; compilation never installs or resets a
personal app. Native generation qualification remains the runtime consumer and
explicit-device synthetic-weight tests described in the native runtime guide.
