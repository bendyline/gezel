import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  type CraftbookContract,
  type CraftbookDoc,
  CraftbookDocSchema,
  type CraftbookTestSpec,
  DeliverableKindSchema,
  interpolateContextDeep,
  parseCraftbookTestSpec,
  renderTaskContractBlock,
} from '@bendyline/gezel';
import {
  type OutcomeProof,
  type ProofFile,
  checkOutcomeProof,
  gradeAnswer,
  launchContext,
} from '../craftbooks/outcome-proof.ts';
import { repoRoot } from '../native-bin.ts';
import { assertKnownFlags, parseArgs } from './args.ts';

/**
 * Write a craftbook's test as a real job with a checkable answer, for books
 * whose test only asked for the files to exist.
 *
 *   pnpm exec tsx evals/src/bin/draft-craftbook-tests.ts \
 *     --books invoice-run,forecast-model --contracts ../gilde/tools/contract-drafts \
 *     --out evals/runs/craftbook-tests-2026-12-22
 *
 * The model reads the book's purpose and its contract, never its steps, so the
 * test asks for the result and any way of working can pass it. Each draft
 * brings its own evidence (outcome-proof.ts): two differently worded complete
 * answers that must pass the test and the contract, and realistic mistakes
 * that must fail. Then another model, given only what a run would see, does
 * the job blind. An answer the test or contract rejects goes back to the
 * author with the reasons, to widen the check or confirm the answer is wrong.
 *
 * `--solve-only` skips the drafting and grades each book's released test and
 * contract against blind answers, which shows gates that reject good work.
 * `--regrade <folder>` grades the answers a solve run saved again, with no
 * model call, after a contract or a test changed. `--tests <folder>` uses the
 * drafted tests in that folder in place of the released ones for either.
 */
const FLAGS = [
  'books',
  'contracts',
  'tests',
  'regrade',
  'catalog',
  'out',
  'model',
  'effort',
  'solver',
  'concurrency',
  'force',
  'solve-only',
  'no-solve',
  'print-prompt',
  'cli',
] as const;

const MAX_REPAIRS = 4;
/** Blind answers per test: one to find narrow checks, one to confirm the repair. */
const MAX_SOLVES = 2;
const CALL_TIMEOUT_MS = 15 * 60_000;
const MIN_MISTAKES = 5;

const CHECKS = `Check kinds (every one names its "file"; add "artifact": true when the file is in the artifacts drawer):
- contains { file, pattern, flags?, label }: the text matches a JavaScript regex.
- notContains { file, pattern, flags?, label }: the text never matches it.
- htmlBodyText { file, label, pattern, flags?, forbid? }: the same, over the visible text of an HTML page.
- markdownTableCell { file, rowPattern, columnPattern, valuePattern, textAlternative?, label }: in a Markdown or HTML table, the cell where the row and column meet matches; rows and columns may be swapped; textAlternative accepts the same fact in prose.
- jsonPathEquals { file, path, value, label? }: one JSON value.
- jsonRowsMatch { file, rowsProperty?, key, rows }: a JSON array holds exactly these records by string id; only the fields you list are compared.
- csvRowsMatch { file, columns, rows }: a CSV has exactly this header and these rows, in any order.
- csvShape { file, requiredColumns?, minRows?, allowedValues? }: a CSV's columns and size.
- markdownChecklist { file, items }: the task-list rows are exactly these.
- valuesSubsetOf { file, pattern, sourceFiles, label? }: every value the pattern's one capture group finds also appears in a source file.
- nodeScriptPasses { script, timeoutMs?, requiredOutput? }: a grader script you supply runs with plain Node 24 (no packages, no network) in a copy of the project and exits 0. Put the script in "files" with "surface": "harness".
- sourceParses { file }, jsParses { file }, htmlLint { file }: code or a page is well formed.
- fileCount { ext: [..], min, dir?, verifyImageBytes? }: enough files of a type.
- binaryDocument { file, minBytes? }: a .pptx, .docx, .pdf, .xlsx, .gif, .mp4 or audio file is a real one, not text under that name.
- minBytes { file, bytes }.`;

const RULES = `You write the test for one Gezel craftbook. Gezel is a desktop app where a person asks a team of AI workers, often small models running on their own computer, to do a job. A craftbook is one kind of job. Its contract says what the finished work must be. The test hands a run one small, concrete instance of that job and decides from the finished files alone whether the work is right.

The request ("prompt")
1. It is what a real person would type: one to four sentences, plain and specific, in their own voice. It says what they want, what it is for, and where their material is. It never names steps, roles, notes, gates, checks or a "craftbook", and it never lists the traps. Name an output file only when a person would.
2. When a grader script or a check depends on an exact name (an exported function, a CSV column, a file name the contract does not give), the request or a supplied file states it. A run sees the request, the supplied files and the contract, and nothing else.

The supplied files ("files")
3. Two to five short files, under 9,000 characters together, holding everything the job needs with no web access, no accounts and no installs. Invent the people, places, companies and numbers; use example.com addresses. Make them read like real material (an email, notes, an export, source code), not like a specification of the test.
4. Build in at least two things a careless worker gets wrong: an old value and the note that replaces it, two similar names, a total that has to be worked out, a row that must be left out, a fact that is missing and must be reported as missing rather than guessed. The files settle every one of them, so there is a single right answer.
5. Code books get a small dependency-free project that Node runs directly, and a grader script that imports the finished code and checks what it does, including the edge cases the supplied files settle. The script says nothing on success and exits non-zero with a clear message on failure. Never require a package install, a container, a database server or a network call.

The checks ("deliverables")
6. Grade only files the contract declares, at the contract's paths, or files your request asks for by name. Write the working folder as {{task.dir}}, never {{workPath}}. Every primary deliverable gets graded.
7. Four to nine checks that separate right from wrong on this job's facts. Skip what the contract already checks (that the file exists, its headings, its length).
8. A check must accept every correct answer, however it is worded or laid out. Cover the variants: dates ("March 3", "3 March 2026", "2026-03-03", "3/3/26"), money ("$1,240", "1240.00", "USD 1,240"), contractions, curly quotes, bold markers, a table cell instead of a sentence, either order of two facts, straightforward synonyms. Prefer the structured kinds (a table cell, CSV rows, JSON values, a script) to a long regex. Keep each regex to one fact.
9. A correct answer may mention an old or wrong value to explain why it is not used. Check that the right value is given for the thing, and forbid a wrong one only where no good answer could contain it.
10. Images, audio and video cannot be judged for content here. Check that the real file exists (fileCount with verifyImageBytes, or binaryDocument) and put the facts to check on the text deliverables beside it.

The evidence ("answers", "mistakes")
11. "answers" holds two complete sets of deliverables, each what a strong worker would hand over: every file the contract declares, finished and natural. Write the second as a different person would: other wording, other layout, other date and money formats. Leave "content" out for a binary file. Never write an answer to suit the checks; change the check instead.
12. "mistakes" holds five to eight edits to the first answer, each a slip a weaker model would really make (takes the old value, drops a row, adds up wrong, invents the missing fact). Each "find" is text copied exactly from the first answer. Each edit alone must fail the checks.

The advisory rubric ("axes") is two to four yes-or-no questions a reader can answer from the deliverable about how good it is for this person. American English throughout.

${CHECKS}`;

const file = {
  type: 'object',
  properties: {
    path: { type: 'string' },
    artifact: { type: 'boolean' },
    content: { type: 'string' },
  },
  required: ['path'],
  additionalProperties: false,
};

const DRAFT_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'The job in a few words, as the person would call it' },
    objective: { type: 'string', description: 'One sentence: what a right answer gets right' },
    prompt: { type: 'string' },
    files: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
          surface: { type: 'string', enum: ['workspace', 'artifact', 'harness'] },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
    },
    params: {
      type: 'object',
      description: "Values for the book's launch parameters, only where its defaults do not fit",
      additionalProperties: { type: 'string' },
    },
    keepMocks: { type: 'boolean' },
    deliverables: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          artifact: { type: 'boolean' },
          kind: { type: 'string', enum: DeliverableKindSchema.options },
          checks: { type: 'array', items: { type: 'object' } },
        },
        required: ['path', 'kind', 'checks'],
        additionalProperties: false,
      },
    },
    changedFiles: {
      type: 'array',
      description:
        'Supplied workspace files the job is meant to change; the rest must stay as they were',
      items: { type: 'string' },
    },
    axes: {
      type: 'array',
      items: {
        type: 'object',
        properties: { name: { type: 'string' }, description: { type: 'string' } },
        required: ['name', 'description'],
        additionalProperties: false,
      },
    },
    answers: { type: 'array', items: { type: 'array', items: file } },
    mistakes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          note: { type: 'string' },
          path: { type: 'string' },
          artifact: { type: 'boolean' },
          find: { type: 'string' },
          replace: { type: 'string' },
        },
        required: ['note', 'path', 'find', 'replace'],
        additionalProperties: false,
      },
    },
    notes: { type: 'string', description: 'At most 60 words for the person reviewing the test' },
  },
  required: [
    'title',
    'objective',
    'prompt',
    'files',
    'keepMocks',
    'deliverables',
    'changedFiles',
    'axes',
    'answers',
    'mistakes',
    'notes',
  ],
  additionalProperties: false,
};

interface Draft {
  title: string;
  objective: string;
  prompt: string;
  files: { path: string; content: string; surface?: 'workspace' | 'artifact' | 'harness' }[];
  params?: Record<string, string>;
  keepMocks: boolean;
  deliverables: { path: string; artifact?: boolean; kind: string; checks: object[] }[];
  changedFiles: string[];
  axes: { name: string; description: string }[];
  answers: ProofFile[][];
  mistakes: OutcomeProof['mistakes'];
  notes: string;
}

const SOLVE_SCHEMA = {
  type: 'object',
  properties: {
    files: { type: 'array', items: file },
    unclear: {
      type: 'string',
      description: 'Anything the request or contract left you guessing at',
    },
  },
  required: ['files', 'unclear'],
  additionalProperties: false,
};

interface Book {
  id: string;
  version: string;
  doc: CraftbookDoc;
  test: CraftbookTestSpec;
}

const LEFT_OUT = new Set(['source/craftbook-eval-brief.md', 'source/brief.md']);

const purpose = (doc: CraftbookDoc) =>
  (doc.description ?? doc.name).split(/\n\n(?:A gallery craftbook|Phases:)/, 1)[0]!.trim();

export function draftPrompt(book: Book): string {
  const { doc, test } = book;
  const existing = test.setup.files.filter((f) => !LEFT_OUT.has(f.path));
  const mocks = test.mocks.length
    ? `Simulated services the current test runs, which you may keep with "keepMocks": true only when the finished files depend on them:\n${JSON.stringify({ mocks: test.mocks, expected: test.success.mocks }, null, 1).slice(0, 6000)}`
    : 'There are no simulated services; "keepMocks" is false.';
  return [
    RULES,
    `## The craftbook\n${doc.name} (${doc.id})\n${purpose(doc)}`,
    `Launch parameters and defaults:\n${JSON.stringify(doc.paramSchema?.properties ?? {}, null, 1)}`,
    `## Its contract\n${JSON.stringify(doc.contract, null, 1)}`,
    existing.length
      ? `## Files the current test supplies\nKeep, change or replace them. Keep them when they already make a real job.\n${existing
          .map((f) => `### ${f.path}\n${f.content ? f.content.slice(0, 8000) : '(binary)'}`)
          .join('\n\n')}`
      : '',
    mocks,
    'Return the test as JSON in the given shape.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

const RUBRIC_KINDS: [RegExp, CraftbookTestSpec['rubric']['artifact']['kind']][] = [
  [/\.html?$/i, 'html'],
  [/\.md$/i, 'markdown'],
  [/\.json$/i, 'json'],
  [/\.ya?ml$/i, 'yaml'],
  [/\.tsx?$/i, 'typescript'],
];

/** The parts of a test that are the same for every book are set here, not drafted. */
export function assembleTest(book: Book, draft: Draft): unknown {
  const { test: old } = book;
  const judged =
    draft.deliverables.find((d) => RUBRIC_KINDS.some(([re]) => re.test(d.path))) ??
    draft.deliverables[0]!;
  const changed = new Set(draft.changedFiles);
  const produced = new Set(draft.deliverables.filter((d) => !d.artifact).map((d) => d.path));
  const unchanged = draft.files
    .filter((f) => (f.surface ?? 'workspace') === 'workspace')
    .map((f) => f.path)
    .filter((path) => !changed.has(path) && !produced.has(path));
  return {
    schemaVersion: 1,
    mode: 'workflow',
    title: draft.title,
    objective: draft.objective,
    tags: old.tags,
    prompt: draft.prompt,
    setup: {
      projectName: draft.title,
      managedWorkspaceWritePolicy: 'allow',
      worker: {
        name: 'Robin',
        role: 'Workflow Operator',
        about: 'Does the requested work from the supplied project files and finishes it.',
      },
      files: draft.files,
      ...(draft.params && Object.keys(draft.params).length
        ? { craftbookParams: draft.params }
        : {}),
    },
    mocks: draft.keepMocks ? old.mocks : [],
    success: {
      summary: draft.objective,
      deliverables: draft.deliverables,
      ...(draft.keepMocks && old.success.mocks ? { mocks: old.success.mocks } : {}),
      taskGraph: { requireCraftbookTask: true, requireTerminalStep: true },
      ...(unchanged.length ? { unchangedFixtures: unchanged } : {}),
    },
    rubric: {
      artifact: {
        path: judged.path,
        kind: RUBRIC_KINDS.find(([re]) => re.test(judged.path))?.[1] ?? 'text',
      },
      axes: draft.axes,
    },
    qualityFocus: [draft.objective],
  };
}

/** Files a book's steps write for themselves. A request that names one asks for the recipe. */
function processFiles(doc: CraftbookDoc): string[] {
  const declared = JSON.stringify(doc.contract?.deliverables ?? []);
  const files = new Set<string>();
  for (const step of doc.steps) {
    const gate = step.gate && 'checks' in step.gate ? (step.gate.checks ?? []) : [];
    for (const path of [
      step.advanceWhen?.file,
      ...gate.map((check) => ('file' in check ? check.file : undefined)),
    ]) {
      const name = path?.split('/').pop();
      if (name && !name.includes('{{') && !declared.includes(name)) files.add(name);
    }
  }
  return [...files];
}

export function requestProblems(doc: CraftbookDoc, draft: Draft): string[] {
  const problems: string[] = [];
  const prompt = draft.prompt.toLowerCase();
  const supplied = new Set(draft.files.map((f) => f.path.split('/').pop()?.toLowerCase()));
  for (const name of processFiles(doc)) {
    if (prompt.includes(name.toLowerCase()) && !supplied.has(name.toLowerCase())) {
      problems.push(`the request names ${name}, a working file of the recipe`);
    }
  }
  if (
    /\b(?:craftbook|quality gates?|terminal step|workflow steps?|deliverables?)\b/i.test(prompt)
  ) {
    problems.push('the request uses workflow words a person would not');
  }
  if (draft.prompt.length > 900) problems.push('the request is longer than a person would type');
  const size = draft.files
    .filter((f) => f.surface !== 'harness')
    .reduce((n, f) => n + f.content.length, 0);
  if (size > 12_000) problems.push(`the supplied files hold ${size} characters; keep to 9,000`);
  if (draft.answers.length < 2) problems.push('give two complete answers');
  if (draft.mistakes.length < MIN_MISTAKES) {
    problems.push(`give at least ${MIN_MISTAKES} mistakes`);
  }
  const checks = draft.deliverables.flatMap((d) => d.checks);
  if (checks.length < 3) problems.push('give at least four checks on the facts of this job');
  return problems;
}

interface CallOptions {
  cli: string;
  model: string;
  effort: string;
  schema: object;
}

async function callOnce<T>(prompt: string, opts: CallOptions): Promise<{ out: T; cost: number }> {
  return new Promise((done, reject) => {
    const args = ['-p', '--model', opts.model, '--effort', opts.effort, '--output-format', 'json'];
    args.push('--json-schema', JSON.stringify(opts.schema), '--tools', '');
    const child = spawn(opts.cli, args, { cwd: tmpdir(), stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d;
    });
    child.stderr.on('data', (d) => {
      stderr += d;
    });
    const timer = setTimeout(() => child.kill('SIGTERM'), CALL_TIMEOUT_MS);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        const outer = JSON.parse(stdout);
        if (outer.is_error) throw new Error(String(outer.result).slice(0, 300));
        const out = outer.structured_output ?? JSON.parse(outer.result);
        done({ out: out as T, cost: outer.total_cost_usd ?? 0 });
      } catch (err) {
        reject(
          new Error(`model call exited ${code}: ${(err as Error).message} ${stderr.slice(0, 300)}`),
        );
      }
    });
    child.stdin.end(prompt);
  });
}

const OFFLINE =
  /Can't reach the API|ENOTFOUND|ECONNRESET|ETIMEDOUT|overloaded|rate limit|\b(?:429|5\d\d)\b/i;
const RETRY_WAITS_S = [15, 60, 180, 300];

/** A dropped connection waits instead of failing: otherwise an outage empties the queue in seconds. */
async function callModel<T>(prompt: string, opts: CallOptions): Promise<{ out: T; cost: number }> {
  for (const wait of RETRY_WAITS_S) {
    try {
      return await callOnce<T>(prompt, opts);
    } catch (err) {
      if (!OFFLINE.test((err as Error).message)) throw err;
      await sleep(wait * 1000);
    }
  }
  return callOnce<T>(prompt, opts);
}

/** What a run sees of the job, for a model that can only answer with files. */
export function solvePrompt(doc: CraftbookDoc, test: CraftbookTestSpec): string {
  const context = launchContext(doc, test);
  const files = test.setup.files.filter((f) => f.surface !== 'harness' && f.modelInput !== false);
  return [
    'Do this job for the person asking. You cannot run tools: answer with the finished files. Leave "content" out for a file that has to be binary (an image, audio, .docx, .pptx, .pdf), and write its text source when the contract names one. A file goes in the project folder, unless the contract marks it "(artifacts drawer)"; then set "artifact": true. When the job changes a supplied file, return the whole changed file.',
    `## Request\n${interpolateContextDeep(test.prompt, context)}`,
    doc.contract ? renderTaskContractBlock(interpolateContextDeep(doc.contract, context)) : '',
    `## Project files\n${files
      .map(
        (f) =>
          `### ${f.path}${f.surface === 'artifact' ? ' (artifacts drawer)' : ''}\n${f.content || '(binary file)'}`,
      )
      .join('\n\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

interface Solve {
  files: ProofFile[];
  unclear: string;
  failures: { test: string[]; contract: string[] };
}

async function solve(book: Book, test: CraftbookTestSpec, opts: Options): Promise<[Solve, number]> {
  const { out, cost } = await callModel<{ files: ProofFile[]; unclear: string }>(
    solvePrompt(book.doc, test),
    { cli: opts.cli, model: opts.solver, effort: 'medium', schema: SOLVE_SCHEMA },
  );
  const failures = await gradeAnswer(book.doc, test, out.files, book.version);
  return [{ ...out, failures }, cost];
}

interface Options {
  catalog: string;
  contracts: string | null;
  tests: string | null;
  out: string;
  cli: string;
  model: string;
  effort: string;
  solver: string;
  force: boolean;
  noSolve: boolean;
}

const compareVersions = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

export async function loadBook(id: string, opts: Options): Promise<Book> {
  const dir = join(opts.catalog, 'craftbook-templates', id.slice(0, 2), id);
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const yanked = new Set<string>(manifest.yankedVersions ?? []);
  const version = readdirSync(join(dir, 'versions'))
    .filter((v) => !yanked.has(v) && existsSync(join(dir, 'versions', v, 'craftbook.json')))
    .sort(compareVersions)
    .at(-1)!;
  const read = (name: string) =>
    JSON.parse(readFileSync(join(dir, 'versions', version, name), 'utf8'));
  const doc = CraftbookDocSchema.parse(read('craftbook.json'));
  const drafted = opts.contracts && join(opts.contracts, `${id}.json`);
  if (drafted && existsSync(drafted)) {
    doc.contract = JSON.parse(readFileSync(drafted, 'utf8')).contract as CraftbookContract;
  }
  const draftedTest = opts.tests && join(opts.tests, `${id}.json`);
  const test = parseCraftbookTestSpec(
    draftedTest && existsSync(draftedTest)
      ? JSON.parse(readFileSync(draftedTest, 'utf8')).test
      : read('test.json'),
    { mode: 'tolerant' },
  );
  if (!test.ok) throw new Error(`test.json does not parse: ${test.errors[0]}`);
  return { id, version, doc, test: test.spec };
}

async function solveReleased(book: Book, opts: Options) {
  const [solved, cost] = await solve(book, book.test, opts);
  writeFileSync(
    join(opts.out, `${book.id}.json`),
    `${JSON.stringify({ id: book.id, version: book.version, solver: opts.solver, ...solved, cost }, null, 2)}\n`,
  );
  const rejected = solved.failures.contract.length;
  return {
    id: book.id,
    status: rejected ? 'contract-rejects' : solved.failures.test.length ? 'test-rejects' : 'clean',
    cost,
    failures: solved.failures,
  };
}

/** Grade saved blind answers again; free, so it can follow every edit. */
async function regrade(folder: string, books: string[], opts: Options) {
  const ids = readdirSync(folder)
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -'.json'.length))
    .filter((id) => !books.length || books.includes(id));
  const rows = [];
  for (const id of ids) {
    const saved = JSON.parse(readFileSync(join(folder, `${id}.json`), 'utf8'));
    if (!saved.files) continue;
    const book = await loadBook(id, opts);
    rows.push({ id, ...(await gradeAnswer(book.doc, book.test, saved.files, book.version)) });
  }
  const rejected = rows.filter((row) => row.test.length || row.contract.length);
  console.log(
    `${rows.length} answers; ${rows.length - rejected.length} pass both; ` +
      `${rows.filter((row) => row.contract.length).length} rejected by the contract; ` +
      `${rows.filter((row) => row.test.length).length} rejected by the test`,
  );
  for (const row of rejected) {
    console.log(`\n${row.id}`);
    for (const reason of rejections(row)) console.log(`  ${reason.split('\n')[0]}`);
  }
}

const rejections = (failures: Solve['failures']) => [
  ...failures.test,
  ...failures.contract.map((f) => `contract ${f}`),
];

async function draftTest(book: Book, opts: Options) {
  if (!book.doc.contract) return { id: book.id, status: 'no-contract', cost: 0 };
  const base = draftPrompt(book);
  let prompt = base;
  let cost = 0;
  let solved: Solve | null = null;
  let solves = 0;
  const history: string[][] = [];
  for (let turn = 0; ; turn += 1) {
    const drafted = await callModel<Draft>(prompt, { ...opts, schema: DRAFT_SCHEMA });
    cost += drafted.cost;
    const draft = drafted.out;
    const test = assembleTest(book, draft);
    const proof = { answers: draft.answers, mistakes: draft.mistakes };
    const report = await checkOutcomeProof(book.doc, test, proof, book.version);
    const problems = [...requestProblems(book.doc, draft), ...report.problems];
    if (!problems.length && !opts.noSolve && solves < MAX_SOLVES) {
      const ready = test as CraftbookTestSpec;
      const regraded = solved && (await gradeAnswer(book.doc, ready, solved.files, book.version));
      if (solved && regraded && !rejections(regraded).length) {
        solved.failures = regraded;
      } else {
        const [fresh, spent] = await solve(book, ready, opts);
        cost += spent;
        solves += 1;
        solved = fresh;
      }
      const rejected = rejections(solved.failures);
      if (rejected.length && turn < MAX_REPAIRS) {
        history.push(rejected);
        prompt = [
          base,
          `## Your test\n${JSON.stringify(draft, null, 1)}`,
          `## An independent answer\nAnother worker, given only the request, the supplied files and the contract, handed over:\n${JSON.stringify(solved.files, null, 1).slice(0, 30_000)}\nIt said this was unclear: ${solved.unclear || 'nothing'}`,
          `Your test or the contract rejected it:\n${rejected.map((f) => `- ${f}`).join('\n')}`,
          'For each rejection decide whether that answer is right. Where it is right, widen the check so it passes. Where the worker could not have known what the check wants, state it in the request or a supplied file, or drop the check. Where the answer is plainly wrong, leave the check alone. You cannot change the contract. Return the whole test again in the same shape, and say in "notes" what you decided about each.',
        ].join('\n\n');
        continue;
      }
    }
    if (!problems.length || turn >= MAX_REPAIRS) {
      const record = {
        id: book.id,
        fromVersion: book.version,
        test,
        proof,
        drafted: {
          model: opts.model,
          at: new Date().toISOString(),
          repairs: turn,
          notes: draft.notes,
          history,
          ...(solved ? { solver: opts.solver, solved } : {}),
          ...(problems.length ? { problems } : {}),
        },
      };
      writeFileSync(join(opts.out, `${book.id}.json`), `${JSON.stringify(record, null, 2)}\n`);
      const open = solved ? rejections(solved.failures) : [];
      return {
        id: book.id,
        status: problems.length ? 'needs-work' : open.length ? 'blind-answer-fails' : 'proved',
        repairs: turn,
        cost,
        ...(problems.length ? { problems } : {}),
        ...(open.length ? { open } : {}),
      };
    }
    history.push(problems);
    prompt = [
      base,
      `## Your previous draft\n${JSON.stringify(draft, null, 1)}`,
      `It has these problems:\n${problems.map((p) => `- ${p}`).join('\n')}`,
      'Return the whole test again, corrected, in the same shape. Fix the check rather than bending an answer to fit it.',
    ].join('\n\n');
  }
}

async function main() {
  const { flags: args } = parseArgs(process.argv.slice(2));
  assertKnownFlags(args, FLAGS);
  const text = (name: string, fallback: string) =>
    typeof args[name] === 'string' ? (args[name] as string) : fallback;
  const books = text('books', '').split(',').filter(Boolean);
  if (!books.length && !args.regrade) throw new Error('Name the books: --books <id,id>');
  const opts: Options = {
    catalog: resolve(text('catalog', join(repoRoot(), '../gilde/data'))),
    contracts: args.contracts ? resolve(text('contracts', '')) : null,
    tests: args.tests ? resolve(text('tests', '')) : null,
    out: resolve(text('out', join(repoRoot(), 'evals/runs/craftbook-tests'))),
    cli: text('cli', 'claude'),
    model: text('model', 'claude-opus-5-6'),
    effort: text('effort', 'medium'),
    solver: text('solver', 'claude-sonnet-5-6'),
    force: Boolean(args.force),
    noSolve: Boolean(args['no-solve']),
  };
  if (args.regrade) {
    await regrade(resolve(text('regrade', '')), books, opts);
    return;
  }
  if (args['print-prompt']) {
    process.stdout.write(`${draftPrompt(await loadBook(books[0]!, opts))}\n`);
    return;
  }
  mkdirSync(opts.out, { recursive: true });
  const queue = books.filter((id) => opts.force || !existsSync(join(opts.out, `${id}.json`)));
  const results: { id: string; status: string; cost: number }[] = [];
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      try {
        const book = await loadBook(id, opts);
        const result = args['solve-only']
          ? await solveReleased(book, opts)
          : await draftTest(book, opts);
        results.push(result);
        console.error(`${result.status.padEnd(20)} ${id}`);
      } catch (err) {
        results.push({ id, status: 'error', cost: 0 });
        console.error(`error                ${id}: ${(err as Error).message}`);
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, Number(text('concurrency', '4'))) }, () => worker()),
  );
  const cost = results.reduce((n, r) => n + r.cost, 0);
  console.log(JSON.stringify({ results, cost: Number(cost.toFixed(2)) }, null, 2));
}

if (process.argv[1]?.endsWith('draft-craftbook-tests.ts')) await main();
