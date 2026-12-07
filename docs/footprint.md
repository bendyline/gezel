# Footprint

How much memory Gezel holds, how to measure it, and the rules that keep it
from growing back. Gezel shares a computer with the person's other apps and
with the models it runs, so memory it holds for nothing is memory a model or
an app cannot use.

## Measuring

Run these against a fresh `pnpm build`.

- `pnpm measure:memory` launches the built desktop app against a throwaway
  home (embedded service, mock provider) and samples every process in its tree
  at 45 s and 105 s. `--host utility` runs the service in an Electron utility
  process so the daemon and Electron's main process are reported apart;
  `--host in-process` is what packaged builds use today; `--json` for a diff.
  On Windows it reports private working set, working set and commit; on macOS
  and Linux, resident size.
- `pnpm measure:imports` loads each built entry in a fresh process: the heap
  each module entry adds, the heap of each worker thread's isolate before it
  does any work, and the private memory of an idle tool-server child.
- `GET /api/system/perf` includes a `footprint` block: the daemon's own
  memory, how many sessions it caches and how many hold a live provider
  session, tool-server bridges by kind, and which long-lived workers are
  running. Tests assert on these counts.

A fresh home downloads the text embedder (about 133 MB) on first use, so the
first launch of `measure:memory` on a machine includes a download.

## Baseline (Windows, dev build, empty home, idle, utility host)

Private working set at 105 s:

| Process | 2026-12-07 start | Idle release, lazy loading | Lean core entries |
|---|---|---|---|
| Service (utility process) | 472 MB | 269 MB | 218 MB |
| Electron main | 100 MB | 96 MB | 87 MB |
| Renderer | 73 MB | 78 MB | 74 MB |
| GPU, network, audio, video capture | 69 MB | 70 MB (no audio or video-capture process) | 55 MB |
| **Total** | **714 MB** | **513 MB** | **434 MB** |

At the start the service grew 123 MB between the samples because the text
embedder loaded 20 s after boot; it now loads when a chat opens or a search
runs, and a run whose window happens to trigger that load reads about 200 MB
higher. With the in-process host (packaged builds today) the total is
372 MB at 105 s, Electron main and the service together 245 MB. In real use
the renderer's working set reaches 350-510 MB (`[renderer] memory` lines in
the service log).

Unit costs, each in a fresh process:

| What | Cost |
|---|---|
| Importing the `@bendyline/gezel` root | 43 MB heap, ~100 MB RSS (33 MB of it is the Zod schema graph) |
| Importing `@bendyline/gezel/base` | 0.6 MB heap |
| Importing `@bendyline/gezel/shell` | 4 MB heap |
| Importing `@bendyline/gezel-client` (`/node`) | 5 MB heap (13 MB); 44 MB (50 MB) before its schemas loaded lazily |
| Importing the service bundle | 79 MB heap, 23 MB external, ~206 MB RSS (was 112 MB, 50 MB, ~300 MB before lazy loading) |
| A model worker (text or image embedder, relevance, static index, Kokoro) | 9-16 MB isolate heap; 50-68 MB when they imported the core root |
| One idle tool-server child | 86-137 MB private working set, 95-154 MB commit |

The service bundle's source is kept as a two-byte string because about 6,000
typographic characters sit in its comments and regular expressions, which
esbuild's `charset: 'ascii'` does not escape. Escaping them all would save
about 8 MB of RSS in the daemon; it needs a token-aware pass over the built
file, which has not been written.

## Rules

- **Idle things unload.** A worker, engine, cache or child process that is
  not in use gives its memory back after a set idle time, measured in awake
  time (`AwakeBudget`, or a timer that re-checks `awakeNow()` when it fires,
  as `NativeEngineSupervisor.armIdleTimer` does). Nothing is loaded at boot
  "in case": warm it when the person is about to need it.
- **Modules for occasional features load on first use.** TypeScript, squisq's
  document code, the mail stack and the certificate libraries are required
  where they are used (`typescript-lazy.ts`, `squisq-lazy.ts`,
  `scripts/script-runtime-lazy.ts`), never imported at the top of a module the
  daemon loads at boot. `tests/published/optionalRuntime.test.ts` fails when
  one of them is resolved while the built service is imported; add a new one
  to its list.
- **The daemon is the only process that pays for the full schema graph.**
  Worker threads, child processes and Electron's main process import
  `@bendyline/gezel/base` (Zod-free helpers) or `@bendyline/gezel/shell` (the
  few schemas the shell validates), never the root. The client loads wire
  schemas on first use (`wireSchema` in `packages/client/src/lazy-schemas.ts`),
  and Electron's main process reads the event stream through
  `streamChatEnvelopesOfTypes`, which asks the daemon for only the event types
  it handles and checks their structure instead of loading the schemas.
  `scripts/check-lean-imports.mjs` (in `pnpm lint`) prints the import chain
  that breaks this; `tests/published/leanEntries.test.ts` checks the built
  packages. A helper a lean process needs moves into its own file and is
  exported from `base` (or, if it needs Zod, `shell`), and stays exported
  from the root.
- **A lazy import names what it takes.** Code the UI bundles destructures a
  dynamic import (`import('x').then(({ a, b }) => …)`) instead of holding the
  module object. The bundler keeps every export of a module object it cannot
  follow: the client's first lazy schema loader held the whole schemas module,
  and the UI's startup graph grew from 0.57 to 0.94 MB gzip until the loader
  named its 16 schemas. `pnpm --filter @bendyline/gezel-ui run build` checks
  the startup budget.
- **The renderer holds what is on screen.** A tool's picture shows as a
  cached thumbnail and its original loads in the preview; a clip or a sound
  loads when played. Module-level caches have a count and a size bound (parsed
  chat text, craftbook listings, the event replay), hidden views expire while
  the window is hidden too, and Monaco's TypeScript worker and the Diagram's
  layout worker stop a while after their last editor or diagram closes.
  Polls that stream events already refresh run slowly (15 s) and quicken only
  while a turn runs.
- **Short synchronous work runs on the blocking pool.** Image decoding and
  encoding for thumbnails and albums, and the tool server's syntax check
  when it runs in the daemon, go to `blocking/pool.ts` (threads started on
  demand, ended a minute after the last job; inline under Vitest). File
  hashes use `sha256File` / `hashFileInto` from inference
  `utils/sha256-file.ts`: one buffer a file, never a 16 MB stream, which
  allocates one per read.
- **Repeated reads of unchanged state are not repeated.** An index open
  writes nothing when its schema and models are current
  (`currentSchemaCaps`), and syncs the finding lifecycle only when that file
  or the database changed. Git status is one `git status --porcelain=v2
  --branch` plus two stats, and status reads in flight are shared. The full
  task listing is reused until a task is written through the store, for at
  most 30 s. Read-only session lookups use `readSessionSnapshot`, and a
  session's owner is remembered instead of searched for.
- **A session's tool server need not be a process.** With
  `GEZEL_MCP_HOST=inproc` the daemon hosts gezel's tool server for the
  sessions it bridges: about 2.4 MB of heap each instead of a ~140 MB child
  (`createGezelServer`, `providers/in-process-tool-server.ts`). It is off by
  default until the smoke evals pass the same with it as without.
- **A window nobody looks at is not kept.** On Windows and Linux a window
  closed to the tray is released after 15 minutes of awake time
  (`hidden-window-release.ts`; `GEZEL_HIDDEN_WINDOW_RELEASE_MS`, 0 turns it
  off), unless it is playing sound or the page holds it
  (`useWindowReleaseHold`, used while dictation records). A login launch
  builds no window at all. The tray, notifications and the daemon keep
  running, and opening Gezel builds a new window on the view it showed.
  macOS already closes the window and keeps the app.
- **Caps are generous.** Size caps and budgets sit at about 1.5x measured, so
  they catch a large regression rather than drift.

## Where the plan stands

The work that brings these numbers down is staged in phases (idle release,
lazy loading, lean core entries, renderer growth, the daemon event loop, the
Electron shell, and the tool server inside the daemon). Each phase updates the
baseline table above with its before and after.

Not done yet, and why:

- Chat media providers (`GezelMediaProvider`) are never released. Releasing
  one safely needs the timeline to hold the providers of the sessions it
  shows; an idle timer alone would revoke URLs that lazily loaded images
  still need.
- Long transcripts are not trimmed back to their newest pages.
- The Harper proofing engine stays loaded after the last editor closes: it
  holds per-document word lists that an editor kept alive while hidden would
  lose.
- The composer still loads the rich text editor in Home's first load.
- `core/src/paths.ts` imports two knowledge schemas (5 MB with Zod) into
  every process that computes a path.
- Activity and the request tracker still resolve every task on each poll
  (from the reused listing); the plan's per-request task index is not built.
- The in-process tool server is off by default (`GEZEL_MCP_HOST=inproc`
  turns it on) until the smoke evals pass the same both ways, and the
  fixed-function, CLI-tool and terminal bridges still start the child.
