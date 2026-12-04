# Windows installer ACL repair

The installer's permission work runs in `gezel-acl.exe`, which electron-builder's
`beforePack` hook ([scripts/before-pack.cjs](../../scripts/before-pack.cjs))
compiles from the C# here with the .NET Framework 4 compiler every supported
Windows ships, and electron-builder Authenticode-signs as it copies it into
the payload, as it does `gezel.exe`. It ships with the Electron release,
rather than the separately pinned engine release, because it is .NET IL, the
same for every arch, and its arguments must match this release's NSIS hooks.
It lives under `resources\installer-security\` in the administrator-
protected application directory. NSIS runs it elevated:

    gezel-acl reset-tree-acl -Root <dir> [-KeepSealedChild <name> -SealedSha <sha256>]
                             [-SeparateZones <name,name>] [-OpenZones <name,name>]
    gezel-acl grant-service-sid -Path <dir> -Service <name> -Grant <specs>
    gezel-acl remove-tree -Root <dir> -Child <name>

Exit 0 on success, 1 when the operation was refused or left something behind,
2 on a usage error. Any nonzero exit from a repair or a grant, or a helper
Windows refused to start, fails the machine-engine installation closed. Removal
is the uninstaller's and best effort.

It replaced two PowerShell scripts that compiled the same C# with `Add-Type`
during the install. A Group Policy `AllSigned` execution policy refuses an
unsigned script whatever `-ExecutionPolicy` says, and App Control's
Constrained Language Mode refuses `Add-Type` and direct .NET calls, so managed
machines never got the machine engine. The compiled helper also leaves no
compiler scratch files or PowerShell module loading in the elevated path.
It needs only the .NET Framework 4 runtime, an OS component on every Windows
Gezel supports, which the scripts already ran on.

- `GezelAcl.cs`: the command line.
- `ResetTreeAcl.cs`: the handle-based tree repair.
- `GrantServiceSid.cs`: the service SID grants.
- `RemoveTree.cs`: the handle-based removal of the service tree on uninstall.
- `test-reset-tree-acl.ps1`: the syscall and race suite. It is a test, not
  part of the install.

The old `icacls /setowner /T` and `/reset /T` commands could follow a junction
inserted after the link preflight. Another preflight cannot close that race.
The replacement has these invariants:

- Open the root with `OBJ_DONT_REPARSE`; refuse a link in any root component.
- Enumerate using `NtQueryDirectoryFile` on an open directory handle. Child
  names are single validated components, opened relative to that same handle.
- Use `FILE_OPEN_REPARSE_POINT` and inspect the resulting handle. Repair a
  link's own descriptor but never enumerate or open its target. This preserves
  legitimate pnpm and uv links; the separate link policy still rejects/removes
  unsafe links before service startup.
- Retain each ancestor handle during traversal, with neither write nor delete
  sharing. An already-open mutable object fails repair. A directory cannot be
  replaced or converted to a junction after its handle was checked.
- Pin a file with `DELETE`, not with a data right (see below). Deny-sharing only
  binds an open that asks to read, write, execute or delete, so one of them is
  required. The listing is only a hint for which to ask: a file that refuses
  `DELETE`, or an entry that turns out to be a directory, is opened the old way,
  and every decision is made on the handle that open returned.
- Repair a hard-linked file only when every one of its names lies in one zone
  of the tree (`-SeparateZones` names the root's children that are zones of
  their own). A link is another name for the same descriptor, so a name outside
  the tree would be taken over and a name in the shared tree would hand its
  users the private file. The machine engine links within its private tree on
  purpose (the speech-model store, uv's cache). Opening a handle pins object
  identity, not all names: adding a new name for that same in-tree object does
  not redirect the operation to a different object.
- In a zone every local account can already write (`-OpenZones`, `.` for the
  root's own zone: the machine-shared `projects` and `gezels` folders), a file
  whose other name is outside the tree is not refused. pnpm links a project's
  packages from the account's own store and a local git clone links its
  objects, and refusing them dropped GezelService on upgrade. The file keeps
  its access exactly: inherited entries become explicit and its DACL is
  protected, so the grants NSIS publishes afterwards, which propagate to
  inheriting children, never reach the other name. A link joining two zones is
  still refused.
- Use `NtSetSecurityObject` to change only the opened object. High-level ACL
  APIs can trigger their own propagation, bypassing the controlled traversal.
- Close the root to SYSTEM/Administrators and reset descendants to inherited
  versions of that policy. Only after a successful repair does NSIS publish
  the intended runtime, model, and shared-product boundary ACLs.
- Fail on any incomplete repair. Do not fall back to recursive shell commands
  or continue with an attacker-owned/uninspectable descendant. Close programs
  holding the affected tree and retry; a refused hard link needs separate
  investigation.

Backup and restore privileges let the elevated installer open old protected
objects without invoking path-based `takeown` between inspection and mutation.
The helper does not change the service's privileges or execution identity.

`windows-acl.test.ts` compiles the helper, checks its command line and SID
grants, and runs `test-reset-tree-acl.ps1`, which drives the real Windows APIs
against disposable fixtures: deterministic swaps before/after opening, hard
links within and across zones, held writers, root/ancestor links, cycles,
normal inheritance, and outside-target ACL preservation. It also proves that
the low-level mutation does not silently walk children, and drives `remove-tree`
over planted links, swaps, hard links and files in use. On an elevated runner
it executes the compiled helper as the installer does, with Administrators
ownership and a locked-down child. Other hosts skip the syscall tests
explicitly. The Windows release workflow runs them before packaging.

## Why files are not opened for reading

`FILE_LIST_DIRECTORY` and `FILE_READ_DATA` are the same bit. Asking for it on
every entry, which pinned files and directories alike, also asked to read every
file, and Defender scans a file before such an open returns. Measured on Windows
on ARM over files it had not scanned yet:

| Access asked for, beside the security rights | Per file | Pins the file |
| --- | --- | --- |
| `FILE_READ_DATA` | 9-27 ms | yes |
| `FILE_EXECUTE` | 17 ms | yes |
| none | 0.1 ms | no: later writers get in, an existing one goes unnoticed |
| `DELETE` | 0.1 ms | yes |

Re-securing a leftover service tree took 11.6 of an install's 15 minutes that
way (1.26326.113). The same 43,685 entries take 7 seconds with the `DELETE` pin.
Nothing is deleted through it.

`DELETE` is refused where a reader does not share delete. llama.cpp holds a
loaded model that way, and an account-local engine can be reading one from the
shared store during an upgrade, so that file falls back to the read-data pin,
which such a reader allows. `test-reset-tree-acl.ps1` holds the pin to both
properties: it binds, and it is not a read.

## Keeping a sealed service tree

On an upgrade the data-root repair leaves `service\` as it is when it is still
sealed as `PublishServiceTree` left it: Administrators own it, its DACL is
protected, no ACE outside SYSTEM and Administrators grants a write, delete,
permission or ownership right (inherit-only ACEs included), and the first 64
bytes of its `.gezel-bundle.sha256` equal the attestation the installer read
from `HKLM\Software\Bendyline\Gezel` in `customInit`. It has to be read there:
the old uninstaller an upgrade runs deletes that key before `customInstall`.
The helper decides on the child handle it already pinned, and opens the
sentinel relative to it without following links; a link, hard link, missing or
different sentinel, or any looser DACL gets the full repair. The extractor
commits every tree as a fresh object under the private root, so a tree in that
state can only have been changed by an administrator. Re-securing its ~48k
entries was six of an upgrade's nine minutes on Windows on ARM (while each file
was still opened for reading), spent just before extraction replaced the tree.

## Removing the service tree

A real uninstall removes `service\` and an interrupted install's
`service.previous\`: 35,000 files and 660 MB of program code that nothing runs
once the app is gone. Models, shared projects, logs and config stay. An upgrade,
which runs the old uninstaller with `--updated`, removes neither.

`remove-tree` uses the repair's handles rather than `RMDir /r`: the root must be
a real directory with no link in its path, every entry is opened relative to its
parent's pinned handle, a link is deleted as a link, and what is deleted is the
object that was inspected. The bundle sentinel goes first, and a tree that keeps
it keeps everything, so leftovers never pass for a complete extraction. A file
in use, such as a native addon of a daemon another account still runs, is left
and reported, and the uninstall goes on.

## Service SID grants

`grant-service-sid` gives `GezelService`'s per-service SID its four
directory grants (data root, `runtime`, `assets`, the published service tree).
icacls cannot do this reliably: it looks every trustee up, even one written as
`*S-1-5-80-...`. After an upgrade deletes and re-creates the service,
`NT SERVICE\GezelService` can stop resolving; on Windows 11 build 28000 every
grant failed with 1332 and the installer removed the service. The helper
derives the SID from the service name (SHA-1 of the upper-cased UTF-16LE name,
the value `sc.exe showsid` prints and the service token carries), replaces that
SID's explicit ACEs as `/grant:r` does, and refuses a reparse point as its
target. Inheritable ACEs propagate through `SetNamedSecurityInfo` exactly as
they did under icacls; the descendant link checks in the installer still run
before any grant and again before startup.

Relevant Windows contracts: [NtOpenFile](https://learn.microsoft.com/en-us/windows/win32/api/winternl/nf-winternl-ntopenfile),
[NtSetSecurityObject](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntifs/nf-ntifs-ntsetsecurityobject),
and [SetSecurityInfo propagation](https://learn.microsoft.com/en-us/windows/win32/api/aclapi/nf-aclapi-setsecurityinfo).
