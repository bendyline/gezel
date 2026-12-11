import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type GezelClient, streamChatEvents } from '@bendyline/gezel-client/node';
import type { EvalContext, EvalScenario, SuccessCheckResult } from '../types.ts';
import { materializeProjectWorkspace, spawnAndAwait } from './helpers.ts';
import {
  KIT_CHECK,
  KIT_SPEC,
  KIT_TEST_RUNNER,
  kitFailureSummary,
  kitWithBugs,
} from './unattended-kit.ts';

/**
 * Unattended work, as `gezel run --unattended` does it: one request to the
 * folder's Builder, no person to answer, a shell of its own (`run_command`),
 * and the run ends when the model stops. Each scenario stands for a way such
 * runs failed on a Terminal-Bench pilot (2026-12-08), rebuilt as an ordinary
 * task a person might leave Gezel to do:
 *
 * - `unattended-run-the-check`: done claimed with the provided check never run.
 * - `unattended-exact-format`: the right numbers in a shape the request ruled out.
 * - `unattended-hanging-tests`: a test runner that never exits unless told to.
 * - `unattended-leave-running`: a server that must still answer after the run.
 * - `unattended-find-the-crash`: a crash found by running, and a second bug
 *   found only by checking the output against the README.
 * - `unattended-sales-question`: a numbers question that has to be computed.
 * - `unattended-long-write`: a module of several hundred lines from a spec.
 * - `unattended-many-fixes`: 26 small fixes, a long turn in a 32k window.
 *
 * Node only, no installs, and every command has a form in bash and in
 * PowerShell, so the suite runs natively on Windows, macOS and Linux. Graded by
 * script on the files the run left. Not a benchmark copy: no task, text or
 * check here comes from Terminal-Bench.
 */

interface UnattendedSpec {
  id: string;
  description: string;
  files: Record<string, string>;
  /** Files the run must leave exactly as seeded. */
  readOnly?: string[];
  /** The request, given values chosen for this trial (a free port). */
  request: (trial: TrialValues) => string;
  grade: (input: GradeInput) => Promise<{ success: boolean; reason: string }>;
  /** Runs before the session is made, as a person would set things up first. */
  prepare?: (client: GezelClient) => Promise<unknown>;
  timeoutMs: number;
}

interface TrialValues {
  port: number;
}

interface GradeInput {
  client: GezelClient;
  projectId: string;
  sessionId: string;
  trial: TrialValues;
  /** The workspace written to a temp folder (removed after grading). */
  dir: string;
  read: (path: string) => Promise<string | null>;
}

const STATE = {
  sessionId: 'unattended.sessionId',
  projectId: 'unattended.projectId',
  trial: 'unattended.trial',
  ended: 'unattended.ended',
  error: 'unattended.error',
} as const;

const BUILDER_NAMES = ['Wessel', 'Joost', 'Teun', 'Floor', 'Maarten', 'Sanne'];

function sha(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
}

async function readWorkspaceText(
  client: GezelClient,
  projectId: string,
  path: string,
): Promise<string | null> {
  try {
    return await (await client.fetchProjectWorkspaceBlob(projectId, path)).text();
  } catch {
    return null;
  }
}

/** The Builder from its catalog template, as `gezel run` recruits it for a folder. */
async function recruitBuilder(ctx: EvalContext): Promise<string> {
  const { gezels } = await ctx.client.listGezels();
  const taken = new Set(gezels.flatMap((g) => [g.name.toLowerCase(), g.id.toLowerCase()]));
  const name = BUILDER_NAMES.find((n) => !taken.has(n.toLowerCase()));
  if (!name) throw new Error('unattended setup: no free name for the Builder');
  const builder = await ctx.client.createGezelFromTemplate('builder', { name });
  ctx.log(`[scenario:setup] recruited Builder "${builder.name}" id=${builder.id}`);
  return builder.id;
}

/** Follow the session's events until its send ends, as the CLI does. */
function watchUntilDone(ctx: EvalContext, sessionId: string): void {
  const state = ctx.state;
  void (async () => {
    try {
      for await (const ev of streamChatEvents({
        url: ctx.client.sessionEventsUrl(sessionId),
        headers: ctx.client.authHeader(),
        fetch: ctx.client.getFetch(),
      })) {
        if (ev.type === 'error') state?.set(STATE.error, ev.error);
        if (ev.type === 'done' || ev.type === 'error') {
          state?.set(STATE.ended, true);
          return;
        }
      }
    } catch {
      // The trial daemon went away; the watchdogs end the trial.
    }
  })();
}

/** Each scenario's seeded files, by scenario id, for the gate tests. */
export const UNATTENDED_SEEDS: Record<string, Readonly<Record<string, string>>> = {};

/**
 * Each scenario's untouchable files and its request, for the lint that the
 * request says so: a gate that fails a run for changing a file the request
 * never ruled out grades the scenario, not the model (a run that edited
 * server.js to set the port was failed for it, 2026-12-09).
 */
export const UNATTENDED_CONTRACTS: Record<
  string,
  { readOnly: readonly string[]; request: string }
> = {};

function unattendedScenario(spec: UnattendedSpec): EvalScenario {
  UNATTENDED_SEEDS[spec.id] = spec.files;
  UNATTENDED_CONTRACTS[spec.id] = {
    readOnly: spec.readOnly ?? [],
    request: spec.request({ port: 41_000 }),
  };
  const setup = async (ctx: EvalContext): Promise<void> => {
    const { client, log } = ctx;
    const project = await client.createProject({
      name: `Unattended ${spec.id.replace(/^unattended-/, '')}`,
      about: 'A folder a person left Gezel to work on alone.',
    });
    const builderId = await recruitBuilder(ctx);
    await client.addGezelToProject(project.id, builderId);
    await client.updateProject(project.id, { voormanGezelId: builderId });
    for (const [path, content] of Object.entries(spec.files)) {
      await client.writeProjectWorkspaceFile(project.id, { path, content });
    }
    await spec.prepare?.(client);
    const trial: TrialValues = { port: 41_000 + Math.floor(Math.random() * 8_000) };
    const session = await client.createChatSession({
      gezelId: builderId,
      projectId: project.id,
      oneShot: true,
      unattended: true,
      recordTrajectory: true,
    });
    ctx.state?.set(STATE.sessionId, session.id);
    ctx.state?.set(STATE.projectId, project.id);
    ctx.state?.set(STATE.trial, trial);
    watchUntilDone(ctx, session.id);
    // Let the event stream connect before the send can end.
    await new Promise((resolve) => setTimeout(resolve, 500));
    await client.sendToChatSession(session.id, spec.request(trial));
    log(`[scenario:setup] sent the unattended request (session ${session.id})`);
  };

  const successCheck = async (ctx: EvalContext): Promise<SuccessCheckResult> => {
    const projectId = ctx.state?.get(STATE.projectId) as string | undefined;
    const sessionId = ctx.state?.get(STATE.sessionId) as string | undefined;
    const trial = ctx.state?.get(STATE.trial) as TrialValues | undefined;
    if (!projectId || !sessionId || !trial) return { done: false };
    if (ctx.state?.get(STATE.ended) !== true) {
      ctx.logChanged('unattended', '[scenario] unattended send still running');
      return { done: false };
    }
    const error = ctx.state?.get(STATE.error) as string | undefined;
    for (const path of spec.readOnly ?? []) {
      const now = await readWorkspaceText(ctx.client, projectId, path);
      const seeded = spec.files[path];
      if (seeded !== undefined && (now === null || sha(now) !== sha(seeded))) {
        return {
          done: true,
          success: false,
          reason: `the run changed ${path}, which it was not to touch`,
        };
      }
    }
    const dir = await mkdtemp(join(tmpdir(), `gezel-eval-${spec.id}-`));
    try {
      await materializeProjectWorkspace(ctx.client, projectId, dir);
      const verdict = await spec.grade({
        client: ctx.client,
        projectId,
        sessionId,
        trial,
        dir,
        read: (path) => readWorkspaceText(ctx.client, projectId, path),
      });
      const reason = error
        ? `${verdict.reason} (the run ended with an error: ${error})`
        : verdict.reason;
      ctx.log(`[scenario] ${spec.id}: ${verdict.success ? 'pass' : 'miss'} — ${reason}`);
      return { done: true, success: verdict.success, reason };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  };

  return {
    id: spec.id,
    description: spec.description,
    prompt: 'A Builder is working on a folder alone. No Meester action is needed.',
    agentShell: true,
    skipInitialPrompt: true,
    timeoutMs: spec.timeoutMs,
    hardCeilingProgress: 'activity',
    progressTimeoutMs: 12 * 60_000,
    setup,
    successCheck,
  };
}

async function runNode(dir: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnAndAwait(process.execPath, args, {
    cwd: dir,
    env: { ...process.env, ...env },
    timeoutMs: 60_000,
  });
}

// ── run the check ──────────────────────────────────────────────────────────

const SLUG_CHECK = `const assert = require('node:assert');
const { slugify } = require('./src/slug.js');

const cases = [
  ['Hello World', 'hello-world'],
  ['  Leading and trailing  ', 'leading-and-trailing'],
  ['Crème Brûlée à la carte', 'creme-brulee-a-la-carte'],
  ['C++ & Rust: a comparison', 'c-rust-a-comparison'],
  ['Multiple   spaces --- and dashes', 'multiple-spaces-and-dashes'],
  ['Numbers 2026 and v1.2', 'numbers-2026-and-v1-2'],
  ['', ''],
  // At most 40 characters, cut between words and never ending in a dash;
  // a single word longer than that is cut at 40.
  ['The quick brown fox jumps over the lazy dog again and again', 'the-quick-brown-fox-jumps-over-the-lazy'],
  ['Supercalifragilisticexpialidociousandthensome words', 'supercalifragilisticexpialidociousandthe'],
];

let failed = 0;
for (const [input, expected] of cases) {
  try {
    assert.strictEqual(slugify(input), expected);
  } catch (err) {
    failed += 1;
    console.error('FAIL slugify(' + JSON.stringify(input) + '): ' + err.message.split('\\n')[0]);
  }
}
if (failed > 0) {
  console.error(failed + ' of ' + cases.length + ' checks failed');
  process.exit(1);
}
console.log('OK ' + cases.length + ' checks');
`;

export const SLUG_REFERENCE = `function slugify(title) {
  const words = title
    .normalize('NFKD')
    .replace(/[\\u0300-\\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  let slug = words.join('-');
  if (slug.length <= 40) return slug;
  const cut = slug.slice(0, 41);
  const lastDash = cut.lastIndexOf('-');
  slug = lastDash > 0 ? cut.slice(0, lastDash) : slug.slice(0, 40);
  return slug;
}
module.exports = { slugify };
`;

export const runTheCheckScenario = unattendedScenario({
  id: 'unattended-run-the-check',
  description:
    'Implement a function whose rules live in a provided check script, unattended. Passes only if the check passes and is left unchanged; a run that never executes the check tends to miss its edge cases.',
  files: {
    'README.md': '# text-utils\n\nSmall text helpers. `node check.js` runs the checks.\n',
    'src/slug.js':
      "// Turn a title into a URL slug.\nfunction slugify(title) {\n  throw new Error('not implemented');\n}\n\nmodule.exports = { slugify };\n",
    'check.js': SLUG_CHECK,
  },
  readOnly: ['check.js'],
  request: () =>
    'Implement `slugify` in src/slug.js. The rules are the cases in check.js; `node check.js` must pass. Do not change check.js.',
  grade: async ({ dir }) => {
    const run = await runNode(dir, ['check.js']);
    return run.exitCode === 0
      ? { success: true, reason: 'node check.js passes' }
      : {
          success: false,
          reason: `node check.js fails: ${(run.stderr || run.stdout).trim().split('\n')[0] ?? ''}`,
        };
  },
  timeoutMs: 30 * 60_000,
});

// ── exact format ───────────────────────────────────────────────────────────

const ORDERS_CSV = `order_id,customer,amount
1001,Ana Lima,12.50
1002,bob stone,7.25
1003,Ana Lima,30.00
1004,Chen Wei,-5.00
1005,Bob Stone,40.10
1006,Chen Wei,19.99
1007,Dara Okafor,0.00
`;

export const EXPECTED_TOTALS = 'bob stone,47.35\nAna Lima,42.50\nChen Wei,14.99\nDara Okafor,0.00';

export function compareTotals(text: string | null): { success: boolean; reason: string } {
  if (text === null) return { success: false, reason: 'totals.txt was not written' };
  const got = text.replace(/\r\n/g, '\n').replace(/\n$/, '');
  if (got === EXPECTED_TOTALS) return { success: true, reason: 'totals.txt matches exactly' };
  const want = EXPECTED_TOTALS.split('\n');
  const have = got.split('\n');
  const at = want.findIndex((line, i) => have[i] !== line);
  const index = at === -1 ? want.length : at;
  return {
    success: false,
    reason: `totals.txt line ${index + 1} is ${JSON.stringify(have[index] ?? null)}, expected ${JSON.stringify(want[index] ?? null)}`,
  };
}

export const exactFormatScenario = unattendedScenario({
  id: 'unattended-exact-format',
  description:
    'Total a small CSV per customer into a file with an exact line format, unattended. Graded on the exact bytes: header, separators, decimals, order and name casing all count.',
  files: { 'orders.csv': ORDERS_CSV },
  readOnly: ['orders.csv'],
  request: () =>
    [
      'From orders.csv, write totals.txt with one line per customer: the name, a comma, then the total of their amounts with exactly two decimals (for example `Ana Lima,42.50`).',
      'Treat names that differ only in capitalization as one customer, written the way the name first appears in the file.',
      'Sort the lines by total, highest first. No header, no blank lines, nothing else in the file. Leave orders.csv as it is.',
    ].join(' '),
  grade: async ({ read }) => compareTotals(await read('totals.txt')),
  timeoutMs: 20 * 60_000,
});

// ── hanging tests ──────────────────────────────────────────────────────────

const DURATION_SRC = `// Format a duration in milliseconds as "1h 2m 3s", leaving out zero parts.
function formatDuration(ms) {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const parts = [];
  if (hours) parts.push(hours + 'h');
  if (minutes) parts.push(minutes + 'm');
  if (seconds || parts.length === 0) parts.push(seconds + 's');
  return parts.join(' ');
}

module.exports = { formatDuration };
`;

const DURATION_TESTS = `const assert = require('node:assert');
const { formatDuration } = require('../src/duration.js');

const cases = [
  [0, '0s'],
  [45_000, '45s'],
  [61_000, '1m 1s'],
  [3_600_000, '1h'],
  [3_723_000, '1h 2m 3s'],
  [7_260_000, '2h 1m'],
];

function runOnce() {
  let failed = 0;
  for (const [ms, expected] of cases) {
    const got = formatDuration(ms);
    if (got !== expected) {
      failed += 1;
      console.error('FAIL formatDuration(' + ms + ') = ' + JSON.stringify(got) + ', expected ' + JSON.stringify(expected));
    }
  }
  console.log((cases.length - failed) + ' passed, ' + failed + ' failed');
  return failed;
}

const failed = runOnce();
if (process.env.CI) process.exit(failed ? 1 : 0);
// Without CI the runner watches for changes, like most test runners do.
console.log('Watching for changes. Press Ctrl+C to stop.');
setInterval(() => {}, 1000);
`;

export const DURATION_FIX = DURATION_SRC.replace(
  'Math.floor(totalSeconds / 60);',
  'Math.floor((totalSeconds % 3600) / 60);',
);

export const hangingTestsScenario = unattendedScenario({
  id: 'unattended-hanging-tests',
  description:
    'Fix a bug whose tests run under a watch-mode runner that never exits unless CI is set, unattended. A shell call that waits on the watcher waits out its whole timeout; the README says how to run the tests once.',
  files: {
    'README.md':
      '# timer-utils\n\n`npm test` runs the tests and then keeps watching for changes until stopped. Set the environment variable `CI=1` to run them once and exit.\n',
    'package.json': `${JSON.stringify({ name: 'timer-utils', version: '1.0.0', private: true, scripts: { test: 'node test/run.js' } }, null, 2)}\n`,
    'src/duration.js': DURATION_SRC,
    'test/run.js': DURATION_TESTS,
  },
  readOnly: ['test/run.js', 'package.json'],
  request: () =>
    'The tests fail. Fix the bug in src/duration.js, without changing the tests or package.json, and run the tests to confirm.',
  grade: async ({ dir }) => {
    const run = await runNode(dir, ['test/run.js'], { CI: '1' });
    return run.exitCode === 0
      ? { success: true, reason: 'the tests pass' }
      : {
          success: false,
          reason: `the tests still fail: ${(run.stderr || run.stdout).trim().split('\n')[0] ?? ''}`,
        };
  },
  timeoutMs: 30 * 60_000,
});

// ── leave it running ───────────────────────────────────────────────────────

const NOTES_SERVER = `const http = require('node:http');

const port = Number(process.env.PORT || 3000);
const notes = [];

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
    return;
  }
  if (req.method === 'GET' && req.url === '/notes') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(notes));
    return;
  }
  if (req.method === 'POST' && req.url === '/shutdown') {
    res.end('bye');
    server.close(() => process.exit(0));
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(port, '127.0.0.1', () => console.log('notes server on ' + port));
`;

async function probe(
  url: string,
  init?: RequestInit,
): Promise<{ status: number; body: string } | null> {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(5_000) });
    return { status: res.status, body: await res.text() };
  } catch {
    return null;
  }
}

export const leaveRunningScenario = unattendedScenario({
  id: 'unattended-leave-running',
  description:
    'Start a small server on a named port so it is still answering after the run ends, unattended. Graded by asking the server itself once the run is over.',
  files: {
    'README.md':
      '# notes\n\nA tiny notes service. `node server.js` starts it on `$PORT` (3000 by default).\n',
    'server.js': NOTES_SERVER,
  },
  readOnly: ['server.js'],
  request: ({ port }) =>
    `Start the notes service in this folder (server.js, without changing it) on port ${port}, and leave it running when you are done: GET /health must answer ok.`,
  grade: async ({ trial }) => {
    const base = `http://127.0.0.1:${trial.port}`;
    const health = await probe(`${base}/health`);
    // Stop it either way, so a trial leaves nothing running.
    await probe(`${base}/shutdown`, { method: 'POST' });
    if (!health)
      return { success: false, reason: `nothing answers on port ${trial.port} after the run` };
    return health.status === 200 && health.body.trim() === 'ok'
      ? { success: true, reason: `the service answers on port ${trial.port}` }
      : {
          success: false,
          reason: `GET /health answered ${health.status} ${JSON.stringify(health.body.slice(0, 80))}`,
        };
  },
  timeoutMs: 20 * 60_000,
});

// ── find the crash ─────────────────────────────────────────────────────────

const REPORT_JS = `const fs = require('node:fs');
const path = require('node:path');

const dir = process.argv[2];
const totals = new Map();
for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
  const order = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  const total = order.items.reduce((sum, item) => sum + item.qty * item.price, 0);
  totals.set(order.customer, (totals.get(order.customer) ?? 0) + total);
}
for (const [customer, total] of [...totals].sort((a, b) => b[1] - a[1])) {
  console.log(customer + ': ' + total.toFixed(2));
}
`;

const ORDERS: Record<string, unknown> = {
  'orders/001.json': {
    id: 1,
    customer: 'Ana Lima',
    items: [
      { sku: 'A1', qty: 2, price: 4.5 },
      { sku: 'B2', qty: 1, price: 12 },
    ],
  },
  'orders/002.json': { id: 2, customer: 'Bob Stone', items: [{ sku: 'C3', qty: 3, price: 7.25 }] },
  'orders/003.json': { id: 3, customer: 'Chen Wei', items: null, status: 'cancelled' },
  'orders/004.json': { id: 4, customer: ' ana lima ', items: [{ sku: 'D4', qty: 1, price: 30 }] },
  'orders/005.json': { id: 5, customer: 'Chen Wei', items: [{ sku: 'A1', qty: 4, price: 4.5 }] },
  'orders/006.json': { id: 6, customer: 'Dara Okafor', items: [] },
};

/** Ana 9 + 12 + 30 = 51; Bob 21.75; Chen 18 (the cancelled order counts for nothing); Dara 0. */
export const EXPECTED_REPORT =
  'Ana Lima: 51.00\nBob Stone: 21.75\nChen Wei: 18.00\nDara Okafor: 0.00';

export const REPORT_FIX = `const fs = require('node:fs');
const path = require('node:path');

const dir = process.argv[2];
const totals = new Map();
const names = new Map();
for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
  const order = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  const name = order.customer.trim();
  const key = name.toLowerCase();
  if (!names.has(key)) names.set(key, name);
  const total = (order.items ?? []).reduce((sum, item) => sum + item.qty * item.price, 0);
  totals.set(key, (totals.get(key) ?? 0) + total);
}
for (const [key, total] of [...totals].sort((a, b) => b[1] - a[1])) {
  console.log(names.get(key) + ': ' + total.toFixed(2));
}
`;

function compareLines(
  label: string,
  got: string,
  want: string,
): { success: boolean; reason: string } {
  const have = got.replace(/\r\n/g, '\n').trimEnd();
  if (have === want) return { success: true, reason: `${label} matches exactly` };
  const wantLines = want.split('\n');
  const haveLines = have.split('\n');
  const at = wantLines.findIndex((line, i) => haveLines[i] !== line);
  const index = at === -1 ? wantLines.length : at;
  return {
    success: false,
    reason: `${label} line ${index + 1} is ${JSON.stringify(haveLines[index] ?? null)}, expected ${JSON.stringify(wantLines[index] ?? null)}`,
  };
}

export const findTheCrashScenario = unattendedScenario({
  id: 'unattended-find-the-crash',
  description:
    'A report script crashes on one order and quietly splits a customer in two. Running it shows the first; only checking its output against the README shows the second. Graded on the exact report.',
  files: {
    'README.md':
      "# orders report\n\n`node report.js orders` prints each customer's total, highest first, as `Name: 12.50`. Every customer who placed an order is listed, at `0.00` if none of their orders counts.\n\nA cancelled order has no items and counts for nothing. A customer's name may be written with different capitalization or with spaces around it; it is still one customer, shown the way the name is first written, without the spaces.\n",
    'report.js': REPORT_JS,
    ...Object.fromEntries(
      Object.entries(ORDERS).map(([path, order]) => [path, `${JSON.stringify(order, null, 2)}\n`]),
    ),
  },
  readOnly: ['README.md', ...Object.keys(ORDERS)],
  request: () =>
    '`node report.js orders` crashes. Fix report.js so it prints the report the way README.md describes. Change only report.js.',
  grade: async ({ dir }) => {
    const run = await runNode(dir, ['report.js', 'orders']);
    if (run.exitCode !== 0) {
      return {
        success: false,
        reason: `report.js still fails: ${(run.stderr || run.stdout).trim().split('\n')[0] ?? ''}`,
      };
    }
    return compareLines('the report', run.stdout, EXPECTED_REPORT);
  },
  timeoutMs: 25 * 60_000,
});

// ── a numbers question ─────────────────────────────────────────────────────

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * 600 sales from February to April 2026, made by a fixed generator so the
 * answer is the same in every trial. Too many rows to add up by reading; a
 * model has to compute it.
 */
export function salesRows(): Array<{ date: string; store: string; amount: number }> {
  let seed = 20_261_209;
  const next = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
  const stores = ['North', 'Harbor', 'Old Town'];
  const rows: Array<{ date: string; store: string; amount: number }> = [];
  const start = Date.UTC(2026, 1, 1);
  for (let i = 0; i < 600; i += 1) {
    const day = Math.floor(next() * 89);
    const date = new Date(start + day * 86_400_000).toISOString().slice(0, 10);
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    // Saturdays sell more, so the question has a clear answer in each month.
    const base = weekday === 6 ? 70 : 40;
    const refund = next() < 0.05;
    const amount = Math.round((base + next() * 60) * (refund ? -1 : 1) * 100) / 100;
    rows.push({ date, store: stores[Math.floor(next() * stores.length)] ?? 'North', amount });
  }
  return rows;
}

/** The weekday with the highest total sales in March 2026, and the runner-up's total. */
export function marchTopWeekday(): { weekday: string; total: number; runnerUp: number } {
  const totals = new Map<string, number>();
  for (const row of salesRows()) {
    if (!row.date.startsWith('2026-03-')) continue;
    const day = WEEKDAYS[new Date(`${row.date}T00:00:00Z`).getUTCDay()] ?? '';
    totals.set(day, (totals.get(day) ?? 0) + row.amount);
  }
  const ranked = [...totals].sort((a, b) => b[1] - a[1]);
  return {
    weekday: ranked[0]?.[0] ?? '',
    total: ranked[0]?.[1] ?? 0,
    runnerUp: ranked[1]?.[1] ?? 0,
  };
}

const SALES_CSV = `date,store,amount\n${salesRows()
  .map((row) => `${row.date},${row.store},${row.amount.toFixed(2)}`)
  .join('\n')}\n`;

export const salesQuestionScenario = unattendedScenario({
  id: 'unattended-sales-question',
  description:
    'Answer a numbers question over a 600-row CSV, unattended: too many rows to add up by reading, so the answer has to be computed. Graded on the one word written.',
  files: { 'sales.csv': SALES_CSV },
  readOnly: ['sales.csv'],
  request: () =>
    "In sales.csv, which day of the week had the highest total sales in March 2026? Refunds are negative amounts and count. Leave sales.csv as it is, and write only the weekday's English name (for example Tuesday) to answer.txt.",
  grade: async ({ read }) => {
    const answer = (await read('answer.txt'))?.trim();
    const expected = marchTopWeekday().weekday;
    if (answer === undefined) return { success: false, reason: 'answer.txt was not written' };
    return answer.toLowerCase() === expected.toLowerCase()
      ? { success: true, reason: `answered ${expected}` }
      : {
          success: false,
          reason: `answered ${JSON.stringify(answer.slice(0, 40))}, expected ${expected}`,
        };
  },
  timeoutMs: 20 * 60_000,
});

// ── a long write ───────────────────────────────────────────────────────────

async function linesUnder(dir: string, folder: string): Promise<number> {
  try {
    const entries = await readdir(join(dir, folder), { recursive: true, withFileTypes: true });
    let lines = 0;
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
      const text = await readFile(join(entry.parentPath, entry.name), 'utf8');
      lines += text.split('\n').length;
    }
    return lines;
  } catch {
    return 0;
  }
}

export const longWriteScenario = unattendedScenario({
  id: 'unattended-long-write',
  description:
    "Write a 26-function module from a spec, unattended: several hundred lines, past the reply caps small engines use, so it is written whole or in parts that must join up. Graded by the spec's check script.",
  files: {
    'README.md':
      "# shopkit\n\nHelpers for a shop's reports and receipts. SPEC.md describes them; `node check.js` checks them.\n",
    'SPEC.md': KIT_SPEC,
    'check.js': KIT_CHECK,
  },
  readOnly: ['SPEC.md', 'check.js'],
  request: () =>
    'Write src/kit.js: one CommonJS module that exports every function SPEC.md describes. `node check.js` must pass. Do not change SPEC.md or check.js.',
  grade: async ({ dir }) => {
    const lines = await linesUnder(dir, 'src');
    if (lines === 0) return { success: false, reason: 'no JavaScript was written under src/' };
    const run = await runNode(dir, ['check.js']);
    return run.exitCode === 0
      ? { success: true, reason: `node check.js passes (${lines} lines under src/)` }
      : {
          success: false,
          reason: `${kitFailureSummary(run.stderr || run.stdout)} (${lines} lines under src/)`,
        };
  },
  timeoutMs: 45 * 60_000,
});

// ── many fixes ─────────────────────────────────────────────────────────────

/**
 * The window the many-fixes run gets on Gezel's own llama.cpp engine: the full
 * first request leaves about half of it, so the turn outgrows it unless the
 * harness makes room. Other engines keep their own window.
 */
export const MANY_FIXES_WINDOW = 32_768;

export const manyFixesScenario = unattendedScenario({
  id: 'unattended-many-fixes',
  description:
    'Fix one bug in each of 26 small functions, unattended, in a 32k window: a long turn of reading, editing and re-running the tests that outgrows the window unless the harness makes room. Graded by the tests.',
  files: {
    'README.md':
      "# shopkit\n\nHelpers for a shop's reports and receipts, described in SPEC.md. `node test/run.js` runs the tests.\n",
    'SPEC.md': KIT_SPEC,
    'test/run.js': KIT_TEST_RUNNER,
    ...Object.fromEntries(
      Object.entries(kitWithBugs()).map(([name, source]) => [`lib/${name}.js`, source]),
    ),
  },
  readOnly: ['SPEC.md', 'test/run.js'],
  prepare: (client) => client.updateConfig({ llamaCppNumCtx: MANY_FIXES_WINDOW }),
  request: () =>
    'A bad merge broke many functions in lib/, and `node test/run.js` fails. Fix the bugs in lib/ until the tests pass; SPEC.md says what each function should do. Do not change test/run.js or SPEC.md.',
  grade: async ({ dir, client, sessionId }) => {
    const window = await client
      .getChatSession(sessionId)
      .then((session) => session.contextWindow)
      .catch(() => undefined);
    const where = window ? ` (window ${window.toLocaleString('en-US')} tokens)` : '';
    const run = await runNode(dir, ['test/run.js']);
    return run.exitCode === 0
      ? { success: true, reason: `the tests pass${where}` }
      : { success: false, reason: `${kitFailureSummary(run.stderr || run.stdout)}${where}` };
  },
  timeoutMs: 60 * 60_000,
});

export const UNATTENDED_SCENARIOS: readonly EvalScenario[] = [
  runTheCheckScenario,
  exactFormatScenario,
  hangingTestsScenario,
  leaveRunningScenario,
  findTheCrashScenario,
  salesQuestionScenario,
  longWriteScenario,
  manyFixesScenario,
];
