# Gezel

Gezel is a local-first desktop app for assembling a **team of AI agents** — gezels — and putting them to work. The name is Dutch for "companion" or "journeyman." Everything the user creates lives on their disk, talks to whichever LLM provider they point it at, and is inspectable as plain files. No cloud service of our own stands between them and the model.

One of the other main value propositions of gezel is to simplify AI and make it accessible to all people, not just technical people. The name "gezel" is an example of this in itself: users work with gezels (craftsmen) rather than the cold and technical "agents". This project is a relentless pursuit to simplify AI and make "the good parts" accessible to all.

This document is for anyone (human or AI) extending gezel. It captures the mental model, the layering, and the conventions that aren't obvious from the directory structure alone.

For UX philosophy and the visual direction the app is heading — read [docs/ux.md](docs/ux.md) before touching UI.

## Building Gezel apps

For requests to build a custom app, dashboard, project experience, crew, or
craftbook-backed workflow, start with [Building Gezel apps](docs/building-gezel-apps.md).
Read its public [authoring guide](docs/handboek/technical/building-ai-apps-inside-gezel.md),
[page API guide](docs/handboek/technical/gezel-page-apis.md), and
[page style guide](docs/handboek/technical/gezel-app-page-style-guide.md) before implementing,
and organize the page by the [app UX guide](docs/handboek/technical/gezel-app-ux-guide.md):
Home and noun tabs, actions as keys that open dialogs, and row actions.

A Gezel app is composed by a project type; its page, roles, craftbooks, scripts,
and project defaults are optional parts chosen for the user flow. Public catalog
content belongs in sibling `gilde`; private apps use a `gezapp.json` + `items/`
source folder. Extend the shared runtime only when a reusable capability is missing.
Pages use `window.gezel` ([API reference](docs/output-pane-api.md)), inherit the
host's fonts, and own their remaining CSS. Do not copy font assets or build a
private filesystem/query bridge. Specify data ownership and permissions first,
validate against the current schemas, and test a real host flow as well as the demo.
Report the catalog release/install step separately from source-code completion.
Reuse `gezel.ui.components.fileCard` / `fileAdder` for file interfaces; declare
`pages.imports` for scoped uploads and keep `pages.reads` explicit. Never bypass
workspace write policy. Let the demo publisher/exporter inject the shared bootstrap and fonts; never
copy platform assets into app source. Reset in-memory imports, and test the
live relay as well as generated demo controls.
These linked guides are the maintained authoring contract; proposals in the
[platform review](docs/gezel-app-platform-review.md) are not available APIs.

## The soul of gezel

Three ideas are load-bearing:

1. **Gezels are warm, named characters, not chat sessions.** Each gezel has a name, a role, a distinct abstract SVG icon, and an `about.md` that becomes their system prompt. They feel like members of a crew you're putting together. The UX is oriented around that crew, not around a "new chat" button.

2. **Local-first, files-all-the-way-down.** State lives under `~/.gezel/` (or `$GEZEL_HOME`) as ordinary files you can `cat` and `grep`. `gezel.md` holds frontmatter + sections; `about.md` is prose; sessions are JSON; memories are daily markdown + a sqlite-vec index. If you ever want to understand what the app believes, `ls` is your friend.

3. **The Meester is the front door.** The first gezel every user meets is the **Meester** — a guildmaster/concierge figure whose job is to help the user figure out which other gezels they need and to spin them up. They have MCP tools for the job. This is deliberately not a generic "AI assistant" — it's a character with a role.

## Read before you change

Read the matching doc before editing in that area. These rules came from real failures and the code rarely shows them. Nothing opens these docs for you, so check this table first. Where a doc and this file disagree, check the code.

| Area | Doc |
|---|---|
| Electron shell, supervisor, daemon start, autostart, bundled runtimes, env flags | [hosting-and-runtime.md](docs/engineering/hosting-and-runtime.md) |
| Anything read or written under `~/.gezel/`, and who owns it | [state-on-disk.md](docs/engineering/state-on-disk.md) |
| Package roles, `exports`, dependencies, build order, npm publishing | [packages-and-publishing.md](docs/engineering/packages-and-publishing.md) |
| Gilde content, catalog loading, schema export, live updates | [catalog-content.md](docs/engineering/catalog-content.md) |
| Gezels, projects, sessions, the Meester, history, usage | [crew-projects-and-sessions.md](docs/engineering/crew-projects-and-sessions.md) |
| Launching craftbooks, request tracker, generalist mode, efficiency, strategies | [tasks-and-craftbooks.md](docs/engineering/tasks-and-craftbooks.md) |
| Step gates, fanout, loop-backs, step sessions, writing craftbook steps | [task-gates.md](docs/engineering/task-gates.md) |
| Diffpacks, night work, nightly reports, albums, Squisq syntax in prompts | [proposals-and-night-work.md](docs/engineering/proposals-and-night-work.md) |
| Prompt text, compaction, tool-call parsing, mid-turn hints, tool arguments | [prompts-and-turn-loop.md](docs/engineering/prompts-and-turn-loop.md) |
| Providers, llama.cpp, MLX, ds4, sd.cpp, model servers, added models | [engines-and-models.md](docs/engineering/engines-and-models.md) |
| `/v1`, Ollama, Office, harness tools, issue triage, the MCP server | [integrations-and-mcp.md](docs/engineering/integrations-and-mcp.md) |
| Connectors, websites, cameras, lookouts, kept-local data | [connections-and-lookouts.md](docs/engineering/connections-and-lookouts.md) |
| Search, context injection, the shared library, factual writing | [retrieval-and-grounding.md](docs/engineering/retrieval-and-grounding.md) |
| Auth, scope guards, sandboxing, credentials, agent shells | [security-rules.md](docs/engineering/security-rules.md) |
| UI, characters, notifications, page libraries, Help, Squisq editors, wording | [ui-and-documents.md](docs/engineering/ui-and-documents.md) |
| **Something is broken** | [troubleshooting.md](docs/engineering/troubleshooting.md) — symptom, then first place to look |

## Runtime shape

```
┌─────────────────────────────────────────────────────────────┐
│  Electron shell (packages/app)                              │
│   ├─ BrowserWindow → React UI (packages/ui)                 │
│   └─ Supervisor — owns/connects the logged-in user's daemon │
└──────────────────────────────┬──────────────────────────────┘
                               │ 127.0.0.1:<port>
                               │ user-scoped bearer token + pinned TLS
                               ▼
┌─────────────────────────────────────────────────────────────┐
│  per-user gezeld (`GEZEL_SERVICE_ROLE=user`)                │
│   ├─ Hono HTTP API                                          │
│   ├─ Store — projects, gezels, sessions, credentials        │
│   ├─ ChatManager — owns sessions + provider routing         │
│   ├─ MCP/tools/terminal/schedulers/background work          │
│   ├─ Cloud providers                                        │
│   │    └─ per-session MCP bridge (stdio → mcp server)       │
│   └─ verified in-memory bridge to this machine's engine ────┼──┐
└─────────────────────────────────────────────────────────────┘  │
                                                                 │ loopback TLS,
                                                                 │ broker token
                                                                 ▼
┌─────────────────────────────────────────────────────────────┐
│  machine gezeld (`GEZEL_SERVICE_ROLE=machine-engine`)       │
│   ├─ native chat/image/video/audio inference                │
│   ├─ centralized model downloads and immutable model store  │
│   └─ engine lifecycle plus GPU/RAM/resource queues          │
│   (no projects, credentials, tools, terminals, UI, or jobs) │
└─────────────────────────────────────────────────────────────┘
```

**Production is deliberately split.** Every logged-in account gets a per-user product daemon under `~/.gezel`; the installer also registers one machine-wide engine broker on Windows, macOS, and Linux. Windows hosts it as least-privileged LocalService with a dedicated service SID at `C:\ProgramData\Gezel\`, macOS as `_gezeld` at `/Library/Application Support/Gezel/`, and Linux as `gezel` at `/var/lib/gezel/`. The broker's private state is service/admin-only. Its separately protected `assets/models/` tree is the canonical shared model store.

The machine broker publishes only runtime discovery, its pinned certificate, its declared `machine-engine` role, and a rotating credential scoped to inference plus model management. The per-user daemon validates the broker's stable identity and certificate before installing an ephemeral in-memory remote named `this-machine`; it never persists or sends the broker credential to the renderer. Ordinary paired-device inference grants cannot mutate the machine's model store. When LAN serving is enabled — managed only through the loopback `/v1/remote/manage/serving` surface, proxied for the UI by the user daemon at `/api/machine-serving` — the broker additionally hosts the paired-device inference listener (allowlisted inference/pairing routes only, headless by design). The current installer admits every local account that can read the runtime directory; narrower membership requires an installer-managed group or OS-authenticated broker. Never expand the broker back into a product daemon: it must not receive project paths, cloud credentials, tools, terminals, artifacts, schedulers, or general UI/API routes.

The Electron UI authenticates only to its per-user daemon using a random bearer token surfaced via the synchronous preload bridge. Both local hops use loopback-only TLS and pin the expected self-signed certificate. Process scope and authorization remain separate security choices; future machine membership policy must use an installer-managed group or OS-authenticated broker, never elevation or the daemon root credential.

## Architectural intent — hosting modes

The Electron shell runs a **supervisor** ([packages/app/src/supervisor/](packages/app/src/supervisor/)) that finds the product daemon for the logged-in user. The mode kinds live in [packages/app/src/supervisor/mode.ts](packages/app/src/supervisor/mode.ts).

1. **Remote** — user has `service: { url, token }` in `~/.gezel/config.json`. Probe `/api/health` with that token. Success → connect. **Failure does NOT fall through** — a misconfigured remote URL must surface as a loud error, not silently drift into embedded mode.

2. **System engine discovery** — packaged installs consult the OS service manager early so a just-installed broker can finish startup before a user daemon starts loading engines. A `machine-engine` runtime is probed at its exact inference boundary, then the supervisor continues to a per-user product mode. Missing/unhealthy brokers do not block the product daemon; it runs engines locally and retries broker discovery in the background. A runtime with no role is an older `legacy-full` service and follows the compatibility behavior below. On upgrade, a system home that already contains product directories also stays `legacy-full`; never relabel it engine-only and make its projects appear to vanish behind a fresh user home. Never run the Windows broker as LocalSystem or expose its process-local root credential.

3. **Local adopt** — `~/.gezel/runtime/{pid,port,auth-token}` exist and the pid is alive. Probe `/api/health`. In **packaged** mode, compare `health.version` to the shipped bundle version; on mismatch, SIGTERM the stale daemon and fall through to step 5 (the user's Electron is newer than the running service). In dev mode, adopt regardless.

4. **Local spawn (packaged)** — the standard production product path. Extract `app.asar.unpacked/dist/service-bundle/` to `~/.gezel/service/` and spawn it as the logged-in user with `GEZEL_SERVICE_ROLE=user`. Copilot login and every project/workspace operation therefore run with that user's permissions.

5. **Local spawn (dev)** — `GEZEL_SPAWN=1` is set in dev mode. Spawn from `packages/service/dist/bin/gezeld.js` via `require.resolve`. No extraction. Watch-mode rebuilds of the service package aren't picked up until the child is restarted — if you're iterating on service code, set `GEZEL_EMBEDDED=1` instead.

6. **Embedded** (fallback or forced) — `GEZEL_EMBEDDED=1` env var is set, OR we're in dev mode and `GEZEL_SPAWN=1` is *not* set, OR any of the spawn branches above fail inside the health-wait budget. Boot the service in-process via `@bendyline/gezel-service`'s `startService()`. Fast iteration, no child process. When this branch is reached because of a spawn failure (not by force), the UI shows a persistent red banner (`.app-fallback-banner`) noting that background features (autostart, scheduled jobs) are unavailable.

The supervisor also runs a health-watch on spawned user daemons (15s interval, 3 consecutive failures trigger a restart). Restart budget: 3 attempts in 60s, then fall back to embedded. On each restart, the BrowserWindow reloads so the UI picks up the rotated user token via the preload's synchronous `ipcMain.on('gezel:current-connection')` bridge.

**Autostart** ([packages/app/src/autostart/](packages/app/src/autostart/)) is an opt-in toggle in Settings → Daemon. Writes a user-level LaunchAgent / systemd `--user` unit / Task Scheduler on-logon task — no admin required. Enabling it makes gezeld run independently of Electron, unlocking scheduled jobs and other "always on" features. Disabling uninstalls the unit. This is the "mode 2" of the original intent — packaged spawn (branch 4) is the foundation; autostart is the operational flip that keeps gezeld running when the app is closed.

**Remote mode (branch 1)** is wire-complete — the supervisor probes and connects — but the UI for configuring a remote URL is not yet built. `service:{url,token}` is declared in `GezelConfigSchema` so Store writes round-trip it (a hand-edited config now survives settings saves). The supported way to reach a remote daemon's full product API + web UI today is a loopback-preserving tunnel (SSH `-L` / Tailscale toward loopback); recipes and the first-class remote-access design live in [docs/remote-access.md](docs/remote-access.md). Remote *inference* between paired devices is a separate, shipped subsystem (`packages/service/src/remotes/`, `/v1/remote/*`, LAN listener on 6229) and is not this branch.

**Rolling-upgrade compatibility:** the `hosting` config field (`auto`, `machine-service`, `per-user`) still governs older full-product machine daemons so existing machine homes are not silently abandoned. Current installers stop that daemon and migrate its `projects/` + `gezels/` into the separately ACL-protected machine-shared root before restarting the service as `machine-engine`; every Electron session then uses its per-user product daemon and mounts those grandfathered entities with `storageScope: machine-shared`. `legacy-full` remains the fail-safe when migration has not completed. New product data always stays per-user. Shared gezel identity is common, while chats/memories/growth/toolsets remain per-user. A future “create shared” option must be explicit and advanced; it must never grant the engine broker access to user folders.

See [docs/service-boundaries.md](docs/service-boundaries.md) for the ownership table, proxy flows, degraded behavior, and the constraints for a future explicit machine-wide project option.

Do not bake "the service is in-process" assumptions into new code — go through the HTTP API (via `@bendyline/gezel-client`) and you'll be fine across every branch.

## Directory layout on disk

```
~/.gezel/
├── config.json              provider creds, default meester, default model
├── runtime/                 pid, port, auth-token (cleared on restart)
├── .transactions/           private durable journals for crash-safe multi-file operations
├── service/                 extracted gezel-service bundle (packaged mode)
├── logs/                    service-YYYY-MM-DD.log — 7-day rolling, 10 MB cap
├── gezels/
│   └── {id}/
│       ├── gezel.md         frontmatter: name, role, provider?, model?
│       ├── about.md         system prompt prose
│       ├── icon.svg         current icon
│       ├── icons/           last 5 variants, archived by timestamp
│       ├── sessions/        {sessionId}.json — one per chat thread
│       ├── memories/        daily/YYYY-MM-DD.md + lessons.md + index/mem.db
│       └── resources/
├── projects/
│   └── {id}/
│       ├── project.json     name, description, workingDir?, packages
│       ├── finding-lifecycle.json  durable open/in-progress/resolved scanner findings
│       ├── boekwachter-issues.json durable BW issue refs, stale anchors, lifecycle + task links
│       ├── diffpacks.json   change proposals drafted but not yet applied
│       ├── code-reviews.json durable review records (kickoff → task → outcome)
│       ├── artifacts/       read-write user/agent outputs
│       │   ├── tasks/{num}/ per-task working folder — the {{task.dir}} token
│       │   ├── diffpacks/   after/ + files/ + notes.md per proposal
│       │   └── shadow/      markdown twins of workspace content (derived)
│       ├── workspace/       internal fallback when no external dir
│       └── memories/        same structure as gezel memories
├── documents/               cross-project shared library — the `shared` project's workspace
├── knowledge/               installed .gezk catalogs + registry.json
├── ai-apps/                 installed .gezapp packages + registry.json
├── gilde/                   opt-in live catalog content cache
├── index/                   global.db — sqlite FTS cache over sessions + history
└── tasks/history/           completed task records
```

Persisted user state uses **gezels/**, never **agents/**. Repository-only metadata such as `.agents/` and `.github/agents/` is not part of the on-disk product schema. `Store.ensureLayout` retains a one-shot migration for older installs that used an `agents/` state directory.

## Packages

| Package | Purpose |
|---|---|
| `packages/core` | Shared Zod schemas, path helpers, gezel-markdown parser. No runtime deps on node beyond built-ins; safe for UI + service to both import. |
| `packages/inference` | Shared on-device engines, model management, native packaging, knowledge workers and direct Fetch embedding. No product UI or agent orchestration. |
| `packages/service` | The daemon: HTTP API, `Store`, `ChatManager`, providers, memory, chat events. |
| `packages/mcp` | The stdio MCP server. Gezels get this as their "hands" — list/read/write workspace, artifacts, documents, memories, and the **team tools** (`list_gezels`, `create_gezel`, `update_gezel`, `list_projects`, `create_project`, `update_project`) used by the Meester. |
| `packages/client` | Typed HTTP client wrapping every service endpoint. Also used internally by the MCP server to call back into the running service. |
| `packages/ui` | React/Vite web app. Served by the service at `/`. |
| `packages/app` | Electron shell. Holds the supervisor (machine-service adoption on every packaged platform, per-user spawn, and embedded fallback), loads the UI, and ships platform installer/autostart scaffolding. |
| `packages/cli` | `gezel` command-line for headless scenarios. |
| `packages/alias-*` | The unscoped short names `gezel-cli`, `gezeld` and `gezel-mcp`, so `npx gezel-cli` works (npm refuses the bare `gezel` as too similar to existing packages). Each is one bin file that reads the scoped package's `package.json` and imports its command. No build. |
| `packages/catalog` | Catalog *loader* (sources, install pipeline, schema-aware compilers). The content itself — gilde templates, toolsets, craftbooks, chat-/image-/video-model catalogs — lives in the external [`bendyline/gilde`](https://github.com/bendyline/gilde) repo, consumed as the exact-pinned `@bendyline/gilde` npm package. Local content dev via `pnpm link:gilde`. See "The three-repo catalog architecture" below. |
| `packages/gezk` | The `.gezk` **format** as code (`@bendyline/gezk`): manifest/registry/profile schemas, id grammars, `knowledge://` references, quantization, DDL, canonical JSON, Ed25519 signing. No gezel dependency; browser-safe main entry plus `./node`. The public spec, JSON Schemas, conformance kit and Python reader live in [bendyline/gezk](https://github.com/bendyline/gezk); see [docs/gezk-format.md](docs/gezk-format.md). |
| `packages/knowledge` | The `.gezk` knowledge-catalog toolchain: deterministic compiler, archive safety (verified ZIP inspect/extract), read-only reader with two-stage `bit+int8` retrieval (an in-memory sign-bit scan — no vector extension), chunking, validation. Depends on `gezk`, never on `core` or `gezel-service`. |
| `packages/plugin-sdk` | Helpers for writing gezel plugins (legacy surface, kept for compatibility). |
| `packages/sdk` | Newer extension surface — typed entry points for external integrations and embedders. The plugin-sdk is the historical equivalent; treat `sdk` as the preferred surface for new work. |
| `packages/app-sdk` | Typed surface for embedders driving a local daemon (`GEZEL_SERVICE_ROLE` discovery lives here). |
| `packages/app-kit` | AI for apps built beside gezel: an `AiHost` port, a host over the app SDK with knowledge catalogs, chat and tool turns, an Electron bridge, React settings, catalog and chat components, and a fake host plus contract suite. Preview; see [docs/app-kit.md](docs/app-kit.md). |
| `packages/connectors-spectral` | Connector adapters compiled against the spectral connector surface. |
| `packages/sandbox` | `@bendyline/gezel-sandbox`: `runInSandbox` runs any program in the OS sandbox, with folders to read, one to write, no network, no other process, and limits on time, memory and output. Refuses what it cannot confine. No dependencies, no daemon; apps call it in their own process. macOS and Linux so far; see [ADR 0048](docs/decisions/0048-any-program-in-the-sandbox.md). Not the service's `runInSandbox` for Node scripts. |
| `packages/speech` | `@bendyline/gezel-speech`: Kokoro speech for desktop apps built beside gezel. `KokoroEngine` supervises a utility process that runs ONNX Runtime; `./staging` puts the pinned model and chosen voices in a folder the app ships. Bundles core's Kokoro frontend; `onnxruntime-node` is a peer. |
| `packages/script-stdlib` | The `standard`-scope scripts craftbook step hooks and gate scripts run (e.g. `publishCorpusBatches`). Deterministic work belongs here, not in a model turn. |
| `packages/vscode` | VSCode extension that surfaces gezel features inside the editor. |
| `evals` (top-level, **not** under `packages/`) | End-to-end evaluation harness. Drives `gezeld` via `GezelClient` against scripted scenarios and reports success rates. Registered in `pnpm-workspace.yaml`; invoked via root `pnpm eval:run` / `pnpm eval:batch`. |

Build order (enforced by root `build:packages:unleased`): `gezk` → `core` → `client` / `plugin-sdk` / `sdk` / `app-sdk` / `app-kit` / `catalog` / `knowledge` / `connectors-spectral` (parallel) → `inference` → `script-runtime` / `capacitor` (parallel; capacitor bundles inference's knowledge search) → `mcp` → `ui` → `libreoffice-extension` → `service` → `cli` / `app` / `vscode` (parallel). **`ui` and `libreoffice-extension` build before `service`**, because `packages/service/tsup.config.ts` stages `packages/ui/dist` into `dist/ui/` and the extension's `gezel.oxt` into `dist/libreoffice/` — both ship *inside* the service tarball. The MCP depends on `client`; the service depends on all of them and resolves `@bendyline/gezel-mcp/dist/server.js` at runtime — this subpath is **explicitly exported** from the mcp package's `package.json` for a reason (see "Gotchas" below).

## The three-repo catalog architecture

Catalog **content** is not in this repo. It lives across three repos:

- **gezel** (this repo) — the app plus the catalog *loader*
  (`packages/catalog`: `CatalogService`, sources, npm-toolset install
  pipeline) and schema-aware compilers that genuinely depend on unpublished
  core APIs. It contains no chat-model authoring recipes or generator.
- **[`bendyline/gilde`](https://github.com/bendyline/gilde)** — the
  content: `data/` (chat/image/video models, toolsets, connector types,
  project types, gezel role templates, craftbooks + `test.json` eval
  sidecars, and the bot-managed `data/community/` MCP-registry tier), plus
  `authoring/` source material for generated catalog families, including
  every chat-model recipe and `tools/build-chat-model.mjs`. A model can be
  introduced and released entirely in Gilde without a Gezel source change.
  Repo root **is** the npm package root of `@bendyline/gilde`, so the
  published package and the checkout are interchangeable to the loader,
  with one difference in form: the published tarball carries the community
  tier as a single `data/community/content.pack` (written by gilde's
  `prepack`, removed by `postpack`), which `BundledSource` reads in place,
  because its ~45k loose files were nearly half of an npm install. Gilde owns the
  canonical `tools/build-index.mjs` plus dependency-light PR validation
  (ajv against `schemas/*.schema.json`, which are **generated from
  core's Zod schemas** — see Gotchas). `build-index` writes two indexes
  per kind directory: `raw-index.json`, the item files verbatim (identity,
  every version's stamp, the newest payload), which this build lists from
  and resolves with its own code; and the legacy `index.json`, a resolved
  manifest re-derived through gilde's schema copy and a port of gezel's
  merge, kept only for older builds live-updating on the current minor
  line — drop it at the next minor bump. It takes open-source PRs.
- **[`bendyline/gilde-pipeline`](https://github.com/bendyline/gilde-pipeline)**
  — verifies gilde, publishes `@bendyline/gilde` to npm (patch version
  injected at publish; the committed gilde version is the minor line),
  and deploys the gezelgilde.com Pages site plus the versioned
  `catalog/v1/latest.json` update manifest (the contract the stubbed
  `RemoteSource` will eventually poll).

Gezel consumes the content as an **exact-pinned registry dependency** of
`packages/service`, with the same pin in `packages/catalog` development
dependencies. The published catalog loader declares Gilde as an optional peer:
standalone users of its default source install `@bendyline/gilde` explicitly.
Inference supplies a model-only snapshot generated from the same content via
`dataDir`, so it needs neither the full Gilde payload nor a second loader.
Default content is resolved at runtime through `gildeDataDir()` in
[packages/catalog/src/gilde-data.ts](packages/catalog/src/gilde-data.ts).
`GEZEL_GILDE_DATA_DIR` overrides resolution for tests/evals/operators;
Gezel-side schema-aware compilers locate the sibling checkout via `GILDE_DIR`
(default `../gilde`).

The content-change dance: edit or generate in the sibling `../gilde`
checkout (run `pnpm link:gilde` so the daemon/tests/evals see it) → run
Gilde's `npm run fix && npm run check` → gilde PR → CI
validates → merge → the pipeline publishes → bump the service runtime and catalog development pins in
`packages/service/package.json` and `packages/catalog/package.json` (every `@bendyline/*` package is exempt from
the seven-day release-age hold in `pnpm-workspace.yaml`, so a fresh gilde needs
no exclusion entry) → `pnpm unlink:gilde`. Content regressions
gate in gezel CI against the *pinned* version via the catalog package's
data-contract tests.

**If your content edit uses a value newly added to a core Zod schema**
(a fresh `style.family`, behavior id, tool-grammar format, engine enum,
etc.), run `pnpm gilde:export-schemas` so gilde's validation accepts it,
and rebuild the service: a daemon built before the value drops it (see
below). With stale schemas, `build-index` also **silently drops the item
from the legacy `index.json`** (`--verbose` → `skip … invalid-identity`);
only builds that predate `raw-index.json` read that file.

**Gezel and gilde are not in schema lockstep.** Every catalog read — identity,
version manifest, `craftbook.json`, and each index entry — goes
through core's own schemas via `parseTolerant`
([schemas/tolerant-parse.ts](packages/core/src/schemas/tolerant-parse.ts)):
a value this build does not understand (an unknown gate check kind, enum
value, or key in a strict object) is dropped and logged once as
`ignored what this build does not understand`, instead of failing the
whole item. Required values are never dropped; an item that is
structurally incompatible still fails. So content may run ahead of the app,
and the app ahead of gilde's schema snapshot, in either direction. When a
new field is load-bearing (ignoring it would make the item *wrong*, not just
less capable), the content sets `minGezelVersion` and older builds skip that
version. Authoring paths (`craftbook_write`, gilde validation, the exporter)
stay strict.

**Live gilde updates (opt-in, default off).** Between app releases, the
daemon can pick up newer gilde content on its own:
[GildeUpdateManager](packages/service/src/gilde-updates/manager.ts) checks
registry.npmjs.org roughly daily for newer `@bendyline/gilde` **patch
releases on the bundled pin's minor line**, verifies the tarball against
the registry's `dist.integrity`, stages it under `~/.gezel/gilde/`, and
activates it only after an empirical no-regression gate
(`validateGildeContentUpgrade` in
[packages/catalog/src/live/](packages/catalog/src/live/)): every item
resolvable from the current content must still resolve from the candidate.
Activation is restart-free — the manager owns the effective content root,
`CatalogService` reads it through a provider closure
(`BundledSourceOptions.dataDir` accepts a function), and catalog reads are
lazy, so the flip is visible on the next read; live chat sessions re-resolve
tuning via the `catalogContentSnapshot` drift check in `ensureState`.
Controlled from Settings → About → Catalog content
(`config.gildeUpdates.enabled`, additionally gated by the security policy's
`allowAppNetwork`); surfaced at `/api/gilde-updates`. `GEZEL_GILDE_DATA_DIR`
keeps absolute priority — with it set the manager reports `overridden` and
never fetches, so dev/`link:gilde`/evals are unaffected. Line bumps (new
minor) deliberately ride app releases, and the identity pick-lists in
`mergeIdentityAndVersion` (source.ts) still drop manifest *fields* this
build doesn't know. Newer schema surface inside an existing item no longer
blocks activation: the tolerant read drops what this build cannot use, so
the item still resolves and the no-regression gate passes.

## Core concepts

### Gezel

A named AI agent. Fields worth knowing:

- **Frontmatter** (in `gezel.md`): `id, name, description?, role?, model?, provider?, reasoningEffort?, iconOverride?`
- **`about.md`**: injected verbatim into the model's system prompt when this gezel runs
- **`poppetje.json`**: a parametric carved-figure character. Body shape, skin, hair, hat, accessories, expression — see "Poppetje" below. The primary visual identity.
- **`icon.svg`**: an optional LLM-generated abstract sigil. When `iconOverride: true` in frontmatter, the UI shows this instead of the poppetje. Off by default.
- **Provider override**: when set, this gezel uses the named provider regardless of global default

Create via `POST /api/gezels`. The poppetje is generated synchronously and deterministically from the gezel id at create time (~1ms, pure math). `about.md` and the optional `icon.svg` are generated in the background via one-shot LLM calls (non-blocking — the dialog closes immediately).

### Poppetje

The carved wooden-figure character for a gezel. A `Poppetje` is a plain struct (`packages/core/src/poppetje/schema.ts`) — body archetype + figure scale + skin/hair/shirt colors + slots (hat, dress, accessory, mark, expression). The renderer ([packages/ui/src/poppetje/](packages/ui/src/poppetje/)) turns it into SVG; the persistence layer ([packages/service/src/poppetje/manager.ts](packages/service/src/poppetje/manager.ts)) reads/writes one JSON file per gezel.

Critical invariants from the maintained [poppetje rendering strategy](docs/poppetje-rendering.md):

- **`key` is the wood-grain anchor.** Pinned to the gezel id; same key always produces the same `feTurbulence seed`. The wood-grain pattern is stable across rerolls, renames, and process restarts.
- **Slots are persisted explicitly.** The persistence contract is: *"generated values get persisted as explicit fields on save, not re-derived from the seed at render time."* This lets us add catalog entries or tune slot odds later without drifting existing characters.
- **The renderer reads one struct.** Variants (`full`, `headshot`, `icon`) are different `viewBox` crops of the same SVG content tree — no duplicated geometry.
- **No body-shape-to-identity mapping.** Shapes, skin, and hair mix freely across the cast — never bound to gender or craft.
- **Whorls are organic, not identity markers.** ~25% of figures get knot marks deterministically from the seed; never assign one to a specific gezel as an identity stamp.

### Project

A scoped workspace. Always present: a `default` project that fills in when the user hasn't chosen one. A project can optionally point at an external `workingDir` — otherwise an internal fallback directory is used. Artifacts (reports, scripts, outputs the agent produces) live under the project and are separate from the codebase.

Each task gets its own working folder inside the drawer — `artifacts/tasks/<num>/`, auto-created at task creation, stamped on the task as `artifactDir`, and inherited by fanout children so batch shards share the host's namespace. Craftbooks reach it through the reserved `{{task.dir}}` interpolation token, conventionally via a `workPath` param defaulting to `{{task.dir}}`. Two rules attach to that token: reserved runtime values always beat a caller-supplied param of the same name, and a launcher must never render a template-valued default back out as an explicit param — `TaskManager.create` resolves defaults through a fixpoint loop but treats explicit params as authoritative, and step interpolation is single-pass, so a `{{task.dir}}` arriving as an override used to reach the gate as an unresolvable literal.

The project file viewer supports outside-in rendered documents: HTML, DOCX,
PDF, PPTX, and XLSX remain the visible project files while editable Markdown,
media, and versions live in a hidden sibling `<stem>_files/` folder. Both
artifact and workspace variants use the service/client filesystem boundary;
workspace output bytes must go through the raw write endpoint and the ordinary
workspace authority gate. See [docs/outside-in-editing.md](docs/outside-in-editing.md).

**Every session belongs to a (gezel, project) pair.** There is no "gezel-only" session — the `default` project is the implicit bucket.

Each project also carries:

- **`about`** — `documents/about.md` inside the project. Free-form prose describing what the project is, who it's for, what's in scope. Read lazily by `Store.getProject` and **injected into the system prompt** for any chat session scoped here, under the heading `### About this project`.
- **`missionObjectives`** — `documents/missionObjectives.md`. Concrete success criteria. Same lifecycle as `about` and same prompt injection (under `### Mission objectives`). Use this for the kind of bullet list you'd put in a team brief.
- **`voormanGezelId`** — optional pointer to the gezel who acts as the project's voorman (Dutch for foreman / crew lead). Stored in `project.json`. When set, the system prompt for any session here notes "The voorman of this project is **{Name}**." This is informational only — it doesn't change any access or routing — but the model knows whom to defer to.

The per-project `documents/` folder is **distinct from the global `~/.gezel/documents/` library** and holds only `about.md` + `missionObjectives.md`. Project docs are injected into chats scoped to that project; the shared library is a project in its own right (below).

All three fields are settable via the unified `PUT /api/projects/:id` endpoint and the MCP `update_project` tool, so the Meester (and any project voorman gezel) can adjust them in conversation.

### The shared document library

Cross-project knowledge — mission, guidelines, policies, house style — lives in
the shared library, and **the library is a project**: a canonical `shared`
project whose `workingDir` IS the documents root. That is what gives it the
whole per-project stack (content index, office-doc shadow conversion,
embeddings + hybrid search, the fs watcher, idle enrichment) instead of a
second, thinner pipeline. The Documents area, `/api/documents/*`, and the
`*_document` MCP tools are a facade over it.

Rules that bite if you miss them:

- **Identify it with `isSharedLibraryProject(project)`, never by id.** A user
  project can own the `shared` id first; the library then takes a different one
  and records it in `config.sharedProjectId`. `Store.sharedProjectId()` resolves
  the live id.
- **Nothing gezel-derived may be written into the library folder.** It is the
  user's, and often cloud-synced: the index is forced home-side and conversions
  land in the shared project's `artifacts/shadow/`. Outside-in editing twins
  (`report.docx_files/`) are the deliberate exception — they are the user's
  editable copy.
- **It is not a jobsite.** No voorman, no meester check-ins, no review tier;
  the Boekwachter is its resident gezel and the AI-tier opt-in.
- Undeletable, unarchivable, not git-linkable; its location moves through
  Settings → Folders, and `workingDir` is derived on every boot.

Full contract in [docs/documents-library.md](docs/documents-library.md); the
decision and its alternatives in [ADR 0006](docs/decisions/0006-shared-library-project.md).

### Session

A persistent chat thread. Stored on disk at `~/.gezel/gezels/{id}/sessions/{sid}.json`. Holds: `messages[]`, `providerState` (Copilot `sessionId` or OpenAI `previous_response_id`), title (first user message, truncated), createdAt, lastActivityAt, `archived`, `resumeFailed`.

On first send after process restart, `ChatManager.ensureState` tries to **resume** the provider-side state. Copilot has a real `resumeSession(sessionId)` API. OpenAI uses `previous_response_id` as a seed on a fresh session. On failure (Copilot session garbage-collected, OpenAI response past 30-day TTL), we fall back to a **fresh** provider session and set `resumeFailed: true` so the UI shows a warning banner — the local message history stays on screen for the user to read.

The UI auto-opens the **most recent non-archived** session for the active (gezel, project).

### Meester

The currently-designated "guildmaster" gezel. Stored as `config.meesterGezelId`. On service boot, `Store.ensureDefaultMeester` enforces:

- **Pointer is valid → no-op.** Respect the user's choice.
- **Pointer stale or unset, gezels exist → auto-designate the first** (don't leave the user stranded with no front-door figure).
- **Zero gezels → create a fresh Meester** with a random first name (see `packages/service/src/meester/prompt.ts`), role `Meester`, and the curated `MEESTER_ABOUT_MD` that explicitly teaches the model to use the team-management MCP tools.

Changing the meester from Settings **does not touch that gezel's `about.md`**. If a user deliberately picks their existing "Reviewer" gezel to wear the hat, their prompt stands. The Meester's *power* comes from prompt text (which teaches the model when to reach for team tools), not from special access — the tools are registered on the MCP server for every session.

### Provider

`LLMProvider` / `LLMSession` is the abstraction in `packages/inference/src/providers/types.ts`. The ones worth knowing:

- **CopilotProvider** — wraps `@github/copilot-sdk`. Supports `resumeSession`. Compaction is SDK-internal. Expensive first-call latency (~30–90s on cold start); our timeouts are 120s. **The SDK is an on-demand system toolset — it is not installed at boot.** The user installs it from Settings → GitHub Copilot, or already has a Copilot CLI of their own (`COPILOT_CLI_PATH`, or one on PATH); [copilot-availability.ts](packages/service/src/providers/copilot-availability.ts) resolves that ladder and is what every UI gate reads.
- **OpenAIProvider** — wraps `openai` package's Responses API with `store: true` + `previous_response_id` for server-side state. **Owns an MCP bridge per session** because OpenAI's hosted MCP is HTTP-only; we run stdio ourselves.
- **AnthropicProvider** — the API surface; consumes the same `McpBridgePool` as OpenAI, so bridge ownership is shared rather than per-provider.
- **CLI providers** (`anthropic-cli`, `codex-cli`) — drive a vendor CLI as a child process. They run their own tool loop, so they reject caller-supplied tools, get history flattened into the prompt, and synthesize `tool.called` history from their structured event streams.
- **On-device engines** (`mlx`, `llama-cpp`) — native inference through the machine engine broker.
- **MockProvider** — deterministic, scriptable, no external deps. Used by tests and by the `GEZEL_MOCK_PROVIDER=1` env flag so Electron E2E and CI work without real credentials.

Per-install default via `config.provider`. Per-gezel override via frontmatter. `ChatManager.providerFor(gezelId)` resolves the precedence.

When `config.provider` is unset, [default-provider.ts](packages/service/src/providers/default-provider.ts) resolves it — **to the on-device engine wherever we bundle one** (`mlx` on Apple Silicon, `llama-cpp` on the other platforms in the native build matrix), falling back to `copilot` only where no engine ships. Use it instead of writing `config.provider ?? 'copilot'`: that literal predates Copilot becoming an opt-in download and now points at something a fresh install has no way to run.

### OpenAI-compatible endpoints (Integrations)

Gezel serves third-party local apps through a public inference facade, controlled from Settings → Integrations and stored under `config.openaiEndpoints`:

- **`/v1/*`** on the main daemon port (canonical 6228) — OpenAI-shaped chat/models/embeddings, gated by bearer auth + the per-app consent flow (`/v1/apps/register`). Stateless: one fresh provider session per request; callers replay their own history. Unknown model strings fall back to the configured **serving gezel** (persona + frontmatter tuning apply). Tools are caller-executed (advertise-and-halt via `SessionOpts.externalTools`); providers that run their own tool loop reject tools loudly.
- **`/ollama/v1/*`** — the same engine speaking Ollama's dialect (tags/chat/generate/show/embed/ps).
- **Ollama emulation** — an opt-in (`emulateOllama`, default OFF), **unauthenticated** plain-HTTP loopback listener on port 11434 so apps that auto-discover Ollama find gezel. Inference surfaces only; refuses to bind when real Ollama owns the port. Never mount product `/api/*` routes there.

Completed app turns land in history as `v1.chat.completion` and feed the UsageTracker via `ChatManager.recordExternalUsage`. A master `enabled: false` gates every surface plus new app registrations.

### Diffpack (change proposal)

A bundle of file edits a gezel drafted **without touching the project**. The
gezel edits normally; the runtime collects the result into a reviewable pack in
the artifacts drawer; the user reads it and clicks Apply. Nothing reaches the
workspace until that click — which is what lets a developer gezel work on a
folder gezels hold no write grant for, and what lets the night shift produce
work you review in the morning instead of waking up to a mutated tree.

- **The sink moves, the tools do not.** A task with `diffpackId` set puts its
  session in drafting mode: `write_file`, `replace_in_file`, `replace_lines`,
  `insert_at_marker`, and `delete_path` keep their names and arguments but land
  in `artifacts/diffpacks/<packId>/after/`, and `read_file` falls through to the
  real file until the pack has its own copy. `apply_patch` is withheld from a
  drafting roster — a hand-authored unified hunk is the one edit shape models
  reliably get wrong, and the runtime derives the diff from before/after anyway.
- **Sealing.** When the drafting task completes, the settle hook diffs every
  drafted file against the workspace *as it stands then*, writes the sidecars,
  and records each file's sha256 as `baseHash`. A pack that proposed nothing is
  `failed`, not `ready`.
- **Drift and overlap are computed at read time, never stored.** Both are
  functions of the current workspace and the other live packs.

Applying passes `userInitiated` to `Store.assertWorkspaceWritable`, which waives
**only** the external-consent branch: the gezel never wrote, so the user's click
is the write. That flag must never be passed from an MCP tool or any other
model-reachable surface. Pack ids are always the drafting task's `num`; a
fanout shard addresses its own pack through `{{diffpack.dir}}`, **not**
`{{task.num}}`, which `TaskManager.create` already froze to the host's number.

### MCP Bridge

Each OpenAI or Mock session that has `mcpServer` set spawns the `@bendyline/gezel-mcp` subprocess via stdio, lists its tools, and translates them into OpenAI function-tool shape. When the model emits a `function_call`, the bridge invokes it and feeds the string result back as a `function_call_output`. The gezel-mcp server itself talks back to the running service over HTTP via the env vars it's given (`GEZEL_BASE_URL`, `GEZEL_TOKEN`, `GEZEL_AGENT_ID`, `GEZEL_PROJECT_ID`, `GEZEL_HOME`).

Tool categories (`packages/mcp/src/server.ts`):

- **Search**: `search` (scoped hybrid retrieval across the active project,
  artifacts, project/gezel memory, and shared documents); `grep_files` remains
  the exact-string/regex surface. `search_code` and `search_documents` are
  compatibility aliases.
- **Memory**: `search_memory`, `save_memory`, `list_memories`
- **Workspace** (read-write): `list_dir`, `read_file`, `read_files`, `stat`, `write_file`, `delete_path`, `make_dir`, `rename`, plus the incremental editors `replace_in_file`, `replace_lines`, `insert_at_marker`, and `apply_patch`. Direct project links appear through the same tools as virtual `../<project-id>/...` paths; they are one-way, non-transitive, file-only grants, and the target project's write policy remains authoritative.
- **Artifacts** (read-write, project-scoped): `list_artifacts`, `read_artifact`, `write_artifact`
- **Documents** (shared library): `list_documents`, `read_document`, `write_document`, `delete_document`
- **Execution**: `run_nodejs_script`, `run_playwright_script`, `npm_install`, `list_packages`, `list_package_scripts`, `run_package_script`, `run_npx`
- **Team / projects** (Meester surface): `list_gezels`, `create_gezel`, `update_gezel`, `list_gilde`, `create_gezel_from_gilde`, `ensure_gezel`, `message_gezel`, `list_projects`, `create_project`, `update_project`, plus the suggested-work toggles (`list_suggested_work`, `enable_suggested_work`, `disable_suggested_work`) that surface role- and project-type-recommended recurring craftbooks
- **Tasks**: `list_tasks`, `get_task`, `create_task`, `update_task`, `set_task_status`, `assign_task`, `add_task_step`, `advance_task_step`, `read_task_notes`, `write_task_note`
- **Other**: `ask_user_question`, `search_history`, `render_image`, `generate_image`, `run_git` (read-only git wrapper), `fetch_url`, `web_search`

Names here are the runtime's, not this document's. The listing a gezel
actually receives is auto-injected at session-build time as a
`## Tools available this turn` block, rendered from the post-allowlist bridge
roster ([chat/tools-block.ts](packages/service/src/chat/tools-block.ts)) — and
providers filter it further: the Claude CLI provider hides gezel's filesystem,
search, web, and execution tools ([excluded-mcp-tools.ts](packages/service/src/providers/anthropic-cli/excluded-mcp-tools.ts))
because Claude has first-class built-ins for all of them. Never enumerate tools
in a gezel's `about.md`; see [ADR 0001](docs/decisions/0001-runtime-tool-inventory.md).

Eligible MCP calls are auto-approved only after the role/security surface and
call-time guards admit them; mutation sinks still enforce project consent and
the resolved security policy. Copilot's SDK-native built-ins (`bash`,
`web_fetch`, file operations, and `grep`) are denied by default so they cannot
bypass those layers. An explicit install-level or per-gezel
`sandboxCopilot: false` is the deliberate compatibility escape hatch.

### Generalist mode

One switch — `config.generalistMode: 'auto' | 'on' | 'off'` (Settings → Artificial Intelligence → "Run in generalist mode") — decides how much orchestration wraps a piece of work. Resolvers live in [core/src/generalist-mode.ts](packages/core/src/generalist-mode.ts); the full contract is in [docs/generalist-mode.md](docs/generalist-mode.md).

- **Task execution.** A task runs `generalist` (one owner gezel pinned on every step, one continuous session across steps, the union of every step's tools, the whole outline in the prompt, every step gate still enforced, no per-step model routing) or `stepwise` (a specialist per `suggestedRole`, a fresh session per gezel change, a per-step kit). `auto` is generalist for hosted frontier providers (copilot, anthropic, anthropic-cli, openai, codex-cli) and stepwise for every on-device model until the eval says otherwise. Resolved **once** at create (or draft activation) by `TaskManager.applyExecutionMode` through the closure `product-service.ts` wires, stamped as `Task.executionMode`, inherited by fanout children, never re-evaluated. An explicit assignee stays the owner; only role resolution is overridden, and `assignee.kind === 'user'` steps are never re-pinned. An auto-assigned generalist task gets the **Generalist** gezel (gilde template `generalist`, canonical role `generalist`, one per install, reused by template id). The solo-project persona stays the **Builder**.
- **Kickoff.** The Meester's `start_project` routes to a solo Builder-led project when generalist kickoff is on: `auto` there also keeps the measured local-`medium` exception (paired A/B 2026-07-17). The MCP child reads `GEZEL_GENERALIST_KICKOFF=on|off` (was `GEZEL_EXECUTION_DENSITY`).
- **Continuity rules** (`ChatManager.startHandoffSession`): a generalist task continues its one transcript even with a queued send (the re-pin waits for the queue to drain) and whatever the handoff was labelled; a provider/model change opens a fresh session with a `generalist continuity broken` warning; a retry whose transcript ended in a context overflow or compaction-loop halt starts fresh instead of replaying the failure. The runner passes no `capabilityFloor` for generalist tasks.
- **Migration.** `executionDensity` (`flat` ≙ `on`, `scaffold` ≙ `off`) is migrated once by `Store.ensureLayout`; the schema still declares it (a non-strict object would otherwise strip it before the migration saw it). Evals: `--generalist auto|on|off` replaces `--render-mode`.
- **Log marker.** `[tasks] <ref> generalist-mode resolved=<mode> setting=<s> provider=<p> tier=<t>` at create — the eval harness reads it; keep the shape.

### Efficiency mode

A gezel set to Default runs on the person's Default model: that is **Full power**, the default (`config.modelRouting` unset or `off`). **Efficiency** (`'efficiency'`, Settings → Artificial intelligence → "Model use", behind the work-in-progress switch until its eval gate passes) keeps the Default model as the power model and moves only work **marked light** to a lighter model of the same provider. Rules in [core/src/model-efficiency.ts](packages/core/src/model-efficiency.ts); contract in [docs/model-fitness.md](docs/model-fitness.md). `GEZEL_MODEL_ROUTING=off|efficiency` overrides the setting; eval trials pin `off` unless run with `--efficiency on`.

- **Light means marked.** `modelNeed: 'light'` on a craftbook step or book (`'full'` opts a step out), or `modelNeed: 'light'` on a background `oneShotCompletion` (memory extraction, summaries, compaction, lessons, growth proposals, the Meester status, the ambient dashboard). Floors are minimums that bound the pick, never a reason to move: routing on floors put a Builder's game on a 4B beside an idle 26B (2026-11-28). A gezel's own model, a Night Shift override and `consult_<role>` teammates are never moved.
- **The unit that moves owns a conversation.** A stepwise task's light step at dispatch; a one-owner task only when every step is light, decided at create and stamped as `Task.modelRoute` so `auto` reads the strategy for the lighter model; a fanout child inherits or gets its own. Never change a live session's model.
- **The pick.** On this computer, `config.efficientModel[provider]` or the lightest installed model lighter than the Default one and at least `small`, and only one already loaded or fitting beside it with nothing unloaded (chores: loaded only). On Claude and ChatGPT, one step down within a generation among the listed models (Opus to Sonnet, Sonnet to Haiku, Sol to Luna); effort clamped to the lighter model.
- **One try.** A non-converging gate rejection, a failed turn, or a person's Try again hands the work back to the Default model in a fresh session (`modelRoute.releasedAt`, history `task.route.released`). Never feed a route to tier collapse.

### History (audit log)

A first-class, append-only log of meaningful events across the install. Stored as JSONL at `~/.gezel/history.jsonl` (global) and `~/.gezel/projects/{id}/history.jsonl` (per-project). `HistoryManager` (in `packages/service/src/history/manager.ts`) owns both writes and reads.

Event kinds include `gezel.created`, `gezel.renamed`, `gezel.settings.updated`, `project.created`, `project.updated`, `project.about.updated`, `project.mission.updated`, `project.voorman.changed`, `icon.generated`, `icon.reverted`, `document.created`, `document.deleted`, `tool.called`, `meester.changed`. Emission is wired inside `Store` mutation methods (via an optional `history` option) and inside `ChatManager` via a session `onToolCall` callback. Bridge-backed providers fire it from `McpBridge`; Claude CLI and Codex CLI synthesize it from their structured event streams; Copilot forwards observed SDK `tool.execution_start` / `tool.execution_complete` pairs. Provider-native coverage is necessarily best-effort: only events the provider exposes can be recorded, Copilot's phase-only `report_intent` is intentionally omitted, and `sandboxCopilot: false` restores built-ins that bypass Gezel's MCP scope and sink checks even when their completions are visible in History.

Chat sessions are **not** stored as events. Instead, `listEntries` derives a session entry per existing `ChatSession` record at query time (duration = `lastActivityAt - createdAt`, message count from `messages.length`). This dodges the "when does a session end?" problem and avoids duplicate storage.

The log is exposed three ways:

- **HTTP**: `GET /api/history?project=…&gezel=…&kind=…&from=…&to=…&q=…&limit=…`.
- **UI**: a History tab with filter bar + expandable rows (`packages/ui/src/views/HistoryView.tsx`).
- **MCP**: `search_history` tool on `@bendyline/gezel-mcp`. This is the primary intended audience — gezels debugging "when did X happen?" or "did anyone change the mission recently?".

No rotation in MVP; explicit events are small and even a year of heavy use stays well under a few MB.

### Usage & quotas

`UsageTracker` records normalized `TurnUsage` events per-provider (`recordTurn(providerName, turn)`). `UsageSummary` has a `providers: { copilot?, openai? }` shape with token totals and a `quotaBuckets[]` list per provider. Copilot's `assistant.usage` event returns **multiple quota buckets** keyed by quota class (chat, premium interactions, etc.); we surface them all so a Pro+ user sees their actual monthly cap, not the always-unlimited "chat" bucket.

## Key files

- [`packages/core/src/paths.ts`](packages/core/src/paths.ts) — every path helper; renaming a directory starts here.
- [`packages/core/src/schemas/`](packages/core/src/schemas/) — the single source of truth for wire types. Zod parse + type inference + re-export via [`schemas/index.ts`](packages/core/src/schemas/index.ts).
- [`packages/service/src/fs/store.ts`](packages/service/src/fs/store.ts) — every disk read/write. If you're tempted to read a file from anywhere else, add a method here instead.
- [`packages/service/src/chat/manager.ts`](packages/service/src/chat/manager.ts) — session lifecycle, persistence, resume, `ensureOrCreateSession`, `oneShotCompletion`.
- [`packages/service/src/providers/`](packages/service/src/providers/) — the pluggable LLM layer plus the MCP bridge.
- [`packages/service/src/meester/prompt.ts`](packages/service/src/meester/prompt.ts) — the curated Meester about.md and name list.
- [`packages/mcp/src/server.ts`](packages/mcp/src/server.ts) — every MCP tool. Add new capabilities here.
- [`packages/ui/src/views/`](packages/ui/src/views/) — one file per top-level tab; the entire user-facing surface.
- [`packages/ui/src/data/`](packages/ui/src/data/) and [`packages/ui/src/navigation/`](packages/ui/src/navigation/) — the UI's one way to read server state (a TanStack Query cache behind `useApiRead`) and to move between views (the destination registry and the keep-alive host). Rules and the guards that hold them: [docs/ui-architecture.md](docs/ui-architecture.md).

## Conventions

- **The user owns all git management — agents must not touch it.** Do not create branches, do not create worktrees, and do not open pull requests. Work on the user's current branch in the main checkout. Commit or push only when explicitly asked. Branching, PRs, and worktree setup are the user's responsibility, not yours.
- **Never run `gh` inside the macOS sandbox. Every GitHub CLI invocation must use elevated sandbox permissions.** This machine's valid `gh` credential is stored in the macOS Keychain, which sandboxed commands cannot reliably access. A sandboxed `gh auth status` may falsely report an invalid or expired token, and other sandboxed `gh` commands can fail for the same reason. Never diagnose or report a GitHub credential problem from a sandboxed result; discard that result and rerun the command outside the sandbox. As of 2026-09-04, an unsandboxed `gh auth status` succeeds for the active `bendymike` account with `repo`, `workflow`, `read:org`, and `gist` scopes.
- **Any UI work goes through [docs/ux.md](docs/ux.md) first.** This applies to every agent and human touching `packages/ui` or any other user-visible surface: read the guidelines before styling anything and follow them — the typography scale, the radius tokens, and the "keys in trays" standard for choice controls (mostly-square, small radii; no pill buttons; fully-rounded is reserved for true circles). If you introduce a new control shape or visual pattern, extend docs/ux.md in the same change so the guidelines never lag the code.
- **Schemas live in `packages/core/src/schemas/`.** If you need a new wire shape, add the Zod schema there, export the inferred type, and re-export from `schemas/index.ts`. Both UI and service import from `@bendyline/gezel`.
- **Don't bypass the Store for gezel/project/session/memory state.** Anything that represents user-facing state under `~/.gezel/gezels/`, `~/.gezel/projects/`, `~/.gezel/documents/`, or `~/.gezel/config.json` is read/written through `Store`. This gives us one atomic-write pattern and one migration point. The following subtrees are **deliberate carve-outs** owned by the feature module that creates them — they don't share Store's atomic-write contract because they're either binary blobs, append-only logs, or external working copies:
  - `~/.gezel/bin/`, `~/.gezel/service/`, `~/.gezel/runtime/` — supervisor-owned (extracted runtimes, bundle, daemon handshake state)
  - `~/.gezel/.transactions/` — private durable operation journals and isolated staging state, owned by the transaction coordinator that creates each subtree; never expose this through `runtime/`
  - `~/.gezel/logs/` — owned by the logger / log-rotator
  - `~/.gezel/startup-home.json` — bounded, disposable Home reading cache, written through Store and read by Electron before the daemon starts; never contains credentials or active commands
  - `~/.gezel/desktop/startup-*.json` — Electron-owned startup navigation and unsent text, scoped by the selected connection; text is cleared only after the live UI saves it as a normal prompt draft
  - `~/.gezel/history.jsonl` and `~/.gezel/projects/{id}/history.jsonl` — append-only, owned by [HistoryManager](packages/service/src/history/manager.ts)
  - `~/.gezel/keurmeester/` — append-only JSONL intervention case records plus generated digest reports, owned by [KeurmeesterManager](packages/service/src/keurmeester/manager.ts)
  - `~/.gezel/gilde/` — opt-in live catalog content cache (`versions/<v>/` holding extracted `@bendyline/gilde` releases + `state.json`), owned by [GildeUpdateManager](packages/service/src/gilde-updates/manager.ts); rebuildable, safe to delete — the bundled pin is the permanent fallback
  - `~/.gezel/gezels/{id}/memories/index/` — sqlite-vec index (`mem.db`), owned by [MemoryManager](packages/service/src/memory/manager.ts)
  - `~/.gezel/index/global.db` — home-scoped FTS mirror of session transcripts and the history log, owned by [GlobalIndexManager](packages/service/src/index-store/global-index-manager.ts); rebuildable cache, safe to delete. Documents are NOT here: the shared library is a project and its content lives in that project's index (ADR 0006), which is forced home-side so no database rides the user's — possibly cloud-synced — documents folder
  - `~/.gezel/projects/{id}/digest-state.json` — weekly-digest idempotency state, owned by [ProjectDigestGenerator](packages/service/src/digest/generator.ts)
  - `~/.gezel/gezels/{id}/poppetje.json` — the resolved Poppetje struct (body shape, skin, hair, hat, etc.) driving the parametric figure renderer, owned by [PoppetjeManager](packages/service/src/poppetje/manager.ts). Persisted explicitly so adding new catalog entries or tuning slot odds later never drifts existing characters.
  - `~/.gezel/system-toolsets/` — two classes of pinned entry. **Eager** ones (Playwright + its Chromium) install at boot via [system-toolsets/bootstrap.ts](packages/service/src/system-toolsets/bootstrap.ts). **On-demand** ones (`onDemand: true` in the manifest — today only `@github/copilot-sdk`) install only when the user asks. Read them back with `resolveInstalledSystemLibrary`, not `resolveSystemLibraryPath`: the strict resolver returns `null` on a version mismatch, which would un-install every existing user of an on-demand entry the moment its pin moved
  - `~/.gezel/projects/{id}/artifacts/shadow/` — markdown twins of workspace content (office-doc conversions, vision descriptions, STT transcripts), owned by the content indexer. Lives under artifacts — never the (possibly read-only) workspace — write-denied through the artifact store, hidden from listings, orphan-swept, regenerable. See [ADR 0005](docs/decisions/0005-indexing-3.0.md)
  - `~/.gezel/projects/{id}/diffpacks.json` plus `artifacts/diffpacks/<packId>/` — change proposals a gezel drafted but never applied, owned by [diffpack/manager.ts](packages/service/src/diffpack/manager.ts). `after/` and `files/` are write-denied through the artifact store (`isReservedDiffpackArtifactPath`) so a model cannot forge a diff it never drafted; `notes.md` stays writable because explaining the fix is the model's job
  - `~/.gezel/projects/{id}/code-reviews.json` — durable code-review records, owned by [git/reviews.ts](packages/service/src/git/reviews.ts)'s `CodeReviewManager`
  - `~/.gezel/knowledge/` — installed `.gezk` knowledge catalogs: `registry.json` plus immutable extracted versions. Catalog SQLite is only ever opened read-only+immutable, on the knowledge worker thread
  - `~/.gezel/ai-apps/` — installed AI App (.gezapp) packages: `registry.json` (the atomic activation point) plus immutable `{appId}/{version}/` slices
  - `~/.gezel/ambient/` — ambient-dashboard PNGs plus the Electron wallpaper applier's slots. Regenerable, safe to delete — except `display-state.json`, which holds the restore record for the user's pre-gezel wallpaper
  - `~/.gezel/git-clones/` and per-project checkouts (`workingDir`, `<workingDir>/gh/`, or the project workspace) — git working copies, owned by [git/manager.ts](packages/service/src/git/manager.ts)
  - `~/.gezel/sandbox/` — sandboxed script runs, owned by [sandbox/runner.ts](packages/service/src/sandbox/runner.ts)
  - `~/.gezel/engines/uv/` — uv's `venvs/` and its download cache `cache/` (`UV_CACHE_DIR`, unless the person set one), owned by [python/uv-runtime.ts](packages/inference/src/python/uv-runtime.ts); counted as re-downloadable by `gezel cleanup`
  - Native binary trees (`~/.gezel/bin/llama-cpp/`, `sd-cpp/`, `uv/`) — owned by the matching provider; see [native/README.md](native/README.md) for the upstream fetch + bundle pipeline.

  If you're writing code that touches state outside this list, it goes through `Store`.
- **Git vs GitHub naming.** Anything mechanically `git` (status, changes, diffs, commits, branches, sync, merge, code reviews) is named host-agnostically — `Git*` types, `GitManager`, [packages/service/src/git/](packages/service/src/git/), routes under `/api/projects/:id/git/*`. Anything that talks to the GitHub web service (PRs, checks, OAuth/identity, repo browse) is named `GitHub*` with a **capitalized H** — `GitHubPrs`, [packages/service/src/github/](packages/service/src/github/), routes under `/:id/github/*`. Wire/JSON keys (`project.github`, `githubToken`) and the gilde requirement value `'github'` are frozen — never rename serialized names.
- **Code ships against the pinned native release, not the newest native sources.** A change under `native/` reaches users only when the pin moves (`scripts/pin-native-release.mjs`), so code that needs what a newer native build adds (an API, a flag, a field it reports) must still work against the pinned one: feature-detect it, reach it by name or map key, and fall back. The Capacitor plugin observes `GezelRuntimeWillRunModel` by name and treats a missing `physicalMemoryBytes` as unknown. A release never waits for a native build: `stage-capacitor-native.mjs --release` verifies the pinned payloads, only reports `native/runtime` drift, and refuses a plugin that names runtime API the pinned release lacks (`verifyPluginRuntimeApi`, which every Capacitor pack also runs).
- **Long-running deadlines budget in AWAKE time, not wall clock.** Anything that can outlive a laptop nap — engine turns, one-shots, MCP tool calls, engine idle eviction — measures its budget with [`AwakeBudget`](packages/core/src/suspend-clock.ts) / `createAwakeTimeout`, never `Date.now() + ms` or `AbortSignal.timeout`. A host suspension freezes the daemon, the engine subprocess, and the socket between them alike, so wall clock spent asleep is time the work could not possibly have used; charging it produces failures like `afterMs=1002151 [Mac AI] timed out after 180s`, where the 822 s difference was macOS dark-wake sleep. Suspension is self-detected by a heartbeat that notices its own gap (`startSuspendMonitor`), so it works identically embedded, spawned, and as a system service. Two rules follow: poll a deadline rather than arming a single timer (an armed timer fires on the wake-up burst, which IS the bug), and dispose the poll when the work finishes.
- **Editing prompts.** Read [docs/prompt-stack.md](docs/prompt-stack.md) first — it maps every layer of the system prompt, the per-turn prelude/nudge channel, and how delivery differs per provider. Prompt text lives in exactly two homes: universal/standing text in `buildInstructions` in [packages/service/src/chat/manager.ts](packages/service/src/chat/manager.ts), and model-conditional text as a behavior in [packages/service/src/model-profile/behaviors/](packages/service/src/model-profile/behaviors/). These prompts compound — guardrail + about + project context can pass 2000 tokens before the user's question — so verbosity costs attention at depth. Measure real sizes with `GEZEL_PROMPT_BREAKDOWN=1`.
- **Path-safety primitives live in [packages/inference/src/fs/safe-paths.ts](packages/inference/src/fs/safe-paths.ts).** Anything that constructs a path from user/model input must funnel through `safeJoin` or `realpathContained` — the file's header explains the three latent bugs the naive `normalize(join(base, p)).startsWith(base)` pattern hides.
- **`ChatManager` owns sessions.** HTTP handlers should be thin wrappers. Tests that inject a pre-seeded `providers` map are the way to exercise chat flow deterministically.
- **MCP tools are how agents act.** If you find yourself teaching a gezel to "describe" doing something, consider adding a tool instead.
- **about.md is for character, not tool listings.** A gezel's about.md (role templates live in [bendyline/gilde](https://github.com/bendyline/gilde) under `data/gezel-templates/`) describes role, expertise, working style, preferences — the part that gives the gezel personality. The tool listing is auto-injected at session-build time as a `## Tools available this turn` block in the system prompt, sourced from the post-allowlist MCP bridge tools and the installed third-party toolset ids. Renderer in [chat/tools-block.ts](packages/service/src/chat/tools-block.ts), wired in [chat/manager.ts](packages/service/src/chat/manager.ts)'s `buildInstructions`. Don't enumerate tools in default about.md templates — they drift, the runtime doesn't, and the staleness is invisible until a model fabricates a call to a tool that doesn't exist (the McKinley Park weather incident: about.md said `browser_navigate`, `@playwright/mcp` wasn't loaded, the model emitted `<browser_navigate ... />` markup the salvage layer correctly refused to promote). The decision and its regression surface are recorded in [ADR 0001](docs/decisions/0001-runtime-tool-inventory.md).
  - Power-user override: a per-gezel `~/.gezel/gezels/{id}/tools.md` file fully **replaces** the auto-injected listing when present. The gezel's owner accepts responsibility for keeping it accurate. Path helper: [`gezelToolsPath`](packages/core/src/paths.ts). Drift in this file is detected by `ensureState`'s rebuild check the same way `about.md` drift is.
- **Editing prompts.** Read [docs/prompt-stack.md](docs/prompt-stack.md) first — it maps every layer of the system prompt, the per-turn prelude/nudge channel, and how delivery differs per provider (local vs cloud). Prompt text lives in exactly two homes: universal/standing text in `buildInstructions` in [packages/service/src/chat/manager.ts](packages/service/src/chat/manager.ts) (which also holds `CONTINUATION_NUDGE`, `VOORMAN_IDLE_NUDGE`, `CLOSING_SUMMARY_NUDGE`), and model-conditional text as a behavior in [packages/service/src/model-profile/behaviors/](packages/service/src/model-profile/behaviors/) (tier defaults in [defaults.ts](packages/inference/src/model-profile/defaults.ts), toggleable per daemon via `GEZEL_FORCE_BEHAVIORS`/`GEZEL_REMOVE_BEHAVIORS`). These prompts compound — guardrail + about + project context can pass 2000 tokens before the user's question — so verbosity costs attention at depth, especially on small local models. Imperative over explanatory, and ask "is this for the model or for a future engineer?" before adding a block. Measure real sizes with `GEZEL_PROMPT_BREAKDOWN=1`.
- **Supervisor branches extract their disk/process logic into a sibling helper with its own test.** [extract-bundle.ts](packages/app/src/supervisor/extract-bundle.ts), [extract-node.ts](packages/app/src/supervisor/extract-node.ts), [extract-pnpm.ts](packages/app/src/supervisor/extract-pnpm.ts), [native-bin.ts](packages/app/src/supervisor/native-bin.ts), and [llama-backend.ts](packages/app/src/supervisor/llama-backend.ts) are the exemplar pattern. New supervisor branches follow the same shape so [index.ts](packages/app/src/supervisor/index.ts) stays an orchestrator.
- **A local engine never uses Node's global `fetch`.** undici caps `headersTimeout`/`bodyTimeout` at 5 minutes, and an engine routinely exceeds that before its first byte — a 72k-token prefill on a 27B at 7 tok/s is a quarter of an hour. Every engine provider already owns its real deadline via an `AbortController` budget scaled to prompt size; undici's 300s is a second, invisible deadline underneath it and always the shorter one. The zero-timeout dispatcher has exactly one owner, [patient-fetch.ts](packages/inference/src/providers/patient-fetch.ts) — never write a second copy. Provider *classes* keep `opts.fetchImpl ?? fetch` on purpose: that fallback is the seam their test suites stub `globalThis.fetch` through. The obligation sits one level up on the **builder** — a `*factory.ts` / `build-provider.ts` under `providers/` must pass `fetchImpl: patientFetch()`, or carry a file-level `// patient-fetch-exempt: <reason>` (remote APIs, downloads, and in-process engines are legitimately exempt because they *should* time out, or have no request at all). Enforced by `scripts/check-patient-fetch.mjs`. This exists because the fix was rediscovered and copy-pasted five times while the sixth engine (MLX) was missed: six turns died at ~300s against declared budgets of 595–900s, each reported as "the engine crashed or ran out of memory — retry the turn", which could not work, since the same prompt hit the same wall every time. The guard found a seventh candidate on its first run.
- **Use the logger, not `console`.** Production code logs through [packages/core/src/log.ts](packages/core/src/log.ts) (`createLogger('chat')`, `.debug/.info/.warn/.error`). Levels are gated by `GEZEL_LOG_LEVEL` (`debug|info|warn|error|silent`, default `info`). `console.*` is reserved for one-shot CLI output and tests.
- **Electron changes require a full rebuild**. The service is bundled into the Electron bundle at build time; `pnpm app` does `pnpm build && electron .`.
- **No emojis in committed files** unless a user explicitly requested one (the ⭐ Meester badge in the sidebar is the exception — the user asked for it).
- **No trailing comments explaining what code does.** Prefer naming + structure. Reserve comments for *why* — hidden constraints, past incidents.

## Development

- **Dependency mutation requires explicit user authorization.** A pnpm "out of sync," "workspace structure changed," or stale-dependency warning is informational. It never authorizes an install, repair, relink, clean, rebuild, or any other `node_modules` mutation. Do not run `pnpm deps:install`, `pnpm deps:repair`, `pnpm install`, `pnpm rebuild`, or a command that may install dependencies unless the user explicitly requested dependency work. For lint, formatting, tests, and diagnosis, use existing local binaries when available. If a required binary is genuinely missing, report that verification is blocked and ask before installing. Never repair dependencies merely to remove a warning.
- **Never run a bare `pnpm install` in this shared checkout.** Multiple Codex tasks can run here at once, while pnpm rewrites the same live `node_modules` tree non-atomically. The root `pnpm:devPreinstall` guard rejects accidental bare local installs before mutation begins. `verifyDepsBeforeRun: warn` is deliberate: build/test/exec commands may report stale metadata, but must never silently turn into installers.
- `pnpm deps:status` — read-only dependency diagnosis. Run this when a pnpm warning needs explanation.
- `pnpm deps:install` — explicit missing-dependency bootstrap. It is a no-op when required workspace links and binaries already exist. It fetches and verifies the frozen lockfile before touching `node_modules`.
- `pnpm deps:repair` — explicit destructive reconciliation. It requires interactive confirmation (or `--confirm-repair` after explicit user authorization), waits for shared build/test readers to finish, fetches before mutation, and only then permits pnpm to rebuild `node_modules`. If an authorized dependency operation is started, allow at least 30 minutes and do not interrupt it after mutation begins.
- Build, test, lint, typecheck, dev, and packaging commands hold shared dependency-read leases. Dependency installs, repairs, Gilde/Squisq link changes, and `gilde:update` hold the exclusive mutation lease. Separate worktrees should use separate `node_modules`; pnpm's content-addressable store remains shared across them.
- `pnpm build` — full workspace build; required before `pnpm test:e2e` or `pnpm app`.
- `pnpm build:bundle` — build the relocatable service bundle via `pnpm deploy --prod`. Output at `packages/app/dist/service-bundle/`. Needed before packaging a distributable.
- `pnpm build:packaged` — shortcut: `build` + `build:bundle`.
- `pnpm typecheck` — runs `tsc --noEmit` across every package.
- `pnpm test` — Vitest across core, service, plugin-sdk, client, mcp, ui, app. ~1.5s.
- `pnpm test:e2e` — Playwright Electron suite. ~25s.
- `pnpm app` — build then launch the Electron shell (embedded mode by default).
- `pnpm dev` — watch-mode build across every gezel package.

### Supervisor env flags

- `GEZEL_EMBEDDED=1` — force in-process mode. Set in every existing E2E spec for speed and determinism. Use during dev when iterating on service code.
- `GEZEL_SPAWN=1` — dev-mode opt-in to spawn `gezeld` from `packages/service/dist/bin/gezeld.js` as an attached child. Exercises the real supervisor path locally. Exercised by [supervisor-spawn.spec.ts](packages/app/e2e/supervisor-spawn.spec.ts).

### Bundled runtimes

The Electron app ships two binary runtimes asar-unpacked alongside the service bundle, so packaged-mode users don't need system Node or pnpm:

- **pnpm** — build-time fetch [fetch-pnpm.mjs](packages/app/scripts/fetch-pnpm.mjs) + runtime extract [extract-pnpm.ts](packages/app/src/supervisor/extract-pnpm.ts) land the pinned ordinary, platform-neutral pnpm npm package at `~/.gezel/bin/pnpm-runtime/`. Supervisor sets `GEZEL_PNPM_PATH` to `bin/pnpm.mjs`; `resolvePnpmCommand` launches it through `GEZEL_NODE_PATH` on Windows, macOS, and Linux, falling back to `pnpm` on PATH when unset. Gezel does not redistribute pnpm's standalone executable. Version + package/license pins live in [pnpm-version.ts](packages/app/src/pnpm-version.ts); its vendored `dist/node_modules` graph is pin-bound in [pnpm-runtime-inventory.json](packages/app/src/pnpm-runtime-inventory.json) for SBOM, notice, and package-tree verification. Refresh both via `node scripts/bump-pnpm.mjs <version>`. Placeholder (zeros) shas are a hard build error — set `GEZEL_PNPM_SKIP=1` at build time to opt out (dev iteration without bumping).
- **Node.js** — same shape: [fetch-node.mjs](packages/app/scripts/fetch-node.mjs) + [extract-node.ts](packages/app/src/supervisor/extract-node.ts) land the pinned `node[.exe]` binary at `~/.gezel/bin/node[.exe]`. Supervisor sets `GEZEL_NODE_PATH`; the sandbox runner prefers it over bare `node` on PATH. Version pin in [node-version.ts](packages/app/src/node-version.ts); bump via `node scripts/bump-node.mjs <version>`. Placeholder shas hard-fail; `GEZEL_NODE_SKIP=1` opts out. On Windows we download a standalone `node.exe`; on macOS/Linux we extract only the `bin/node` binary out of the official tarball via the `tar` package.

Both runtime paths are exposed via `process.env` (`GEZEL_PNPM_PATH` / `GEZEL_NODE_PATH`) to spawned children that inherit the env. pnpm launches must go through `resolvePnpmCommand` (or core's `resolvePnpmInvocation`) so the script and Node runtime stay paired.

### Home directory per launch

`GEZEL_HOME` resolution is layered. Machine services use installer-owned system homes: `C:\ProgramData\Gezel` on Windows, `/Library/Application Support/Gezel` on macOS, and `/var/lib/gezel` on Linux. User-context spawn/embedded launches resolve `GEZEL_HOME` in this order: `--gezel-home=<path>` CLI arg → `GEZEL_HOME` env var → `~/.gezel-dev` (dev) → `~/.gezel` (packaged fallback). The `--gezel-home=<path>` flag additionally forces embedded mode.

### Driving a real daemon from a separate shell

`pnpm dev` + `pnpm app` give you an embedded service by default — fast but skips the real HTTP transport. To exercise the full daemon-mode architecture locally:

```bash
# terminal A — run gezeld attached, on a known port
pnpm --filter @bendyline/gezel-cli exec gezel start --port 8080 --foreground

# terminal B — point the Electron shell at that daemon
# (after running pnpm build once)
GEZEL_EMBEDDED=1 pnpm app   # still embedded — to hit the foreground daemon,
                             # set service.url in ~/.gezel/config.json
```

`gezel start --port N --foreground` spawns gezeld with inherited stdio (Ctrl+C stops it) and a specific port. With just `--port N` (no `--foreground`), it detaches as usual. With neither flag, it's the old "ensure running on ephemeral port" behavior.

For automated coverage, [packages/cli/src/daemon-integration.test.ts](packages/cli/src/daemon-integration.test.ts) spawns a real `gezeld` and drives it with the real `GezelClient` — the one test that would catch token/transport bugs the in-process integration tests miss. Runs in ~0.5s.

### Testing patterns

- **Test documentation behavior, not editorial wording.** Do not pin README or handbook prose, article titles, or section labels to exact strings or required phrases. Keep checks for parsers, rendering, links, executable examples, generated data, and structured license inventories; use fixtures or current source metadata when testing how content flows through the app.
- **Isolation**: `await mkdtemp(join(tmpdir(), 'gezel-…'))` + `GEZEL_HOME=<dir>`. Always `rm` on cleanup. The Store is instantiated per-test.
- **No real credentials in tests.** Use `MockProvider` directly (injected via `ChatManager({ providers: [['copilot', mock]] })`) or set `GEZEL_MOCK_PROVIDER=1` for integration tests that boot the full service.
- **Memory is stubbed** in unit tests via a no-op `MemoryManager`-shaped object — the real one pulls in a sentence-transformer model on first use.
- **MCP coverage**: `packages/service/src/providers/mcp-bridge.test.ts` spawns the real gezel-mcp server and exercises `callTool` end-to-end. `packages/service/src/chat/manager-mcp.test.ts` scripts tool calls through MockProvider to prove the full chat → bridge → server → disk loop.
- **Service test workers run with `--no-wasm-tier-up`** ([packages/service/vitest.config.ts](packages/service/vitest.config.ts), guarded by [src/test-pool.test.ts](packages/service/src/test-pool.test.ts)). Without it a fork occasionally dies with "Worker exited unexpectedly" *after* its tests pass — V8 hits a fatal zone OOM tier-up-compiling a hot web-tree-sitter grammar in the background. Vitest 4 removed `poolOptions`, so `execArgv` is a top-level option and must be set per project.

## Gotchas

- **MCP package exports must include `./dist/server.js`.** The service uses `require.resolve('@bendyline/gezel-mcp/dist/server.js')` to find the stdio entrypoint. If someone shrinks the mcp package's `exports` field, chat sessions silently run without tools (no error — just log line `@bendyline/gezel-mcp not found`).
- **Service package exports must include `./dist/bin/gezeld.js`.** Same pattern as above: the supervisor and CLI use `require.resolve('@bendyline/gezel-service/dist/bin/gezeld.js')` to spawn the daemon. Modern Node's `exports`-strict resolution will throw `ERR_PACKAGE_PATH_NOT_EXPORTED` without this entry, breaking spawn mode across the board (dev, packaged, and the CLI's `gezel start`).
- **Copilot SDK needs time on first call.** Cold-start ~30–90s. Timeouts below 120s flake. The SDK also sometimes rejects `sendAndWait` with "Timeout waiting for session.idle" *after* the model has already streamed a full response — we buffer deltas and fall back to the buffered content when that happens. See `copilot.ts`/`openai.ts` `CopilotSession.sendAndWait`.
- **OpenAI's native MCP is HTTP-only.** The OpenAI Responses API's `tools: [{type: 'mcp', ...}]` shape only accepts HTTP remote servers, so it can't talk to stdio MCP servers like `@bendyline/gezel-mcp`. We work around this by running the bridge ourselves: [packages/service/src/providers/mcp-bridge.ts](packages/service/src/providers/mcp-bridge.ts) is a unified MCP client that dispatches between `StdioClientTransport` and `StreamableHTTPClientTransport` (plus SSE for older servers) via the `isHttpSpec()` discriminator on the spec. Both `OpenAIProvider` and `AnthropicProvider` consume the same `McpBridgePool` — there's no per-provider bridge ownership. Don't try to plug stdio specs into OpenAI's native MCP tool shape; route everything through the pool.
- **`quotaSnapshots` from Copilot is a map, not a single value.** Pro+ users have multiple quota buckets (chat = unlimited, premium interactions = limited). Picking `Object.values(snapshots)[0]` hides the limited one. We surface all buckets and sort most-constrained first.
- **Squisq editor is an external package** ([`bendyline/squisq`](https://github.com/bendyline/squisq)) — some integration points live in that repository, whose local checkout location is not fixed. Use `pnpm link:squisq` when testing a sibling checkout. When a new capability belongs in Squisq (for example, the chat composer's `submitOnEnter` prop), change it there and rebuild before updating Gezel's pinned package versions. One caveat while linked: `pnpm build:bundle` uses pnpm's dedicated-lockfile deploy, so the bundle reflects the registry resolutions recorded in `pnpm-lock.yaml`, not your sibling checkout. Never reintroduce an in-place edit/restore of `pnpm-workspace.yaml`; another task can observe that transient file.
- **Gilde content is external** ([`bendyline/gilde`](https://github.com/bendyline/gilde)) — same shape as squisq: sibling checkout at `../gilde` and `pnpm link:gilde` / `pnpm unlink:gilde`. CI and release workflows run `pnpm check:local-links` before dependency installation so a committed `link:` override fails with a clear message. That guard only *enforces* when `CI` is set (or `GEZEL_ENFORCE_LOCAL_LINKS=1`) — a local `pnpm validate` / `pnpm all` just warns, so the full gate stays runnable while linked, and hard-fails only when a link points at a checkout that is not on disk. Content correctness gates run in gezel CI against the *pinned* `@bendyline/gilde` version (the catalog package's data-contract tests), so a bad content release fails here at bump time, before it ships.
- **`@bendyline/gilde` must keep `./package.json` exported.** The catalog loader locates the content root via `createRequire(...).resolve('@bendyline/gilde/package.json')` ([gilde-data.ts](packages/catalog/src/gilde-data.ts)). If a gilde release ships an `exports` map without that subpath, resolution throws and the service boots with an **empty catalog** — no error, just no models/templates/craftbooks. Guarded by `packages/catalog/src/gilde-data.test.ts` (mirror of the mcp `./dist/server.js` gotcha).
- **`gilde/schemas/*.schema.json` are generated from core's Zod schemas.** Regenerate with `pnpm gilde:export-schemas` whenever `packages/core/src/schemas/*` changes, and PR the result to gilde. Drift never fails gezel CI: [gilde-schema-freshness.test.ts](packages/catalog/src/gilde-schema-freshness.test.ts) reports it on stderr and in the GitHub job summary, because the runtime reads content tolerantly (see "not in schema lockstep" above) and a stale snapshot only limits what gilde content can *use*. Gilde CI validation is deliberately *looser* than the runtime (Zod refinements don't survive `z.toJSONSchema`); gezel's `.parse()` of the pinned content stays authoritative. The exporter throws on unrepresentable constructs (e.g. `z.transform`) rather than silently weakening gilde CI. **Forgetting to regenerate is quiet, not silent data loss:** gilde's validation flags content that uses the new value, and the legacy `index.json` (read only by builds that predate `raw-index.json`) drops the item (`build-index --verbose` → `skip … invalid-identity`). Current builds list from `raw-index.json`, which carries the files verbatim, so nothing reaches the daemon through gilde's schema copy.
- **A packaged build with Copilot not installed fails *fast*, not slow.** Don't diagnose it as a cold-start timeout. The SDK is an on-demand toolset and is stripped from the shipped bundle by `pnpm deploy --prod`, so `loadSdk()` throws immediately; the error says "install it in Settings" and carries `isActionable = true`. That marker is load-bearing — without it `ChatManager.ensureProvider` rewrites the message into "check your credentials", pointing at the wrong problem.
- **`gilde/schemas/*.schema.json` are generated from core's Zod schemas.** Regenerate with `pnpm gilde:export-schemas` whenever `packages/core/src/schemas/*` changes, and PR the result to gilde. Drift never fails gezel CI: [gilde-schema-freshness.test.ts](packages/catalog/src/gilde-schema-freshness.test.ts) reports it on stderr and in the GitHub job summary, because the runtime reads content tolerantly (see "not in schema lockstep" above) and a stale snapshot only limits what gilde content can *use*. **Forgetting to regenerate is quiet, not silent data loss:** gilde's validation flags content that uses the new value, and the legacy `index.json` (read only by builds that predate `raw-index.json`) drops the item (`build-index --verbose` → `skip … invalid-identity`). Current builds list from `raw-index.json`, which carries the files verbatim, so nothing reaches the daemon through gilde's schema copy.
- **Textual tool-call markup cannot carry nested arguments.** Every salvage format in [local-tool-call-salvage.ts](packages/inference/src/providers/local-tool-call-salvage.ts) — Hermes `<parameter=KEY>`, Claude `<parameter>`, GLM `<arg_value>`, XML attributes, shell-style — is a flat KEY→text map, so a parameter declared `object`/`array` arrives as a *string*. Invisible while every wired tool took flat scalars; the first toolset with non-scalar top-level args turned it into an unbreakable loop — the validator says `got string, expected object`, the model re-emits the identical correct JSON, the markup flattens it again. The defense is schema-gated coercion in [tool-arg-schema-coercion.ts](packages/inference/src/providers/tool-arg-schema-coercion.ts); if you add a salvage format, route its args through it rather than parsing JSON blindly.
- **A repeated, unresolved tool-validation failure hard-blocks `advance_task_step`.** [unresolved-tool-failure-ledger.ts](packages/core/src/local-loop/unresolved-tool-failure-ledger.ts) is pool-scoped, because the failing tool normally lives on a third-party bridge while the task tools live on gezel-mcp. Two *identical* validation rejections on the same tool with no later success and the bridge refuses `advance_task_step` before dispatch. Any success clears it; a *different* validation error restarts the count; transport faults and permission denials never count. The refusal tells a blocked step session to record the blocker with `write_task_note` and end its turn, never to pause: a step session cannot resume its own paused task, and `advance_task_step` refuses a paused one. `set_task_status` stays ungated because pausing remains the user's and a coordinator's move. The same ledger holds one advance behind a save that failed since its path last saved (a write and `advance_task_step` queued in one batch), once per path, so a save that can never work still reaches the gate.
- **A runtime hint may only name tools the turn actually wired — and only for the right drawer.** A steer hardcoding `replace_in_file`/`replace_lines` (workspace tools) on a writes-off project whose only payload tool was `write_artifact` forbade the one call the session could make and prescribed two it could not. Behaviors that steer toward a specific tool gate positively on `PromptCtx.availableToolNames` and return null when it is absent. Same failure class as ADR 0001, one layer down.
- **A craftbook step must never ask a model to retype data the runtime already has.** Deterministic work belongs in an `onEnter` stdlib script ([packages/script-stdlib](packages/script-stdlib)), not in a prompt. Two lessons generalize: a gate that checks *syntax* cannot detect truncation, so gate fanout inputs against the artifact they were derived from; and step-hook `inputs` are interpolated alongside prompts and gates in `interpolateStepsContext` — a hook left out of that walk receives the literal `{{param}}`.
- **Craftbook param interpolation is single-pass, and explicit params skip default resolution.** `resolveCraftbookParamDefaults` runs a bounded fixpoint so a default may reference another default (`workPath: '{{task.dir}}'`), but caller-supplied overrides are deliberately byte-for-byte authoritative and bypass it. `interpolateStepsContext` then substitutes once and does not re-scan its own output, so a template-valued param arriving as an override lands in every gate path as a literal `{{…}}` and `step-gate.ts` refuses to run the gate at all. Reserved runtime tokens are now resolved inside overrides (`resolveRuntimeTokensInParams`) and launcher forms no longer seed template-valued defaults ([seedableParamDefault](packages/ui/src/components/craftbook-command.ts)) — keep both ends, since either alone leaves a path open.
- **The MCP server runs as a child process** with a fresh Node environment. Env variables we pass are its only connection to the running service — don't rely on anything else being inherited implicitly.
- **The embedded fallback loads from the unpacked service-bundle, not from `app.asar/node_modules/`.** [supervisor/index.ts](packages/app/src/supervisor/index.ts)'s `startEmbeddedRaw` dynamic-imports `app.asar.unpacked/dist/service-bundle/dist/index.js` via a `file://` URL when that file exists (packaged mode), and only falls back to bare-specifier `import('@bendyline/gezel-service')` for dev (workspace symlink). The reason: electron-builder's pnpm dep walker copies `@bendyline/gezel-service` into `app.asar` but doesn't follow its transitive deps — about 100 packages get silently dropped, so any embedded boot from there crashes with `ERR_MODULE_NOT_FOUND` on whichever transitive (zod-to-json-schema, @octokit/endpoint, etc.) is imported first. The service-bundle (built by the dedicated-lockfile `pnpm deploy --prod` path) has a complete pnpm tree and is the same source the spawned daemon uses. Net effect: one canonical service tree on disk, consumed by both spawn and embedded paths.

  Practical implication: **don't add `@bendyline/gezel-service` (or its transitive deps) to [packages/app/package.json](packages/app/package.json)**. Doing so would re-introduce a parallel tree in `app.asar` that the embedded path no longer reads from, just bloating the installer.

## Where to look when things break

| Symptom | First place to look |
|---|---|
| Chat messages disappear on restart | `Store.writeSession` + `ChatManager.send`'s `store.writeSession` call |
| Icons show as initial-letter placeholders | `oneShotCompletion` logs for timeouts; check credentials |
| MCP tools don't fire | `[chat] @bendyline/gezel-mcp not found` log; mcp package exports |
| "Unlimited" shown for a user with a real cap | `CopilotProvider.parseUsage` — look at the raw event |
| Provider switch doesn't take effect | `ChatManager.resetClient` gets called on credential change; check `config.ts` reset-fields list |
| E2E fails "waiting for…" | Usually `GEZEL_MOCK_PROVIDER=1` not set, or the Electron window didn't reach `domcontentloaded` in time |
| A gate rejects with "Gate configuration error … unresolved template placeholder" | A craftbook param reached the gate as a literal `{{…}}`. Check `task.craftbookParams` — a template-valued default (`workPath: '{{task.dir}}'`) that arrived as an EXPLICIT param bypasses default resolution, and step interpolation is single-pass. A scheduled run with a `parentTaskRef` and no `craftbookParams` was cloned from its host by a build before `TaskManager.launchScheduledRun`, which never resolved the book's params; its stored recipe cannot be repaired, and the next fire launches correctly. Not a deliverable failure: it pauses without charging an attempt |
| A gezel's edits vanished — the file is unchanged | It was drafting a change proposal, not editing. Check `task.diffpackId`; the edits are in `artifacts/diffpacks/<packId>/after/` and land in the workspace only when the user applies from the project's Proposals tab |
| A drafting shard wrote into the wrong pack folder | Its step used `{{task.num}}`, which `TaskManager.create` already froze to the HOST's number. Spawn steps address their own pack with `{{diffpack.dir}}` |
| Applying a proposal 409s with `drifted` | The target file changed since the proposal was sealed (`baseHash` mismatch). The UI names the files and offers to apply anyway |
| A task was created but nobody started it ("active", no chat) | Nothing resolved for the entry step, so `dispatchTaskEntry` returned `no-entry-gezel` — check the step's `suggestedRole`/`assignee` |
| A task recruited specialists although generalist mode is on, or ran stepwise on a frontier provider | `task.executionMode` is stamped once at create (or draft activation) and never re-evaluated — find the `generalist-mode resolved=` line in the service log for the setting, provider and tier it saw. An explicit assignee stays the owner (that is by design), and a Generalist pinned to a local model resolves stepwise under `auto` |
| A timeout reports far less elapsed than the log shows | The host slept through it. Look for a silent gap in the service log followed by several unrelated timers firing within milliseconds of each other, then confirm with `pmset -g log \| grep -E "Entering Sleep state\|DarkWake"`. The budget should have been an `AwakeBudget` |
| A document isn't findable in search | Is the `shared` project indexing? `GET /api/projects/<sharedId>/index/status`. Documents live in that project's index, not `global.db` |
| A `.gezel/` dir or `*.db` appeared in the documents folder | The home-side index placement was bypassed — `projectContentIndexDbFile(..., { forceHomeSide })` |
| The catalog is empty — no models, templates, or craftbooks | `@bendyline/gilde` stopped exporting `./package.json`, so `gildeDataDir()` resolution threw. No error is logged; the daemon just serves nothing |
