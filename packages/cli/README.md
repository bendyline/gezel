# @bendyline/gezel-cli

The `gezel` command line: put AI to work on your files and projects from your
terminal.

## Quick start

Install the CLI globally. It needs Node.js 24 or newer; check with
`node --version`, and if it is older, `brew install node` (macOS),
`winget install OpenJS.NodeJS.LTS` (Windows) or `nvm install 24` (anywhere)
installs a current one.

```bash
npm install -g @bendyline/gezel-cli
```

The unscoped [`gezel-cli`](https://www.npmjs.com/package/gezel-cli) package is the
short name for this one: `npx gezel-cli` runs it without installing, and
`npm install -g gezel-cli` installs the same program. Install one of the two
globally, not both: they both provide the `gezel` command.

Then choose where the AI runs.

**On this computer.** See which chat models fit your machine, download one,
and make chats use it:

```bash
gezel model list --available
gezel model pull <id>
gezel model use <id>
```

**With a cloud provider.** Save your API key without putting it on the command
line, then pick one of that provider's models with `/model` inside `gezel`:

```bash
gezel secret set openaiApiKey --env OPENAI_API_KEY
gezel secret set anthropicApiKey --stdin < anthropic-key.txt
```

Now start working:

```bash
gezel                                   # the interactive terminal app
gezel run "Summarize this project"      # one prompt, one reply
```

The first time you run `gezel` on a new machine, it walks you through the same
choices: it offers the verified Gezel native toolkit, then the best chat model
for this device (recommended, and the smallest first download), an optional
complete set of image, speech, reading, and video helpers that fit, or other
compatible chat models. Downloads show live progress and take effect without a
restart. A model you already have, in your own store or one the desktop app
shares on this machine, is used without downloading another copy. Once chat
works, `gezel` opens straight into the app; the optional image and speech
engines stay one command away with `gezel native install`.

Gezel is local-first. Everything you create lives on your disk under
`~/.gezel/` as ordinary files you can `cat` and `grep`, and talks to whichever
model provider you point it at. No cloud service of ours stands between you and
the model. The npm package is all you need; the desktop app is optional.

## Commands

Run `gezel --help`, or `--help` on any command, for every option.

| Command | What it does |
|---|---|
| `gezel` | Open the interactive terminal app for this folder's project |
| `gezel run [prompt…]` | One prompt, one reply, using this project's crew lead unless you pass `--gezel <id>`. A sole `-` reads the prompt from stdin; with a prompt, piped or redirected text is sent after it |
| `gezel do <craftbook…>` | Start a craftbook as a task in this folder's project: its name, then required values, `key=value` parameters, and your request. `--wait` follows it to the end |
| `gezel <craftbook> …` | Shorthand for `gezel do <craftbook> …`, matched exactly on the craftbook's command name; built-in commands always win |
| `gezel craftbook list [words…]` | List the craftbooks `gezel do` can start in this folder's project (command name, title, category); words filter by command, title, and tags. `--json` for scripts |
| `gezel craftbook show <craftbook>` | What one craftbook does, what it takes before your request, and where it saves |
| `gezel workflow <name-or-file> [args…]` | Run a repository workflow from `.gezel/workflows/<name>.mjs` or a module path |
| `gezel task list\|show\|create` | Tasks across every project |
| `gezel task wait\|resume\|pause <ref>` | Follow a task to the end, retry a paused task and follow it, or pause one task. Waiting prints where the result is; `--out <dir>` copies it |
| `gezel task notes <ref>` | A task's notes, including pause reasons and failed checks (`--warnings` adds runtime warnings) |
| `gezel agent list\|create\|show\|output-limit` | Manage your crew (the command name is historical); `show` and `output-limit` take a crew member's id or name |
| `gezel project list\|create\|install\|indexing\|edits` | Manage projects, their npm packages, background indexing, and whether Gezel may change files in the folder (`gezel env` is the same command) |
| `gezel integrations list\|approve\|deny\|token` | The apps connected to this Gezel: answer one that asked to connect, or make and revoke app keys |
| `gezel integrations address` | Where other programs reach this Gezel's models |
| `gezel integrations ollama [on\|off]` | A plain-HTTP port on this computer that needs no key (`http://127.0.0.1:11434/v1`, and Ollama's own paths); off until you turn it on |
| `gezel skills list\|import\|convert` | Find SKILL.md skills and turn them into craftbooks |
| `gezel app …` | Build, install, apply, and serve AI Apps (`.gezapp`): `new`, `validate`, `pack`, `add`, `update`, `list`, `show`, `apply`, `status`, `serve`, `enable`, `disable`, `remove`, `schemas`. `guide` prints the complete guide to building one (give it to your AI agent), and `demo` exports an offline demo of an app's page |
| `gezel model list\|pull\|use\|export` | On-device chat models. `list` marks the one chats use and the ones another Gezel on this computer shares; `list --available` shows the catalog models that fit this machine, with sizes; `pull <id>` downloads one, plus the engine it runs on if that is missing, and downloads nothing when a shared copy is already here; a llama.cpp model that can't read images also brings an image reader, about 3.3 GB, which `--no-image-reader` leaves out; `use <id>` makes chats use a downloaded model (a pull does this itself when no working default is set); `export <id> [file]` writes a portable, checksum-verified `.gezmodel` |
| `gezel model context\|concurrency` | A local model's context window, and how many requests a local engine serves at once |
| `gezel native install\|list\|status` | The native engines that run models on this computer; `--engine <name>` installs one, such as `sd-server` for images |
| `gezel image status\|models\|pull\|rm` | Image-generation models |
| `gezel audio status\|models\|pull\|rm` | Voice (text-to-speech) and transcription models; `models --available` lists the ones you can download |
| `gezel create-image\|create-video\|create-audio` | Generate an image, a video, or spoken audio. Pictures and video need their engine and a model, and speech needs the Kokoro runtime and a voice; when one is missing, the error says what to install (see [Running models on your own machine](#running-models-on-your-own-machine)) |
| `gezel page export <project> <path> <out>` | Save a copy of a page your crew built, with the libraries it uses, as a zipped folder or (`--single`) one HTML file |
| `gezel mcp status\|install\|remove` | Give other AI apps Gezel's tools: Claude Code, Claude Desktop, Codex, Cursor, and VS Code |
| `gezel bench [list\|results\|submit]` | Run the model scorecard on this computer, with the same tasks, checks, and counting rules as the published one |
| `gezel growth [on\|off]` | Show or set whether your crew grows: experience points and the level-ups they offer |
| `gezel account …` | Manage the accounts that sign in to this Gezel from a browser (`list`, `create`, `reset-password`, `disable`, `enable`, `remove`, `sessions`, `sign-out-all`, `setup-link`) |
| `gezel knowledge …` | Build, check, and search `.gezk` knowledge catalogs (`init`, `build`, `validate`, `inspect`, `export-parquet`, `search`, `nearby`, `fields`), and manage the ones installed in Gezel (`available`, `install`, `list`, `remove`, `find`) |
| `gezel secret list\|set\|remove` | Provider keys, stored write-only |
| `gezel security level [set <level>]` | Show the security level, or set a preset: `super-lockdown`, `lockdown`, or `free` |
| `gezel security external-services [on\|off]` | Whether Gezel may use web search and other outside services |
| `gezel security run-package-scripts\|edit-package-scripts [on\|off]` | Whether Gezel may run a project's package scripts, and whether it may add or change them in `package.json` |
| `gezel mode [mode]` | Show or set how active the AI may be: `read-only`, `reactive`, `reactive+tasks`, or `full-play` |
| `gezel start` / `status` / `stop` | Start, check, or stop your Gezel service (see [Starting and stopping](#starting-and-stopping)) |
| `gezel doctor` | Check the installation |
| `gezel cleanup` | Show or reclaim the space Gezel uses on this device (`--redownloadable`, `--models`, `--dry-run`, …) |
| `gezel backup <file>` / `restore <file>` | Write your crew, projects, documents, and the scripts, craftbooks, apps, and knowledge you added to a backup file, or bring them back (`restore --list` looks first) |
| `gezel handboek export --out <dir>` | Render Help, Gezel's built-in documentation, as a static website |

Three options work with any command. `--project <folder>` uses that folder's
project instead of the current folder's. `--download` downloads what a command
needs without asking, printing each step (also `GEZEL_AUTO_DOWNLOAD=1`).
`--http1` sends requests to the service over HTTP/1.1, still checking its
certificate. The connection options are under
[How the CLI finds Gezel](#how-the-cli-finds-gezel).

## Starting and stopping

- `gezel start` makes sure your Gezel service is running. `--port <n>` pins a
  port, and `--foreground` keeps it attached to the terminal (Ctrl+C stops it).
- `gezel start --web` also serves the browser interface on this computer and
  prints a browser URL carrying a sign-in token that is valid until the service
  restarts. `--open` opens it for you. When a running service was started
  without the web interface, `gezel start --web --restart` replaces it.
- `gezel status` reports whether the service is up and where; it exits 1 when
  it is not running or not healthy.
- `gezel stop` cancels any AI work and shuts down your per-user Gezel service.
- `gezel stop --keep-running` is the emergency brake: cancel AI work, unload
  engines, switch to Reactive, and leave the service running. (`--daemon` is
  still accepted as an alias of the plain stop.)

If the desktop app's machine-wide service is in use, `gezel stop` does the
emergency brake on it and says the service is managed by the operating system.

Inside the interactive app, `/mode` switches the same four activity levels and
`/model` lists every installed model, with **Download a new model** to fetch
another; the download is selected for the active crew member and starts a fresh
chat.
`/continue` processes due schedules and picks up the current project's active
tasks, and `/nightshift start|stop|list` manages Night Shift. `/allow edits` and
`/disallow edits` let Gezel's own tools and background work edit the current
project, or make it read-only for them; `codexedits` and `claudeedits` do the
same when Gezel runs on the Codex or Claude command-line tools.

## One-shot prompts and pipelines

`gezel run -` reads a UTF-8 prompt from a pipe or redirected file. It reads
until EOF and keeps line breaks and indentation:

```bash
printf 'Summarize these notes:\nThe launch is Friday.\n' | gezel run -
gezel run - < prompt.txt
```

The reply goes to stdout, so you can redirect it to a file; diagnostics go to
stderr. Empty input exits with status 1 before anything starts. Without a sole
`-`, `gezel run "your prompt"` uses its arguments, and bare `gezel run` shows
usage. Until a model is set up, `run` at a terminal walks you through setup
first. In a script or under CI it downloads nothing: it names the setup
commands and exits. `gezel --download run "…"` (or `GEZEL_AUTO_DOWNLOAD=1`)
downloads what the prompt needs without asking, printing each step.

With a prompt in its arguments, `run` also sends text piped or redirected to
it, after the prompt and a blank line:

```bash
gezel run "Summarize these notes for the board" < notes.txt
git diff | gezel run "Write a commit message for this change"
```

A terminal is never read, and a pipe that sends nothing within a moment is
left unread so a script that keeps stdin open never waits on it. For a slow
producer, put the whole prompt in the input and use `gezel run -`.

`gezel run --unattended` is for work nobody watches, such as a benchmark or a
CI job: no questions, up to 1,000 tool calls in the turn instead of 96 (Claude
Code, Codex and Copilot keep their own limits), up to three restarts after Gezel
stops the model for repeating itself (with the reason it was stopped), and no
memory reading afterward. A service that `run` starts for itself then does no work of its own
(no indexing, downloads or schedules). `GEZEL_UNATTENDED=1` means the same.
Add `--allow-edits` to let the run change files in the folder for that one run:

```bash
gezel run --unattended --allow-edits --download "Fix the failing test in src/"
```

A run can use a model you name, without changing your default:
`--model <provider>:<model>` for one Gezel already has, or
`--server <url> --model <id>` for a model on an OpenAI-compatible server
(llama.cpp's server, vLLM, LM Studio), which Gezel adds as a model server the
first time. The server's key comes from `GEZEL_SERVER_KEY`, never the command
line. `--context-window <tokens>` gives that model's window when the server
does not report it, `--server-type llama-cpp|lm-studio|vllm` says what kind of
server it is, `--images` / `--no-images` says whether the model may be shown
pictures (without either, Gezel follows what the server reports, and sends
none when it reports nothing), and `--effort none|low|medium|high|xhigh|max`
sets how much the model reasons for this run (a local or server model gets the
nearest level its catalog entry says its template takes).
`--trajectory <file>` keeps an ATIF record of every step, rewritten as the run
goes, which is what benchmark harnesses such as Harbor read:

```bash
GEZEL_SERVER_KEY=... gezel run --unattended --allow-edits \
  --server http://127.0.0.1:8080/v1 --model qwen4-35b-a3b \
  --trajectory trajectory.json - < task.txt
```

## Provider keys

Provider keys go into the same credential store the desktop app uses, read from
an environment variable or from stdin so the value never appears in your
command arguments or shell history:

```bash
gezel secret list
gezel secret set openaiApiKey --env OPENAI_API_KEY
gezel secret set anthropicApiKey --env ANTHROPIC_API_KEY
gezel secret set braveSearchApiKey --env BRAVE_SEARCH_API_KEY --use-for-search
gezel secret remove openaiApiKey
```

`--stdin` reads the value from a pipe or redirected file instead. The supported
names are `openaiApiKey`, `openaiOrganization`, `anthropicApiKey`,
`googleAiApiKey`, `githubToken`, `braveSearchApiKey`, `tavilyApiKey`,
`webhookBearerToken`, and `webhookBasicAuth`; `gezel secret list` shows them and
whether each is set, but never prints a value. All three commands accept
`--json`. Storage uses your system keyring, or an encrypted file where there is
none.

`--use-for-search` (with `braveSearchApiKey`) also makes Brave the web search
provider. Web search also needs outside services to be allowed:
`gezel security external-services` shows that setting, and `on` or `off`
changes it. Saving a key never turns it on for you.

After saving an OpenAI or Anthropic key, run `gezel` and use `/model` to choose
one of that provider's models. A key saved in the desktop app or the CLI is
available to both.

Three settings help with long unattended batches:

- `gezel model context <id> 65536` sets a local model's context window for its
  next launch; omit the number to see it, or use `auto` to clear it.
- `gezel model concurrency 1` limits the local engine to one request at a time,
  which also reserves less memory; `auto` restores automatic sizing.
- `gezel env indexing off` pauses optional background indexing in this folder's
  project (or `--project` target); `on` resumes it.

`--provider llama-cpp|mlx|ds4` picks the engine for the model commands
(default: this platform's on-device engine), and all three accept `--json`.

## Craftbooks from the command line

A craftbook is a recipe for a piece of work that Gezel carries out as a task.
`gezel craftbook list` shows the ones you can start in the current folder's
project, and `gezel craftbook list deck` narrows the list by command, title,
and tags.

`gezel do` takes the craftbook, then its values. A bare value fills the next
required parameter, in the order the craftbook lists them. `key=value` and
repeatable `--param key=value` set any parameter, including ones the app's
launch forms hide. Every other word is your request: it becomes the task
description and, when the craftbook takes one, its main content. Quoting is
optional.

Any craftbook also runs by name, so `gezel summarize-long "…"` is
`gezel do summarize-long "…"`. The name must match the craftbook's command
name (its id, unless it declares one) exactly, and built-in commands always
win. A mistyped name reports an unknown command without creating a project.

```bash
gezel do summarize-long "Summarize notes.txt for the board" --out ./board-summary
gezel summarize-long "Summarize notes.txt for the board"
gezel do powerpoint-deck "A deck about Delft" audience=investors --wait --json
gezel task wait my-project/12 --timeout 7200 --json
gezel task wait my-project/12 --out ./board-summary
gezel task resume my-project/12 --json
gezel task notes my-project/12 --warnings --json
```

Only the values you give are sent; the service fills in the defaults after it
creates the task. Waiting exits with 0 when the task completes, 1 when it is
canceled, 2 when it is paused or waiting for your answer, and 3 on timeout. A
timeout leaves the task running. When a task is blocked, `--wait` prints why
(its latest note) and points to `gezel task notes <ref>`. Progress goes to
stderr; `--json` writes the result to stdout. `resume` retries a paused task
with its saved recipe. Answer pending questions in Gezel before waiting again.

When a task completes, waiting prints where its result is:

```text
work/1: complete
Result: /Users/you/.gezel/projects/work/artifacts/tasks/1/summary.md
Also made: scope.md, verdict.md
Folder: /Users/you/.gezel/projects/work/artifacts/tasks/1
```

`--json` carries the same under `output`: each file's `relativePath`, its
absolute `path` on the computer running Gezel, whether this command can open it
(`readable`), and which one is the `deliverable`. When Gezel runs somewhere this
command cannot read (a remote service, a container, or a machine-wide service),
the paths are not yours to open; copy the files instead.

A folder's project starts read-only. Most craftbooks keep what they make in
the task's own folder, which `--out <dir>` copies out when the task finishes;
`gezel task wait <ref> --out <dir>` copies a finished task's.
Some save into the folder itself, such as a deck or a web page;
`gezel craftbook show <craftbook>` says which. At a terminal `gezel do` asks
before it starts one of those. In a script, add `--allow-edits`, or run
`gezel project edits on` once in the folder. A task that stops because the
folder is read-only prints that command and the `gezel task resume` that
continues it.

Some craftbooks need a file or a branch before the request.
`gezel craftbook show <craftbook>` prints the start line with those in place,
for example `gezel do meeting-notes-to-actions <source> "your request"`.

### Repository workflows

For scripted orchestration around several craftbooks, add a module under
`.gezel/workflows/`, for example `.gezel/workflows/quarterly-reports.mjs`:

```js
export async function run({ args, log, runCraftbook }) {
  const results = [];
  for (const region of args) {
    log(`Writing the ${region} report`);
    results.push(await runCraftbook('region-report', { region }));
  }
  return results;
}
```

Run it with `gezel workflow quarterly-reports north south --json`, or give a
module path: `gezel workflow ./pipeline/quarterly-reports.mjs north`. The
module receives the public `GezelClient` (`client`), the folder's project id
(`projectId`), its absolute `workspace`, your `args`, a stderr `log`, and:

- `runCraftbook(id, params, options)` starts a **project** craftbook (one under
  `.gezel/craftbooks/`) and waits for it. Options include `timeoutMs`, a saved
  `taskRef` to follow, `parentTaskRef` to link the child to its batch, and
  `onCreated(task)` to checkpoint the new reference. It checks the craftbook's
  declared needs first (see below).
- `complete(request)` makes one bounded model call on the project's engine
  queue, for judgment on input the module already holds. No tools, session, or
  transcript are involved; the module validates the answer and saves what it
  keeps.
- `validateCraftbook(document)` checks a generated craftbook against the same
  schema and step rules as the service before you install it.
- `ensureSetup({ services, models })` asks for setup the module decides on at
  run time, the same way `gezel do` does.

```js
const { json } = await complete({
  gezelId: 'checker',          // or provider + model
  system: 'You are a meticulous fact-checker.',
  prompt: `FACTS:\n${facts}\n\nSENTENCES:\n${sentences}`,
  jsonSchema: verdictSchema,   // grammar-constrained on local engines
  thinking: false,             // skip a local model's reasoning phase
  maxTokens: 4000,
  timeoutMs: 300_000,
  label: 'fact-check, paragraph 3',
});
```

`complete` returns `{ content, json?, jsonError?, elapsedMs }`. Returning an
object with `exitCode` from `run` sets the shell exit status.

To expose a workflow as a craftbook command, add
`"cliWorkflow": { "module": ".gezel/workflows/quarterly-reports.mjs" }` to a
project craftbook and declare its inputs in `paramSchema`, listing the ones a
bare value should fill under `required`. Then `gezel do quarterly-reports north
--json` runs it, and the module also receives `craftbook` and the validated
`params`. A workflow craftbook takes no request text, and the module owns
creating the parent task, defaults, checkpoints, and how many children run at
once. Modules must live inside the project workspace; `--strict-sandbox`
refuses them.

Workflows run in the foreground even without `--wait`, so keep the terminal
open. A timeout applies to each child wait. If the CLI exits, tasks already
created keep running, but the rest of the workflow needs to be run again;
`gezel task wait` follows a parent and its children but does not restart a
workflow.

### Declaring what a craftbook needs

A craftbook can declare the chat models it runs on and the capabilities it
cannot run without. `gezel do` checks them before anything starts:

```json
"services": [{ "kind": "web-search", "reason": "research checks every fact" }],
"models": [
  { "id": "qwen3.8-27b-q4", "reason": "writes the report" },
  { "id": "{{checkerModel}}", "provider": "llama-cpp", "reason": "checks every sentence" }
]
```

`web-search` means a keyed search provider (Brave); Wikipedia does not count.
It implies `external-services`, which a craftbook that only fetches pages can
declare on its own. A model `id` (or `provider`) may be a `{{param}}`
reference, filled from the run's value or its default; one that resolves to
nothing is skipped. `provider` defaults to this computer's on-device engine.

At a terminal, each missing piece is one question: turn on outside services
(naming the security level that moves to), paste a Brave Search API key
(hidden, then proven with one test search), and download the models (after a
disk-space check, with the engine if it is missing). Any "no", or a run without
a terminal, stops before the run starts and prints the commands that fix it:

```text
gezel security external-services on
gezel secret set braveSearchApiKey --env BRAVE_SEARCH_API_KEY --use-for-search
gezel model pull qwen3.8-27b-q4 --provider llama-cpp
```

### Project craftbooks and their scripts

Project craftbooks live in `.gezel/craftbooks/<id>/manifest.json` (identity)
and `versions/<version>/craftbook.json` (the complete recipe, including its
scripts). Changing a recipe affects new tasks; running tasks keep their copy.

A launch from the CLI, including `/do` in the interactive app, trusts the exact
script contents in that task's copy of the recipe. Edited scripts do not
inherit that trust, and a model can never grant it. On platforms without an
enforceable operating-system network boundary, such as Windows, those scripts
run with best-effort network isolation; `gezel do … --strict-sandbox` requires
the operating-system boundary instead. Declared capabilities and project and
security policies still apply. Workflow modules themselves run as ordinary
local Node code with your permissions, like an npm script.

## What works with no further setup

The CLI does not bundle model weights or native inference engines; those
download only when you choose on-device models. Straight away you can use:

- The interactive app (`gezel`), which walks you through choosing a model on
  first use, and one-shot prompts (`gezel run "…"`) once a model is set up.
- Cloud providers: OpenAI, Anthropic, GitHub Copilot, and any OpenAI-compatible
  endpoint.
- Your crew, projects, and tasks (`gezel agent`, `gezel project`,
  `gezel task`).
- `gezel skills convert` and `gezel handboek export`, which need no running
  service at all.
- Knowledge catalogs you already have: `gezel knowledge validate`, `inspect`,
  and full-text `search` work offline, with no service.

Building a catalog (`gezel knowledge build`) and `gezel knowledge search
--semantic` also need the embedding runtime, which an npm install leaves out.
Add it where Gezel is installed (drop `-g` for a project install); the desktop
app already includes it:

```bash
npm install -g @huggingface/transformers@^4.3.1
```

npm 12 then reports that the install scripts of `onnxruntime-node` and
`protobufjs` were blocked. That is expected and harmless: the first only
downloads CUDA libraries Gezel does not use, and the second only checks
versions.

In a project install, also add the `overrides` from the
[`@bendyline/gezel-service` README](https://www.npmjs.com/package/@bendyline/gezel-service),
which keep Kokoro on the same Transformers.js copy as the service.

## Running models on your own machine

On-device chat, local image and video generation, and speech-to-text need
native engines (llama.cpp, stable-diffusion.cpp, whisper.cpp, uv). They are far
too large for an npm package (the CUDA build alone is over 700 MB), so they
download once, when you ask:

```bash
gezel native install                 # this platform's default backend
gezel native install --variant cuda  # or cpu / vulkan / metal
gezel native status
```

Downloads come from the `native-v*` releases on
[GitHub](https://github.com/bendyline/gezel/releases/) and are verified before
use. Each CLI release pins one exact native release, and every archive's
SHA-256 is compiled into the package. Gezel's own Windows binaries must also
carry Bendyline's Authenticode signature and its macOS binaries the expected
Developer ID; Linux binaries are checked against the compiled hashes. Nothing
is fetched until you ask for it.

Pictures need the image engine, which `gezel native install` includes
(`--engine sd-server` installs only that one), and a model:
`gezel image pull krea-2-turbo-q4`. Speech (`gezel create-audio`) needs the
Kokoro runtime, which an npm install leaves out and the desktop app includes;
with it, `gezel audio pull kokoro-82m-v1.0` downloads a voice.

## How the CLI finds Gezel

With no connection flags, the CLI uses your own per-user Gezel service. It
finds it through `~/.gezel/runtime` (its port and pinned TLS certificate) and
connects as you, so there is no approval prompt and no need for the desktop
app.

- Management commands start that service when it is not running and say so on
  stderr. It keeps running afterward, until `gezel stop`, and logs to
  `~/.gezel/logs/service-YYYY-MM-DD.log` (rolled at 10 MB, kept 7 days).
- Read-only diagnostics such as `gezel native status` never leave a service
  behind.
- The interactive app shuts down a service it started when you exit.
- `gezel run` with no service running starts one for that prompt and stops it
  afterward. It does not do that when a running service is unhealthy.

A service the CLI starts listens on port 6228 when it is free, so other apps
get a stable OpenAI-compatible address (`https://127.0.0.1:6228/v1`), and on a
free port otherwise; `--port` pins one. When the desktop app has installed its
machine-wide service, that service owns 6228. A current machine-wide service
only runs models: the CLI never sends it projects, keys, or tools, and your own
service uses it for model downloads and inference. While you upgrade from an
older desktop release, an older machine-wide service that still holds your
crew and projects is used instead; `--standalone` skips it.

Your own service may reuse two things the desktop app's machine install
publishes, read-only: its downloaded models (your own models take precedence,
and a shared model is re-hashed before its first use), and its native engines
when they match the CLI's pinned release file for file and pass the signature
checks. Anything else is downloaded into your own home. The CLI never reads the
machine service's private data.

The connection flags are:

```bash
gezel --connect https://host:6228                  # another Gezel; approve on first use
gezel --connect https://host:6228 --token "$TOKEN"
gezel --standalone                                 # skip an older machine-wide service
gezel --home /path/to/another-home                 # a separate Gezel home
```

`--connect` needs a CLI grant from that Gezel. Without a saved grant or
`--token`, the terminal shows a six-character code and waits for you to approve
**Gezel CLI** in that Gezel app. The revocable credential is saved under
`~/.gezel/cli/tokens/`. `gezel stop` cannot shut down a service you reach with
`--connect`; `gezel stop --keep-running` stops its AI work.

`--home <dir>` (or an explicit `GEZEL_HOME`) implies `--standalone`. A home you
name with `--home` is also kept separate from what the Gezel desktop app's
machine install publishes: its shared crew and projects, and the models it
downloaded. Set `GEZEL_DISABLE_MACHINE_SHARED=0` to include them anyway. Your
default home, `~/.gezel`, still sees them.

## Stability

The supported public surface of this package is its **command line**: the
commands, their flags, and their output. It ships no JavaScript API; importing
from it is unsupported, and its internal modules can change in any release.

Breaking changes to commands or flags follow semver.

## Documentation

- [Repository and full documentation](https://github.com/bendyline/gezel)
- [The gezel command line](https://gezel.com/docs/cli-reference/) in Gezel's Help

MIT © Bendyline
