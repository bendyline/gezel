# 0040 — Running commands as the person is a switch of its own, and Connected sits below it

Status: Accepted (2026-12). Amends [0039](0039-native-shell.md).
Contract: [security-architecture.md](../security-architecture.md) §5 and §7.1.

## Context

A gezel's shell runs as the person's account, with the network. It can read
every file that account can, including `runtime/auth-token`, and reach the
daemon over loopback, so it can act as the person through Gezel itself. It can
install software, change the system and leave things running. The fences
Gezel puts around it (a scrubbed environment, per-session codes, the egress
tripwire, the stop-by-name guard, History receipts) narrow what leaks by
accident. They do not stop a command that sets out to read a file and send it
(§14 of the security architecture says so). Every other model capability is a
named tool with its own checks; the shell has no such boundary.

Before this decision the shell was derived, not stored: `allowAgentShell` was
true when package-script execution, external services, scripts and edits were
all on, which among the presets meant Unrestricted only. Third-party tool
servers were derived too, from external services and scripts. So nothing named
the shell, a person who wanted a gezel to search the web had to choose
Unrestricted and hand every gezel a shell with it, and turning package scripts
off took the shell away as a side effect.

## Decision

1. **"Run commands as you" is a stored switch, `allowAgentShell`.** It needs
   file edits and script execution and nothing else: stored or derived, it
   resolves off while either is off, because a shell does everything they do.
   It governs everything that runs unconfined as the person:
   - Gezel's own `run_command` (and `read_command_output`, `stop_command`);
   - Claude Code's `Bash`/`PowerShell` and `bypassPermissions`, Codex's
     shell and `full` mode, and Copilot without its sandbox;
   - third-party tool servers (`allowNonBuiltinToolsets`), which are
     unconfined code too.

   Package scripts keep their own two switches: they run only what a
   manifest says, and editing the manifest is gated separately.
2. **No install changes on upgrade.** A policy saved before the switch
   existed has no `allowAgentShell`; `resolveSecurityPolicy` derives it the
   old way, and keeps the old rule for third-party tool servers (external
   services and scripts). The first time the person changes any switch in
   Settings or with `gezel security`, the whole capability set is written,
   the new switch with it. Same pattern as the package-script switches
   (ADR 0028).
3. **A level between Lockdown and Unrestricted: Connected.** Lockdown plus
   internet services (`allowExternalServices`): web search and fetch, email
   sync and send, publishing, background connector sync, website acting
   outside the person's own turn, cloning from any public git host. No shell,
   no third-party tool servers, no package scripts. Every outbound action
   there is a named tool with a receipt, the egress tripwire, the kept-local
   rules and approval for acting on a website; the shell sidesteps all of
   them at once. It fits the people Gezel is for, who want help with the web
   and their accounts and have no use for a terminal.
4. **Sandboxed scripts get the network at Connected.** They already do
   wherever external services are on (`runner.ts`): the sandbox confines them
   to the project folder and scratch, so the network is the only thing the
   level adds.

## Consequences

- The levels are presets over switches, as before. Connected is the preset
  `{ edits, cloud chat, services, scripts, app network }` with package scripts
  and the shell off. Unrestricted is Connected plus package scripts and the
  shell.
- A person can now give gezels a shell without the web (Lockdown plus the
  switch), or the web without a shell (Connected). Both read as Custom unless
  they match a preset.
- Strings that said "only at Unrestricted" for something that rides on
  external services now name Connected too; strings about a shell name the
  switch.
- An Electron app older than this change that reads a stored `connected`
  level fails to parse the policy and turns its update checks off, which is
  the fail-safe it already had for an unknown level.

## Not decided here

- **A sandboxed shell below the switch.** Running `run_command` inside the OS
  sandbox (Seatbelt on macOS, the MXC container on Windows, Landlock in the
  native helper on Linux) would give coding gezels a shell at Lockdown and
  Connected, and make the shell that runs as the person the rare exception.
  It is a larger change: the script sandbox is Node-only, macOS leaves reads
  open, Linux has no file boundary yet.
- **Scoping the shell per project.** Even where the install allows it, a
  project could be required to allow commands too, the way a folder must
  allow writes.
