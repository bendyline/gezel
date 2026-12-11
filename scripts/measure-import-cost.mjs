#!/usr/bin/env node

/**
 * What loading each built entry costs a process that has nothing else loaded.
 *
 * Three kinds of target, each measured in a fresh process so nothing is shared:
 *   - module entries (core and its lean subpaths, the client, the service
 *     bundle, the tool server): heap and resident memory added by `import()`;
 *   - worker-thread entries (embedders, static index, Kokoro, ...): the heap
 *     of the worker's own isolate once its module has loaded, which is what
 *     every live worker costs before it does any work;
 *   - the tool-server child: its private memory once it is idle.
 *
 *   pnpm measure:imports            table
 *   pnpm measure:imports -- --json  machine-readable
 *
 * Reads built `dist/` trees, so run `pnpm build` (or the package's own build)
 * first. A target whose file is missing is reported and skipped, which is how
 * an entry added in a later change shows up before it exists.
 */

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = (name, ...rest) => join(root, 'packages', name, 'dist', ...rest);

export const MODULE_TARGETS = [
  ['core (root)', pkg('core', 'index.js')],
  ['core /base', pkg('core', 'base.js')],
  ['core /shell', pkg('core', 'shell.js')],
  ['core /paths', pkg('core', 'paths.js')],
  ['core /schemas', pkg('core', 'schemas', 'index.js')],
  ['client', pkg('client', 'index.js')],
  ['client /node', pkg('client', 'node.js')],
  ['inference', pkg('inference', 'index.js')],
  ['tool server (gezel-mcp)', pkg('mcp', 'server.js')],
  ['service bundle', pkg('service', 'index.js')],
];

export const WORKER_TARGETS = [
  ['text embedder', pkg('inference', 'memory', 'embed-worker.js')],
  ['relevance model', pkg('inference', 'relevance', 'relevance-worker.js')],
  ['knowledge search', pkg('inference', 'knowledge', 'search-worker.js')],
  ['GGUF metadata', pkg('inference', 'providers', 'llama-cpp', 'gguf-metadata-worker.js')],
  ['image embedder', pkg('service', 'memory', 'image-embed-worker.js')],
  ['static index', pkg('service', 'index-store', 'static-index-worker.js')],
  ['Kokoro speech', pkg('service', 'providers', 'audio', 'kokoro-worker.js')],
  ['blocking work', pkg('service', 'blocking', 'blocking-worker.js')],
  // Not listed: the QuickJS worker reads a run from workerData before its
  // first await, so it cannot be loaded idle. It lives only for one run.
];

const MODULE_PROBE = `
const target = process.argv[1];
globalThis.gc();
const before = process.memoryUsage();
const started = performance.now();
let error = null;
try { await import(target); } catch (err) { error = String(err && err.message || err).split('\\n')[0]; }
const ms = performance.now() - started;
globalThis.gc();
const after = process.memoryUsage();
process.stdout.write(JSON.stringify({ ms, heapBytes: after.heapUsed - before.heapUsed, externalBytes: after.external - before.external, rssBytes: after.rss - before.rss, error }));
process.exit(0);
`;

const WORKER_PROBE = `
import { Worker } from 'node:worker_threads';
const target = process.argv[1];
const worker = new Worker(new URL(target), { workerData: {}, execArgv: [], stdout: true, stderr: true });
let error = null;
worker.on('error', (err) => { error = String(err && err.message || err).split('\\n')[0]; });
await new Promise((done) => setTimeout(done, 2000));
let heapBytes = null;
try { heapBytes = (await worker.getHeapStatistics()).used_heap_size; } catch (err) { error ??= String(err && err.message || err); }
await worker.terminate().catch(() => {});
process.stdout.write(JSON.stringify({ heapBytes, error }));
process.exit(0);
`;

function runProbe(source, target) {
  const home = mkdtempSync(join(tmpdir(), 'gezel-import-cost-'));
  try {
    const result = spawnSync(
      process.execPath,
      ['--expose-gc', '--input-type=module', '-e', source, pathToFileURL(target).href],
      {
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        timeout: 60_000,
        env: {
          ...process.env,
          GEZEL_HOME: home,
          GEZEL_LOG_LEVEL: 'silent',
          // The tool server must not start its stdio transport when imported.
          GEZEL_MCP_NO_MAIN: '1',
          GEZEL_BASE_URL: 'http://127.0.0.1:9',
        },
      },
    );
    const line = result.stdout.trim().split('\n').pop() ?? '';
    try {
      return JSON.parse(line);
    } catch {
      return { error: (result.stderr || result.error?.message || 'no output').split('\n')[0] };
    }
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}

/**
 * Private working set and commit of a pid, in bytes. Off Windows both are the
 * resident size, the only figure `ps` reports.
 */
function processMemory(pid) {
  if (process.platform === 'win32') {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `$p = Get-CimInstance Win32_PerfRawData_PerfProc_Process | Where-Object IDProcess -eq ${pid}; '{0} {1}' -f $p.WorkingSetPrivate, $p.PrivateBytes`,
      ],
      { encoding: 'utf8' },
    );
    const [privateBytes, commitBytes] = out.trim().split(/\s+/).map(Number);
    return { privateBytes, commitBytes };
  }
  const rss =
    Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim()) *
    1024;
  return { privateBytes: rss, commitBytes: rss };
}

async function idleChildPrivateBytes(entry) {
  const home = mkdtempSync(join(tmpdir(), 'gezel-import-cost-'));
  const child = spawn(process.execPath, [entry], {
    stdio: ['pipe', 'ignore', 'ignore'],
    env: {
      ...process.env,
      GEZEL_HOME: home,
      GEZEL_LOG_LEVEL: 'silent',
      GEZEL_BASE_URL: 'http://127.0.0.1:9',
      GEZEL_TOKEN: 'measure-only',
      GEZEL_AGENT_ID: 'measure',
      GEZEL_PROJECT_ID: 'default',
    },
  });
  try {
    await new Promise((done) => setTimeout(done, 5000));
    if (child.exitCode !== null) return { error: `exited with code ${child.exitCode}` };
    return processMemory(child.pid);
  } finally {
    child.kill();
    await new Promise((done) => setTimeout(done, 300));
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}

const mb = (bytes) => (bytes === null || bytes === undefined ? '-' : (bytes / 1048576).toFixed(1));

async function main() {
  const json = process.argv.includes('--json');
  const report = { measuredAt: new Date().toISOString(), modules: [], workers: [], children: [] };
  for (const [name, file] of MODULE_TARGETS) {
    if (!existsSync(file)) {
      report.modules.push({ name, missing: true });
      continue;
    }
    report.modules.push({ name, ...runProbe(MODULE_PROBE, file) });
  }
  for (const [name, file] of WORKER_TARGETS) {
    if (!existsSync(file)) {
      report.workers.push({ name, missing: true });
      continue;
    }
    report.workers.push({ name, ...runProbe(WORKER_PROBE, file) });
  }
  const mcp = pkg('mcp', 'server.js');
  if (existsSync(mcp))
    report.children.push({ name: 'idle tool-server child', ...(await idleChildPrivateBytes(mcp)) });

  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log('Module entries (fresh process, after gc)');
  console.log('     ms  heap MB  external MB  rss MB  entry');
  for (const m of report.modules) {
    if (m.missing) {
      console.log(`      -        -            -       -  ${m.name} (not built)`);
      continue;
    }
    console.log(
      `  ${String(Math.round(m.ms ?? 0)).padStart(5)}  ${mb(m.heapBytes).padStart(7)}  ${mb(m.externalBytes).padStart(11)}  ${mb(m.rssBytes).padStart(6)}  ${m.name}${m.error ? `  ERROR ${m.error}` : ''}`,
    );
  }
  console.log('\nWorker threads (isolate heap once loaded, before any work)');
  console.log('  heap MB  worker');
  for (const w of report.workers) {
    if (w.missing) {
      console.log(`        -  ${w.name} (not built)`);
      continue;
    }
    console.log(
      `  ${mb(w.heapBytes).padStart(7)}  ${w.name}${w.error ? `  ERROR ${w.error}` : ''}`,
    );
  }
  console.log('\nChild processes');
  for (const c of report.children) {
    console.log(
      `  ${mb(c.privateBytes).padStart(7)} MB private, ${mb(c.commitBytes)} MB commit  ${c.name}${c.error ? `  ERROR ${c.error}` : ''}`,
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`measure-import-cost: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  });
}
