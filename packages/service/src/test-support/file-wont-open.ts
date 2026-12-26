import { mkdir, rename, rmdir } from 'node:fs/promises';

/**
 * Runs `run` while the file at `path` is there and will not open, as when
 * another program holds it, then puts it back. A folder stands in for the
 * file: reading one fails on every platform, and at once, where a mocked lock
 * would be waited out first.
 */
export async function whileFileWontOpen<T>(path: string, run: () => Promise<T>): Promise<T> {
  const aside = `${path}.aside`;
  await rename(path, aside);
  await mkdir(path);
  try {
    return await run();
  } finally {
    await rmdir(path);
    await rename(aside, path);
  }
}
