import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { writeFileAtomic } from '@bendyline/gezel-inference/internal/fs/atomic';
import type { InstallJournal } from '@bendyline/gezel-inference/internal/models/install-registry';
import { enginesRoot } from '@bendyline/gezel/paths';

interface JournalFile<O> {
  installs: Array<{ id: string; opts: O; attempts: number; at: string }>;
}

/** `~/.gezel/engines/pending-installs-<engine>.json`: installs running when the app stopped. */
export function pendingInstallsPath(home: string, engine: string): string {
  return join(enginesRoot(home), `pending-installs-${engine}.json`);
}

/**
 * A file-backed {@link InstallJournal}. Operations run one at a time, so a
 * record and the forget that follows a fast install cannot land out of order.
 * An unreadable file reads as empty: losing it only means a download waits in
 * Settings for the person, as it did before the journal existed.
 */
export function fileInstallJournal<O>(path: string): InstallJournal<O> {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(op: () => Promise<T>): Promise<T> => {
    const next = queue.then(op, op);
    queue = next.catch(() => undefined);
    return next;
  };
  const read = async (): Promise<JournalFile<O>> => {
    try {
      const parsed = JSON.parse(await readFile(path, 'utf8')) as Partial<JournalFile<O>>;
      return { installs: Array.isArray(parsed.installs) ? parsed.installs : [] };
    } catch {
      return { installs: [] };
    }
  };
  const write = async (file: JournalFile<O>): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFileAtomic(path, `${JSON.stringify(file, null, 2)}\n`);
  };
  return {
    list: () =>
      serial(async () =>
        (await read()).installs
          .filter((row) => typeof row?.id === 'string' && row.id.length > 0)
          .map((row) => ({
            id: row.id,
            opts: row.opts,
            attempts: Number.isInteger(row.attempts) && row.attempts > 0 ? row.attempts : 0,
          })),
      ),
    record: (id, opts, attempts) =>
      serial(async () => {
        const file = await read();
        file.installs = file.installs.filter((row) => row.id !== id);
        file.installs.push({ id, opts, attempts, at: new Date().toISOString() });
        await write(file);
      }),
    forget: (id) =>
      serial(async () => {
        const file = await read();
        const kept = file.installs.filter((row) => row.id !== id);
        if (kept.length === file.installs.length) return;
        await write({ installs: kept });
      }),
  };
}
