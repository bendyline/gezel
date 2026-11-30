/**
 * The meshbench judge: a vision model shown the rendered sheet of a model and nothing else. Three
 * calls, each answering with observations before any score (a verdict written after the
 * reasons is steadier than one the reasons are written to justify):
 *
 * - **identify**: what is this, among eight choices and "none of these"? Blind to the request,
 *   so the chance level is known.
 * - **verdict**: the request is shown; the judge lists defects from a closed vocabulary, marks
 *   each checklist feature present, partial or absent, then scores three axes on an anchored
 *   0–4 scale.
 * - **pairwise**: two sheets for one request; which delivers it better?
 *
 * Every sheet carries a random code the verdict must read back: a judge that did not open the
 * picture cannot know it. The judge sees no source, part names, model or arm.
 */
import { createHash } from 'node:crypto';
import type { BenchCaseOutcome, BenchChecklistItem, BenchJudgeSpec } from '@bendyline/gezel/eval';
import { mulberry32 } from '../bench/bootstrap.ts';
import type { VisionJudge, VisionPicture } from '../bench/judge-cli.ts';

/**
 * Bumped when a prompt or schema below changes, so verdicts from two versions are never mixed.
 * 2: the verdict looks before it scores (counts what the checklist counts, checks where the model
 * meets the ground, treats a part no view shows as absent) and ties each defect to the axis it
 * lowers; it runs at high effort. Version 1 missed three-legged chairs and tables and five of
 * eleven whole models raised off the ground in the validity study of 2026-11-29.
 */
export const MESHBENCH_JUDGE_PROMPT_VERSION = 2;
/** Effort for the verdict; identification is a simpler question and runs at medium. */
export const MESHBENCH_VERDICT_EFFORT = 'high' as const;
export const MESHBENCH_OFFICIAL_JUDGE =
  process.env.GEZEL_MESHBENCH_JUDGE_MODEL ?? 'claude-opus-5-5';
export const MESHBENCH_SECOND_JUDGE = process.env.GEZEL_MESHBENCH_SECOND_JUDGE ?? 'gpt-6.1-sol';

export const NONE_OF_THESE = 'none of these';
export const DEFECT_VOCABULARY = [
  'floating-part',
  'buried-part',
  'wrong-orientation',
  'wrong-proportion',
  'missing-part',
  'wrong-count',
  'disconnected',
  'not-grounded',
  'unreadable-color',
  'clutter',
  'unrecognizable',
] as const;
export type DefectLabel = (typeof DEFECT_VOCABULARY)[number];
const DEFECT_MEANINGS: Record<DefectLabel, string> = {
  'floating-part': 'a part hangs in the air, attached to nothing',
  'buried-part': 'a part is hidden inside, or pushed into, another part',
  'wrong-orientation': 'a part or the whole model is turned the wrong way',
  'wrong-proportion': 'a part is much too large or too small for the rest',
  'missing-part': 'something the request names is not there',
  'wrong-count': 'a number the request states is wrong',
  disconnected: 'pieces that should join have gaps between them',
  'not-grounded': 'it does not stand on the ground, or it sinks into it',
  'unreadable-color': 'near-black, muddy or confusing colors',
  clutter: 'stray shapes that belong to nothing',
  unrecognizable: 'it does not look like the subject',
};
const CHECK_STATES = ['present', 'partial', 'absent'] as const;
export type CheckState = (typeof CHECK_STATES)[number];
const AXIS_VALUES = [0, 1, 2, 3, 4];
export const AXES = ['proportions', 'construction', 'appearance'] as const;
export type Axis = (typeof AXES)[number];

const ANCHORS =
  'Score each axis from 0 to 4: 0 = absent or broken; 1 = poor, the problems dominate; 2 = acceptable, with clear problems; 3 = good, with minor problems; 4 = as good as a careful designer would make it with simple flat-colored shapes.';

// ---------------------------------------------------------------- identification

/** The choices in an order fixed by the outcome, so a retest asks the same question. */
export function shuffledChoices(choices: readonly string[], key: string): string[] {
  const seed = createHash('sha256').update(key).digest().readUInt32LE(0);
  const random = mulberry32(seed);
  const out = [...choices];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

export function identifyPrompt(choices: readonly string[]): string {
  return [
    'You are shown a sheet of six rendered views of one 3D model: `picture-1.png` in your working directory. Open it with the Read tool and judge only what you see.',
    '',
    'Return, in this order:',
    '1. `sheetCode`: the code printed at the top left of the sheet.',
    '2. `observed`: what the model shows, in at most 30 words, before you decide.',
    `3. \`choice\`: the single best match for what this model is, from this list, or "${NONE_OF_THESE}" if it is none of them:`,
    ...choices.map((choice) => `   - ${choice}`),
    '4. `confidence`: low, medium or high.',
    '',
    'The model is built from simple flat-colored shapes; a simple model can still clearly be its subject.',
  ].join('\n');
}

export function identifySchema(choices: readonly string[]): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      sheetCode: { type: 'string' },
      observed: { type: 'string' },
      choice: { type: 'string', enum: [...choices, NONE_OF_THESE] },
      confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
    },
    required: ['sheetCode', 'observed', 'choice', 'confidence'],
    additionalProperties: false,
  };
}

// ---------------------------------------------------------------- verdict

export function verdictPrompt(
  spec: BenchJudgeSpec,
  request: string,
  checklist: readonly BenchChecklistItem[],
): string {
  return [
    'You are judging a 3D model an AI built from a request. Judge only what you see in the picture.',
    '',
    '## The request',
    request,
    '',
    '## How the model is shown',
    spec.instructions,
    'The sheet is `picture-1.png` in your working directory: open it with the Read tool.',
    '',
    '## How to look',
    '- Count. Where the request or a checklist feature gives a number (four legs, two arms, twelve pickets, five floors), count that part in the views that show all of them, and write the count in your observations. One leg showing through where another should be is not two legs.',
    '- A part no view shows does not exist. Do not assume something is hidden behind another part or implied by its neighbors (a step and a porch roof do not make a door).',
    '- Check the ground. Find where the model meets the ground at y = 0, in the side and front views and against its shadow on the grid. A gap between the lowest part and the ground means it floats; a part cut off by the ground means it sinks.',
    '- Check every attachment: each part should touch the part it belongs to, the right way up and facing the right way.',
    '',
    '## What to return, in this order',
    '1. `sheetCode`: the code printed at the top left of the sheet.',
    '2. `observations`: what the picture shows, part by part, with the counts above, in at most 100 words, before any judgment.',
    '3. `defects`: every defect you can see, each named from this list (an empty list if you see none):',
    ...DEFECT_VOCABULARY.map((label) => `   - \`${label}\`: ${DEFECT_MEANINGS[label]}`),
    '4. `checklist`: for each feature of the request, `present` (you can point to it in a view, recognizable and as asked, including any number), `partial` (there but wrong, unclear, incomplete or the wrong number) or `absent` (no view shows it):',
    ...checklist.map((item) => `   - \`${item.id}\`: ${item.feature}`),
    '5. The axes:',
    ...spec.axes.map((axis) => `   - \`${axis.id}\` (${axis.label}): ${axis.description}`),
    '',
    ANCHORS,
    'Every defect you listed must lower the axis it belongs to: a wrong-proportion lowers proportions; a floating-part, buried-part, disconnected, not-grounded or wrong-orientation lowers construction; an unreadable-color or clutter lowers appearance; a missing-part or wrong-count shows in the checklist.',
  ].join('\n');
}

export function verdictSchema(checklist: readonly BenchChecklistItem[]): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      sheetCode: { type: 'string' },
      observations: { type: 'string' },
      defects: { type: 'array', items: { type: 'string', enum: [...DEFECT_VOCABULARY] } },
      checklist: {
        type: 'object',
        properties: Object.fromEntries(
          checklist.map((item) => [item.id, { type: 'string', enum: [...CHECK_STATES] }]),
        ),
        required: checklist.map((item) => item.id),
        additionalProperties: false,
      },
      ...Object.fromEntries(AXES.map((axis) => [axis, { type: 'integer', enum: AXIS_VALUES }])),
    },
    required: ['sheetCode', 'observations', 'defects', 'checklist', ...AXES],
    additionalProperties: false,
  };
}

// ---------------------------------------------------------------- pairwise

export function pairwisePrompt(request: string, spec: BenchJudgeSpec): string {
  return [
    'Two 3D models built from the same request are shown: A is `picture-a.png` and B is `picture-b.png` in your working directory, each a sheet of six views. Open both with the Read tool and judge only what you see.',
    '',
    '## The request',
    request,
    '',
    '## How each model is shown',
    spec.instructions,
    '',
    '## What to return, in this order',
    '1. `codeA` and `codeB`: the code printed at the top left of each sheet.',
    '2. `observations`: the differences that matter, in at most 60 words.',
    '3. `better`: `A` or `B`, whichever better delivers the request (recognizable as the subject, has what the request names, parts attached and in proportion, reads clearly), or `tie` only when neither is better.',
  ].join('\n');
}

export const PAIRWISE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    codeA: { type: 'string' },
    codeB: { type: 'string' },
    observations: { type: 'string' },
    better: { type: 'string', enum: ['A', 'B', 'tie'] },
  },
  required: ['codeA', 'codeB', 'observations', 'better'],
  additionalProperties: false,
};

// ---------------------------------------------------------------- parsing

/**
 * Whether the judge read the sheet's code back. One slip is allowed: Opus doubled a final letter
 * ("H9VFVF" for H9VFV) on the same sheet twice running, which left a built model unjudged and
 * scored unacceptable. A guess lands within one edit of a five-character code over 22 letters
 * about once in 21,000 tries, so the check still proves the judge opened the picture.
 */
export const sameCode = (seen: unknown, expected: string) => {
  if (typeof seen !== 'string') return false;
  const read = seen
    .replace(/^sheet code\s*/iu, '')
    .trim()
    .toUpperCase();
  const code = expected.trim().toUpperCase();
  // The slip is allowed only on a code long enough that one edit leaves it unguessable.
  return read === code || (code.length >= 5 && editDistanceAtMostOne(read, code));
};

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < short.length && short[i] === long[i]) i += 1;
  return short.length === long.length
    ? short.slice(i + 1) === long.slice(i + 1)
    : short.slice(i) === long.slice(i + 1);
}

export class UnreadPictureError extends Error {}

export interface Identification {
  readonly choice: string;
  readonly identified: boolean;
  readonly confidence: string;
  readonly observed: string;
}

export function readIdentification(
  raw: Record<string, unknown>,
  expectedCode: string,
  answer: string,
  choices: readonly string[],
): Identification {
  if (!sameCode(raw.sheetCode, expectedCode)) {
    throw new UnreadPictureError(
      `the judge read the sheet code as ${JSON.stringify(raw.sheetCode)}, not ${expectedCode}`,
    );
  }
  const choice = String(raw.choice ?? '');
  if (choice !== NONE_OF_THESE && !choices.includes(choice))
    throw new Error(`the judge chose ${JSON.stringify(choice)}, not a listed choice`);
  return {
    choice,
    identified: choice === answer,
    confidence: String(raw.confidence ?? ''),
    observed: String(raw.observed ?? ''),
  };
}

export interface Verdict {
  readonly observations: string;
  readonly defects: readonly DefectLabel[];
  readonly checklist: Readonly<Record<string, CheckState>>;
  readonly axes: Readonly<Record<Axis, number>>;
}

export function readVerdict(
  raw: Record<string, unknown>,
  expectedCode: string,
  checklist: readonly BenchChecklistItem[],
): Verdict {
  if (!sameCode(raw.sheetCode, expectedCode)) {
    throw new UnreadPictureError(
      `the judge read the sheet code as ${JSON.stringify(raw.sheetCode)}, not ${expectedCode}`,
    );
  }
  const marks = (raw.checklist ?? {}) as Record<string, unknown>;
  const states: Record<string, CheckState> = {};
  for (const item of checklist) {
    const state = marks[item.id];
    if (!CHECK_STATES.includes(state as CheckState))
      throw new Error(`the judge left checklist item ${item.id} unanswered`);
    states[item.id] = state as CheckState;
  }
  const axes = {} as Record<Axis, number>;
  for (const axis of AXES) {
    const value = Number(raw[axis]);
    if (!Number.isInteger(value) || value < 0 || value > 4)
      throw new Error(`the judge returned an invalid ${axis}: ${String(raw[axis])}`);
    axes[axis] = value;
  }
  const defects = (Array.isArray(raw.defects) ? raw.defects : []).filter((d): d is DefectLabel =>
    DEFECT_VOCABULARY.includes(d as DefectLabel),
  );
  return {
    observations: String(raw.observations ?? ''),
    defects: [...new Set(defects)],
    checklist: states,
    axes,
  };
}

export function readPairwise(
  raw: Record<string, unknown>,
  codeA: string,
  codeB: string,
): { better: 'A' | 'B' | 'tie'; observations: string } {
  // A slip must still say which sheet was which: a reading that also passes for the other
  // sheet's code is refused.
  if (
    !sameCode(raw.codeA, codeA) ||
    !sameCode(raw.codeB, codeB) ||
    sameCode(raw.codeA, codeB) ||
    sameCode(raw.codeB, codeA)
  ) {
    throw new UnreadPictureError(
      `the judge read the codes as ${JSON.stringify(raw.codeA)} and ${JSON.stringify(raw.codeB)}`,
    );
  }
  const better = raw.better;
  if (better !== 'A' && better !== 'B' && better !== 'tie')
    throw new Error(`the judge answered ${String(better)}`);
  return { better, observations: String(raw.observations ?? '') };
}

/** The weighted share of checklist features the verdict found: present 1, partial ½, absent 0. */
export function checklistScore(
  checklist: readonly BenchChecklistItem[],
  states: Readonly<Record<string, CheckState>>,
): number {
  const total = checklist.reduce((n, item) => n + item.importance, 0);
  if (total === 0) return 1;
  return (
    checklist.reduce(
      (n, item) =>
        n +
        item.importance *
          ({ present: 1, partial: 0.5, absent: 0 }[states[item.id] ?? 'absent'] ?? 0),
      0,
    ) / total
  );
}

// ---------------------------------------------------------------- asking

export interface JudgedOutcomeRecord {
  readonly kind: 'meshbench-verdict';
  readonly promptVersion: number;
  readonly judgeModel: string;
  readonly glbSha256: string;
  readonly identification?: Identification;
  readonly verdict?: Verdict;
  readonly error?: string;
  readonly at: string;
}

/** Asks a judge, retrying once when the answer is unreadable or the picture was not opened. */
async function askTwice<T>(
  judge: VisionJudge,
  prompt: string,
  schema: Record<string, unknown>,
  pictures: readonly VisionPicture[],
  read: (raw: Record<string, unknown>) => T,
): Promise<T> {
  const errors: string[] = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return read(await judge.ask({ prompt, schema, pictures }));
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  throw new Error(errors.join(' | '));
}

/** Identification and verdict for one usable outcome. Never throws: a failure is recorded. */
export async function judgeOutcomeVisual(
  judge: VisionJudge,
  identifier: VisionJudge,
  outcome: BenchCaseOutcome,
  spec: BenchJudgeSpec,
  sheetPath: string,
  glbSha256: string,
  options: { readonly skipIdentify?: boolean } = {},
): Promise<JudgedOutcomeRecord> {
  const base = {
    kind: 'meshbench-verdict' as const,
    promptVersion: MESHBENCH_JUDGE_PROMPT_VERSION,
    judgeModel: judge.model,
    glbSha256,
    at: new Date().toISOString(),
  };
  const input = outcome.judgeInput;
  if (!input?.checklist || !input.identify || !input.sheetCode)
    return { ...base, error: 'the outcome has no visual judge input' };
  const pictures = [{ path: sheetPath, name: 'picture-1.png' }];
  const choices = shuffledChoices(
    input.identify.choices,
    `${outcome.caseId}#${String(outcome.trial)}#${outcome.arm ?? ''}`,
  );
  try {
    const [identification, verdict] = await Promise.all([
      options.skipIdentify
        ? Promise.resolve(undefined)
        : askTwice(identifier, identifyPrompt(choices), identifySchema(choices), pictures, (raw) =>
            readIdentification(raw, input.sheetCode!, input.identify!.answer, choices),
          ),
      askTwice(
        judge,
        verdictPrompt(spec, input.context, input.checklist),
        verdictSchema(input.checklist),
        pictures,
        (raw) => readVerdict(raw, input.sheetCode!, input.checklist!),
      ),
    ]);
    return { ...base, ...(identification ? { identification } : {}), verdict };
  } catch (error) {
    return { ...base, error: error instanceof Error ? error.message : String(error) };
  }
}

export function isCurrentRecord(
  saved: Partial<JudgedOutcomeRecord> | null,
  judge: VisionJudge,
  glbSha256: string,
): boolean {
  return (
    !!saved &&
    !saved.error &&
    saved.promptVersion === MESHBENCH_JUDGE_PROMPT_VERSION &&
    saved.judgeModel === judge.model &&
    saved.glbSha256 === glbSha256
  );
}

export interface PairwiseRecord {
  readonly kind: 'meshbench-pairwise';
  readonly promptVersion: number;
  readonly judgeModel: string;
  /** The contestants and GLB hashes, in the order A, B as shown. */
  readonly shown: readonly [
    { contestant: string; glbSha256: string },
    { contestant: string; glbSha256: string },
  ];
  readonly better?: 'A' | 'B' | 'tie';
  readonly observations?: string;
  readonly error?: string;
  readonly at: string;
}

/** One blind pairwise judgment, A shown as picture-a. Never throws. */
export async function judgePair(
  judge: VisionJudge,
  spec: BenchJudgeSpec,
  request: string,
  a: { contestant: string; sheet: string; code: string; glbSha256: string },
  b: { contestant: string; sheet: string; code: string; glbSha256: string },
): Promise<PairwiseRecord> {
  const base = {
    kind: 'meshbench-pairwise' as const,
    promptVersion: MESHBENCH_JUDGE_PROMPT_VERSION,
    judgeModel: judge.model,
    shown: [
      { contestant: a.contestant, glbSha256: a.glbSha256 },
      { contestant: b.contestant, glbSha256: b.glbSha256 },
    ] as const,
    at: new Date().toISOString(),
  };
  try {
    const result = await askTwice(
      judge,
      pairwisePrompt(request, spec),
      PAIRWISE_SCHEMA,
      [
        { path: a.sheet, name: 'picture-a.png' },
        { path: b.sheet, name: 'picture-b.png' },
      ],
      (raw) => readPairwise(raw, a.code, b.code),
    );
    return { ...base, ...result };
  } catch (error) {
    return { ...base, error: error instanceof Error ? error.message : String(error) };
  }
}
