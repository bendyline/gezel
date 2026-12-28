# Crew, projects and sessions

The core records: gezels, projects, sessions, the Meester, history and usage.

## Gezel

A named AI agent. Fields worth knowing:

- **Frontmatter** (in `gezel.md`): `id, name, description?, role?, model?, provider?, reasoningEffort?, iconOverride?, character?` — see [Character, social mode, and growth](ui-and-documents.md#character-social-mode-and-growth)
- **`about.md`**: injected verbatim into the model's system prompt when this gezel runs
- **`poppetje.json`**: a parametric carved-figure character. Body shape, skin, hair, hat, accessories, expression — see [Poppetje](ui-and-documents.md#poppetje). The primary visual identity.
- **`icon.svg`**: an optional LLM-generated abstract sigil. When `iconOverride: true` in frontmatter, the UI shows this instead of the poppetje. Off by default.
- **Provider override**: when set, this gezel uses the named provider regardless of global default

Create via `POST /api/gezels`. The poppetje is generated synchronously and deterministically from the gezel id at create time (~1ms, pure math). `about.md` and the optional `icon.svg` are generated in the background via one-shot LLM calls (non-blocking — the dialog closes immediately).

**The id is permanent, and a rename changes only the display name.** Sessions, `voormanGezelId`, the config's role pointers and other accounts' private state all name a gezel by id. Never derive an id from a current name: a renamed gezel keeps the one its first name gave it, and `createGezel` picks a free id when that name is used again.

## Project

A scoped workspace. Always present: a `default` project that fills in when the user hasn't chosen one. A project can optionally point at an external `workingDir` — otherwise an internal fallback directory is used. Artifacts (reports, scripts, outputs the agent produces) live under the project and are separate from the codebase. Each task gets its own working folder inside the drawer — `artifacts/tasks/<num>/`, auto-created at task creation, stamped on the task as `artifactDir`, and inherited by fanout children so batch shards share the host's namespace. Craftbooks reach it through the reserved `{{task.dir}}` interpolation token (conventionally via a `workPath` param defaulting to `{{task.dir}}`), and ad-hoc task sessions are told the folder in their injected task context. It joins `notes/`/`reviews/`/`reports/` in `ACCESSORY_ARTIFACT_PREFIXES` ([packages/catalog/src/artifact-surface.ts](../../packages/catalog/src/artifact-surface.ts)).

A craftbook that works *on* files — notes to compile, photos to cull — declares an **input** param (`"input": { "kind": "folder" }` on a paramSchema property). At launch the user picks a workspace folder or file (read in place) or files from their computer (uploaded, then adopted into `artifacts/tasks/<num>/inputs/<param>/`); `TaskManager.create` resolves it before interpolation, writes a manifest, stamps `Task.inputs`, and every step's prompt names the drawer and the tools that open it. Contract in [docs/craftbook-inputs.md](../craftbook-inputs.md); decision in [ADR 0014](../decisions/0014-craftbook-inputs.md).

A **project type** (gilde `data/project-types/`) outfits a project with a crew, script-backed tools, seeds and an Output page. One manifest runs on the desktop and on phones; the rules both hosts must agree on (template rendering, crew reuse, the model/page tool split, page-read scopes, reaction seeds) live once in [core/project-types/composition.ts](../../packages/core/src/project-types/composition.ts), and a host that cannot run a type says why (`projectTypeHostGap`) instead of running it. Only v1 (`window.gezel`) pages run in a phone's snapshot preview. See [docs/project-types.md](../project-types.md).

**App updates.** A project runs one version of its type as a unit (page, tool declarations and scripts follow `projectType.version`). [project-type/upgrade.ts](../../packages/service/src/project-type/upgrade.ts) moves it to the newest version of the same major in its own catalog source, keeping the person's data, edited about/mission, edited craftbooks, settings they changed and crew they removed; [upgrader.ts](../../packages/service/src/project-type/upgrader.ts) runs the ones that need no one after boot and on Gilde content changes, for Gilde (`bundled`) types only, never a pinned or busy project. Replacing an edited script (saved to `artifacts/app-updates/` first), new crew, a new tool service or self-starting schedule, a write into a folder without a grant, or any installed-AI-App update waits for the person (`POST /api/projects/:id/project-type/upgrade`, owner only). Re-applying the type a project runs takes this path, so `apply_project_type` never resets data. Rules and the phone's version are in docs/project-types.md ("Upgrades"); never cross a major without a migration.

**Every session belongs to a (gezel, project) pair.** There is no "gezel-only" session — the `default` project is the implicit bucket.

**Mapping a document or folder to a project goes through one place.** `POST /api/projects/infer-for-path` ([projects/infer-project.ts](../../packages/service/src/projects/infer-project.ts), rules in [core/src/project-inference/](../../packages/core/src/project-inference/)) reuses the project that owns the path, creates a read-only folder project for the folder it infers (well-known folders like Documents, a sibling-grouping parent like `engineeringdocs/`, or the document's own folder), or answers the Default project for folders gezel must never own (home, drive roots, AppData, temp). VS Code, the CLI, and the app SDK call it through `ensureProjectForFolder` in `@bendyline/gezel-client/node`; never add another copy. Read-only comes from leaving `managedWorkspaceWritePolicy` unset on an external `workingDir` — inference must never set it. See [ADR 0015](../decisions/0015-project-inference.md).

Each project also carries:

- **`about`** — `documents/about.md` inside the project. Free-form prose describing what the project is, who it's for, what's in scope. Read lazily by `Store.getProject` and **injected into the system prompt** for any chat session scoped here, under the heading `### About this project`.
- **`missionObjectives`** — `documents/missionObjectives.md`. Concrete success criteria. Same lifecycle as `about` and same prompt injection (under `### Mission objectives`). Use this for the kind of bullet list you'd put in a team brief.
- **`voormanGezelId`** — the project's **main gezel**. Every project is assigned one (Default and the shared library have none), and `mode` says what they do there: in a `crew` project (the default) they are a crew lead, who recruits specialists and hands the work out; in a `solo` project they do the work themselves, start to finish, in their own role (usually a Builder), with team-management tools stripped. Working alone is the common shape, so the field's name describes only the first. Stored in `project.json`; the system prompt for any session here names them, and the model knows whom to defer to. What a person reads follows the shape, never the gezel's role: the star marks the main gezel in both (`isProjectMainGezel`), and the words come from [packages/ui/src/labels.ts](../../packages/ui/src/labels.ts). See [docs/ux.md](../ux.md) ("Every project has a main crew member").
- **`icon` / `customIcon`** — what stands beside the project's name. By default a maker's mark from its type (core [project-icons.ts](../../packages/core/src/project-icons.ts) `resolveProjectIcon`); `icon` is a mark the person chose. `customIcon` records art of the project's own, kept beside `project.json`: a one-color SVG mark a model drew from the person's description (`POST /:id/icon/draw` returns a drawing and saves nothing; the person keeps one with `PUT /:id/icon`), or an uploaded PNG, JPEG or WebP whose format is read from its bytes. Only [routes/project-icon.ts](../../packages/service/src/http/routes/project-icon.ts) writes it, through `Store.writeProjectIconArt`; choosing a mark again drops the art. None of those routes is on the session allowlist, so a gezel cannot draw or set one. A drawn mark is sanitized by `sanitizePresentationSvg` on the way in and again in the UI, where it is only ever used as a CSS mask.

The per-project `documents/` folder is **distinct from the global `~/.gezel/documents/` library** and holds only `about.md` + `missionObjectives.md`. Project docs are injected into chats scoped to that project; the shared library is a project in its own right ([retrieval-and-grounding.md](retrieval-and-grounding.md)).

All three fields are settable via the unified `PUT /api/projects/:id` endpoint and the MCP `update_project` tool, so the Meester (and any project voorman gezel) can adjust them in conversation.

## Session

A persistent chat thread. Stored on disk at `~/.gezel/gezels/{id}/sessions/{sid}.json`. Holds: `messages[]`, `providerState` (Copilot `sessionId` or OpenAI `previous_response_id`), title (first user message, truncated), createdAt, lastActivityAt, `archived`, `resumeFailed`.

On first send after process restart, `ChatManager.ensureState` tries to **resume** the provider-side state. Copilot has a real `resumeSession(sessionId)` API. OpenAI uses `previous_response_id` as a seed on a fresh session. On failure (Copilot session garbage-collected, OpenAI response past 30-day TTL), we fall back to a **fresh** provider session and set `resumeFailed: true` so the UI shows a warning banner — the local message history stays on screen for the user to read.

The UI auto-opens the **most recent non-archived** session for the active (gezel, project).

## Meester

The currently-designated "guildmaster" gezel. Stored as `config.meesterGezelId`. On service boot, `Store.ensureDefaultMeester` enforces:

- **Pointer is valid → no-op.** Respect the user's choice.
- **Pointer stale or unset, gezels exist → auto-designate the first** (don't leave the user stranded with no front-door figure).
- **Zero gezels → create a fresh Meester** with a random first name (see `packages/service/src/meester/prompt.ts`), role `Meester`, and the curated `MEESTER_ABOUT_MD` that explicitly teaches the model to use the team-management MCP tools.

Changing the meester from Settings **does not touch that gezel's `about.md`**. If a user deliberately picks their existing "Reviewer" gezel to wear the hat, their prompt stands. The Meester's *power* comes from prompt text (which teaches the model when to reach for team tools), not from special access — the tools are registered on the MCP server for every session.

## History (audit log)

A first-class, append-only log of meaningful events across the install. Stored as JSONL at `~/.gezel/history.jsonl` (global) and `~/.gezel/projects/{id}/history.jsonl` (per-project). `HistoryManager` (in `packages/service/src/history/manager.ts`) owns both writes and reads.

Event kinds include `gezel.created`, `gezel.renamed`, `gezel.settings.updated`, `project.created`, `project.updated`, `project.about.updated`, `project.mission.updated`, `project.voorman.changed`, `icon.generated`, `icon.reverted`, `document.created`, `document.deleted`, `tool.called`, `meester.changed`. Emission is wired inside `Store` mutation methods (via an optional `history` option) and inside `ChatManager` via a session `onToolCall` callback that the MCP bridge invokes. **Tool calls only surface for OpenAI and Mock providers** — the Copilot SDK runs tools inside its subprocess, so those invocations are currently invisible to the bridge.

Chat sessions are **not** stored as events. Instead, `listEntries` derives a session entry per existing `ChatSession` record at query time (duration = `lastActivityAt - createdAt`, message count from `messages.length`). This dodges the "when does a session end?" problem and avoids duplicate storage.

The log is exposed three ways:

- **HTTP**: `GET /api/history?project=…&gezel=…&kind=…&from=…&to=…&q=…&limit=…`.
- **UI**: a History tab with filter bar + expandable rows (`packages/ui/src/views/HistoryView.tsx`).
- **MCP**: `search_history` tool on `@bendyline/gezel-mcp`. This is the primary intended audience — gezels debugging "when did X happen?" or "did anyone change the mission recently?".

No rotation yet, and task-heavy projects grow fast: every model tool call is a `tool.called` event, and one media-review project passed 845 MB (1.37M events) in a month. Queries bounded by `from` or `limit` therefore read each file backwards from its end and stop past the bound ([read-backward.ts](../../packages/service/src/history/read-backward.ts)); this relies on append order, with an hour of slack. Gate evidence (`gate-history.ts`) depends on it. An unbounded query still reads every line, so keep hot paths bounded.

## Usage & quotas

`UsageTracker` records normalized `TurnUsage` events per-provider (`recordTurn(providerName, turn)`). `UsageSummary` has a `providers: { copilot?, openai? }` shape with token totals and a `quotaBuckets[]` list per provider. Copilot's `assistant.usage` event returns **multiple quota buckets** keyed by quota class (chat, premium interactions, etc.); we surface them all so a Pro+ user sees their actual monthly cap, not the always-unlimited "chat" bucket.
