import { type Hash, createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

/**
 * Read size for hashing multi-gigabyte files. Large on purpose: at the 64 KB
 * stream default, a 7 GB file is ~110k event-loop turns, which starve behind
 * the busy daemon's other work (a 9 s hash took over 15 minutes in the running
 * service). 16 MB keeps it to a few hundred turns.
 */
export const HASH_READ_BUFFER_BYTES = 16 * 1024 * 1024;

/**
 * Feed a file through `hashes` with one buffer for the whole file. A 16 MB
 * `highWaterMark` stream allocates a new buffer for every read; in Electron's
 * main process (the embedded service) each allocation cost ~44 ms, and a
 * 1.7 GB payload left V8 collecting garbage for ~20 s afterwards. One buffer
 * hashed the same payload in 1.1 s (docs/footprint.md).
 */
export async function hashFileInto(path: string, hashes: readonly Hash[]): Promise<void> {
  const buffer = Buffer.allocUnsafe(HASH_READ_BUFFER_BYTES);
  const handle = await open(path, 'r');
  try {
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) return;
      const chunk = buffer.subarray(0, bytesRead);
      for (const hash of hashes) hash.update(chunk);
    }
  } finally {
    await handle.close();
  }
}

/** The file's SHA-256 as hex. */
export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  await hashFileInto(path, [hash]);
  return hash.digest('hex');
}
