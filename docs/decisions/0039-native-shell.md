# 0039 — A gezel's own shell at Unrestricted

Status: Accepted (2026-12). Amended by [0040](0040-shell-switch-and-connected-level.md): the shell is a stored switch of its own.
Contract: [security-architecture.md](../security-architecture.md) §7.1.

## Context

At Unrestricted, a gezel on Claude Code or Codex can already run any
command, because those agents keep their own shells there (`allowAgentShell`).
A gezel on any other model cannot. It has Gezel's runners: a sandboxed Node
script, a package script from `package.json`, an installed package binary,
`run_git`. Each is gated well, and none of them can build a C project, run
`pytest`, start a server, or chain two commands with a pipe. A coding gezel
on a local model, or on a cloud API without a CLI, is therefore a weaker
programmer than the same model inside another harness. That shows on coding
benchmarks that run agents in a terminal (Terminal-Bench, the Harness
Leaderboard), and it shows to a person who asks a Builder to run the tests.

## Decision

1. **One tool, `run_command`, runs one command line in a fresh shell.** It
   uses bash (`bash -c`, falling back to `sh`) on macOS and Linux. On
   Windows it uses PowerShell 7 (`pwsh`) where it is installed, else Windows
   PowerShell 5.1, with the script passed whole as `-EncodedCommand`, or as a
   temporary `.ps1` when it is too long for a command line. The tool's
   description names the shell, because Windows PowerShell 5.1 has no `&&`
   (`GEZEL_AGENT_SHELL_KIND`). Each call starts in the project folder, or in a folder inside it
   (`cwd`). Nothing carries over between calls, stdin is closed, and output is
   kept to its last 200,000 characters per stream. The model gets up to
   16,000 characters inline, like `run_git`; past that, the whole output is
   saved under `auto/run_command/` and the model sees its first 6,000 and last
   4,000 characters (`outboard-storage.ts`). Spilling every result over 2,000
   characters behind a short preview made a model re-run each `git diff`
   narrower to read what it had already been given. The call waits 5 minutes by
   default, between 1 second and 60 minutes, measured in awake time; without a
   wait of the model's own, it also stops waiting once the command has printed
   nothing for 90 seconds, because a test runner left in watch mode held each
   call for the whole five minutes. A command
   still running then is not stopped: the call returns what it printed so far
   and a run id, and the command goes on under its conversation
   (`workspace/shell-runs.ts`). `read_command_output` returns what it printed
   since the last read, after waiting up to 10 minutes for it to finish, and
   `stop_command` stops it with its group. `background: true` starts a command
   and returns at once; its output goes to a log file rather than a pipe, so
   it keeps running if Gezel stops, as one started with `&` does. Before this,
   a command that outlived its wait was stopped with all it had done (a build
   killed at 5 minutes and run again), and one started with `&` could not be
   read back or stopped. A command kept after its wait stops after an hour
   awake, and when Gezel shuts down; only a background one is meant to outlive
   its conversation. A conversation has at most eight running at once; past
   that, a command that runs out its wait is stopped as before. Only the
   conversation that started a run reads or stops it, and its routes run the
   same session checks as `run-command`. A call that returns also leaves a
   background process running, so a server can be started and then tested.
   A command whose call is still waiting when Gezel shuts down is stopped with its group
   (`stopRunningShellCommands`): otherwise it outlived the process, and a
   timed-out benchmark run's `apt-get` held the dpkg lock while the task was
   graded. A command that replaces /dev/null with a regular file (`rustc -o
   /dev/null` as root does) gets a `notice` with the repair, because every
   later command would write into the file and an unprivileged process could
   not open it.
2. **It follows `allowAgentShell`, and only that.** The tool joins the
   `code-execution` group and is stripped from every surface where the
   switch is off (`AGENT_SHELL_TOOLS` in core `prompt/role-tool-filter.ts`).
   The switch was derived when this was written, true only at Unrestricted;
   ADR 0040 made it a stored switch, "Run commands as you".
   This is the same switch that gives a CLI agent its own shell, because it
   is the same capability: a command run as the person, with the network.
3. **The chat manager decides once per session, and the route decides
   again.** `sessionShell` in `buildSessionOpts` grants the shell when the
   policy allows it and the session's surroundings do too:
   - the project's folder is one gezels may change;
   - no cloud model would see data kept on this computer;
   - the session is not a visitor's or a fresh-eyes review;
   - the task is not drafting a change proposal;
   - the project is not shared by everyone on the machine.

   The same decision sets `GEZEL_AGENT_SHELL` for the MCP server and keeps
   the tool on both tool surfaces. Without it, the prompt would name a tool
   the server never registered (ADR 0001). `POST /api/projects/:id/run-command`
   takes only a gezel session's token. It runs every check again
   (`sessionShellRefusal`, the kept-local gate, the policy, the folder's write
   contract), because a token can call the route without the tool.
4. **The fences are the CLI agents' fences.** The shell's environment is a
   CLI agent's: no `GEZEL_*` variables and no secret-shaped names
   (`agentCliEnv`), plus no pagers and no terminal prompts. The egress
   tripwire reads the command before it runs (ADR 0028), and so does a guard
   that refuses stopping a program by name (`Stop-Process -Name node`,
   `taskkill /IM`, `pkill node`; `workspace/shell-guards.ts`): run as the
   person, that stops their other copies of it and Gezel's own daemon, which
   runs on Node. A model untangling a port on the unattended eval suite did
   exactly that and stopped the daemon serving it (2026-12-09). Stopping one
   process by its id stays allowed. Every run leaves a
   `workspace.command.run` History receipt with the command, the folder, the
   exit code and the tails of its output. A local session that runs one in a
   project with kept-local data is marked as having seen that data.
5. **A CLI agent never gets it.** Claude Code and Codex hide `run_command`
   at every level: where the level allows a shell, they have their own. No
   `commandEvidence` gate reads its receipt, so hiding it costs them nothing
   (unlike the package-script runners).

## Consequences

- At Unrestricted, every gezel that can write the project's folder can do
  what a terminal can. This adds no capability to the install: at that level
  Claude Code and Codex could already do the same. It does add a
  capability to the models that run without a CLI agent, which is the
  point.
- The shell is not sandboxed. It can read `runtime/auth-token` and reach the
  daemon over loopback, as a CLI agent's shell can (§14 of the security
  architecture). The OS boundaries that would fix that for CLI agents would
  fix it here too.
- A copy of Copilot that keeps its own sandbox on still gets `run_command`
  at Unrestricted. The command passes Gezel's checks and leaves a receipt,
  which Copilot's own `bash` would not.
- A daemon started outside a login shell has a short PATH. The shell adds
  the bundled Node and, on macOS, the Homebrew folders, after the person's
  own PATH. Anything installed elsewhere needs its full path.
- PowerShell's exit status is approximate: a failed last command fails the
  run, as it would in bash. The Windows tests run on Windows (exit codes,
  streams, `&&` under PowerShell 7, long scripts, timeouts, receipts); a
  model has not yet used the shell there for a whole task.
