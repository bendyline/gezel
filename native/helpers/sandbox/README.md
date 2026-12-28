# gezel-sandbox

A first-party Linux helper that starts a command under rules it cannot
lift: it sets `no_new_privs`, applies each rule it was asked for, and execs
the command.

```sh
gezel-sandbox --deny-net -- node script.js
gezel-sandbox --deny-sockets --deny-processes --deny-signals --reap \
  --read /usr --read /etc --read /project --exec /opt/scanner \
  --write /output --cpu-seconds 600 --file-bytes 268435457 -- /opt/scanner /project
gezel-sandbox --features
gezel-sandbox --self-test
gezel-sandbox --help
```

It has two callers. The service's Node runner
(`packages/service/src/sandbox/runner.ts`) asks for `--deny-net`. The
`@bendyline/gezel-sandbox` package (`packages/sandbox`) runs any program with
every other rule (ADR 0048).

## The flag contract

- Each rule is a flag, and a run must name at least one.
- An unknown flag exits 64 instead of running the command, so a newer
  runner asking an older helper for a rule it lacks fails loudly.
- `--features` prints the rules this build has, one per line. Whether the
  kernel enforces them is the caller's to prove: `--self-test` applies each
  rule in a process of its own and checks it from inside, and prints
  `gezel-sandbox: ok` when every one held.
- A path must be absolute, and each path rule takes up to 256.
- Exit codes: 64 usage, 126 a rule could not be applied, 127 the command
  could not be started. With `--reap`, otherwise the command's exit code, or
  128 plus the signal that ended it: 152 for `SIGXCPU` (`--cpu-seconds`), 153
  for `SIGXFSZ` (`--file-bytes`).

A new rule must be one an unprivileged process can apply to itself before
it execs (seccomp, Landlock, resource limits). That is what works under
Docker's default seccomp profile; creating namespaces does not.

## Rules

| Flag | Rule |
| --- | --- |
| `--deny-net` | Sockets of the `AF_UNIX` family only (below). |
| `--deny-sockets` | No sockets at all. `socket()` gets `EAFNOSUPPORT`; `socketpair(AF_UNIX)` still works, as it reaches no other process. Also refuses what `--deny-net` refuses besides sockets. |
| `--deny-processes` | Threads, but no new process: `clone` without `CLONE_THREAD`, `fork` and `vfork` get `EPERM`, and `clone3` gets `ENOSYS`, so that the C library falls back to `clone`. |
| `--deny-signals` | Signals reach only the command's own processes. Where Landlock can scope signals (ABI 6, Linux 6.12), it does, and the command can signal a child it started. On an older kernel a seccomp filter lets each process signal itself alone. |
| `--read PATH` | Landlock: read files and list folders below `PATH`. |
| `--exec PATH` | Landlock: read and execute `PATH`, or what is below it. |
| `--write PATH` | Landlock: read, write, create and remove below `PATH`. |
| `--cpu-seconds N` | `RLIMIT_CPU`, per process: `SIGXCPU` at `N` seconds, and `SIGKILL` a second later for a command that ignores it. Up to native-v0.1.69 the limit sent `SIGKILL` at once, so the exit code was 137. |
| `--file-bytes N` | `RLIMIT_FSIZE`: the size any one file may reach. |
| `--reap` | The helper starts the command as its child, is the subreaper of its tree, and when the command ends kills every process left behind. The command dies with the helper (`PR_SET_PDEATHSIG`). |

Any of `--read`, `--exec` and `--write` turns Landlock on, and then nothing
is readable, writable or executable but what they name. It handles every
file right of the kernel's ABI, TCP for ABI 4 and later, and, for ABI 6 and
later, abstract Unix sockets outside the command. A path that is a file gets
only the rights that apply to files. A kernel without Landlock ABI 3 (Linux
6.2) refuses the run (exit 126): before it, opening a file with `O_TRUNC`
empties it even where only reading is allowed. Landlock also closes `/proc/<pid>/mem` of other processes,
which seccomp cannot filter by path.

A program linked against the C library is started by its loader, which the
kernel opens to execute: name it with `--exec` too (the package reads it from
the program's `PT_INTERP` header). Docker Desktop shares host folders through
a file system on which Landlock refuses to execute any program, so a program
must sit in the container's own file system there.

`--deny-net` is the sandbox runner's (`packages/service/src/sandbox/runner.ts`)
network boundary for `denyNet` scripts when `systemd-run --user` is not
available: inside a Gezel container, on WSL, or on a server with no user
session. It gives the same guarantee as systemd's
`RestrictAddressFamilies=AF_UNIX`:

- `socket()` and `socketpair()` create `AF_UNIX` sockets only; every other
  family gets `EAFNOSUPPORT`.
- A syscall made under a foreign ABI (i386 or x32 on x86-64) kills the
  process, so `socketcall()` cannot route around the check. Every filter has
  this check.
- `io_uring_*`, `ptrace`, `process_vm_*` and `pidfd_getfd` are refused,
  because each could reach the network or another process outside the
  filter. `pidfd_getfd` would copy an open socket out of the parent, which is
  the Gezel daemon (native-v0.1.57 lacked this rule).

The runner reads `--features` and then proves the rule with a real
`AF_INET` connect before trusting the helper. Under `--deny-net` the runner's
Node permission model confines the file system, as it does under systemd.

The helper links the system C library like the other engines, and nothing it
uses needs more than the release's glibc 2.38 floor. See ADR 0029.

## Build

`native/helpers/sandbox/build.sh` (CMake + Ninja) runs the self-test, the
flag-contract tests and the tests of the limits' exit codes, then writes
`native/build/<platform>/gezel-sandbox`.
CI builds it in `build-native.yml` for `linux-x64` and `linux-arm64`.
