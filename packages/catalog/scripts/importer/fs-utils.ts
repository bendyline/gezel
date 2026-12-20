import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Make sure the directory holding `filePath` exists. */
export async function ensureDir(filePath: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
}

/**
 * Write JSON atomically — temp file + rename so a half-written
 * manifest never lands in the catalog. `JSON.stringify(..., 2)` plus a
 * trailing newline is gilde's canonical form (`tools/format.mjs`), so
 * the output needs no formatting pass. Never run Biome over it: Biome
 * inlines short arrays, which gilde's format check rejects.
 */
export async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await ensureDir(filePath);
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  const body = `${JSON.stringify(value, null, 2)}\n`;
  await writeFile(tmp, body, 'utf8');
  await rename(tmp, filePath);
}
