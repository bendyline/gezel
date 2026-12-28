/**
 * A check before an unattended send ends (`turn.unattended-verify`). With a
 * person watching, "did you run it?" comes from them. In an unattended run it
 * comes from nobody, and runs ended on a confident summary of work that was
 * never tried: on a Terminal-Bench pilot (Qwen4, 2026-12-08) one said
 * "everything is created and verified" 30 seconds into a 15-minute budget,
 * with its own check script never run and failing on its first import;
 * another wrapped lines the request asked to keep whole.
 */

import { AGENT_SHELL_TOOLS } from './role-tool-filter.js';

/**
 * The one extra prompt. One sentence per line, because the live-roster filter
 * drops a whole line that names a tool the session lacks; it names none.
 */
export const UNATTENDED_VERIFY_NUDGE = [
  'Before you finish, check your work against the request.',
  'Read the request again and compare it with what you made: every file name, path, command and output format it asks for.',
  'Run what you made, and any test or check the request or the project provides, and read the result.',
  'Fix anything that is wrong or missing, then check it again.',
  'If everything is right, reply with your final summary only.',
].join('\n');

/** Tools whose use means the send made or ran something worth checking. */
const MAKING_TOOLS: ReadonlySet<string> = new Set([
  'write_file',
  'append_to_file',
  'replace_in_file',
  'replace_lines',
  'insert_at_marker',
  'apply_patch',
  'make_dir',
  'rename',
  'copy_path',
  'delete_path',
  'write_artifact',
  'replace_in_artifact',
  'run_nodejs_script',
  ...AGENT_SHELL_TOOLS,
]);

export function shouldVerifyUnattendedSend(input: {
  unattended: boolean;
  /** Task sessions have their own gates. */
  taskRef: string | undefined;
  cancelled: boolean;
  behaviorOn: boolean;
  alreadyVerified: boolean;
  toolCalls: ReadonlyArray<{ name: string; success: boolean }>;
}): boolean {
  if (!input.unattended || !input.behaviorOn || input.alreadyVerified) return false;
  if (input.taskRef || input.cancelled) return false;
  return input.toolCalls.some((call) => call.success && MAKING_TOOLS.has(call.name));
}
