# Gezel

Gezel is a local-first desktop app for assembling a **team of AI agents** — gezels — and putting them to work. The name is Dutch for "companion" or "journeyman." Everything the user creates lives on their disk, talks to whichever LLM provider they point it at, and is inspectable as plain files. No cloud service of our own stands between them and the model.

One of the other main value propositions of gezel is to simplify AI and make it accessible to all people, not just technical people. The name "gezel" is an example of this in itself: users work with gezels (craftsmen) rather than the cold and technical "agents". This project is a relentless pursuit to simplify AI and make "the good parts" accessible to all.

This document is for anyone (human or AI) extending gezel. It holds what every task needs: the mental model, the layering, and the rules that apply everywhere. The detail for one area lives in [docs/engineering/](docs/engineering/), listed under [Read before you change](#read-before-you-change). Keep it that way: a new rule goes in the area doc, and gets a line here only if it can bite someone working somewhere else.

For UX philosophy and the visual direction the app is heading — read [docs/ux.md](docs/ux.md) before touching UI.

## Building Gezel apps

For requests to build a custom app, dashboard, project experience, crew, or
craftbook-backed workflow, start with [Building Gezel apps](docs/building-gezel-apps.md).
Read its public [authoring guide](docs/handboek/technical/building-ai-apps-inside-gezel.md),
[page API guide](docs/handboek/technical/gezel-page-apis.md), and
[page style guide](docs/handboek/technical/gezel-app-page-style-guide.md) before implementing,
and organize the page by the [app UX guide](docs/handboek/technical/gezel-app-ux-guide.md):
Home and noun tabs, actions as keys that open dialogs, and row actions.
All four are gathered for outside builders and their agents in
[Build a Gezel app](docs/handboek/technical/build-a-gezel-app.md) through
`::handboek-include` (inlined on gezel.com and by `gezel app guide`, linked in
the app's Help), so edit the guides themselves, never that page's copy.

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

Read the matching doc before editing in that area. These rules came from real failures and the code rarely shows them. In Claude Code, a pointer in `.claude/rules/` appears when you open a matching file.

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
│   └─ Supervisor — resolves hosting + connects via HTTP      │
└──────────────────────────────┬──────────────────────────────┘
                               │ 127.0.0.1:<port>
                               │ bearer token, loopback TLS
                               ▼
┌─────────────────────────────────────────────────────────────┐
│  gezeld  (@bendyline/gezel-service)                         │
│   ├─ Hono HTTP API                                          │
│   ├─ Store (fs) — reads/writes GEZEL_HOME                   │
│   ├─ ChatManager — owns sessions + provider routing         │
│   ├─ Providers (Copilot, OpenAI, Anthropic, llama.cpp, …)   │
│   │    └─ per-session MCP bridge (stdio → mcp server)       │
│   └─ UsageTracker / MemoryManager / TaskRunner              │
└─────────────────────────────────────────────────────────────┘
```

A packaged install hosts `gezeld` as a least-privileged machine-wide service on every desktop OS; per-user spawn is the development default. The supervisor ([packages/app/src/supervisor/](packages/app/src/supervisor/)) picks one of six modes at each launch:

1. **Remote** — `service: { url, token }` in config. A failure is a loud error and never falls through.
2. **System service** — the packaged default. Never LocalSystem, and never put the root credential in `runtime/`.
3. **Local adopt** — a live per-user daemon. A packaged app replaces one of another version.
4. **Local spawn (packaged)** — the per-user path, from the installer's service tree or an extracted copy.
5. **Local spawn (dev)** — `GEZEL_SPAWN=1`.
6. **Embedded** — the fallback, or `GEZEL_EMBEDDED=1`. `pnpm app` runs it in a utility process, where watch rebuilds of the service apply on restart.

**Do not bake "the service is in-process" assumptions into new code.** Go through the HTTP API (via `@bendyline/gezel-client`) and you'll be fine in every mode. Containers run `gezeld` directly with no supervisor ([docs/container.md](docs/container.md)). Being machine-wide says where the daemon runs, not who may use it.

## Packages

| Package | Purpose |
|---|---|
| `core` | Zod schemas, path helpers, and logic the daemon and the phone share. Safe for the UI to import. |
| `inference` | The on-device runtime: engines, models, embeddings, `/v1` routes. No product state, tools, cloud providers or UI. |
| `service` | The daemon: HTTP API, `Store`, `ChatManager`, tasks, connectors, cloud providers. |
| `mcp` | The tool server that gives a gezel its hands. |
| `client` | Typed HTTP client for every endpoint. |
| `ui` | React/Vite app, served by the service at `/`. |
| `app` | Electron shell and supervisor. |
| `cli` | The `gezel` command. `alias-*` are its unscoped npm short names. |
| `catalog` | Catalog **loader**. The content is in the `gilde` repo. |
| `gezk`, `knowledge`, `retrieval` | The `.gezk` format, its compiler and reader, and an index for app-owned documents. None may depend on `core` or `service`. |
| `sdk`, `app-sdk`, `app-kit`, `plugin-sdk` | Outside surfaces: extensions, apps beside gezel, their UI kit, and the legacy plugin helpers. |
| `script-runtime`, `script-stdlib` | Script execution and the scripts craftbooks call. |
| `sandbox` | Runs any program in the OS sandbox, for apps. No gezel dependency. |
| `speech` | Kokoro speech for desktop apps. Bundles what it needs from `core`. |
| `capacitor`, `mobile` | The phone plugin and app. |
| `vscode` | The VS Code extension. |
| `evals` (top level) | Eval harness that drives a real `gezeld`. |

**Consumers read siblings through their built `dist/`.** A checkout whose `dist/` predates a pull fails typecheck and tests on exports its sources already have, so rebuild the stale package before diagnosing further. `ui` builds before `service`, which ships it. Twenty-three packages are public under semver; the list is [scripts/published-packages.mjs](scripts/published-packages.mjs). Full roles and build order: [packages-and-publishing.md](docs/engineering/packages-and-publishing.md).

**Catalog content is not in this repo.** Models, toolsets, craftbooks, role templates and project types live in [`bendyline/gilde`](https://github.com/bendyline/gilde), which gezel consumes as an exact-pinned npm package. Edit the sibling `../gilde` checkout under `pnpm link:gilde`. After adding a value to a core Zod schema that content uses, run `pnpm gilde:export-schemas`. The two are not in lockstep: the runtime drops values it doesn't understand and logs once, so content that would be *wrong* without a new field sets `minGezelVersion`.

## Core concepts

- **Gezel** — a named agent. `gezel.md` holds its settings and `about.md` is its system prompt. Its look is a parametric **poppetje**, persisted explicitly so later catalog changes never alter an existing character. ([crew](docs/engineering/crew-projects-and-sessions.md), [characters](docs/engineering/ui-and-documents.md))
- **Project** — a scoped workspace, optionally over an external `workingDir`, with separate `artifacts/`. Every session belongs to a (gezel, project) pair, and `default` is a real project that runs real work. Mapping a folder to a project goes only through `POST /api/projects/infer-for-path`. Added folders stay read-only unless the person grants writing.
- **Main gezel** (`voormanGezelId`) — leads the crew in a `crew` project, does the work alone in a `solo` one.
- **Meester** — the front-door gezel. Its power comes from prompt text, not special access.
- **Shared library** — a project whose folder is the person's documents. Identify it with `isSharedLibraryProject(project)`, never by id, and never write derived files into it. ([contract](docs/documents-library.md))
- **Session** — a persistent thread that is never shortened. Build a prompt only through `modelContextMessages`, and never rewrite `record.messages` to save room. ([contract](docs/context-compaction.md))
- **Provider** — `LLMProvider` / `LLMSession`. On-device ones live in `inference`, cloud ones and the MCP bridge in `service`. Resolve an unset default through [default-provider.ts](packages/service/src/providers/default-provider.ts), never `?? 'copilot'`. Copilot's SDK is installed on demand.
- **Craftbook and task** — a craftbook is a stepped plan with gates, and a task is one run of it. How a task runs (`stepwise`, `generalist` or `outcome`) is stamped once at create and never re-evaluated. ([strategies](docs/task-strategies.md))
- **Diffpack** — a change proposal. The gezel's edits land in a pack, and only the person's Apply reaches the workspace. `userInitiated` must never be passed from a model-reachable surface.
- **Connector and lookout** — what a project follows, and the person's standing "when X, then Y". Gezels only propose lookouts, and connector text is untrusted. ([connectors](docs/connectors.md), [lookouts](docs/lookouts.md))
- **Kept-local data** — some connections stay on models that run here. Any route that opens artifacts for a caller asks the kept-local gate. ([contract](docs/kept-local-data.md))
- **Factual writing** — a gezel stating facts cites evidence. This is runtime text, never `about.md`. ([contract](docs/factual-writing.md))
- **History** — an append-only log that can reach hundreds of megabytes. Always bound a query with `from` or `limit`.
- **Social mode, growth, notifications** — social mode off must reproduce the plain register exactly. A notification is earned by something durable, never fired by the clock.

## Key files

- [`packages/core/src/paths.ts`](packages/core/src/paths.ts) — every path helper; renaming a directory starts here.
- [`packages/core/src/schemas/`](packages/core/src/schemas/) — the single source of truth for wire types. Zod parse + type inference + re-export via [`schemas/index.ts`](packages/core/src/schemas/index.ts).
- [`packages/service/src/fs/store.ts`](packages/service/src/fs/store.ts) — every disk read/write. If you're tempted to read a file from anywhere else, add a method here instead.
- [`packages/service/src/chat/manager.ts`](packages/service/src/chat/manager.ts) — session lifecycle, persistence, resume, `ensureOrCreateSession`, `oneShotCompletion`.
- [`packages/service/src/providers/`](packages/service/src/providers/) — the pluggable LLM layer plus the MCP bridge.
- [`packages/core/src/runtime/provider-queue.ts`](packages/core/src/runtime/provider-queue.ts) and [`session-send-queue.ts`](packages/core/src/runtime/session-send-queue.ts) — the queued execution model the daemon and the phone runtime share: the per-engine scheduler (lanes, affinity, cancel/reorder, pause) and the per-conversation send list (queued chat, nudge, interrupt). The service's `providers/queue.ts` re-exports the first.
- [`packages/core/src/local-loop/`](packages/core/src/local-loop/) — the local-model turn loop the daemon and the phone share (`@bendyline/gezel/local-loop`): `LlamaCppSession`, tool-call salvage, turn policy, repeat/failure trackers, and the contract hosts implement (`provider-contract.ts`, `engine-host.ts`). The service's `providers/*` files for these are one-line re-export shims; change the code here. The phone serves the loop's llama-server requests from the in-app engine in [`runtime/local-loop-host.ts`](packages/core/src/runtime/local-loop-host.ts).
- [`packages/service/src/meester/prompt.ts`](packages/service/src/meester/prompt.ts) — the curated Meester about.md and name list.
- [`packages/mcp/src/session-server.ts`](packages/mcp/src/session-server.ts) — every MCP tool, inside `createGezelServer`; `server.ts` is the stdio entry around it. Add new capabilities here.
- [`packages/service/src/diffpack/`](packages/service/src/diffpack/) — change proposals: the copy-on-write draft store, the record/seal/apply manager, and the night planner.
- [`packages/ui/src/views/`](packages/ui/src/views/) — one file per top-level tab; the entire user-facing surface.
- [`packages/ui/src/data/`](packages/ui/src/data/) and [`packages/ui/src/navigation/`](packages/ui/src/navigation/) — the UI's one way to read server state (a TanStack Query cache behind `useApiRead`) and to move between views (the destination registry and the keep-alive host). Rules and the guards that hold them: [docs/ui-architecture.md](docs/ui-architecture.md).

## Conventions

- **The user owns all git management — agents must not touch it.** Do not create branches, do not create worktrees, and do not open pull requests. Work on the user's current branch in the main checkout. Commit or push only when explicitly asked. Branching, PRs, and worktree setup are the user's responsibility, not yours.
- **Git vs GitHub naming.** Anything mechanically `git` (status, changes, diffs, commits, branches, sync, merge, code reviews) is named host-agnostically — `Git*` types, `GitManager`, [packages/service/src/git/](packages/service/src/git/), routes under `/api/projects/:id/git/*`. Anything that talks to the GitHub web service (PRs, checks, OAuth/identity, repo browse) is named `GitHub*` with a **capitalized H** — `GitHubPrs`, [packages/service/src/github/](packages/service/src/github/), routes under `/:id/github/*`. Wire/JSON keys (`project.github`, `githubToken`) and the gilde requirement value `'github'` are frozen — never rename serialized names. The old `Github*` (lowercase h) exports live on as deprecated aliases in core/client until a deliberate breaking release; the legacy `/:id/github/<git-op>` route mounts exist for older HTTP clients and follow the same rule.
- **Any UI work goes through [docs/ux.md](docs/ux.md) first.** This applies to every agent and human touching `packages/ui` or any other user-visible surface: read the guidelines before styling anything and follow them — the typography scale, the radius tokens, and the "keys in trays" standard for choice controls (mostly-square, small radii; no pill buttons; fully-rounded is reserved for true circles). If you introduce a new control shape or visual pattern, extend docs/ux.md in the same change so the guidelines never lag the code.
- **Schemas live in `packages/core/src/schemas/`.** If you need a new wire shape, add the Zod schema there, export the inferred type, and re-export from `schemas/index.ts`. Both UI and service import from `@bendyline/gezel`.
- **Don't bypass the Store.** Gezel, project, session, memory and config state is read and written through `Store`, which gives one atomic-write pattern and one migration point. The exceptions are listed, each with its owner, in [state-on-disk.md](docs/engineering/state-on-disk.md). Anything not on that list goes through `Store`; a feature that needs its own folder adds a row.
- **Anything a published package ships must survive `npm pack`.** A sibling resolved *by string* must be in that package's `exports` and in [criticalSubpaths.test.ts](tests/published/criticalSubpaths.test.ts); files staged into `dist/` by a build hook go in [bundledAssets.test.ts](tests/published/bundledAssets.test.ts). `pnpm check:packages` is the only check that sees a real install. ([details](docs/engineering/packages-and-publishing.md))
- **A separately built client judges its daemon by `apiCompat`, never by version.** Bump the generation only for a breaking wire change.
- **Commit messages should be Conventional Commits, and nothing checks them.** `multi-semantic-release` derives every published npm version bump from them, so a subject without a type (`UX fixes` rather than `fix: UX fixes`) releases nothing for that change. There is no local git hook and, deliberately, no CI job: the `commitlint` job was removed so a malformed message never sits red beside real failures.
- **Path-safety primitives live in [packages/inference/src/fs/safe-paths.ts](packages/inference/src/fs/safe-paths.ts).** Anything that constructs a path from user/model input must funnel through `safeJoin` or `realpathContained` — the file's header explains the three latent bugs the naive `normalize(join(base, p)).startsWith(base)` pattern hides.
- **`ChatManager` owns sessions.** HTTP handlers should be thin wrappers. Tests that inject a pre-seeded `providers` map are the way to exercise chat flow deterministically.
- **MCP tools are how agents act.** If you find yourself teaching a gezel to "describe" doing something, consider adding a tool instead.
- **about.md is for character, not tool listings.** The runtime injects the tool list; a copy in a template drifts and makes models call tools that don't exist ([ADR 0001](docs/decisions/0001-runtime-tool-inventory.md)).
- **Prompt text has two homes:** standing text in [instructions.ts](packages/core/src/prompt/instructions.ts), and model-conditional text as a behavior in [behaviors/](packages/service/src/model-profile/behaviors/). Read [docs/prompt-stack.md](docs/prompt-stack.md) first. Write imperatives, and keep them few.
- **A machine-shared project carries no authority and starts nothing on its own.** A new unattended start gates on `projectAllowsUnattendedWork`, never `projectAllowsAmbientWork`.
- **A local engine never uses Node's global `fetch`,** whose 5-minute cap is shorter than a long prefill. Provider builders pass `fetchImpl: patientFetch()`, or `engineFetchImpl` when the provider also downloads models: a download never uses the engine's fetch. `scripts/check-patient-fetch.mjs` enforces it.
- **Long deadlines count awake time.** Use [`AwakeBudget`](packages/core/src/suspend-clock.ts) / `createAwakeTimeout`, never `Date.now() + ms` or `AbortSignal.timeout`, for anything that can outlive a laptop nap. Poll it, and dispose the poll.
- **Code ships against the pinned native release, not the newest native sources.** Feature-detect anything a newer native build adds, and fall back.
- **Idle things unload, and only the daemon builds the whole schema graph.** Workers, child processes, the client and Electron's main process import `@bendyline/gezel/base` or `/shell`, never the core root. ([docs/footprint.md](docs/footprint.md))
- **New supervisor branches put their disk and process logic in a sibling helper with its own test,** so [index.ts](packages/app/src/supervisor/index.ts) stays an orchestrator.
- **Use the logger, not `console`.** Production code logs through [packages/core/src/log.ts](packages/core/src/log.ts) (`createLogger('chat')`, `.debug/.info/.warn/.error`). Levels are gated by `GEZEL_LOG_LEVEL` (`debug|info|warn|error|silent`, default `info`). `console.*` is reserved for one-shot CLI output and tests.
- **Electron changes require a full rebuild**. The service is bundled into the Electron bundle at build time; `pnpm app` does `pnpm build && electron .`.
- **No emojis in committed files** unless a user explicitly requested one (the ⭐ is the exception — the user asked for it: it marks the Meester in the Crew list and a project's main gezel).
- **People and models read plain English role names; the Meester is the only Dutch title.** Code keeps the Dutch keys: `voorman` is Crew Lead, `boekwachter` Librarian, `klerk` Scribe, `keurmeester` Inspector ([plain-names.ts](packages/core/src/roles/plain-names.ts)). Never compare role text to a bare Dutch string (use `roleForMatching`), and never show one.
- **The manual is called Help; code calls it `handboek`.** The app itself is Gezel, never "workshop" or "workbench".
- **`useBuilderView` is the only test that splits the owner's view from the builder's.** Never add a second one, and never use it to remove a control.
- **American English spelling in anything a person reads** — UI, Help articles, prompts (*practice*, *color*, *organize*, *labeled*). Input matchers still accept British spellings. See [docs/ux.md](docs/ux.md).
- **No trailing comments explaining what code does.** Prefer naming + structure. Reserve comments for *why* — hidden constraints, past incidents.

## Rules that catch people working elsewhere

Each is explained in the linked doc.

- **A session token may never widen what gezels may do.** A new field or route that grants anything gets its refusal in [scope-guard.ts](packages/service/src/http/scope-guard.ts) in the same change. ([security](docs/engineering/security-rules.md))
- **A CLI agent never loads settings from the workspace and is never handed the session token.** Its own shell follows `allowAgentShell`. ([security](docs/engineering/security-rules.md))
- **Every new `gezeld` launcher passes `--disable-sigusr1`.** ([hosting](docs/engineering/hosting-and-runtime.md))
- **Don't add `@bendyline/gezel-service` or its dependencies to `packages/app/package.json`.** The app loads the unpacked service bundle. ([hosting](docs/engineering/hosting-and-runtime.md))
- **In Electron's main process, hash through one reused buffer,** never a stream with a large `highWaterMark`. ([hosting](docs/engineering/hosting-and-runtime.md))
- **Never early-return on the Default project in a task path.** ([gates](docs/engineering/task-gates.md))
- **A tool that a step's procedure names must survive every narrowing** — role kit, step policy, tier cap, and the gate that judges the result. ([gates](docs/engineering/task-gates.md))
- **Before hiding a tool as redundant, check that no gate, ledger or receipt needs that exact tool.** ([gates](docs/engineering/task-gates.md))
- **A cache key must cover every input its cached verdict depends on.** ([gates](docs/engineering/task-gates.md))
- **Never ask a model for data or a number the runtime already has.** ([gates](docs/engineering/task-gates.md))
- **A gate rejection names the one rule that failed and quotes what tripped it.** ([gates](docs/engineering/task-gates.md))
- **A runtime hint names only tools wired this turn, for the branch that applies.** No anchor beats a wrong one. ([turn loop](docs/engineering/prompts-and-turn-loop.md))
- **A model-facing argument whose every branch has a sane default should never fail validation.** ([turn loop](docs/engineering/prompts-and-turn-loop.md))
- **Anything that turns a path into text checks what the bytes are first.** ([turn loop](docs/engineering/prompts-and-turn-loop.md))
- **A live `resetClient()` never force-evicts the engine pool.** ([engines](docs/engineering/engines-and-models.md))
- **A keyword hit's `relevance` comes from its rank, so raising the injection floor cannot fix noisy retrieval.** ([retrieval](docs/engineering/retrieval-and-grounding.md))
- **A GitHub token stays optional for engine downloads.** ([engines](docs/engineering/engines-and-models.md))
- **A build hook that stops staging files fails silently here** and breaks only people who installed from npm. ([packages](docs/engineering/packages-and-publishing.md))
- **Before adding a license exception for a build tool, run `pnpm why <name> --prod -r`.** An optional peer probably pulled it in. ([packages](docs/engineering/packages-and-publishing.md))

## Development

- A pnpm stale-dependency warning is informational and never authorizes dependency mutation. Use existing binaries for ordinary checks; do not install or repair merely to remove a warning.
- `pnpm deps:status` — read-only diagnosis. `pnpm deps:install` installs only genuinely missing dependencies. `pnpm deps:repair` is the explicit, confirmed reconciliation path. Bare `pnpm install` is rejected because concurrent installs can corrupt the shared `node_modules` tree.
- `pnpm build` — full workspace build; required before `pnpm test:e2e` or `pnpm app`.
- `pnpm build:bundle` — build the relocatable service bundle via `pnpm deploy --prod`. Output at `packages/app/dist/service-bundle/`. Needed before packaging a distributable.
- `pnpm build:packaged` — shortcut: `build` + `build:bundle`.
- `pnpm typecheck` — runs `tsc --noEmit` across every package.
- `pnpm test` — Vitest across every gezel package. ~3m45s on an 18-core workstation, ~12 min on CI. The service suite is ~90% of that on its own; scope to one package (`pnpm --filter @bendyline/gezel-ui run test`) while iterating.
- `pnpm test:ci` — same suites, one package at a time. What CI runs: the 4-vCPU runner cannot absorb several package worker pools at once, and the contention starves fixed test timeouts. Use locally only to reproduce a CI-only timing failure.
- `pnpm test:e2e` — Playwright Electron suite. ~25s.
- `pnpm app` — build, then launch the Electron shell (embedded mode by default). Between the two, [ensure-native-binaries.mjs](scripts/ensure-native-binaries.mjs) checks `packages/app/native-bin/` against the pinned native release with the supervisor's own verifier and fetches the pinned version when it does not match, so a native bump reaches dev launches without a manual `fetch:native`. It never blocks the launch; `GEZEL_NATIVE_FETCH_SKIP=1` opts out. `app:clean` and `app:new` run it too.
- `pnpm app:new` — the same, against a brand-new home (`~/.gezel-new`, wiped every run) to walk first-run flows as a new install sees them; `-- --keep` relaunches into it without wiping, `-- --home=<path>` moves it. Models download fresh unless `GEZEL_READONLY_MODEL_HOMES=$HOME/.gezel-dev` is set. ([scripts/app-new.mjs](scripts/app-new.mjs))
- `pnpm dev` — watch-mode build across every gezel package.

`GEZEL_HOME` resolves as `--gezel-home=<path>`, then the env var, then `~/.gezel-dev` in development or `~/.gezel` in a packaged app. Supervisor flags, bundled runtimes and running a real daemon from a second shell are in [hosting-and-runtime.md](docs/engineering/hosting-and-runtime.md).

### Testing patterns

- **Isolation**: `await mkdtemp(join(tmpdir(), 'gezel-…'))` + `GEZEL_HOME=<dir>`. Always `rm` on cleanup. The Store is instantiated per-test.
- **No real credentials in tests.** Use `MockProvider` directly (injected via `ChatManager({ providers: [['copilot', mock]] })`) or set `GEZEL_MOCK_PROVIDER=1` for integration tests that boot the full service.
- **Memory is stubbed** in unit tests via a no-op `MemoryManager`-shaped object — the real one pulls in a sentence-transformer model on first use.
- **MCP coverage**: `packages/service/src/providers/mcp-bridge.test.ts` spawns the real gezel-mcp server and exercises `callTool` end-to-end. `packages/service/src/chat/manager-mcp.test.ts` scripts tool calls through MockProvider to prove the full chat → bridge → server → disk loop.
- **Service test workers run with `--no-wasm-tier-up`** ([packages/service/vitest.config.ts](packages/service/vitest.config.ts), guarded by [src/test-pool.test.ts](packages/service/src/test-pool.test.ts)). Without it a fork occasionally dies with "Worker exited unexpectedly" *after* its tests pass — V8 hits a fatal zone OOM tier-up-compiling a hot web-tree-sitter grammar in the background. That flag alone does not stop the abort on Node 24: tree-sitter-swift still crashes without `--no-wasm-dynamic-tiering` as well, which is what restarted production daemons all day. `WASM_BASELINE_FLAGS` in [symbols.ts](packages/service/src/index-store/symbols.ts) sets both for every host before the first grammar compiles. Vitest 4 removed `poolOptions`, so `execArgv` is a top-level option and must be set per project.
