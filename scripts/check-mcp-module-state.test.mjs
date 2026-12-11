import assert from 'node:assert/strict';
import test from 'node:test';

import { findModuleState } from './check-mcp-module-state.mjs';

const factory = [
  'export async function createGezelServer(options) {',
  '  let token = process.env.GEZEL_TOKEN;',
  '  const cache = new Map();',
  '  return { server: token, cache };',
  '}',
];

test('accepts state that lives inside the factory', () => {
  assert.deepEqual(findModuleState(['import x from "y";', '', ...factory].join('\n')), []);
});

test('flags module-level variables, collections, env reads and exits beside it', () => {
  const source = [
    'let shared = 0;',
    'const seen = new Set();',
    '// process.env in a comment is fine',
    'const home = process.env.HOME;',
    ...factory,
    'process.exit(1);',
  ].join('\n');
  const reasons = findModuleState(source).map((problem) => problem.reason);
  assert.deepEqual(reasons, [
    'module-level variable',
    'module-level collection',
    'reads the daemon environment, not the session one',
    'would end the daemon',
  ]);
});

test('fails when the factory is missing', () => {
  assert.equal(findModuleState('export const server = 1;').length, 1);
});
