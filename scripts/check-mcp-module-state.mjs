#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SESSION_SERVER = 'packages/mcp/src/session-server.ts';
const FACTORY = 'export async function createGezelServer(';

// The daemon hosts one tool server per session in its own process
// (`GEZEL_MCP_HOST=inproc`, docs/footprint.md). Everything a session owns
// lives inside `createGezelServer`, so two sessions never share it. State
// declared beside the factory instead is shared by every session in the
// daemon: a cache keyed by name alone replays one gezel's call into
// another's, and `process.env` there is the daemon's, not the session's.
//
// This checks the module scope of session-server.ts: no `let`/`var`, no
// mutable collections, no `process.env` or `process.exit` outside the
// factory. Helper modules the factory imports are reviewed by hand; one
// with per-session state exposes a constructor the factory calls
// (createMacroIdempotencyCache is the example).

const MODULE_STATE = [
  { pattern: /^(let|var)\s/, reason: 'module-level variable' },
  {
    pattern: /^(export\s+)?const\s+\w+\s*(:[^=]+)?=\s*new\s+(Map|Set|WeakMap|Array)\b/,
    reason: 'module-level collection',
  },
  { pattern: /process\.env\b/, reason: 'reads the daemon environment, not the session one' },
  { pattern: /process\.exit\b/, reason: 'would end the daemon' },
];

export function findModuleState(source) {
  const lines = source.split('\n');
  const factoryLine = lines.findIndex((line) => line.startsWith(FACTORY));
  if (factoryLine < 0) return [{ line: 0, reason: `no ${FACTORY}…` }];
  // The factory's body ends at the first column-0 closing brace after it.
  let end = factoryLine + 1;
  while (end < lines.length && lines[end] !== '}') end++;
  const problems = [];
  let inComment = false;
  for (let i = 0; i < lines.length; i++) {
    if (i >= factoryLine && i <= end) continue;
    const line = lines[i];
    const trimmed = line.trim();
    if (inComment) {
      if (trimmed.includes('*/')) inComment = false;
      continue;
    }
    if (trimmed.startsWith('/*')) {
      inComment = !trimmed.includes('*/');
      continue;
    }
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
    // Inside sessionProcess the real process is `globalThis.process`.
    for (const { pattern, reason } of MODULE_STATE) {
      if (pattern.test(line)) problems.push({ line: i + 1, reason, text: trimmed });
    }
  }
  return problems;
}

function main() {
  const problems = findModuleState(readFileSync(join(root, SESSION_SERVER), 'utf8'));
  if (problems.length === 0) {
    console.log('mcp module state: every session-owned value lives inside createGezelServer');
    return;
  }
  for (const problem of problems) {
    console.error(
      `${SESSION_SERVER}:${problem.line} ${problem.reason}${problem.text ? `: ${problem.text}` : ''}`,
    );
  }
  console.error(
    '  move it inside createGezelServer, or give its module a constructor the factory calls',
  );
  process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
