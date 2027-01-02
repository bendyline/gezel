import { z } from 'zod';
import { TaskAssigneeSchema } from '../../schemas/assignee.js';
import { coerceJsonArray } from '../coerce.js';
import { StepBlueprintSchema } from './common.js';

export const ReadTaskNotesInputSchema = z
  .object({
    ref: z.string(),
    stepId: z.string().optional(),
  })
  .strict();

// `stepId` is declared before the body because llama.cpp's grammar takes
// optional arguments only in declared order: Mistral 5 Nano writes
// `ref, stepId, text`, and with `stepId` last it lost the body on eleven saves
// in a row, which held the step's advance until the task paused (codemod-sweep,
// 2026-12-24).
export const WriteTaskNoteInputSchema = z
  .object({
    ref: z.string(),
    stepId: z.string().optional(),
    text: z
      .string()
      .min(1)
      .optional()
      .describe('The note body. Markdown ok. Required unless you pass `note` / `content` instead.'),
    // `note` and `content` are the two names models reach for on a tool
    // called `write_task_note`. `write_task_note` is the single most common
    // argument-validation failure in the whole eval corpus, and `content` is
    // not even a guess — the shipped `investigate` and `pull-request-review`
    // craftbooks instruct the assignee to call
    // `write_task_note({ ref, content: … })`, so following the catalog
    // verbatim earns a -32602. The rejection happens in the SDK's schema
    // validation before the handler runs, so no coercion layer downstream can
    // rescue it: the model burns a turn re-reading the schema. Same precedent
    // as `ask_user_question`'s `prompt` / `description` aliases.
    note: z.string().min(1).optional().describe('Alias for `text`.'),
    content: z.string().min(1).optional().describe('Alias for `text`.'),
  })
  .strict();

const NOTE_TITLE_MAX_CHARS = 120;

/**
 * The note body from whichever of `text` / `note` / `content` a call sent.
 * Offered three names for one field, a model sometimes fills two: a title in
 * `note` and the body in `content`. Keeping only the first dropped the body —
 * a Gemma 4 E4B builder saved "Acceptance Criteria Locked" without its
 * checklist, and the reviewer graded the game against criteria it invented
 * (2026-11-28). Every distinct value is kept; a short single line leads as
 * the title, and a value another one already contains is not repeated.
 */
export function taskNoteBody(args: {
  text?: unknown;
  note?: unknown;
  content?: unknown;
}): string | undefined {
  const values: string[] = [];
  for (const raw of [args.text, args.note, args.content]) {
    if (typeof raw !== 'string') continue;
    const value = raw.trim();
    if (!value || values.some((kept) => kept.includes(value))) continue;
    for (let i = values.length - 1; i >= 0; i--) {
      if (value.includes(values[i] as string)) values.splice(i, 1);
    }
    values.push(value);
  }
  if (values.length === 0) return undefined;
  const isTitle = (value: string) => !value.includes('\n') && value.length <= NOTE_TITLE_MAX_CHARS;
  const titles = values.filter(isTitle);
  const bodies = values.filter((value) => !isTitle(value));
  if (bodies.length === 0) return values.join('\n\n');
  return [...titles, ...bodies].join('\n\n');
}

/**
 * The fields both hosts accept. The desktop adds catalog craftbooks, cron,
 * fan-out and per-step deliverables on top; the portable host needs `steps`
 * spelled out, which its executor checks.
 */
export const CreateTaskInputSchema = z
  .object({
    project: z.string().describe('Project id'),
    title: z.string().min(1),
    description: z
      .string()
      .min(40)
      .describe(
        "The job-to-be-done. State the problem from the user's perspective — what does success look like? " +
          'Bad: "set up the website". Good: "Eliza wants an online shop for her pet care services so walk-in ' +
          'customers can book appointments online; success means a working checkout flow by end of month." ' +
          "The crew lead landing on this task later reads this and needs to actually know what they're solving.",
      ),
    plan: z
      .string()
      .optional()
      .describe(
        "The crew lead's approach. Usually omitted at creation and filled in later via update_task once the " +
          'work has been scoped. Distinct from per-step notes (the progress log) — this is the plan.',
      ),
    assignee: TaskAssigneeSchema.optional(),
    steps: coerceJsonArray(
      z
        .array(StepBlueprintSchema)
        .optional()
        .describe('Inline steps for an ad-hoc craftbook embedded directly in this task.'),
    ),
  })
  .strict();

export const AdvanceTaskStepInputSchema = z
  .object({
    ref: z.string(),
    stepId: z.string().describe('Id of the step to complete'),
    next: z
      .string()
      .optional()
      .describe(
        'Explicit destination step id. Omit or use "next" to follow the plan\'s configured routing, which can loop back. For a branch chosen by the step procedure, pass that destination id explicitly.',
      ),
  })
  .strict();

export const ListTasksInputSchema = z
  .object({
    project: z.string().optional(),
    status: z.enum(['draft', 'paused', 'active', 'complete', 'canceled']).optional(),
    assignee: z.string().optional().describe('gezel id'),
  })
  .strict();

export const GetTaskInputSchema = z
  .object({ ref: z.string().describe('Task ref, e.g. "marketing/7"') })
  .strict();

/**
 * The coordinator's lifecycle controls. Deliberately no `complete`: finishing
 * is the assignee's move, through the step gates, and a coordinator that could
 * close tasks would be the one path around them.
 */
export const ManageTaskInputSchema = z
  .object({
    ref: z
      .string()
      .describe('Task ref, e.g. "default/11". A bare number means a task in your own project.'),
    action: z
      .enum(['pause', 'resume', 'retry', 'cancel'])
      .describe(
        '`pause` holds the task where it is. `resume` (same as `retry`) restarts a paused task — ' +
          'including one that paused for help — with fresh budgets, and only works when the user ' +
          'asked for it this turn. `cancel` stops it for good.',
      ),
    reason: z
      .string()
      .optional()
      .describe('Why, in a sentence. Saved on the task so its gezel sees it.'),
  })
  .strict();
