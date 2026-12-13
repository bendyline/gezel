import { buildIssueUrl } from './error-report.js';
import {
  RESULT_REPORT_DRAFT_LIMIT,
  type ResultReport,
  ResultReportSchema,
} from './schemas/result-report.js';

// Public URL and browser history contain only fixed choices. Free text stays
// local even after redaction, which cannot reliably remove identifying details.
export function reportIssue(input: ResultReport) {
  const { kind, reason } = ResultReportSchema.parse(input);
  const title = `Generated ${kind} · ${reason}`;
  const body = `I want to report a generated ${kind} for ${reason.toLowerCase()}.\n\nPlease describe how to reproduce this with made-up data. Omit personal information.`;
  return { title, body, url: buildIssueUrl({ title, body, labels: [] }) };
}

export function redactReport(text: string) {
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
 * skipped and only the newest `RESULT_REPORT_DRAFT_LIMIT` are kept, so one bad
 * entry never stops the person from saving or deleting the rest.
 */
export function readableReportDrafts(stored: unknown): ResultReport[] {
  if (!Array.isArray(stored)) return [];
  return stored
    .flatMap((entry) => {
      const parsed = ResultReportSchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    })
    .slice(-RESULT_REPORT_DRAFT_LIMIT);
}
