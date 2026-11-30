import { z } from 'zod';

/**
 * Prompt-pack benchmark contract.
 *
 * A *task pack* is a program, owned by the product whose work it measures,
 * that knows what to test: fixtures, the product's own request builders and
 * reply readers, deterministic checks, and judge rubrics. The harness
 * (`evals/src/docbench/`) owns everything else: models and engines, trial
 * daemons, judging, statistics and publishing. They meet only through these
 * shapes, over a process boundary:
 *
 * - `<pack> describe` prints a {@link BenchPackManifest};
 * - `<pack> run --endpoint … --model … --out-dir …` writes one
 *   {@link BenchCaseOutcome} per case and reports progress as
 *   `[bench-event] {json}` lines on stdout ({@link BenchEvent}).
 *
 * The first pack is DocBlocks' docbench (`@bendyline/docblocks-bench`), whose
 * `src/contract.ts` is the TypeScript side of this contract. Change both
 * together; bump {@link BENCH_PACK_SCHEMA_VERSION} on a breaking change.
 *
 * Version 2 (Molen's meshbench, `scripts/meshbench` in the Molen repository)
 * adds what a benchmark of drawn output needs: arms (one model asked in
 * several ways), files beside an outcome (a GLB, rendered views, a judge
 * sheet), a per-round trace for answers built over several turns, a `visual`
 * judge mode, and a feature checklist and identification choices for the
 * judge. Its fields are refused on a version-1 document, and a harness that
 * knows only version 1 refuses a version-2 pack outright instead of silently
 * dropping what it does not understand.
 */

/** The version DocBlocks' docbench pack speaks. */
export const BENCH_PACK_SCHEMA_VERSION = 1;
/** The newest version this harness reads. */
export const BENCH_PACK_LATEST_SCHEMA_VERSION = 2;

const Id = z.string().min(1).max(120);
const Fraction = z.number().min(0).max(1);
const SchemaVersion = z.union([z.literal(1), z.literal(2)]);

/** Version-2 fields present on a version-1 document: a pack mixing contracts. */
function versionTwoFieldsOn(
  value: { schemaVersion: number } & Record<string, unknown>,
  fields: readonly string[],
  ctx: z.RefinementCtx,
): void {
  if (value.schemaVersion !== 1) return;
  for (const field of fields) {
    if (value[field] !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: [field],
        message: `${field} needs schemaVersion 2`,
      });
    }
  }
}

export const BenchFamilySchema = z.object({
  id: Id,
  label: z.string().min(1),
  weight: Fraction,
});
export type BenchFamily = z.infer<typeof BenchFamilySchema>;

export const BenchJudgeAxisSchema = z.object({
  id: Id,
  label: z.string().min(1),
  description: z.string().min(1),
});
export type BenchJudgeAxis = z.infer<typeof BenchJudgeAxisSchema>;

/**
 * How a case is judged. `rubric`: each axis scored 0–10. `matcher`: the judge
 * matches output items against an answer key and labels each item; the
 * harness computes recall, precision and F1 from the labels. `visual`
 * (version 2): a rendered picture judged from pixels alone, with the case's
 * feature checklist and identification choices; the harness owns its prompts.
 */
export const BenchJudgeSpecSchema = z.object({
  rubricId: Id,
  mode: z.enum(['rubric', 'matcher', 'visual']),
  axes: z.array(BenchJudgeAxisSchema),
  vision: z.boolean().optional(),
  matchWeight: Fraction.optional(),
  /** Matcher only: also label each item's complexity, and weight recall by key `level`. */
  levels: z.boolean().optional(),
  instructions: z.string().min(1),
});
export type BenchJudgeSpec = z.infer<typeof BenchJudgeSpecSchema>;

export const BenchTaskInfoSchema = z.object({
  id: Id,
  family: Id,
  label: z.string().min(1),
  description: z.string(),
  trials: z.number().int().min(1).max(20),
  scoring: z.object({ checks: Fraction, judge: Fraction }),
  /** Weight within its family; 1 when absent. */
  weight: z.number().positive().optional(),
  judge: BenchJudgeSpecSchema.nullable(),
  cases: z
    .array(
      z.object({
        id: Id,
        label: z.string(),
        /** Version 2: subsets and attributes a harness selects on (`grid`, `tier-2`). */
        tags: z.array(Id).optional(),
      }),
    )
    .min(1),
});
export type BenchTaskInfo = z.infer<typeof BenchTaskInfoSchema>;

/** Version 2: one way of asking, such as a format with or without feedback rounds. */
export const BenchArmSchema = z.object({
  id: Id,
  label: z.string().min(1),
  format: Id.optional(),
  feedback: Id.optional(),
  rounds: z.number().int().min(1).max(20).optional(),
});
export type BenchArm = z.infer<typeof BenchArmSchema>;

export const BenchPackManifestSchema = z
  .object({
    schemaVersion: SchemaVersion,
    id: Id,
    version: z.string().min(1),
    /** The fixture set (`public`, or a swapped-in holdout) and a hash of its content. */
    fixtures: z.object({ id: Id, sha256: z.string().regex(/^[0-9a-f]{64}$/u) }).optional(),
    families: z.array(BenchFamilySchema).min(1),
    tasks: z.array(BenchTaskInfoSchema).min(1),
    arms: z.array(BenchArmSchema).optional(),
  })
  .superRefine((value, ctx) => {
    versionTwoFieldsOn(value, ['arms'], ctx);
    if (value.schemaVersion === 1 && value.tasks.some((task) => task.judge?.mode === 'visual')) {
      ctx.addIssue({
        code: 'custom',
        path: ['tasks'],
        message: 'a visual judge needs schemaVersion 2',
      });
    }
  });
export type BenchPackManifest = z.infer<typeof BenchPackManifestSchema>;

export const BenchCheckSchema = z.object({
  id: Id,
  label: z.string(),
  score: Fraction,
  weight: z.number().min(0),
  detail: z.string().optional(),
});
export type BenchCheck = z.infer<typeof BenchCheckSchema>;

export const BenchArtifactSchema = z.object({
  kind: z.enum(['markdown', 'json', 'svg', 'text']),
  content: z.string(),
});
export type BenchArtifact = z.infer<typeof BenchArtifactSchema>;

/**
 * How much a fix takes: `low` mechanical (typo, punctuation, number format),
 * `medium` rewording a sentence, `high` paragraph or document level (buried
 * point, contradiction, missing definition, structure).
 */
export const BenchComplexitySchema = z.enum(['low', 'medium', 'high']);
export type BenchComplexity = z.infer<typeof BenchComplexitySchema>;
export const BENCH_COMPLEXITIES: readonly BenchComplexity[] = ['low', 'medium', 'high'];

export const BenchAnswerKeyItemSchema = z.object({
  id: Id,
  quote: z.string().optional(),
  issue: z.string().min(1),
  level: BenchComplexitySchema.optional(),
});
export type BenchAnswerKeyItem = z.infer<typeof BenchAnswerKeyItemSchema>;

/** Version 2: a feature the request names, and how much its absence matters (3 most). */
export const BenchChecklistItemSchema = z.object({
  id: Id,
  feature: z.string().min(1),
  importance: z.union([z.literal(1), z.literal(2), z.literal(3)]),
});
export type BenchChecklistItem = z.infer<typeof BenchChecklistItemSchema>;

export const BenchJudgeInputSchema = z.object({
  rubricId: Id,
  context: z.string(),
  answerKey: z.array(BenchAnswerKeyItemSchema).optional(),
  items: z.array(z.object({ id: Id, text: z.string() })).optional(),
  reference: z.string().optional(),
  /** Version 2, visual: the features to check in the picture. */
  checklist: z.array(BenchChecklistItemSchema).optional(),
  /** Version 2, visual: what the picture should be identified as, among choices. */
  identify: z
    .object({ answer: z.string().min(1), choices: z.array(z.string().min(1)).min(2).max(20) })
    .refine((value) => value.choices.includes(value.answer), {
      message: 'the answer must be one of the choices',
    })
    .optional(),
  /** Version 2, visual: a code drawn on the judge's sheet; a verdict must read it back. */
  sheetCode: z.string().min(1).max(32).optional(),
});
export type BenchJudgeInput = z.infer<typeof BenchJudgeInputSchema>;

/** Version 2: a file written beside an outcome, by path relative to the outcome's directory. */
export const BenchFileSchema = z.object({
  role: Id,
  path: z
    .string()
    .min(1)
    .max(400)
    .refine(
      (path) =>
        !path.startsWith('/') && !/^[a-z]:/iu.test(path) && !path.split(/[\\/]/u).includes('..'),
      {
        message: 'a relative path inside the outcome directory',
      },
    ),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  bytes: z.number().int().min(0),
});
export type BenchFile = z.infer<typeof BenchFileSchema>;

/** Version 2: one round of an answer built over several turns. */
export const BenchRoundSchema = z.object({
  round: z.number().int().min(0),
  usable: z.boolean(),
  /** How far the round got, such as `built`, `parse`, `compile` or `done`. */
  stage: z.string().min(1).max(40),
  finishReason: z.enum(['stop', 'length', 'cancelled', 'error']).optional(),
  message: z.string().optional(),
  findings: z.array(z.string()).optional(),
  notes: z.array(z.string()).optional(),
  metrics: z.record(z.string(), z.number()).optional(),
});
export type BenchRound = z.infer<typeof BenchRoundSchema>;

const TokenCount = z.number().int().min(0).nullable();

export const BenchCallSchema = z.object({
  promptTokens: TokenCount,
  completionTokens: TokenCount,
  finishReason: z.enum(['stop', 'length', 'cancelled', 'error']),
  ms: z.number().min(0),
  engineMaxTokens: z.number().int().min(0).optional(),
});
export type BenchCall = z.infer<typeof BenchCallSchema>;

export const BenchCaseOutcomeSchema = z
  .object({
    schemaVersion: SchemaVersion,
    packVersion: z.string().min(1),
    taskId: Id,
    caseId: Id,
    trial: z.number().int().min(0),
    seed: z.number().int().nullable(),
    model: z.string().min(1),
    contextWindow: z.number().int().positive().nullable(),
    usable: z.boolean(),
    checks: z.array(BenchCheckSchema),
    artifact: BenchArtifactSchema.nullable(),
    judgeInput: BenchJudgeInputSchema.nullable(),
    calls: z.array(BenchCallSchema),
    /** `infra`: the endpoint failed; the case says nothing about the model. */
    error: z.object({ class: z.enum(['model', 'infra']), message: z.string() }).nullable(),
    notes: z.array(z.string()),
    ms: z.number().min(0),
    /** Version 2: the arm the outcome was asked under. */
    arm: Id.optional(),
    files: z.array(BenchFileSchema).optional(),
    trace: z.array(BenchRoundSchema).optional(),
    metrics: z.record(z.string(), z.number()).optional(),
  })
  .superRefine((value, ctx) =>
    versionTwoFieldsOn(value, ['arm', 'files', 'trace', 'metrics'], ctx),
  );
export type BenchCaseOutcome = z.infer<typeof BenchCaseOutcomeSchema>;

export const BenchEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('start'),
    model: z.string(),
    contextWindow: z.number().nullable(),
    cases: z.number().int().min(0),
  }),
  z.object({ type: z.literal('case-start'), taskId: Id, caseId: Id }),
  z.object({
    type: z.literal('case-done'),
    taskId: Id,
    caseId: Id,
    usable: z.boolean(),
    error: z.enum(['model', 'infra']).nullable(),
    ms: z.number().min(0),
    file: z.string().min(1),
  }),
  z.object({ type: z.literal('done'), cases: z.number().int().min(0), ms: z.number().min(0) }),
]);
export type BenchEvent = z.infer<typeof BenchEventSchema>;

export const BENCH_EVENT_PREFIX = '[bench-event] ';

/** A progress event from one stdout line, or null for any other line. */
export function parseBenchEventLine(line: string): BenchEvent | null {
  if (!line.startsWith(BENCH_EVENT_PREFIX)) return null;
  try {
    const parsed = BenchEventSchema.safeParse(JSON.parse(line.slice(BENCH_EVENT_PREFIX.length)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
