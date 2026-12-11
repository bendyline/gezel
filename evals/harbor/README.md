# Gezel on Harbor

[Harbor](https://github.com/harbor-framework/harbor) runs agent benchmarks such
as Terminal-Bench: it starts each task's container, installs an agent in it,
runs the agent once on the task's instruction, then runs the task's tests. The
[Harness Leaderboard](https://huggingface.co/spaces/harness-hub/harness-leaderboard)
compares agent harnesses this way, every harness on the same models behind the
same metered OpenAI-compatible endpoint.

`gezel_agent.py` is Gezel's Harbor adapter. It installs Gezel from a prebuilt
Linux bundle and runs one headless request:

```
gezel run --unattended --allow-edits --server <server_url> --model <model> \
    [--effort <level>] [--context-window <tokens>] --trajectory <logs>/trajectory.json -
```

Gezel's own tool loop, prompts and tools run unchanged; the adapter only installs
it, points it at the endpoint and keeps it headless. The fresh home in each
container starts at the Unrestricted security level, so the gezel has its shell
(`run_command`). The run leaves an ATIF `trajectory.json`, which Gezel rewrites
as it works, so a trial cut off by the task's timeout still has one.

When the task's time is up, Harbor ends only its `docker exec` client; the run
inside the container would keep going into grading. The adapter therefore
sends Gezel SIGTERM, which stops the commands it is running, and kills it 15
seconds later if it has not exited. A server that a finished command started in
the background keeps running, as it does at the end of any run.

## 1. Build the bundle

From the repository root, after `pnpm build`:

```bash
node evals/harbor/build-bundle.mjs                # x64 and arm64
```

This packs the CLI's workspace packages from this checkout once, installs them
with npm in a `node:24-bookworm-slim` container of each architecture (so npm
picks Linux prebuilds), and writes `evals/harbor/.cache/gezel-linux-<arch>.tar.gz`
(about 320 MB each). Rebuild both after any change to Gezel you want the run to
see: most Terminal-Bench images are amd64, but a multi-arch one (such as
`hf-model-inference`) runs natively on Apple silicon and gets the arm64 bundle.
`--arch x64` or `--arch arm64` builds one.
`GEZEL_HARBOR_BUNDLE=<file>` points the adapter at another bundle.

## 2. Start a model server

Any OpenAI-compatible server reachable from the task containers. With
llama.cpp's server on the host:

```bash
llama-server -m <model.gguf> --alias <catalog id> --host 0.0.0.0 --port 8091 -c 65536 --jinja --parallel 1
```

`--alias` serves the model under its Gezel catalog id (for example
`qwen4-35b-a3b-q4`), so the run gets that model's settings (see the end of this
page).

Containers reach the host as `host.docker.internal`. Pass the window you
started the server with as `context_window`: Gezel compacts against it.

Some tasks need sight (Terminal-Bench 2.1's `chess-best-move` and
`code-from-image`). Start the server with the model's projector, `--mmproj
<mmproj.gguf>`: llama.cpp's server then lists the model as taking images and
Gezel shows it the pictures it reads. Without one the model never sees an
image.

## 3. Run

Harbor runs through `uvx` (no install). Fetch Terminal-Bench 2.1's tasks once,
at the commit the leaderboard uses:

```bash
cd evals/harbor && mkdir -p .cache/tb21 && curl -sL \
  https://codeload.github.com/harbor-framework/terminal-bench-2-1/tar.gz/d49e28f1e4ddd13d289e85a5f312a66750951932 \
  | tar -xz -C .cache/tb21 --strip-components=1
```

Then, from `evals/harbor`:

```bash
PYTHONPATH=$PWD uvx --from harbor==0.28.0 harbor run -q \
  -p .cache/tb21/tasks -i fix-git \
  -a gezel_agent:GezelAgent -m <model id the server serves> \
  --ak server_url=http://host.docker.internal:8091/v1 --ak context_window=65536 \
  --ak server_type=llama-cpp \
  -o .cache/jobs --job-name smoke
```

- `-i` picks tasks (repeat it, or use `-l` for a count).
- `-n` is how many trials run at once, and Harbor's default is 4. Match it to
  the slots your server has (`--parallel` on llama-server), or trials wait on
  each other and run out of time. `run-tb.sh` uses 1.
- `GEZEL_SERVER_KEY` in Harbor's environment is the server's key. The adapter
  reads it from there (or from `--ae GEZEL_SERVER_KEY=...`, which puts it on the
  command line), and Gezel reads it from its own environment. A server without a
  key accepts any value.
- Each trial's `agent/` folder holds `trajectory.json`, `gezel-reply.txt` (the
  final answer) and `gezel-stderr.txt` (the CLI's progress and errors).
  `result.json` at the job root has the reward per task.

`run-tb.sh` does the same for a list of tasks, one per line:

```bash
evals/harbor/run-tb.sh evals/harbor/tasks/tb21-local10.txt qwen4-local10 qwen4-35b-a3b-q4 \
  --ak context_window=262144 --ak server_type=llama-cpp
```

`tasks/tb21-smoke3.txt` and `tasks/tb21-pilot50.txt` are the leaderboard's
Terminal-Bench smoke and pilot subsets, as its `benchmarks.json` lists them.
`tasks/tb21-local10.txt` is ten pilot tasks that need no GPU and no large
download, for a first look on a laptop. The leaderboard serves its models at
full or FP8 precision (Qwen4 as `Qwen/Qwen4-35B-A3B-FP8`); a Q4 GGUF on your
own machine approximates that, it does not reproduce it.

Terminal-Bench 2.1 is `harbor-framework/terminal-bench-2-1` at commit
`d49e28f1e4ddd13d289e85a5f312a66750951932`, folder `tasks`. Its images are
amd64 only, so on an Apple silicon Mac they run under emulation: the task's
own commands (builds, tests) run slower than on the x86 hosts the time limits
were set for. `--agent-timeout-multiplier 2` gives them room, but a run with it
is not comparable to the leaderboard's. Compare runs made on the same kind of
host, with the same limits.

## Adapter options (`--ak`)

| Option | Default | |
|---|---|---|
| `server_url` | (required) | The model's OpenAI-compatible endpoint. Not Harbor's own `base_url`, which belongs to its provider routing |
| `context_window` | the server's report | The model's window in tokens |
| `server_type` | `generic` | `llama-cpp`, `lm-studio` or `vllm`: Gezel then sends that server's own sampling settings (`top_k`, `min_p`, …) from the model's catalog tuning. Keep `generic` for an endpoint you don't control, such as the leaderboard's meter |
| `home` | `/tmp/gezel-home` | `GEZEL_HOME` in the container, wiped before each run |
| `security_level` | `free` | The fresh home's security level |
| `images` | the server's report | `true` or `false`: whether Gezel shows the model pictures. A llama.cpp server started with `--mmproj` reports this itself; set it for a server that does not |
| `time_limit_sec` | unset | Passes `gezel run --time-limit`: Gezel names the limit to the model, reminds it as time runs down, and stops itself at the limit. Off by default, because whether a harness may tell the model the task's limit is the benchmark's rule. Set it a little under the task's own limit |
| `force_behaviors` / `remove_behaviors` | unset | `GEZEL_FORCE_BEHAVIORS` / `GEZEL_REMOVE_BEHAVIORS` for the run, for an A/B arm (for example `force_behaviors=turn.unattended-verify`) |

Gezel uses the model's catalog settings (sampling, reply cap, reasoning) only
when the id you pass with `-m` is the catalog's own, such as `qwen4-35b-a3b-q4`.
Serve the model under that name (`llama-server --alias qwen4-35b-a3b-q4`); an
id Gezel does not know runs with the server's defaults. `--effort` reaches the
model: with `server_type=llama-cpp` (or `vllm`) as the template's own depth
setting, at the nearest level the catalog lists for it, and as the standard
`reasoning_effort` field on a `generic` server. Qwen4's template accepts only
`xhigh`, `high`, `low` and `off`; until the Gilde pin carries those levels,
`low` and `medium` map to `high`. Gezel's version comes from the bundle (`0.0.0` for a
build from a checkout).
