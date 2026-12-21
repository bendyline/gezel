import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, relative, sep } from 'node:path';
import { type SandboxLimits, resolveLimits } from './limits.js';

export interface RunInSandboxOptions {
  /** The program to run, by absolute path. It is started directly, never through a shell. */
  program: string;
  args?: readonly string[];
  /** Files and folders the program may read. Nothing in them is writable. */
  read?: readonly string[];
  /** The one folder the program may write to. It must exist. */
  write: string;
  /** The working folder: the write folder unless given, and inside it or a read folder. */
  cwd?: string;
  /**
   * The only environment variables the program gets. Nothing is inherited. The
   * sandbox sets HOME, TMPDIR and the XDG folders itself, so a program finds no
   * settings of the person's.
   */
  env?: Readonly<Record<string, string>>;
  /**
   * Other programs, by absolute path, that this one may start. None by default:
   * then the program cannot start any process, and an attempt fails with EPERM.
   */
  programs?: readonly string[];
  limits?: Partial<SandboxLimits>;
  /** Stops the run. Its result is then `stopped` with the limit `cancelled`. */
  signal?: AbortSignal;
}

/** A run whose paths are all real, absolute and checked. */
export interface PreparedRun {
  program: string;
  args: string[];
  read: string[];
  write: string;
  cwd: string;
  env: Record<string, string>;
  programs: string[];
  limits: SandboxLimits;
}

type Checked<T> = { ok: true; value: T } | { ok: false; reason: string };

/** Whether a string holds a control character, which a path in a profile must not. */
function hasControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Whether `inner` is `outer` or inside it. Both must be real, absolute paths. */
export function isWithin(inner: string, outer: string): boolean {
  const rel = relative(outer, inner);
  if (rel === '') return true;
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Check a run and resolve its paths. `hidden` holds the folders that no run may
 * read, such as the person's home: a folder to read, to write or to run a
 * program from may lie inside one, but may not hold one.
 */
export async function prepareRun(
  options: RunInSandboxOptions,
  hidden: readonly string[],
): Promise<{ ok: true; run: PreparedRun } | { ok: false; reason: string }> {
  if (typeof options !== 'object' || options === null) {
    return { ok: false, reason: 'A run needs its options.' };
  }
  const program = await checkProgram(options.program, 'program', hidden);
  if (!program.ok) return program;

  const programs: string[] = [];
  for (const other of options.programs ?? []) {
    const checked = await checkProgram(other, 'programs', hidden);
    if (!checked.ok) return checked;
    programs.push(checked.value);
  }

  const args = options.args ?? [];
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string' || arg.includes('\0'))) {
    return { ok: false, reason: 'args must be a list of strings without NUL characters.' };
  }

  const read: string[] = [];
  for (const path of options.read ?? []) {
    const checked = await checkFolder(path, 'read', hidden, false);
    if (!checked.ok) return checked;
    read.push(checked.value);
  }

  const write = await checkFolder(options.write, 'write', hidden, true);
  if (!write.ok) return write;
  const writable = read.find((path) => isWithin(path, write.value));
  if (writable) {
    return { ok: false, reason: `The read folder ${writable} is inside the write folder.` };
  }

  let cwd = write.value;
  if (options.cwd !== undefined) {
    const checked = await checkFolder(options.cwd, 'cwd', hidden, true);
    if (!checked.ok) return checked;
    if (![write.value, ...read].some((root) => isWithin(checked.value, root))) {
      return { ok: false, reason: 'cwd must be inside the write folder or a read folder.' };
    }
    cwd = checked.value;
  }

  const env = checkEnv(options.env);
  if (!env.ok) return env;

  const limits = resolveLimits(options.limits);
  if (!limits.ok) return limits;

  return {
    ok: true,
    run: {
      program: program.value,
      args: [...args],
      read,
      write: write.value,
      cwd,
      env: env.value,
      programs,
      limits: limits.limits,
    },
  };
}

async function realPath(path: unknown, name: string): Promise<Checked<string>> {
  if (typeof path !== 'string' || !isAbsolute(path)) {
    return { ok: false, reason: `${name} must be an absolute path.` };
  }
  if (hasControl(path)) {
    return { ok: false, reason: `${name} must not hold control characters.` };
  }
  try {
    const real = await realpath(path);
    // A link may lead to a name that the policy language cannot hold.
    if (hasControl(real)) {
      return { ok: false, reason: `${name} leads to a path with control characters.` };
    }
    return { ok: true, value: real };
  } catch {
    return { ok: false, reason: `${name} does not exist: ${path}` };
  }
}

function holdsHidden(path: string, hidden: readonly string[]): string | undefined {
  return hidden.find((root) => isWithin(root, path));
}

async function checkProgram(
  path: unknown,
  name: string,
  hidden: readonly string[],
): Promise<Checked<string>> {
  const real = await realPath(path, name);
  if (!real.ok) return real;
  const info = await stat(real.value);
  if (!info.isFile()) return { ok: false, reason: `${name} is not a file: ${real.value}` };
  try {
    await access(real.value, constants.X_OK);
  } catch {
    return { ok: false, reason: `${name} cannot be run: ${real.value}` };
  }
  // The program's own folder is readable, so it may not hold what is hidden.
  const folder = dirname(real.value);
  const shown = holdsHidden(folder, hidden);
  if (shown) {
    return {
      ok: false,
      reason: `${name} is in ${folder}, which holds ${shown}. Put it in a folder of its own.`,
    };
  }
  return real;
}

async function checkFolder(
  path: unknown,
  name: string,
  hidden: readonly string[],
  mustBeFolder: boolean,
): Promise<Checked<string>> {
  const real = await realPath(path, name);
  if (!real.ok) return real;
  if (mustBeFolder && !(await stat(real.value)).isDirectory()) {
    return { ok: false, reason: `${name} is not a folder: ${real.value}` };
  }
  const shown = holdsHidden(real.value, hidden);
  if (shown) return { ok: false, reason: `${name} may not hold ${shown}: ${real.value}` };
  return real;
}

function checkEnv(env: unknown): Checked<Record<string, string>> {
  if (env === undefined) return { ok: true, value: {} };
  if (typeof env !== 'object' || env === null || Array.isArray(env)) {
    return { ok: false, reason: 'env must be an object of strings.' };
  }
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (!ENV_NAME.test(key) || typeof value !== 'string' || value.includes('\0')) {
      return { ok: false, reason: `The environment variable ${key} is not valid.` };
    }
    out[key] = value;
  }
  return { ok: true, value: out };
}
