import { buildIssueUrl } from './error-report.js';
import {
  RESULT_REPORT_LIMIT,
  type ResultReport,
  ResultReportSchema,
  type SaveResultReportRequest,
} from './schemas/result-report.js';

/**
 * Whether the app offers "Report this result". Store builds and the phone
 * apps answer to store review, which asks generative-AI apps for a way to
 * report offensive output from inside the app (Google Play's AI-generated
 * content policy). Elsewhere it stays out of the way unless debug mode is on.
 * Both hosts' config responses carry the inputs.
 */
export function resultReportsOffered(config: {
  distributionProfile?: string | undefined;
  debugMode?: boolean | undefined;
}): boolean {
  return config.debugMode === true || config.distributionProfile === 'store';
}

const KIND_WORDS: Record<ResultReport['kind'], string> = {
  answer: 'answer',
  file: 'file',
  media: 'picture or media',
};

/**
 * The public GitHub issue for a report. It carries only the fixed choices and
 * the app version: free text stays on this device even after redaction, which
 * cannot reliably remove identifying details.
 */
export function resultReportIssue(
  report: Pick<ResultReport, 'kind' | 'reason'>,
  version?: string,
): { title: string; body: string; url: string } {
  // Only these two fields are read, so a note passed along can never leak in.
  const { kind, reason } = ResultReportSchema.pick({ kind: true, reason: true }).parse({
    kind: report.kind,
    reason: report.reason,
  });
  const title = `Generated ${KIND_WORDS[kind]} · ${reason}`;
  const body = [
    `I want to report a generated ${KIND_WORDS[kind]} for ${reason.toLowerCase()}.`,
    '',
    'Please describe how to reproduce this with made-up data. Leave out personal information.',
    ...(version ? ['', `Gezel ${version}`] : []),
  ].join('\n');
  return { title, body, url: buildIssueUrl({ title, body, labels: [] }) };
}

/** A private note with email addresses, secrets and phone numbers taken out. */
export function redactReportNote(text: string): string {
  return text
    .replace(/\b[\w.+-]+@[\w.-]+\.\w+\b/g, '[email]')
    .replace(
      /\b(?:sk-|gh[pousr]_|github_pat_|Bearer\s+|(?:password|token|secret|api[_-]?key)\s*[:=]\s*)\S+/gi,
      '[secret]',
    )
    .replace(/\b\d[\d ()+-]{7,}\d\b/g, '[number]')
    .trim()
    .slice(0, 800);
}

/**
 * Saved reports as stored, read leniently: an entry this build cannot read is
 * skipped, so one bad entry never stops the person saving or deleting the rest.
 */
export function readableResultReports(stored: unknown): ResultReport[] {
  if (!Array.isArray(stored)) return [];
  return stored
    .flatMap((entry) => {
      const parsed = ResultReportSchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    })
    .slice(-RESULT_REPORT_LIMIT);
}

/** Saving would pass `RESULT_REPORT_LIMIT`; hosts answer 409 with the message. */
export class ResultReportLimitError extends Error {
  constructor() {
    super(
      `You already have ${RESULT_REPORT_LIMIT} saved reports. Delete one in Settings, then save this one.`,
    );
    this.name = 'ResultReportLimitError';
  }
}

/**
 * The list after saving one report: its note redacted, stamped, and in place
 * of an earlier copy with the same id. Both hosts save through this, so the
 * redaction and the limit hold whatever the client sent.
 */
export function withResultReport(
  reports: readonly ResultReport[],
  request: SaveResultReportRequest,
  savedAt: string,
): { reports: ResultReport[]; saved: ResultReport } {
  const excerpt = redactReportNote(request.excerpt ?? '');
  const saved = ResultReportSchema.parse({
    id: request.id,
    kind: request.kind,
    reason: request.reason,
    ...(excerpt ? { excerpt } : {}),
    savedAt,
  });
  const others = reports.filter((report) => report.id !== saved.id);
  if (others.length >= RESULT_REPORT_LIMIT) throw new ResultReportLimitError();
  return { reports: [...others, saved], saved };
}

/** The list without one report; unchanged when it is not there. */
export function withoutResultReport(reports: readonly ResultReport[], id: string): ResultReport[] {
  return reports.filter((report) => report.id !== id);
}
