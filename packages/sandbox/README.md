# @bendyline/gezel-sandbox

Run any program in the operating system's sandbox. A run reads only what it is
given, writes to one folder, reaches no network and starts no other program,
within limits of time, memory and output. A run that this computer cannot
confine is refused, never weakened.

It is meant for programs that read hostile input: security scanners, archive
extractors. It has no daemon and no HTTP API. Your app calls it in its own
process, and the program runs as a child of that process. Why, and what was
measured, is in [decision 0048](../../docs/decisions/0048-any-program-in-the-sandbox.md).

```ts
import { configureSandbox, runInSandbox, sandboxSupport } from '@bendyline/gezel-sandbox';

// Linux only: where the app put the gezel-sandbox helper it ships.
configureSandbox({ linuxHelper: '/opt/my-app/resources/gezel-sandbox' });

const support = await sandboxSupport();
if (!support.supported) console.log(support.reason);

const result = await runInSandbox({
  program: '/path/to/gitleaks',
  args: ['dir', project, '--report-format', 'json', '--report-path', `${output}/report.json`],
  read: [project],
  write: output,
  limits: { wallMs: 5 * 60_000 },
});

if (result.outcome === 'exited') console.log(result.exitCode, result.stderr);
if (result.outcome === 'stopped') console.log('stopped:', result.limit);
if (result.outcome === 'refused') console.log(result.reason);
```

## What a run gets

- **One program,** by absolute path, with its arguments as a list. No shell.
- **Files and folders to read** (`read`). None of them is writable. A folder
  may not hold the person's home or another hidden folder.
- **One folder to write to** (`write`), which you create and remove.
- **Only the environment you give.** Nothing is inherited. `HOME`, `TMPDIR` and
  the XDG folders point to an empty folder of the run's own, so a program finds
  no settings of the person's.
- **No network,** not even to this computer.
- **No other process,** unless you name the programs it may start (`programs`).
  An attempt fails with `EPERM`. A program is started directly: for a script,
  name its interpreter as the program.
- **No signal** to any process outside the run.
- **Limits,** each with a default and a ceiling (`DEFAULT_LIMITS`,
  `LIMIT_CEILINGS`):

| Limit | Default | Ceiling |
| --- | --- | --- |
| `wallMs` | 10 minutes | 6 hours |
| `cpuMs` | 10 minutes | 24 hours |
| `memoryBytes` | 2 GiB | 32 GiB |
| `stdoutBytes` | 16 MiB | 256 MiB |
| `stderrBytes` | 1 MiB | 16 MiB |
| `writeBytes` | 256 MiB | 8 GiB |

When the run ends, every process it started ends with it. When it ends, the
write folder is measured once more, so a program that wrote past its limit
and ended between two measurements is still `stopped`.

## What comes back

| `outcome` | Means |
| --- | --- |
| `exited` | The program ended by itself, with `exitCode` or `signal`. |
| `stopped` | It passed a `limit`, the caller `cancelled` it, or it could no longer be measured (`unmeasured`). What it printed up to the limit is kept. |
| `refused` | It did not start. `reason` says why: the options are not valid, or this computer cannot confine it. |

## Platforms

`sandboxSupport()` proves the sandbox before the first run: programs in it must
fail to read a hidden file, to write to a folder they may only read, and to
reach a port on this computer. The answer is kept for the life of the process,
or until `configureSandbox` is called again.

| Platform | Status |
| --- | --- |
| macOS | Seatbelt. Reads are open apart from `/Users`, `/Volumes`, `/private/var/folders`, `/private/tmp` and the home folder; the run's own folders are readable again. No Mach services. Memory and processor time are measured with `ps` four times a second. |
| Linux | The [`gezel-sandbox` helper](../../native/helpers/sandbox/README.md), which the app ships and names with `configureSandbox`. Landlock: nothing is readable but the system's programs and libraries (`/usr`, `/lib`, `/etc`) and the run's own folders, and only the program and its loader can be executed. Seccomp refuses every socket and, unless programs are named, every new process. The kernel limits processor time and file size too; memory and processor time are measured from `/proc` four times a second. Needs Linux 6.2, whose Landlock can refuse truncation; signals between a run's own processes need Linux 6.12. |
| Windows | Refused, until the MXC container is set up for programs. |

On Linux, `sandboxSupport()` also checks that the helper has every rule
(`--features`) and that this kernel enforces them (`--self-test`). The network
probe is the helper's own: it proves that no socket can be made.

## Tests

`pnpm --filter @bendyline/gezel-sandbox test`. On macOS they run real programs
in the sandbox. On Linux they do when `GEZEL_SANDBOX_BIN` names a built helper,
which must sit on the machine's own file system, not a folder Docker Desktop
shares from the host. Set `GEZEL_SANDBOX_GITLEAKS` to the path of a Gitleaks
binary to run a real scanner too.
