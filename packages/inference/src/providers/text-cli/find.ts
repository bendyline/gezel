import { constants, accessSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { type TextCli, TextCliError } from './types.js';

/**
 * Where these programs are installed when the search path does not say. An app
 * that was started from the Dock or the Start menu has a shorter path than a
 * terminal.
 */
export function usualFolders(home = homedir(), platform = process.platform): string[] {
  const own = [join(home, '.local', 'bin'), join(home, '.bun', 'bin'), join(home, '.volta', 'bin')];
  if (platform === 'win32') {
    const roaming = process.env.APPDATA ?? join(home, 'AppData', 'Roaming');
    return [...own, join(roaming, 'npm')];
  }
  return [...own, join(home, '.npm-global', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
}

function isProgram(path: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (platform !== 'win32') accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The program of a command line, or null when it is not installed. Only
 * absolute folders count: a relative one would mean whatever folder the app
 * happens to work in, which can hold files of somebody else.
 */
export function findProgram(
  cli: Pick<TextCli, 'command' | 'title' | 'programsBeside'>,
  {
    path = process.env.PATH ?? '',
    folders = usualFolders(),
    platform = process.platform,
  }: { path?: string; folders?: readonly string[]; platform?: NodeJS.Platform } = {},
): string | null {
  const places = [...new Set([...path.split(delimiter), ...folders])].filter(isAbsolute);
  let script: string | undefined;
  for (const folder of places) {
    if (platform !== 'win32') {
      const program = join(folder, cli.command);
      if (isProgram(program, platform)) return program;
      continue;
    }
    const programs = [join(folder, `${cli.command}.exe`), ...cli.programsBeside(folder)];
    const program = programs.find((candidate) => isProgram(candidate, platform));
    if (program) return program;
    const launcher = join(folder, `${cli.command}.cmd`);
    if (isProgram(launcher, platform)) script ??= launcher;
  }
  if (script)
    throw new TextCliError(
      'unsuitable',
      `Found only a script for ${cli.title} (${script}), and Gezel does not start scripts. Install ${cli.title} again from its website.`,
    );
  return null;
}

/** Changes when the program is updated, as far as its file shows. The version tells the rest. */
export function fileMark(path: string): string {
  const file = realpathSync(path);
  const { size, mtimeMs } = statSync(file);
  return `${file}|${size}|${mtimeMs}`;
}
