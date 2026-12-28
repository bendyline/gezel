import { type CommandApprovalIntent, type QuestionAnswer, createLogger } from '@bendyline/gezel';
import {
  describeApprovalCommand,
  hashCommandInvocation,
  recordApproval,
} from './command-approvals.js';

const log = createLogger('command-approvals');

/**
 * Translate an answered `command-approval` question into:
 *   - A persisted decision in `command-approvals.json` (approved or declined).
 *   - A synthetic user-message seed describing what happened, so the asking
 *     gezel sees the outcome at the top of its next turn.
 *
 * On approval the seed nudges the model to re-call the tool — it will
 * now succeed. On decline the seed asks it to try a different approach
 * and not retry. Mirrors the `applyNpmInstallApprovals` contract.
 */
export interface ApplyCommandApprovalAnswerOptions {
  home: string;
  projectId: string;
  intent: CommandApprovalIntent;
  answer?: QuestionAnswer;
}

export async function applyCommandApprovalAnswer(
  opts: ApplyCommandApprovalAnswerOptions,
): Promise<string> {
  const verb = describeApprovalCommand(opts.intent.scope, opts.intent.name);
  // Pin the approval to the exact body/path and argument vector the user
  // saw, so neither can be changed on replay without a fresh prompt.
  const invocationHash = hashCommandInvocation(
    opts.intent.body,
    opts.intent.args ?? [],
    opts.intent.inputFiles ?? [],
  );
  const answer = opts.answer;
  // choices: ['Approve', 'Decline'] → index 0 approves, 1 declines.
  const approved = answer && !answer.declined && answer.selectedChoices?.[0] === 0;
  const decision = approved ? 'approved' : 'declined';
  // The card is already answered, so the gezel must hear back even when the
  // decision could not be saved; throwing here would leave it waiting.
  const saved = await recordApproval(
    opts.home,
    opts.projectId,
    opts.intent.scope,
    opts.intent.name,
    decision,
    invocationHash,
  ).then(
    () => true,
    (err: unknown) => {
      log.warn(`[command-approvals] could not save the answer about ${verb}: ${String(err)}`);
      return false;
    },
  );
  if (approved && !saved) {
    return `[command-approval follow-up: user approved ${verb}, but the approval could not be saved. Call the tool again; the user will be asked once more.]`;
  }
  if (approved) {
    return `[command-approval follow-up: user approved ${verb}. You may now call the tool again to run it.]`;
  }
  return `[command-approval follow-up: user declined ${verb}. Don't retry; try a different approach.]`;
}
