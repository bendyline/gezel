/**
 * The `ab-state.json` an A/B run resumes from. It can hold days of trials, so
 * only a missing file means "nothing run yet": a runner that also starts over
 * when it cannot read the file saves an empty state on top of the results.
 */
import { readFile, rename, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

/** The saved state, or null only when there is no file. */
export async function readAbState<T>(path: string): Promise<T | null> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`could not read ${path}, so nothing was run: ${describe(err)}`);
  }
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    throw new Error(
      `${path} is damaged, so nothing was run. Repair it, or move it away to start over: ${describe(err)}`,
    );
  }
}

/** Replace the state in one step, so a run stopped mid-save leaves the last one whole. */
export async function writeAbState(path: string, state: unknown): Promise<void> {
  await writeFile(`${path}.tmp`, JSON.stringify(state, null, 2));
  for (let wait = 20; ; wait *= 2) {
    try {
      await rename(`${path}.tmp`, path);
      return;
    } catch (err) {
      // Windows refuses the rename while a virus scanner has either file open.
      if (process.platform !== 'win32' || wait > 1_000) throw err;
      await sleep(wait);
    }
  }
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
