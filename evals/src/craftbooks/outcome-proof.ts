import {
  type CraftbookDoc,
  type CraftbookTestSpec,
  contractGateChecks,
  craftbookParamDefaults,
  interpolateContextDeep,
  parseCraftbookTestSpec,
  resolveCraftbookParamDefaults,
} from '@bendyline/gezel';
import { toneMp3 } from '../fixtures/audio.ts';
import { minimalMediaFixture } from '../fixtures/media.ts';
import {
  minimalDocxFixture,
  minimalPdfFixture,
  minimalPngFixture,
  minimalPptxFixture,
} from '../mock/mock-server.ts';
import { evalSpecFromTestSpec } from './adapter.ts';
import { type CraftbookEvalWorkspace, evaluateCraftbookGateChecks } from './gates.ts';
import { probePlaceholder } from './placeholder-probe.ts';
import { contractDeclaresPath, contractScopedSpec, successChecksForSpec } from './scenario.ts';
import type { CraftbookEvalGateCheck, CraftbookEvalSpec } from './types.ts';

/**
 * Evidence that a craftbook test measures the result, kept beside the evals
 * and checked without a model: complete answers that must pass both the test
 * and the book's contract, and single edits to the first answer that must
 * each fail the test. A test nobody has seen pass or fail can accept an empty
 * file or reject good work, and a benchmark run is a slow way to find out.
 */
export interface OutcomeProof {
  craftbookId: string;
  version: string;
  /** Complete deliverables, each set worded and laid out differently. */
  answers: ProofFile[][];
  mistakes: ProofMistake[];
}

export interface ProofFile {
  path: string;
  artifact?: boolean;
  /** Text content; leave out for a binary file, which gets a small real one of its type. */
  content?: string;
  /** Length of a stand-in recording, for a test that measures the audio. */
  seconds?: number;
}

export interface ProofMistake {
  note: string;
  path: string;
  artifact?: boolean;
  find: string;
  replace: string;
}

export interface OutcomeProofReport {
  /** Everything wrong, phrased for the author of the test. */
  problems: string[];
  answers: { test: string[]; contract: string[] }[];
}

const TASK_DIR = 'tasks/1';

/** What the harness fills into a test once its task exists. */
const RUNTIME_TOKENS = ['task.dir', 'task.num', 'task.ref', 'task.projectId'];

/** Receipts of a live run. Offline there are none, so neither grader reads them. */
const LIVE_EVIDENCE = new Set(['commandEvidence', 'researchEvidence']);

/** Checks that run a program of the test's own, which takes seconds each. */
const RUNS_A_PROGRAM = new Set(['nodeScriptPasses', 'nodeRuns']);

export interface ProofOptions {
  /**
   * Leave out the test's own programs. They ship with the test and change with
   * it, so a routine replay only needs the checks gezel evaluates. The planted
   * mistakes of a test that has such programs are then not tried, since a
   * program may be what catches them.
   */
  skipPrograms?: boolean;
}

export function bytesFor(path: string, seconds = 30): Uint8Array | null {
  if (/\.mp3$/i.test(path)) return toneMp3(seconds);
  if (/\.pptx$/i.test(path)) return minimalPptxFixture();
  if (/\.docx$/i.test(path)) return minimalDocxFixture();
  if (/\.pdf$/i.test(path)) return minimalPdfFixture();
  if (/\.(?:png|jpe?g|webp)$/i.test(path)) return minimalPngFixture();
  try {
    return minimalMediaFixture(path);
  } catch {
    return null;
  }
}

/** Every token a launched task would fill in: the test's params, the book's defaults, the task's folder. */
export function launchContext(doc: CraftbookDoc, test: CraftbookTestSpec): Record<string, string> {
  const given = test.setup.craftbookParams ?? {};
  const runtime = {
    'task.dir': TASK_DIR,
    'task.num': '1',
    'task.ref': 'eval/1',
    'task.projectId': 'eval',
  };
  const defaults = craftbookParamDefaults(doc.paramSchema);
  return {
    ...interpolateContextDeep(
      { ...resolveCraftbookParamDefaults(defaults, given, {}), ...given },
      runtime,
    ),
    ...runtime,
  };
}

export function evalSpecFor(
  doc: CraftbookDoc,
  test: CraftbookTestSpec,
  version: string,
): CraftbookEvalSpec {
  return evalSpecFromTestSpec({
    craftbookId: doc.id ?? doc.name,
    version,
    spec: test,
    hasSpawn: false,
    hasImageStep: false,
    runsPackageCommands: false,
    stepPathTokens: [],
  });
}

const surfaceKey = (path: string, artifact?: boolean) =>
  `${artifact ? 'artifact' : 'workspace'}:${path.replace(/^\.?\/+/, '')}`;

/** The project as the grader would find it: the seeded files with an answer written over them. */
export function answeredWorkspace(
  test: CraftbookTestSpec,
  answer: readonly ProofFile[],
  context: Record<string, string>,
): CraftbookEvalWorkspace & { readBytes: (path: string) => Promise<Uint8Array | null> } {
  const text = new Map<string, string>();
  const bytes = new Map<string, Uint8Array>();
  const put = (path: string, artifact: boolean, content: string | Uint8Array) => {
    const key = surfaceKey(interpolateContextDeep(path, context), artifact);
    text.delete(key);
    if (typeof content === 'string') text.set(key, content);
    else bytes.set(key, content);
  };
  for (const file of test.setup.files) {
    const seeded: { content?: string; contentBase64?: string } = file;
    put(
      file.path,
      file.surface === 'artifact',
      seeded.contentBase64
        ? new Uint8Array(Buffer.from(seeded.contentBase64, 'base64'))
        : (seeded.content ?? ''),
    );
  }
  for (const file of answer) {
    const content = file.content ?? bytesFor(file.path, file.seconds);
    if (content !== null) put(file.path, file.artifact === true, content);
  }
  const read = (artifact: boolean) => async (path: string) =>
    text.get(surfaceKey(path, artifact)) ??
    (bytes.has(surfaceKey(path, artifact))
      ? Buffer.from(bytes.get(surfaceKey(path, artifact))!).toString('utf8')
      : null);
  const readBytes = (artifact: boolean) => async (path: string) => {
    const key = surfaceKey(path, artifact);
    const stored = text.get(key);
    return bytes.get(key) ?? (stored === undefined ? null : new TextEncoder().encode(stored));
  };
  const list = (surface: string) => async () =>
    [...text.keys(), ...bytes.keys()]
      .filter((key) => key.startsWith(`${surface}:`))
      .map((key) => key.slice(surface.length + 1));
  return {
    read: read(false),
    readArtifact: read(true),
    readBytes: readBytes(false),
    readArtifactBytes: readBytes(true),
    list: list('workspace'),
    listArtifacts: list('artifact'),
  };
}

/**
 * The checks a goal-only run of the book answers to. The harness's own scoping
 * drops the recipe's working files, so an older test that still names them is
 * read here the way a benchmark reads it.
 */
function testChecks(
  doc: CraftbookDoc,
  test: CraftbookTestSpec,
  version: string,
  context: Record<string, string>,
): CraftbookEvalGateCheck[] {
  const task = interpolateContextDeep(
    { craftbook: doc, num: 1, artifactDir: TASK_DIR },
    context,
  ) as unknown as Parameters<typeof contractScopedSpec>[1];
  const { spec } = contractScopedSpec(
    interpolateContextDeep(evalSpecFor(doc, test, version), context),
    task,
  );
  const { taskGraph: _task, taskNotes: _notes, ...success } = spec.success;
  return successChecksForSpec({ ...spec, success }).filter(
    (check) => !LIVE_EVIDENCE.has(check.kind),
  );
}

/** What each grader says about one answer: the test's checks, and the contract's enforced ones. */
export async function gradeAnswer(
  doc: CraftbookDoc,
  test: CraftbookTestSpec,
  answer: readonly ProofFile[],
  version = doc.version ?? '0.0.0',
  options: ProofOptions = {},
): Promise<{ test: string[]; contract: string[] }> {
  const context = launchContext(doc, test);
  const ws = answeredWorkspace(test, answer, context);
  const checks = testChecks(doc, test, version, context).filter(
    (check) => !options.skipPrograms || !RUNS_A_PROGRAM.has(check.kind),
  );
  const graded = await evaluateCraftbookGateChecks(checks, ws);
  const unchanged = (test.success.unchangedFixtures ?? []).filter((path) =>
    answer.some((f) => !f.artifact && surfaceKey(f.path) === surfaceKey(path)),
  );
  const contract: string[] = [];
  for (const criterion of doc.contract?.criteria ?? []) {
    const checks = interpolateContextDeep(
      contractGateChecks({ ...doc.contract!, criteria: [criterion] }),
      context,
    ).filter((check) => !LIVE_EVIDENCE.has(check.kind));
    if (!checks.length) continue;
    const result = await evaluateCraftbookGateChecks(checks as CraftbookEvalGateCheck[], ws);
    contract.push(...result.failures.map((f) => `${criterion.id}: ${f}`));
  }
  return {
    test: [
      ...graded.failures,
      ...unchanged.map((path) => `${path} is a supplied file and must stay as it was`),
    ],
    contract,
  };
}

/** Run every claim a proof makes about its test and list the ones that do not hold. */
export async function checkOutcomeProof(
  doc: CraftbookDoc,
  rawTest: unknown,
  proof: Pick<OutcomeProof, 'answers' | 'mistakes'>,
  version = doc.version ?? '0.0.0',
  options: ProofOptions = {},
): Promise<OutcomeProofReport> {
  const parsed = parseCraftbookTestSpec(rawTest, { mode: 'strict' });
  if (!parsed.ok) return { problems: parsed.errors.map((e) => `test ${e}`), answers: [] };
  const test = parsed.spec;
  const context = launchContext(doc, test);
  const problems: string[] = [];
  const answers: OutcomeProofReport['answers'] = [];
  const filled = new Set([...RUNTIME_TOKENS, ...Object.keys(test.setup.craftbookParams ?? {})]);
  for (const [, token] of JSON.stringify([
    test.success,
    test.setup.files.map((f) => f.path),
  ]).matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)) {
    if (!filled.has(token!)) {
      problems.push(
        `the test uses {{${token}}}, which a live run fills in only from the test's own parameters; name the task folder {{task.dir}}`,
      );
      filled.add(token!);
    }
  }
  const [first] = proof.answers;
  if (!first?.length) return { problems: ['the proof has no complete answer'], answers };

  for (const [i, answer] of proof.answers.entries()) {
    const grade = await gradeAnswer(doc, test, answer, version, options);
    answers.push(grade);
    problems.push(
      ...grade.test.map((f) => `answer ${i + 1} is good work but the test rejects it: ${f}`),
      ...grade.contract.map(
        (f) => `answer ${i + 1} is good work but the contract rejects it: ${f}`,
      ),
    );
  }

  const partial =
    options.skipPrograms &&
    testChecks(doc, test, version, context).some((check) => RUNS_A_PROGRAM.has(check.kind));
  if (partial) return { problems, answers };

  const missed = await Promise.all(
    proof.mistakes.map(async (mistake) => {
      const key = surfaceKey(mistake.path, mistake.artifact);
      const target = first.find((f) => surfaceKey(f.path, f.artifact) === key);
      if (!target?.content?.includes(mistake.find)) {
        return `mistake "${mistake.note}" edits text answer 1 does not hold in ${mistake.path}: ${JSON.stringify(mistake.find.slice(0, 80))}`;
      }
      const edited = first.map((f) =>
        f === target ? { ...f, content: f.content!.split(mistake.find).join(mistake.replace) } : f,
      );
      const grade = await gradeAnswer(doc, test, edited, version);
      return grade.test.length ? null : `the test accepts the mistake "${mistake.note}"`;
    }),
  );
  problems.push(...missed.filter((problem) => problem !== null));

  const seeded = await gradeAnswer(doc, test, [], version);
  if (!seeded.test.length) problems.push('the test passes before any work is done');
  const probe = await probePlaceholder(
    interpolateContextDeep(evalSpecFor(doc, test, version), context),
  );
  if (probe.verdict === 'accepted') problems.push(`the test accepts filler: ${probe.detail}`);

  const declared = contractDeclaresPath(
    interpolateContextDeep(
      (doc.contract?.deliverables ?? []).flatMap((d) => [
        d.path,
        ...(d.textSource ? [d.textSource.path] : []),
      ]),
      context,
    ),
  );
  const wholeProject = (doc.contract?.deliverables ?? []).some((d) => /^\.?\/?$/.test(d.path));
  if (doc.contract && !wholeProject) {
    for (const d of test.success.deliverables ?? []) {
      const path = interpolateContextDeep(d.path, context);
      if (!declared(path) && !test.prompt.includes(path)) {
        problems.push(
          `the test grades ${d.path}, which neither the book's contract nor the request names`,
        );
      }
    }
  }
  return { problems, answers };
}
