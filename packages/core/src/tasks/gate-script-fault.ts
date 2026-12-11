/**
 * What the person and the book's author are told when a book's own gate
 * script cannot run. A started task runs its own copy of the book's scripts,
 * and a session may not change a started task's checks, so the step worker
 * cannot repair it and retrying the task runs the same broken copy. The fix
 * belongs in the book, followed by a fresh run. Both hosts word the paused
 * task's note from here; the desktop also tells the session that launched
 * the task (service tasks/gate-fault-notice.ts).
 */
import { normalizeStepGate } from '../schemas/gate.js';
import type { Task, TaskCraftbookStep } from '../schemas/task.js';
import type { GateScriptTrail } from './gate-scripts.js';

export interface BookGateScriptFault {
  /** The catalog id of the book the task was started from. */
  bookId: string;
  taskRef: string;
  stepId: string;
  stepName: string;
  scriptName: string;
  /** What the gate reported, trimmed for a prompt. */
  diagnostic: string;
}

const DIAGNOSTIC_MAX_CHARS = 600;

function trimDiagnostic(text: string): string {
  const compact = text.replace(/\n{3,}/g, '\n\n').trim();
  return compact.length > DIAGNOSTIC_MAX_CHARS
    ? `${compact.slice(0, DIAGNOSTIC_MAX_CHARS).trimEnd()}…`
    : compact;
}

/**
 * The fault when a gate paused because one of the book's own scripts could
 * not run, else null. Only a `scope: 'craftbook'` script the task carries a
 * copy of counts: a standard script failing is Gezel's problem, and a task
 * started from inline steps has no book to fix.
 */
export function bookGateScriptFault(args: {
  task: Pick<Task, 'ref' | 'craftbook' | 'sourceCraftbookIds'>;
  step: Pick<TaskCraftbookStep, 'id' | 'name' | 'gate'>;
  runs: readonly GateScriptTrail[];
  /** The gate's own message for the fault; preferred over the run's bare error. */
  message?: string;
}): BookGateScriptFault | null {
  const bookId = args.task.sourceCraftbookIds?.find((s) => s.role === 'main')?.catalogId;
  if (!bookId || !args.step.gate) return null;
  const failed = args.runs.find((run) => run.error);
  if (!failed) return null;
  const ref = normalizeStepGate(args.step.gate).scripts.find((r) => r.name === failed.scriptName);
  if (ref?.scope !== 'craftbook' || args.task.craftbook.scripts?.[ref.name] === undefined) {
    return null;
  }
  const diagnostic = trimDiagnostic(args.message?.trim() || failed.error || '');
  return {
    bookId,
    taskRef: args.task.ref,
    stepId: args.step.id,
    stepName: args.step.name,
    scriptName: ref.name,
    diagnostic,
  };
}

/** The closing paragraph of the paused task's note, for the person. */
export function bookGateScriptFaultRemedy(fault: BookGateScriptFault): string {
  return `This task runs its own copy of the book's scripts, so retrying it runs the same script again, and a gezel cannot change a started task's checks. To fix it, correct the script \`${fault.scriptName}\` in the book \`${fault.bookId}\` (a gezel can do this with \`craftbook_write\`), then start a fresh run of the book. This paused task can then be canceled.`;
}

/** The message that starts a turn in the session that launched the task. */
export function bookGateScriptFaultNotice(fault: BookGateScriptFault): string {
  return [
    `[Gate script failed] Task ${fault.taskRef}, started from your book "${fault.bookId}", paused at step "${fault.stepName}" (${fault.stepId}): its gate script "${fault.scriptName}" could not run.`,
    '',
    fault.diagnostic,
    '',
    `The started task keeps its own copy of the script, and its checks cannot be changed from a session. Fix the script in the book with \`craftbook_write\` (the book "${fault.bookId}", not the task), then start a fresh run of the book. Leave the paused task for the person.`,
  ].join('\n');
}
