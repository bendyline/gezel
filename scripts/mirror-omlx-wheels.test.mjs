import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { mirrorBase, parseOmlxPins, upstreamBase } from './mirror-omlx-wheels.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VENV = join(repoRoot, 'packages', 'inference', 'src', 'providers', 'mlx', 'venv.ts');

test('reads every pinned oMLX wheel from venv.ts', async () => {
  const source = await readFile(VENV, 'utf8');
  const { version, wheels } = parseOmlxPins(source);
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(
    wheels.map((w) => w.python),
    ['3.11', '3.12', '3.13'],
  );
  for (const wheel of wheels) {
    assert.match(wheel.sha256, /^[0-9a-f]{64}$/);
    assert.equal(wheel.file.split('-').slice(0, 2).join('-'), `omlx-${version}`);
    assert.match(wheel.file, /-cp3\d+-cp3\d+-macosx_\d+_\d+_universal2\.whl$/);
  }
});

test('uploads to the release venv.ts installs from first', async () => {
  // The script and the engine must agree on where Gezel's copy lives, or the
  // engine silently keeps depending on the publisher's release.
  const source = await readFile(VENV, 'utf8');
  const { version } = parseOmlxPins(source);
  const sources = /OMLX_WHEEL_SOURCES: readonly string\[\] = \[([\s\S]*?)\];/.exec(source)?.[1];
  assert.ok(sources, 'OMLX_WHEEL_SOURCES not found');
  const urls = [...sources.matchAll(/`([^`]+)`/g)].map(([, url]) =>
    url.replaceAll('${OMLX_VERSION}', version),
  );
  assert.deepEqual(urls, [mirrorBase(version), upstreamBase(version)]);
});
