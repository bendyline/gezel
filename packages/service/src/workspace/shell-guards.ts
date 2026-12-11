/**
 * Commands a gezel's shell refuses because of what they would stop, not what
 * they would reach (the egress tripwire covers that). The shell runs as the
 * person, so a command that stops every process of a program stops all of
 * the person's copies of it, and Gezel's own: its daemon runs on Node.
 *
 * Wild-caught on the unattended eval suite (Qwen 3.5 9B, Windows, 2026-12-09):
 * a model that could not get its server to answer ran
 * `Stop-Process -Name node -Force`, which stopped the daemon serving it, the
 * eval harness, and every other Node program of that account.
 *
 * Lexical, like the tripwire: it catches the careless command a model writes
 * while untangling a port, not one written to get around it. Stopping a
 * process by its id, or a command line it alone has (`pkill -f server.js`),
 * stays allowed.
 */

/** Programs whose every copy belongs to Gezel or to many of the person's programs at once. */
const SHARED_PROGRAMS = [
  'node',
  'nodejs',
  'electron',
  'gezel',
  'gezeld',
  'gezel-llama-server',
  'llama-server',
  'python',
  'python3',
  'pwsh',
  'powershell',
  'bash',
  'code',
];

const PROGRAM = `(?:${SHARED_PROGRAMS.map((name) => name.replace(/[-.]/g, '\\$&')).join('|')})(?:\\.exe)?`;

/** Each pattern stops processes by program name. */
const STOP_BY_NAME: readonly RegExp[] = [
  // PowerShell: Stop-Process -Name node, its aliases spps and kill, and
  // Get-Process node | Stop-Process.
  new RegExp(
    `\\b(?:stop-process|spps|kill)\\b[^\\n;|]*-(?:name|processname)\\s+['"]?${PROGRAM}['"]?(?![\\w.-])`,
    'i',
  ),
  new RegExp(
    `\\b(?:get-process|gps|ps)\\s+(?:-name\\s+)?['"]?${PROGRAM}['"]?(?![\\w.-])[^\\n;]*\\|\\s*(?:stop-process|spps|kill)\\b`,
    'i',
  ),
  // Windows: taskkill /IM node.exe.
  new RegExp(`\\btaskkill\\b[^\\n;|&]*/im\\s+['"]?${PROGRAM}['"]?(?![\\w.-])`, 'i'),
  // POSIX: pkill node, killall node (an exact name, not `pkill -f <its command line>`).
  new RegExp(
    `\\b(?:pkill|killall)\\b(?:\\s+-(?!f\\b)[a-z0-9]+)*\\s+['"]?${PROGRAM}['"]?(?![\\w./-])`,
    'i',
  ),
  // ...and `pkill -f node` alone, which matches every command line naming it.
  new RegExp(`\\bpkill\\b(?:\\s+-[a-z0-9]+)*\\s+-f\\s+['"]?${PROGRAM}['"]?\\s*(?:$|[;&|)])`, 'i'),
  // Every process the account may signal.
  /\bkill\s+(?:-(?:9|KILL|TERM|15)\s+)?-1\b/,
];

/** Why a command is refused for what it would stop, or null. */
export function processStopRefusal(command: string): string | null {
  const hit = STOP_BY_NAME.some((pattern) => pattern.test(command));
  if (!hit) return null;
  return 'Blocked by Gezel: this command stops every process of a program by its name. It runs as the person, so it would also stop their other programs of that name and Gezel itself, which runs on Node. Stop only what you started: stop_command with its run id, or the process id it reported (`Stop-Process -Id <pid>` in PowerShell, `kill <pid>` in bash). To free a port, find the process that holds it and stop that one process.';
}
