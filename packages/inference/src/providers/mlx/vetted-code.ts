/**
 * The model code Gezel reviewed for the MLX engine: the SHA-256 of every
 * vendored Python file in python/gezel_vetted/manifest.json. A checkpoint such
 * as Qwen4 must carry these exact files, because the engine checks the model's
 * copy against them before using its own reviewed copy (see
 * python/gezel_mlx_vetted_code.py), so a `.gezmodel` bundle may hold a `.py`
 * model file only when it is one of these.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

let cached: ReadonlySet<string> | null = null;

export function reviewedModelCodeHashes(): ReadonlySet<string> {
  if (cached) return cached;
  const hashes = new Set<string>();
  try {
    const path = fileURLToPath(new URL('./python/gezel_vetted/manifest.json', import.meta.url));
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as {
      bundles?: Array<{ files?: Record<string, unknown> }>;
    };
    for (const bundle of manifest.bundles ?? []) {
      for (const [name, sha256] of Object.entries(bundle.files ?? {})) {
        if (name.endsWith('.py') && typeof sha256 === 'string') hashes.add(sha256);
      }
    }
  } catch {
    // Unreadable manifest: no model code is accepted.
  }
  cached = hashes;
  return hashes;
}
