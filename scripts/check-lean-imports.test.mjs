import assert from 'node:assert/strict';
import test from 'node:test';

import { LEAN_ROOTS, findViolations, valueImports } from './check-lean-imports.mjs';

test('counts value imports, re-exports and side-effect imports', () => {
  const source = [
    "import { createLogger } from '@bendyline/gezel';",
    'import {',
    '  type Profile,',
    '  embed,',
    "} from './embed-core.js';",
    "export * from './log.js';",
    "export { nowIso } from './now-iso.js';",
    "import './polyfill.js';",
    '',
  ].join('\n');
  assert.deepEqual(valueImports(source), [
    '@bendyline/gezel',
    './embed-core.js',
    './log.js',
    './now-iso.js',
    './polyfill.js',
  ]);
});

test('skips type-only imports, dynamic imports and commented-out imports', () => {
  const source = [
    "import type { Task } from '@bendyline/gezel';",
    "export type { Task } from '@bendyline/gezel';",
    "const ts = await import('typescript');",
    "// import { z } from 'zod';",
    "/* import { y } from 'yaml'; */",
    "const url = 'https://example.com/a//b';",
    '',
  ].join('\n');
  assert.deepEqual(valueImports(source), []);
});

test('counts an import whose names are all inline types: it still loads the module', () => {
  assert.deepEqual(valueImports("import { type Task } from '@bendyline/gezel';\n"), [
    '@bendyline/gezel',
  ]);
});

test('reports the chain from an entry to the module it must not reach', () => {
  const [violation] = findViolations({
    name: 'test',
    entries: ['packages/inference/src/memory/embeddings.ts'],
    forbiddenPackages: [],
    forbiddenFiles: ['packages/core/src/index.ts'],
    forbiddenDirs: [],
    hint: '',
  });
  assert.equal(violation?.chain.at(0), 'packages/inference/src/memory/embeddings.ts');
  assert.equal(violation?.chain.at(-1), 'packages/core/src/index.ts');
});

test('every lean root in the repository passes', () => {
  for (const rule of LEAN_ROOTS) assert.deepEqual(findViolations(rule), [], rule.name);
});
