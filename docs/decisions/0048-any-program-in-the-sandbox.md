# 0048 — Any program runs in the sandbox, from a small package of its own

Status: Proposed (2026-12). The macOS and Linux parts are built, in
`packages/sandbox` and `native/helpers/sandbox`. Windows refuses every run
until its part is.

## Context

`runInSandbox` runs Node scripts. Much of its boundary is Node's own permission
model, which confines files by the paths a script names. A native program, such
as a security scanner or an archive extractor, gets none of that. For one, the
platforms give this today:

| | Network | Writes | Reads | CPU, memory, output |
| --- | --- | --- | --- | --- |
| macOS | Seatbelt denies it | Seatbelt keeps them in the folders | Open | Only a wall clock |
| Linux | `systemd-run` or `gezel-sandbox --deny-net`; Unix sockets stay open | Not confined | Not confined | Only a wall clock |
| Windows | MXC filters it | MXC grants | MXC grants | Only a wall clock |

`runWorkspaceCommand` does run other programs: `pnpm` and the binaries of a
project's packages. It scrubs the environment, has a timeout and caps the
output, but it is meant for programs the person approved. It uses Seatbelt on
macOS with the network open, and no sandbox at all on Linux and Windows. It is
no boundary for hostile input.

Three programs need more:

- **Linie** runs Opengrep, Gitleaks and zizmor on hostile folders, and later
  extractors for installers. Its rule is "no sandbox, no scanner". On Linux the
  scanners stay off, and on macOS they could read the person's keys.
- **Gezel's `security_scan`** runs Semgrep, osv-scanner, Gitleaks and npm from
  `PATH` with no boundary at all. Semgrep gets `--config auto`, which downloads
  rules (Linie's G-0).
- **Command lines as models** ([0047](0047-command-lines-as-text-only-models.md))
  run without a sandbox. They need the network, so they come later.

What we measured with `sandbox-exec` on macOS 27.2.1:

- Hiding a folder from reads, and then allowing one folder inside it again,
  works. The later rule wins: `cat` reads the allowed folder, and is refused a
  file beside it.
- System programs start with every read allowed except the person's folders.
  A list of allowed reads cannot start a program, because the dyld cache is on
  a Cryptex volume that Seatbelt cannot name (see `buildMacPolicy`).
- `cat`, `grep`, Node and Gitleaks 8.30.1 ran to the end with no Mach service,
  no `fork`, and `exec` allowed for themselves alone. Gitleaks found a planted
  key in a folder inside a hidden one.
- `launchctl submit` from inside the sandbox did not start a job, although it
  did outside. But today's profile allows a lookup of every Mach service, and a
  native program, unlike a Node script, can talk to any of them.

What we measured with `gezel-sandbox` in Docker Desktop 29.9.2 (Linux 7.0.14,
arm64, Landlock ABI 8), under Docker's default seccomp profile, as root and
as an ordinary user:

- Landlock, seccomp and resource limits all apply there, where namespaces
  cannot be made. Node in the sandbox was refused the home folder, a file
  beside its read folder and a write to a read folder (`EACCES`, root
  included), any socket (`EAFNOSUPPORT`), a new process (`EPERM`) and a signal
  to its parent (`EPERM`).
- The kernel opens a program's loader to execute it, so a program linked
  against the C library needs execute on its loader (`PT_INTERP`) as well as on
  itself. Nothing else needs it.
- Node and Gitleaks 8.30.1 ran to the end with only `/usr`, `/lib`, `/etc`, a
  few devices and their own folders readable. Gitleaks found the planted key.
- A filter that lets a process signal only its own pid also stops a parent
  from ending a child it started. Landlock's signal scope (ABI 6) allows that
  and nothing outside the run.
- Node ignores `SIGXFSZ`, so a file-size limit fails its write instead of
  ending it.
- Docker Desktop shares host folders through a file system on which Landlock
  refuses to execute any program, even one it allows. That fails closed.

## Decision

**A package of its own: `@bendyline/gezel-sandbox`,** in `packages/sandbox`.
It depends on nothing but Node. Its API is two functions: `runInSandbox`, which
runs one program and waits for it to end, and `sandboxSupport`. It has no
daemon and no HTTP API: an app calls it in its own process, and the program
runs as a child of that process. The service's own `runInSandbox`, for Node
scripts, uses it for the platform's part and keeps what is about Node: the
permission model, the preloads and the RPC channel.

**It holds the boundary, not the analyzers.** Which scanner, which version,
which flags, and how its output becomes a finding is up to each app. Linie
brings its own scanners, pins them, downloads them itself and turns off their
search for configuration. `security_scan` stays Gezel's, and gets the same
boundary (G-0).

**What a run gets:**

- One program, by absolute path, with its arguments as a list. No shell.
- Folders to read, none of them writable, and one folder to write to, which the
  caller names. Home, temp and cache variables point to an empty folder of the
  run's own, so a program finds no settings of the person's.
- Only the environment variables the caller lists. Nothing is inherited.
- No network and no sockets, Unix sockets included. A program that reads files
  and writes files needs none, and a socket to the person's D-Bus could ask
  systemd to start a program outside the sandbox. `socketpair` stays allowed,
  as it reaches no other process.
- No other process, unless the caller names the programs it may start.
- No signal to a process outside the run.
- Limits on wall clock, CPU time, memory, bytes on stdout and stderr, and bytes
  written. Each has a default and a ceiling.
- When the run ends, every process it started ends with it.

**It fails closed.** `sandboxSupport()` says whether this computer can enforce
every rule, and why not when it cannot. A run that cannot have them all is
refused, never weakened. Each boundary is proven before it is trusted, as now:
a real read outside the folders, a real write to a read folder, and a real
connection must all be refused.

**On macOS**, Seatbelt as now, plus:

- Reads of `/Users`, `/Volumes`, `/private/var/folders` and `/private/tmp`
  are refused, and then the read folders, the write folder and the program's own
  folder are allowed again.
- No Mach service. The programs we measured needed none, and without them
  neither launchd nor LaunchServices can start a program outside the sandbox.
- No `fork`, and `exec` of the program alone, unless the caller names others.
- The package measures the tree's memory and CPU time with `ps` four times a
  second, and stops the run when it passes a limit or can no longer be
  measured. It remembers every process it measured, and ends those too.

**On Linux**, `gezel-sandbox` alone, without systemd. It gets new rules, which a
process can apply to itself before it execs, as its README requires:

- Landlock for reads, writes and execution. Nothing is readable but the
  system's programs and libraries (`/usr`, `/lib`, `/etc`) and the run's own
  folders, and only the program, the programs the caller names and their
  loaders can be executed. It needs ABI 3 (Linux 6.2): before it, opening a
  file with `O_TRUNC` empties it even where only reading is allowed. It also
  closes `/proc/<pid>/mem`.
- No sockets, apart from `socketpair`.
- No new process unless the caller names programs; then no signal outside the
  run, by Landlock's scope (ABI 6). On an older kernel, each process may signal
  only itself.
- Resource limits for CPU time and file size, behind the package's own
  measurements, which read `/proc`.
- The helper is the subreaper of the tree, so a program that detaches is still
  stopped.
- `sandboxSupport()` checks the helper's `--features`, runs its `--self-test`,
  which proves every rule from inside it, and then the file probes.

**On Windows**, MXC as now, with grants for the read folders, the write folder
and the program, and a probe made for a program rather than for Node. The
package watches memory and CPU time, as on macOS.

**The helpers come with the app.** The package finds no program by itself: the
caller passes the paths of `gezel-sandbox` and of the MXC launcher. Gezel
publishes both in its native release, with their hashes, and an app puts them
in its own installer. So a run never waits for a download, and an app without
an engine has them too.

## Alternatives considered

- **A sandbox API in the daemon or the private host.** An app would need Gezel
  running, and its programs would start next to the daemon and its tokens. Each
  hop would be one more thing to secure.
- **Gezel runs the scanners for apps,** by extending `security_scan`. Apps want
  different scanners, versions and flags, and Linie must never obey a scanned
  folder's configuration. Releases of the scanners would wait for Gezel's.
- **Each app copies the sandbox.** It covers three platforms, has probes
  measured on particular builds of Windows, and has a native helper with its own
  CI. Copies would drift, and a fix would reach only one of them.
- **bubblewrap or namespaces on Linux.** They need unprivileged user
  namespaces, which Docker's default seccomp profile and Ubuntu's AppArmor
  restrict.
- **A list of allowed reads on macOS.** It cannot start a program (see the
  measurements above).

## Consequences

- On macOS a program can still read what is outside the hidden folders, such as
  system files and programs in `/Applications` and `/opt/homebrew`. With no
  network and one folder to write to, it can only copy what it read into that
  folder, which the app reads as data.
- Linux needs Landlock ABI 3, which is Linux 6.2. On an older kernel, such as
  Debian 12's 6.1, every run is refused, with that reason. A seccomp rule
  against truncation could bring those kernels in later.
- On Linux a program may exec its loader, and the loader can then start any
  program it can read. That program keeps every rule.
- The package does not know where the helper is: the app names it with
  `configureSandbox`, and on Linux every run is refused until it does.
- Memory is watched, not enforced by the kernel, on every platform, and so is
  CPU time on macOS and Windows: a burst can pass the limit between two looks.
  The write folder is measured once more when a run ends.
- On macOS, a process that left the run's process group is ended only if the
  package measured it, which takes up to a quarter of a second. That can only
  happen when the caller names other programs.
- The service's `runInSandbox` keeps its API. Its platform code moves into the
  package once the service depends on it.
- G-0 can then move `security_scan` into the sandbox, and G-3 can add a network
  that reaches loopback only.

## Regression surface

On each platform, with a native program and not Node, tests show that a run:

- cannot read a file in the home folder outside its read folders,
- cannot write to a read folder or outside its write folder,
- cannot open a socket, to `127.0.0.1`, to an outside address or to a Unix
  socket,
- is stopped by each of its limits,
- leaves no process behind, also one that detached,
- is refused, with a reason, where one of these cannot be enforced.

Gitleaks, Opengrep and zizmor run to the end under the defaults.
