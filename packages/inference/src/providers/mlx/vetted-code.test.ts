import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { reviewedModelCodeHashes } from './vetted-code.js';

// The MLX engine gives a model reviewed tokenizer/processor code only from
// these copies (python/gezel_mlx_vetted_code.py). They must stay the exact
// upstream bytes the review covered: an edit, a reformat or a line-ending
// conversion all fail here.
const VETTED_ROOT = join(dirname(fileURLToPath(import.meta.url)), 'python', 'gezel_vetted');

interface Bundle {
  id: string;
  upstream: { repo: string; revision: string; license: string };
  files: Record<string, string>;
  requires?: Record<string, string[]>;
  classes: Record<string, string>;
}

const manifest = JSON.parse(readFileSync(join(VETTED_ROOT, 'manifest.json'), 'utf8')) as {
  bundles: Bundle[];
};

describe('vetted MLX model code', () => {
  it.each(manifest.bundles.map((bundle) => [bundle.id, bundle] as const))(
    '%s ships the reviewed bytes',
    (_id, bundle) => {
      expect(bundle.upstream.revision).toMatch(/^[0-9a-f]{40}$/);
      expect(Object.keys(bundle.files)).toContain('LICENSE');
      for (const [file, sha256] of Object.entries(bundle.files)) {
        const path = join(VETTED_ROOT, bundle.id, file);
        expect(existsSync(path), path).toBe(true);
        const actual = createHash('sha256').update(readFileSync(path)).digest('hex');
        expect(actual, `${bundle.id}/${file}`).toBe(sha256);
      }
    },
  );

  it('offers .gezmodel import exactly the pinned Python files', () => {
    const pinned = manifest.bundles.flatMap((bundle) =>
      Object.entries(bundle.files)
        .filter(([file]) => file.endsWith('.py'))
        .map(([, sha256]) => sha256),
    );
    expect([...reviewedModelCodeHashes()].sort()).toEqual(pinned.sort());
  });

  it('names classes and dependencies only from pinned files', () => {
    for (const bundle of manifest.bundles) {
      for (const target of Object.values(bundle.classes)) {
        expect(bundle.files).toHaveProperty(`${target.slice(0, target.lastIndexOf('.'))}.py`);
      }
      for (const [file, deps] of Object.entries(bundle.requires ?? {})) {
        expect(bundle.files).toHaveProperty(file);
        for (const dep of deps) expect(bundle.files).toHaveProperty(dep);
      }
    }
  });
});
