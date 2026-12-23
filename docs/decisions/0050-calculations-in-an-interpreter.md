# 0050 — Calculations run in an interpreter that can only read

Status: Accepted (2026-12).

## Context

A gezel that needed a total, or wanted to try a query, had two choices. It could
work the answer out in its head, or save a script and run it. In ten craftbook
runs on 2026-12-22, month-close added its totals up in prose and got two of them
wrong first, sql-analysis spent 15 minutes without a way to run its own query,
and state-machine left three scratch scripts in the person's project.

`run_nodejs_script` runs a file from the project in the OS sandbox. That is right
for real programs. For arithmetic it needs a file to be saved first, it is
withheld where no sandbox is available, and most writing steps do not have it.

## Decision

Two tools work something out and save nothing.

- `calculate` runs JavaScript in QuickJS, compiled to WebAssembly.
- `run_sql` runs SQL in SQLite, compiled to WebAssembly, on a database that is
  built from the files the call lists and thrown away after it.

Both live in `@bendyline/gezel-script-runtime`. Each call gets its own worker, a
time limit and a memory limit, and ends with the worker. On a computer that is a
Node thread started by the tool server (`./compute`), and on a phone a Web Worker
started by the app (`./web-compute`). The job the worker runs is the same file
(`compute-job.ts`), so an answer does not depend on where it was worked out.
There is no daemon route.

The boundary is what the interpreter is given, not the operating system:

- `calculate` has one function that reaches outside, which reads a text file by
  path. The host answers it through the same readers as `read_file` and
  `read_artifact`, so it opens what the session could already open. There is no
  way to write a file, start a program, use the network, or see the environment.
- `run_sql` has none. The host reads the listed files and passes their text in.
  In Node the build cannot reach a disk, so `ATTACH` finds nothing there. In a
  browser it could reach the page's own storage, so the worker turns those
  back ends off before the engine starts and unregisters any that remain.

`calculate` runs code a model wrote, so the security level's `allowScriptExecution`
switch takes it away. `run_sql` stays, like `query_table`.

A result can back a fact in a report only when it came from project files or from
numbers the session already had. A number that the model typed into its own code
proves nothing, and the evidence ledger takes it out.

## Consequences

- A gezel can check its own arithmetic in any step, on any platform, in about
  50 ms, and nothing is left behind.
- A bug in the WebAssembly engine is contained by the thread's own memory, not by
  the OS sandbox. Untrusted programs still go through `run_nodejs_script`.
- A phone works with less: files up to 4 million characters, 32 MB for a
  calculation, 64 MB for a query, and one job at a time. The model shares that
  memory, and the system ends the whole app when it runs out.
