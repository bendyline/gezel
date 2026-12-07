#!/usr/bin/env node

/**
 * How much memory the built desktop app holds, per process, with nothing to do.
 *
 * Launches the Electron app against a throwaway home with the E2E recipe
 * (embedded service, mock provider, no bundled-runtime install, no downloads
 * beyond the first-use embedder), lets it settle, then samples every process
 * in its tree twice. The before/after number for any change that claims to
 * make Gezel lighter (docs/footprint.md).
 *
 *   pnpm measure:memory                     both service hosts, table output
 *   pnpm measure:memory -- --host utility   one host
 *   pnpm measure:memory -- --json           machine-readable
 *
 * `--host utility` runs the service in an Electron utility process, so the
 * daemon and Electron's main process are reported separately; `in-process`
 * is what packaged builds and E2E use today. Requires `pnpm build` first.
 */

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const appDir = join(root, 'packages', 'app');

export function parseArgs(argv) {
  const opts = {
    hosts: ['utility', 'in-process'],
    settle: 45,
    second: 60,
    json: false,
    keep: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined) throw new Error(`${arg} needs a value`);
      return next;
    };
    if (arg === '--host') {
      const host = value();
      if (host === 'both') opts.hosts = ['utility', 'in-process'];
      else if (host === 'utility' || host === 'in-process') opts.hosts = [host];
      else throw new Error(`--host must be utility, in-process or both, not ${host}`);
    } else if (arg === '--settle') opts.settle = Number(value());
    else if (arg === '--second') opts.second = Number(value());
    else if (arg === '--json') opts.json = true;
    else if (arg === '--keep-home') opts.keep = true;
    else throw new Error(`unknown option ${arg}`);
  }
  for (const key of ['settle', 'second']) {
    if (!Number.isFinite(opts[key]) || opts[key] < 0) throw new Error(`--${key} must be seconds`);
  }
  return opts;
}

/** The process kind Chromium gives a command line, or the program name for a child. */
export function processKind(name, commandLine) {
  const base = name.toLowerCase().replace(/\.exe$/, '');
  if (!/^electron$/.test(base) && !/electron helper/i.test(name)) return `child: ${name}`;
  const type = /--type=([a-z-]+)/.exec(commandLine)?.[1];
  if (!type) return 'main (browser)';
  const sub = /--utility-sub-type=([A-Za-z_.]+)/.exec(commandLine)?.[1];
  if (type === 'utility' && sub)
    return `utility: ${sub.replace(/\.mojom\./, ' ').replace(/Service$/, '')}`;
  return type;
}

/** Every process in the tree rooted at `rootPid`, with private and total memory in bytes. */
function sampleTree(rootPid) {
  if (process.platform === 'win32') {
    const script = `
$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine, WorkingSetSize, PrivatePageCount
$priv = @{}
Get-CimInstance Win32_PerfRawData_PerfProc_Process | ForEach-Object { $priv[[int]$_.IDProcess] = $_.WorkingSetPrivate }
$all | ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; name = $_.Name; cmd = [string]$_.CommandLine; ws = [int64]$_.WorkingSetSize; commit = [int64]$_.PrivatePageCount; priv = [int64]$priv[[int]$_.ProcessId] } } | ConvertTo-Json -Compress`;
    const rows = JSON.parse(
      execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      }),
    );
    return descendants(rootPid, rows).map((r) => ({
      pid: r.pid,
      kind: processKind(r.name, r.cmd),
      privateBytes: r.priv,
      workingSetBytes: r.ws,
      commitBytes: r.commit,
    }));
  }
  // macOS and Linux report resident memory only; it stands in for all three.
  const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss=,command='], { encoding: 'utf8' });
  const rows = out
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), rss: Number(m[3]) * 1024, cmd: m[4] }));
  return descendants(rootPid, rows).map((r) => {
    const program = r.cmd.split(/\s+/)[0].split('/').pop() ?? '';
    return {
      pid: r.pid,
      kind: processKind(program, r.cmd),
      privateBytes: r.rss,
      workingSetBytes: r.rss,
      commitBytes: r.rss,
    };
  });
}

function descendants(rootPid, rows) {
  const want = new Set([rootPid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of rows) {
      if (want.has(row.ppid) && !want.has(row.pid)) {
        want.add(row.pid);
        grew = true;
      }
    }
  }
  return rows.filter((row) => want.has(row.pid));
}

const sleep = (seconds) => new Promise((done) => setTimeout(done, seconds * 1000));

async function measureHost(host, opts) {
  const electron = createRequire(join(appDir, 'package.json'))('electron');
  const home = mkdtempSync(join(tmpdir(), 'gezel-memory-'));
  const {
    ELECTRON_RUN_AS_NODE: _runAsNode,
    ELECTRON_NO_ATTACH_CONSOLE: _console,
    ...base
  } = process.env;
  const env = {
    ...base,
    GEZEL_E2E: '1',
    GEZEL_SKIP_BUNDLED_RUNTIME_INSTALL: '1',
    GEZEL_DISABLE_FIRST_USE_GRACE: '1',
    GEZEL_MACHINE_SHARED_HOME: join(tmpdir(), 'gezel-e2e-absent-machine-shared-root'),
    GEZEL_SHARED_ASSETS_DIR: join(tmpdir(), 'gezel-e2e-absent-shared-assets'),
    GEZEL_NODE_PATH: process.execPath,
    GEZEL_HOME: home,
    GEZEL_EMBEDDED: '1',
    GEZEL_MOCK_PROVIDER: '1',
    GEZEL_SKIP_SYSTEM_BOOTSTRAP: '1',
    GEZEL_SERVICE_HOST: host,
  };
  const child = spawn(electron, [appDir], { env, stdio: 'ignore' });
  let exitCode = null;
  child.on('exit', (code) => {
    exitCode = code ?? -1;
  });
  const samples = [];
  try {
    for (const [at, wait] of [
      [opts.settle, opts.settle],
      [opts.settle + opts.second, opts.second],
    ]) {
      await sleep(wait);
      if (exitCode !== null) throw new Error(`the app exited early with code ${exitCode}`);
      const processes = sampleTree(child.pid).sort((a, b) => b.privateBytes - a.privateBytes);
      samples.push({ atSeconds: at, processes });
    }
  } finally {
    if (exitCode === null) {
      if (process.platform === 'win32') {
        try {
          execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        } catch {
          // Already gone.
        }
      } else {
        child.kill('SIGKILL');
      }
    }
    await sleep(2);
    if (!opts.keep) rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
  return { host, home: opts.keep ? home : undefined, samples };
}

const mb = (bytes) => Math.round(bytes / 1048576);

function printTable(result) {
  for (const sample of result.samples) {
    console.log(`\n${result.host} service host, after ${sample.atSeconds}s`);
    console.log('  private MB  working set MB  commit MB  process');
    let priv = 0;
    let ws = 0;
    let commit = 0;
    for (const p of sample.processes) {
      priv += p.privateBytes;
      ws += p.workingSetBytes;
      commit += p.commitBytes;
      console.log(
        `  ${String(mb(p.privateBytes)).padStart(10)}  ${String(mb(p.workingSetBytes)).padStart(14)}  ${String(mb(p.commitBytes)).padStart(9)}  ${p.kind}`,
      );
    }
    console.log(
      `  ${String(mb(priv)).padStart(10)}  ${String(mb(ws)).padStart(14)}  ${String(mb(commit)).padStart(9)}  TOTAL (${sample.processes.length} processes)`,
    );
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!existsSync(join(appDir, 'dist', 'main.js'))) {
    throw new Error('packages/app/dist/main.js is missing; run `pnpm build` first');
  }
  const results = [];
  for (const host of opts.hosts) results.push(await measureHost(host, opts));
  if (opts.json)
    console.log(JSON.stringify({ measuredAt: new Date().toISOString(), results }, null, 2));
  else for (const result of results) printTable(result);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`measure-app-memory: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  });
}
