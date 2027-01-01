import type { SniffResult } from './success-check.ts';

/**
 * What the harness may say to the model under the `review` repair policy.
 *
 * Reviewing a result and sending back something the model can fix is a
 * product feature, and the trials keep it. What they may not send is what
 * only the grader knows. The test for every line below: could a reviewer
 * who has the request and the files, but not this scenario's checks, have
 * written it? "`index.html` throws `ReferenceError: board is not defined`
 * when opened" passes. "Signals that didn't fire: working-image", "remove
 * the false missing-API claim; assuredApi is defined in
 * src/api/assured-api.ts", a regex of required content, an expected value,
 * a score, or a repair recipe for this fixture do not.
 *
 * So a review note carries only:
 * - observations the scenario's check declares as observable
 *   (`SniffResult.observations`), each written to that rule;
 * - a parse error in the checked file, which any editor or linter shows;
 * - errors a browser reports when it opens the page;
 * - that a requested file does not exist yet.
 *
 * When none apply, nothing is sent: the grader's verdict stays private and
 * the model's own judgment, plus the product's gates, decide what happens
 * next, as they would for a person.
 */

const PARSE_FAILURE_RE =
  /does not parse|failed to parse|syntax ?error|unexpected token|unterminated|already been declared/i;

/** The parse error in a check's failure text, when the failure is one. */
function parseFailureObservation(filePath: string, sniff: SniffResult): string | undefined {
  const reason = sniff.failReason?.trim();
  if (reason && PARSE_FAILURE_RE.test(reason)) return reason;
  if ((sniff.missingRequiredSignals ?? []).some((signal) => /parses/i.test(signal))) {
    return `the code in \`${filePath}\` does not parse`;
  }
  return undefined;
}

/**
 * The problems a review note may report for a failing check. Empty means
 * there is nothing a reviewer without the answer key could say.
 */
export function reviewObservations(filePath: string, sniff: SniffResult): string[] {
  const declared = (sniff.observations ?? []).map((line) => line.trim()).filter(Boolean);
  if (declared.length > 0) return declared;
  const parse = parseFailureObservation(filePath, sniff);
  return parse ? [parse] : [];
}

/** A review note for a checked file that exists but has observable problems. */
export function formatReviewNote(
  filePath: string,
  observations: readonly string[],
  surface: 'workspace' | 'artifacts' = 'workspace',
): string {
  const where = surface === 'artifacts' ? ' in the artifacts drawer' : '';
  const lines =
    observations.length === 1
      ? [`I checked \`${filePath}\`${where} and found a problem: ${observations[0]}`]
      : [
          `I checked \`${filePath}\`${where} and found these problems:`,
          ...observations.map((line) => `- ${line}`),
        ];
  return [...lines, '', `Please fix \`${filePath}\`.`].join('\n');
}

/** A review note for a requested file that does not exist yet. */
export function formatReviewMissingDeliverable(
  filePath: string,
  opts: { surface?: 'workspace' | 'artifact'; nearMissPath?: string } = {},
): string {
  const where = opts.surface === 'artifact' ? 'in the artifacts drawer' : 'in the workspace';
  const nearMiss =
    opts.nearMissPath && opts.nearMissPath !== filePath
      ? ` I do see \`${opts.nearMissPath}\`, but the request asked for \`${filePath}\`.`
      : '';
  return `I don't see \`${filePath}\` ${where} yet.${nearMiss} Please write it there when it's ready.`;
}

/**
 * A review note after a turn stopped on an engine or tool error. The error
 * is something the person would see in the app; the check's score and
 * failure are not.
 */
export function formatReviewRecovery(args: {
  lastTurnError?: string;
  filePath?: string | null;
}): string {
  const error = args.lastTurnError?.replace(/\s+/g, ' ').trim().slice(0, 300);
  const stopped = error
    ? `Your last turn stopped before it finished (${error}).`
    : 'Your last turn stopped before it finished.';
  const file = args.filePath ? ` on \`${args.filePath}\`` : '';
  return `${stopped} Please pick up the work${file} where you left off.`;
}

/**
 * Browser errors from opening a page, as review observations. Scenario
 * assertions ("clicking a cell marks it") are the grader's and stay out.
 */
export function pageErrorObservations(pageErrors: readonly string[]): string[] {
  return pageErrors
    .map((error) => error.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 3)
    .map((error) => `opening it in a browser reports an error: ${error.slice(0, 200)}`);
}
