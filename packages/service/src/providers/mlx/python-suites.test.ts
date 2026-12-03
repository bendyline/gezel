/**
 * Runs the MLX engine server's python suites so they actually gate.
 *
 * The server (gezel_mlx_server.py) starts oMLX's engine at import, so what a
 * runner without an MLX venv can check lives in modules that import neither
 * oMLX nor MLX, and their suites run on a bare python3.
 *
 * Deliberately does not fail when python3 is missing: the MLX engine is
 * Apple-silicon-only engine, and a Linux CI box without python should not turn
 * the whole service suite red. It logs instead, so a silent skip is visible.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const PYTHON_DIR = fileURLToPath(
  new URL('../../../../inference/src/providers/mlx/python', import.meta.url),
);

/**
 * Suites that must pass with nothing but the standard library, each with the
 * line that proves it actually ran. A suite whose imports broke can still
 * exit 0 with no cases, so the marker is what separates green from silent.
 */
const STDLIB_SUITES: ReadonlyArray<{ file: string; ranMarker: RegExp }> = [
  // The wire contract: images, the reasoning-open header, the framing-token
  // scrub, per-chunk usage, tool-call deltas, the old engine's cache sweep.
  // The image cases skip themselves without Pillow.
  { file: 'gezel_mlx_protocol_test.py', ranMarker: /PASS gezel_mlx_protocol/ },
  // Interactive-ahead-of-background queueing and the MTP view's reuse check.
  { file: 'omlx_runtime_test.py', ranMarker: /PASS omlx_runtime/ },
  // Pausing a background prefill for a person's request, against a fake engine.
  { file: 'gezel_mlx_flights_test.py', ranMarker: /PASS gezel_mlx_flights/ },
];

function python3(): string | null {
  for (const candidate of ['python3', '/usr/bin/python3']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'pipe' });
      return candidate;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

describe('MLX engine server python suites', () => {
  const py = python3();

  for (const { file: suite, ranMarker } of STDLIB_SUITES) {
    it(`passes: ${suite}`, () => {
      const path = `${PYTHON_DIR}/${suite}`;
      expect(existsSync(path), `${suite} is missing`).toBe(true);
      if (!py) {
        console.warn(`[mlx-python] no python3 on PATH — ${suite} not executed`);
        return;
      }
      let output = '';
      try {
        output = execFileSync(py, [path], {
          cwd: PYTHON_DIR,
          encoding: 'utf8',
          timeout: 120_000,
          // The suites print non-ASCII case names (cache_seed_test.py uses
          // "→"), and CPython picks its stdout encoding from the console
          // codepage when it is not a tty — cp1252 on a Windows workstation,
          // which raises UnicodeEncodeError *inside the suite* and reports a
          // passing suite as a failure. We decode as utf8 above, so say so.
          env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
        });
      } catch (err) {
        const e = err as { stdout?: string; stderr?: string };
        throw new Error(`${suite} failed:\n${e.stdout ?? ''}\n${e.stderr ?? ''}`.slice(0, 4_000));
      }
      // A suite that skipped EVERYTHING would pass vacuously; require that at
      // least one case actually ran, so a broken import cannot read as green.
      expect(output, `${suite} ran no cases`).toMatch(ranMarker);
    }, 120_000);
  }
});
