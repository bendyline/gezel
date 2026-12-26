import type { Dirent } from 'node:fs';
import { readFile, readdir, rename, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createLogger } from '@bendyline/gezel';
import { HttpStatusError } from '@bendyline/gezel/runtime';
import { isMissingError } from './missing-error.js';

/**
 * Reading a file or a folder that is about to be acted on.
 *
 * "It is not there" and "it could not be read" must never look alike here. A
 * reader that answers both with "empty" hands its caller an empty starting
 * point, and the save, sweep or cleanup that follows removes what was there.
 * On Windows a virus scanner, a backup or a synced folder makes a file
 * unreadable for a moment, and `writeFileAtomic` waits such a moment out, so
 * the bad save goes through.
 */

const log = createLogger('state-file');

/** The same waits `writeFileAtomic` allows its rename. */
const RETRY_DELAYS_MS = [10, 20, 40, 80, 160];

/** A file or folder that is there but could not be opened. The message is written for the person. */
export class UnreadableFileError extends HttpStatusError {
  readonly code?: string;
  constructor(path: string, cause: unknown) {
    super(
      `Gezel could not open "${basename(path)}", so it was left as it is. Another program may be using it. Try again in a moment.`,
      423,
    );
    this.name = 'UnreadableFileError';
    this.code = (cause as NodeJS.ErrnoException | undefined)?.code;
  }
}

function mayPassInAMoment(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'EBUSY' || code === 'EMFILE' || code === 'ENFILE') return true;
  // Windows reports another program's lock as a permission error. Elsewhere
  // a permission error is a real one, and waiting does not change it.
  return process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES');
}

/**
 * The file's text, or null only when there is no such file. Throws
 * {@link UnreadableFileError} when it is there and cannot be read.
 */
export function readFileIfPresent(path: string): Promise<string | null> {
  return ifPresent(path, () => readFile(path, 'utf8'));
}

/** {@link readFileIfPresent} for content that is not text. */
export function readBytesIfPresent(path: string): Promise<Uint8Array | null> {
  return ifPresent(path, async () => new Uint8Array(await readFile(path)));
}

/**
 * A folder's entries, or null only when there is no such folder. A caller
 * that removes what a listing leaves out needs this: a folder that would not
 * open lists nothing, and is not empty.
 */
export function readDirIfPresent(path: string): Promise<Dirent[] | null> {
  return ifPresent(path, () => readdir(path, { withFileTypes: true }));
}

/** Whether there is a file or folder at `path`. Throws when that cannot be told. */
export async function isPresent(path: string): Promise<boolean> {
  return (await ifPresent(path, () => stat(path))) !== null;
}

async function ifPresent<T>(path: string, read: () => Promise<T>): Promise<T | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (err) {
      if (isMissingError(err)) return null;
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === undefined || !mayPassInAMoment(err)) {
        log.warn(`[state-file] could not read ${path}:`, err instanceof Error ? err.message : err);
        throw new UnreadableFileError(path, err);
      }
      await sleep(delay);
    }
  }
}

/**
 * Rename a damaged file to `<name>.corrupt-<time>`, so that starting over
 * does not destroy what it held. Throws when it cannot be moved: the caller
 * must not go on to save over the only copy.
 */
export async function setAsideDamagedFile(path: string, reason: unknown): Promise<void> {
  const kept = `${path}.corrupt-${Date.now()}`;
  try {
    await rename(path, kept);
  } catch (err) {
    if (isMissingError(err)) return;
    throw err;
  }
  log.warn(
    `[state-file] ${path} is damaged; kept as ${kept}:`,
    reason instanceof Error ? reason.message : reason,
  );
}

/**
 * What `parse` makes of a JSON file, or null when there is no file. A file
 * that is not JSON, or that `parse` throws on, is set aside and reads as none.
 */
export async function readJsonToUpdate<T>(
  path: string,
  parse: (value: unknown) => T,
): Promise<T | null> {
  const raw = await readFileIfPresent(path);
  if (raw === null) return null;
  try {
    return parse(JSON.parse(raw));
  } catch (err) {
    await setAsideDamagedFile(path, err);
    return null;
  }
}

interface RowSchema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

/** A list as read for a change: the rows that parse, and the raw ones that do not. */
export interface StoredRows<T> {
  rows: T[];
  /**
   * Written by a newer version, or edited by hand. The save puts them back
   * unchanged; leaving them out deletes what this version cannot read.
   */
  unread: unknown[];
}

export function splitStoredRows<T>(value: unknown, schema: RowSchema<T>): StoredRows<T> {
  if (!Array.isArray(value)) throw new Error('expected a list');
  const rows: T[] = [];
  const unread: unknown[] = [];
  for (const row of value) {
    const parsed = schema.safeParse(row);
    if (parsed.success) rows.push(parsed.data);
    else unread.push(row);
  }
  return { rows, unread };
}
