# Product daemon and machine engine boundaries

Gezel uses two local service roles in packaged installs:

| Responsibility | Per-user product daemon | Machine engine broker |
| --- | --- | --- |
| Projects, working directories, artifacts, documents | Owns | Never receives paths |
| Gezels, chats, memories, history, tasks | Owns | None |
| Tools, MCP, terminals, scripts, schedulers | Owns and executes as the user | None |
| Cloud provider credentials and calls | Owns | None |
| Native model downloads and deletion | Proxies | Owns |
| Native engine processes and residency | Proxies | Owns |
| Apple Foundation Models | Owns user-session helper and tool execution; Apple manages model assets and residency | Not hosted or advertised |
| GPU/RAM admission and native queues | Merges broker telemetry into its local product snapshot | Owns |
| Electron UI/API | Serves | Not mounted |
| Ambient dashboard PNGs (`~/.gezel/ambient/`) | Owns (generator; never starts in machine-engine role) | None |
| Wallpaper / lock-screen apply | Never — user-session APIs only; the Electron main process applies (see ADR 0007) | Never |
| Knowledge catalog search, browsing, RAG, activation, project scope | Owns | Never — no query, chunk, or reader surface exists on the broker |
| Shared knowledge catalog bytes (`assets/knowledge/`) | Mounts read-only; re-verifies before first use | Owns download/verify/publish/inventory/reclaim of **signed registry coordinates only** |

The roles use the same service package so engine/provider implementations stay shared, but
`startService` resolves the role before importing either composition root. Treat the engine
context and route table as capability boundaries.

**Apple on-device AI is a deliberate ownership exception.** Its
`apple-foundation-models` provider uses the logged-in account's Apple Intelligence
availability through a small Swift helper, sharing the adapter with iOS. It has
its own serial provider queue and never joins the machine broker's downloadable
model pool. `/api/models/apple/status` is a product-only diagnostic; installation
and OS readiness are separate states. There is no model download, implicit cloud
fallback, or LAN sharing for this provider. Service-account and logged-out access
to Apple's model have not been established. See the
[Apple Foundation Models helper](../native/helpers/apple-fm/README.md) for its
protocol, build, and verification steps.

## Configuration ownership

Each Gezel home has one owning daemon process, enforced by `acquireSingleInstanceLock`
before configuration or product Store initialization. Electron, CLI, and MCP clients patch configuration through
that daemon's API. A standalone Store consumer must have exclusive ownership of its home;
concurrent direct writes from another process or a file editor are not supported.

Within the owning process, `ConfigStore.writeConfig` (also used by `Store.writeConfig`) serializes the entire read/merge/validate/write
operation by normalized absolute config path, including across Store instances. Failed
patches release the queue. Atomic replacement protects readers from partial files; the
queue protects patches from lost updates. Callers must send only fields they intend to
change, not an earlier full config snapshot. Top-level null resets a field; external-folder
scope nulls remove that scope; external-folder and ambient-dashboard patches merge their
immediate fields. Other nested values are replaced as a whole.

## Composition boundaries

- [service.ts](../packages/service/src/service.ts) is the role dispatcher. Existing product
  directories still select `legacy-full` during an incomplete upgrade.
- [product-service.ts](../packages/service/src/product-service.ts) owns product startup and
  shutdown. [engine-service.ts](../packages/service/src/engine-service.ts) has a separate
  lifecycle and never constructs Store, ChatManager, memory, tasks, terminals, channels,
  content indexes, product schedulers, or the cloud credential store.
- [EngineContext](../packages/service/src/http/engine-context.ts) exposes configuration,
  native inference, model lifecycle, telemetry, device identity and pairing. Its `chat`
  property is the narrow `NativeInference` contract; it cannot resolve product sessions,
  run tools, or initiate product background work. ServiceContext extends it with the
  capabilities owned by the product daemon. App turns (`/v1/turns`,
  [ADR 0036](decisions/0036-app-turns.md)) keep to this: the engine runs the model's
  rounds, hands every tool call back to the app that asked, and stores nothing, so the
  same router serves the inference host and the product daemon.
- [LocalEngineRuntime](../packages/inference/src/providers/native/local-engine-runtime.ts)
  owns shared native provider construction, admission, residency, queues and cache control.
  Both EngineInference and ChatManager use it. Product cache prefill and session affinity
  are hooks supplied only by ChatManager.
- [engine-server.ts](../packages/service/src/http/engine-server.ts) imports explicit model
  management routers. Image, video and audio execution that reads or writes project files
  lives in separate product routers. Adding a product execution endpoint no longer requires
  a matching broker exclusion. Product session warming is also absent from the broker's
  management surface; prepared inference warming remains available to authenticated tenants.

The machine's private identity key lives in `engine-identity-key.json` with owner-only file
permissions. The first upgraded boot reads only the identity account from an existing vault,
then preserves that key locally without enumerating or migrating cloud credentials. An
unavailable legacy key backend must be made available for this migration; the broker does not
silently change the identity pinned by paired devices. Fresh engine homes never open a vault.

Engine shutdown closes admission, listeners and native providers, cancels model pulls, stops
fitness scheduling, clears runtime discovery and releases the home lock. Failed startup uses
that same cleanup path. Regression coverage in
[machine-engine-startup.integration.test.ts](../packages/service/src/http/machine-engine-startup.integration.test.ts)
prohibits product construction/imports and checks persistence across startup, restart, shutdown
and failed binding. Existing boundary and bridge tests cover authenticated route reachability,
telemetry merging, broker adoption and credential rotation.

## Request flow

Native child startup also uses shared memory reservations, including isolated
development and evaluation engines. See [native resource admission](native-resource-admission.md)
for the cross-process authority, scheduling policy, and pressure limits.

Electron authenticates only to the user daemon. The user daemon discovers the installed broker from
the protected system runtime directory, pins its loopback certificate, verifies the stable
device-identity signature, and installs an ephemeral `this-machine` remote. The broker credential is
held in memory and is not written to the user's `remotes.json` or sent to the renderer.

The `gezel` CLI follows the same product boundary. An explicit `--connect` URL wins; otherwise it
uses a system service directly only when health identifies the rolling-upgrade `legacy-full` role
(or an old release omits the role). A `machine-engine` response makes the CLI adopt or spawn the
dynamic per-user runtime under `~/.gezel`; that daemon then discovers the broker for shared compute.

For chat, the complete prompt and native model forward pass go to the broker. Tool declarations may
accompany the request, but tool calls are returned to the user daemon and execute there. The broker
is stateless with respect to the chat session and never receives a workspace path.

For image, video, speech-to-text, and text-to-speech, the user daemon resolves any project artifact
input to bytes, sends the inference payload, receives generated bytes, and writes the result back to
the user's project. Model catalog, pull, delete, engine-status, cache stats, and provider-wide cache
clearing proxy to the broker.

The local image engine (stable-diffusion.cpp's `sd-server`, its provider, model pulls and memory
pricing) lives in `@bendyline/gezel-inference` so hosted inference serves it to embedding apps.
Apps reach it at `/v1/images/*` behind the `images` scope: the user daemon proxies the whole surface
to the broker's `/v1/remote/manage/images` once one is adopted, and otherwise serves its on-device
provider. Apps get on-device models only, whatever provider the person renders with themselves;
cloud image providers and their credentials stay in the user daemon's own `/api/image-gen`.

The broker also owns **LAN serving to paired devices** on machine installs: the routable
`remoteServing` listener (default 6229), its connect code and mDNS advertisement, the pairing
grant queue, and the paired-device token roster all live in the broker's process and home, so
serving keeps working with nobody logged in. Its
`remoteServing` config is written only through the loopback `/v1/remote/manage/serving` surface
(gated by the `machine-models` scope), which the user daemon proxies for the UI at
`/api/machine-serving`; a bridged user daemon defers its own LAN listener so port 6229 has one
owner. LAN peers reach only the allowlisted inference/pairing routes — compute sharing stays
independent of data sharing, and the manage surface is never mounted on the LAN app. Queue snapshots are assembled by the user daemon: cloud queues,
session ghosts, TaskRunner/Night Shift, and Claude CLI workers stay local, while only llama.cpp,
MLX, and DS4 telemetry is imported from the broker. Native cancel/reorder actions follow those
providers to the broker; cloud actions remain local. Cache warming also starts in the user daemon,
which resolves the session and sends the broker a prepared inference-only warm payload containing
prompt bands, transcript, and tool schemas—never project paths or credentials.

## Failure and upgrade behavior

- Before a broker has ever been adopted, the user daemon can run native engines locally. This keeps
  development, portable installs, and failed system-service installs working.
- The app supervisor and standalone CLI mount the installer-owned `assets/models/` tree as a
  lower-priority, read-only overlay even when no broker process or registration exists. User-owned
  models shadow matching shared ids, shared payloads are re-hashed before first local use, and every
  download/update/delete remains confined to the user-owned model store. Platform uninstallers
  preserve that public-read boundary when they preserve the shared model files.
- A self-contained daemon may also execute an installed Electron app's `native-bin/` payload, but
  only when the daemon's source-pinned native release and complete per-file manifest match it. The
  verifier rejects missing or unexpected loadable files, hash/size drift, unsafe symlinks, the wrong
  architecture, and invalid platform signatures/notarization. Rejection falls back to the daemon's
  independently verified, user-owned native cache; it never falls through to unverified execution.
- Once a broker is adopted, a transient broker restart does not silently create a second engine
  owner. Existing sessions resolve the broker's rotated port, certificate, and token before their
  next forward pass.
- A broker discovered after account-local engines started routes new native work to the broker,
  drains interactive chat, background one-shots, and active image/video/speech inference, then
  retires the local engine providers. User-configured cloud image providers remain per-user.
- A service installed before roles existed is treated as `legacy-full` until the privileged
  installer migrates its product trees. The migration stops the service, moves `projects/` and
  `gezels/` into the separately ACL-protected shared root, verifies cross-filesystem copies, and
  publishes the shared-root marker last. The same service then restarts as `machine-engine`.
  `legacy-full` remains the fail-safe if migration has not completed.
- Existing per-user model files are not copied or deleted automatically. When the broker is
  connected, Settings → Models offers **Move to shared location** for complete models in the active
  user home and the well-known `.gezel` / `.gezel-dev` homes. Candidates must match the current
  catalog version; the move hashes the payload against the catalog pins, streams it through the
  broker's security-scanned `.gezmodel` import boundary, publishes atomically, and only then removes
  the private copy. An alternate home with a live daemon is skipped so an in-use model is never
  removed behind that process.

## Machine-wide projects and gezels

A release upgrade preserves pre-split machine data as explicitly labeled shared entities at:

- Windows: `%ProgramData%\Gezel\shared`
- macOS: `/Users/Shared/Gezel`
- Linux: `/var/lib/gezel/shared`

Every user daemon mounts that marked root alongside its private home. Local definitions win id
collisions and all new UI/API creation remains private. A migrated gezel's identity is shared, while
legacy chats, memories, and growth state are copied once into each account's private sidecar; all
new personal activity stays per-user. Account-local delete controls refuse shared entities; their
eventual removal requires a deliberately machine-wide administration flow.

**A shared definition is text another account may have written.** Every local account can write the
shared root, and each account's daemon reads it with that account's own authority, so one account
could once aim every other account's daemon at that account's folders, saved credentials and Startup
folder by editing a shared `project.json`. So a shared project only ever touches the shared tree:

- The Store ignores, on read, and refuses, on write (`fs/machine-shared-trust.ts`, at
  `acceptProjectMeta` and `writeProjectMeta`): `workingDir`, `linkedProjectIds`, `github`,
  `connectors`, `grantedCredentials`, `credentialAllowedOrigins`, `claudePermissionMode` and
  `codexPermissionMode`. A shared project uses its own internal workspace. The refusal is a 403
  that says to use a project of one's own; a migrated project's values drop out of the shared file
  the next time an upgraded account edits it.
- Shared gezels, and project-local gezels in a shared workspace, lose `sandboxCopilot`,
  `claudePermissionMode` and `codexPermissionMode` the same way; each account's own defaults apply.
- Nothing starts there unattended. `projectAllowsUnattendedWork` (core) is false for a shared
  project, so boot rehydration, cron ticks, nudges, stuck-step re-drives, the night shift and its
  review, Meester check-ins, night fixes and nightly rollups pass it by. A run someone starts from
  this account still continues step to step (`projectAllowsAmbientWork`).
- A task file's CLI trust stamp (`cliTrustedScriptHashes`) never grants trust in a shared project
  (`scripts/trust.ts`).
- An app-SDK host's daemon does not mount the shared root at all (`GEZEL_DISABLE_MACHINE_SHARED`).

Content stays collaborative: a shared project's workspace, artifacts, memory and task text still
reach every account's gezels, as text.

A machine-wide project must not give the engine broker project APIs or access to arbitrary user
folders. Keep compute sharing and data sharing independent.

The intended shape is:

1. Surface hydrated `storageScope` provenance (`user` or `machine-shared`); do not reuse the legacy
   daemon `hosting` field.
2. Put shared project content in an installer-managed shared-project root with an explicit OS group
   or ACL. The logged-in user's daemon still performs all file operations under that user's OS
   identity.
3. Store portable shared project metadata inside that project root. Each participating user's
   private chats, credentials, approvals, and personal preferences remain in their own `~/.gezel`.
   Project memory markdown follows the project: it is private for a user-owned project and shared
   for a machine-wide project. Derived memory/content SQLite indexes, histories, questions,
   terminals, activity stamps, executable toolsets and scripts, package environments, approvals,
   and run records always live in an account-private project sidecar. A sidecar has no
   `project.json`, so it cannot shadow the shared project definition.
4. Never auto-execute MCP configuration discovered in a machine-shared workspace. A participating
   account must explicitly import it into its private toolset roster; secrets and the resulting
   runtime `.mcp.json` remain private to that account.
5. Phase one keeps metadata publication atomic but has last-writer semantics if two accounts edit
   the same shared metadata simultaneously. Add cross-process transaction/version checks before
   exposing shared creation or presenting this as a high-concurrency collaboration mode.
6. Add explicit creation/joining/removal UI later, show who can access it, and never widen an
   arbitrary existing folder's permissions silently. The migration release intentionally keeps
   shared creation out of the ordinary new-project/new-gezel flow.

The current migration grants the machine's ordinary interactive accounts access to the shared root,
matching the old full-product daemon's machine-wide visibility. Narrower membership remains an
installer/administrator policy decision. The broker runtime credential is adequate for shared
compute but is not an authorization model for shared project data.

## Knowledge catalog assets (`machine-knowledge-assets`)

Knowledge catalogs ([knowledge-catalogs.md](knowledge-catalogs.md), format in
[gezk-format.md](gezk-format.md)) extend the broker with exactly one new
responsibility: acting as the **narrow installer-owned publisher of trusted
immutable knowledge bytes** into `<sharedAssets>/knowledge/`, beside the
existing shared model-asset tree. The boundary rules:

- **Inputs are trusted coordinates only** — a
  `(publisherId, catalogId, version, sha256)` tuple. The broker independently
  resolves the bytes, downloads, verifies the archive digest, stages,
  validates (per-file hashes, manifest signature, schema/profile
  compatibility, `quick_check`, embedder-free smoke), and atomically publishes
  `<sharedAssets>/knowledge/<publisher>/<id>/<version>/<digest16>/`. Arbitrary
  URLs and local paths are rejected at the route boundary.
- **Archive resolution is broker-side, in a fixed ladder** (every rung is
  broker configuration or shipped content, never request data): the local
  drop directory `GEZEL_KNOWLEDGE_REGISTRY_DIR` (a file whose sha256 equals
  the coordinate's digest); then the gilde `knowledge-catalog` pin shipped
  with the broker's own `@bendyline/gilde` — accepted only when its publisher
  and pinned sha256 equal the coordinate's, and resolved to the commit-pinned
  Hugging Face URL exactly as the user daemon would; then the optional signed
  publisher registry `GEZEL_KNOWLEDGE_REGISTRY_URL` — fetched, schema-parsed,
  and Ed25519-verified against the built-in trust anchors plus the
  `GEZEL_KNOWLEDGE_TRUST_ANCHORS` overlay (a JSON file that can only ADD
  anchors, never remove built-ins). A registry no anchor verifies is ignored
  outright. Every rung only locates bytes: the pin or row must match the
  coordinate exactly (digest included), its declared size hard-caps the
  download, the digest is re-verified on the downloaded bytes, and the
  download is deleted after extraction. A broker whose gilde predates a
  catalog answers `not-found`, and the requesting daemon installs privately.
- **The broker never receives** a search query, prompt, chunk request,
  project/session/gezel id, enabled-catalog list, or user path — and no route
  exists that could return catalog content. Its surface is content-addressed
  `ensure`, its streaming twin `ensure-stream` (the same install as a
  background job whose progress the requester follows over SSE — a
  disconnect never abandons the download, a second request attaches), the
  explicit `cancel`, `status`, `inventory`, and deliberately machine-wide
  `reclaim`. The requesting daemon relays the stream to its own UI; the
  broker learns nothing about who is watching.
- **Scope**: the routes mount under `/v1/remote/manage/knowledge/*` behind a
  dedicated `machine-knowledge-assets` scope, a sibling of `machine-models`.
  Paired-LAN `remote-inference` grants cannot call it (the manage surface is
  never mounted on the LAN app). The user daemon proxies install/reclaim UI
  through its own product routes with its own authorization.
- **Shared storage is not shared usage.** The machine inventory records which
  public immutable bytes exist. Activation, per-project scope, routing,
  browsing, search, and RAG live exclusively in each user daemon's private
  `~/.gezel/knowledge/registry.json`; a catalog downloaded by one account is
  merely "already on this device" to another until that account adds it. The
  user daemon re-verifies a shared catalog (per-file hashes, identity cache)
  before first mount and opens every database read-only/immutable.
- **ACL publication** follows the shared-model pattern (world-readable files,
  installer-managed root ACE, `icacls /reset` re-inheritance on Windows) and
  inherits its hard-won failure posture: an ACL repair failure degrades the
  single catalog, never the service (the SCM-1066 crash-loop lesson from the
  shared model store applies verbatim).
- **Reclamation** is a separate, explicitly machine-wide storage action with a
  cross-account warning. The broker cannot see private registries and must
  never infer per-user "safe to delete" from them; v1 performs no automatic
  shared eviction.
- In development, portable installs, or a degraded packaged install with no
  writable machine asset service, Qualla installs fall back to the user tier
  (`~/.gezel/knowledge/`) and record that actual scope; search remains fully
  functional.

This is not permission to widen the broker into a product daemon: the roles
table above still governs, and any future knowledge-related route on the
broker beyond ensure/ensure-stream/cancel/status/inventory/reclaim requires
revisiting this section.
