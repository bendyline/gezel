import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname } from 'node:path';

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

/** Where the person's files are, as real paths, which is what Seatbelt compares. */
export async function macHiddenRoots(): Promise<string[]> {
  const roots = ['/Users', '/Volumes', '/private/var/folders', '/private/tmp'];
  try {
    roots.push(await realpath(homedir()));
  } catch {
    // No home folder: nothing more to hide.
  }
  return [...new Set(roots)];
}

export interface MacPolicyInput {
  program: string;
  /** Other programs the program may start. */
  programs: readonly string[];
  read: readonly string[];
  write: string;
  /** The run's own home and temp folders. */
  scratch: string;
  hidden: readonly string[];
}

/**
 * A Seatbelt profile for one run. Everything is denied that is not allowed
 * here: there is no network, no Mach service, no shared memory and no device
 * apart from writing to /dev/null. A program reached its end without any of
 * them in our measurements, Gitleaks included.
 */
export function macPolicy(input: MacPolicyInput): string {
  const programs = [input.program, ...input.programs];
  const readable = [
    ...input.read,
    input.write,
    input.scratch,
    ...programs.map((program) => dirname(program)),
  ];
  const lines = [
    '(version 1)',
    '(deny default)',
    // A list of allowed reads cannot start a program: dyld maps its shared
    // cache from a Cryptex volume that Seatbelt cannot name. So reads are open,
    // apart from where the person's files are.
    '(allow file-read*)',
    `(deny file-read* ${subpaths(input.hidden)})`,
    // A later rule wins, so these can be read inside what is hidden.
    `(allow file-read* ${subpaths(readable)})`,
    // Looking up a path stats each folder above it. That shows a folder's
    // attributes, not what is in it.
    ...ancestorRule(readable, input.hidden),
    `(allow file-write* ${subpaths([input.write, input.scratch])})`,
    '(allow file-write-data (literal "/dev/null"))',
    '(allow sysctl-read)',
    '(allow signal (target self))',
    `(allow process-exec ${literals(programs)})`,
  ];
  if (input.programs.length > 0) {
    lines.push('(allow process-fork)', '(allow signal (target same-sandbox))');
  }
  return lines.join('\n');
}

function ancestorRule(paths: readonly string[], hidden: readonly string[]): string[] {
  const ancestors = new Set<string>();
  for (const path of paths) {
    for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) {
      if (hidden.some((root) => dir === root || dir.startsWith(`${root}/`))) ancestors.add(dir);
    }
  }
  return ancestors.size === 0 ? [] : [`(allow file-read-metadata ${literals([...ancestors])})`];
}

function subpaths(paths: readonly string[]): string {
  return [...new Set(paths)].map((path) => `(subpath ${quote(path)})`).join(' ');
}

function literals(paths: readonly string[]): string {
  return [...new Set(paths)].map((path) => `(literal ${quote(path)})`).join(' ');
}

/** A string in Seatbelt's profile language. Paths with control characters never get here. */
export function quote(path: string): string {
  return `"${path.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}
