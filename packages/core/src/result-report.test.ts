import { describe, expect, it } from 'vitest';
import {
  ResultReportLimitError,
  readableResultReports,
  redactReportNote,
  resultReportIssue,
  resultReportsOffered,
  withResultReport,
  withoutResultReport,
} from './result-report.js';
import { RESULT_REPORT_LIMIT, type ResultReport } from './schemas/result-report.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AT = '2026-12-13T10:00:00.000Z';

describe('resultReportsOffered', () => {
  it('offers reports in store builds and in debug mode only', () => {
    expect(resultReportsOffered({ distributionProfile: 'store' })).toBe(true);
    expect(resultReportsOffered({ distributionProfile: 'standard', debugMode: true })).toBe(true);
    expect(resultReportsOffered({ distributionProfile: 'standard' })).toBe(false);
    expect(resultReportsOffered({})).toBe(false);
  });
});

describe('resultReportIssue', () => {
  it('carries only the fixed choices and the version', () => {
    const issue = resultReportIssue({ kind: 'media', reason: 'Privacy' }, '1.26347.3');
    expect(issue.title).toBe('Generated picture or media · Privacy');
    expect(issue.body).toContain('Gezel 1.26347.3');
    expect(issue.url).toContain('github.com/bendyline/gezel/issues/new');
  });

  it('never takes a note, even one passed in by mistake', () => {
    const issue = resultReportIssue({
      kind: 'answer',
      reason: 'Other',
      excerpt: 'Mia in second grade',
    } as ResultReport);
    expect(issue.url).not.toContain('Mia');
  });
});

describe('redactReportNote', () => {
  it('takes out addresses, secrets and phone numbers', () => {
    expect(redactReportNote('mail me@example.com, key sk-abc123 and call 555 123 4567')).toBe(
      'mail [email], key [secret] and call [number]',
    );
  });
});

describe('saving reports', () => {
  it('redacts, stamps and replaces an earlier copy', () => {
    const first = withResultReport([], { id: id(1), kind: 'answer', reason: 'Other' }, AT);
    const { reports, saved } = withResultReport(
      first.reports,
      { id: id(1), kind: 'answer', reason: 'Privacy', excerpt: 'from me@example.com' },
      AT,
    );
    expect(reports).toEqual([saved]);
    expect(saved).toEqual({
      id: id(1),
      kind: 'answer',
      reason: 'Privacy',
      excerpt: 'from [email]',
      savedAt: AT,
    });
  });

  it('refuses a new report past the limit but still updates one already saved', () => {
    const full = Array.from({ length: RESULT_REPORT_LIMIT }, (_, n) => ({
      id: id(n),
      kind: 'file' as const,
      reason: 'Other' as const,
    }));
    expect(() =>
      withResultReport(full, { id: id(999), kind: 'file', reason: 'Other' }, AT),
    ).toThrow(ResultReportLimitError);
    expect(
      withResultReport(full, { id: id(3), kind: 'file', reason: 'Privacy' }, AT).saved.reason,
    ).toBe('Privacy');
  });

  it('deletes by id', () => {
    const { reports } = withResultReport([], { id: id(1), kind: 'answer', reason: 'Other' }, AT);
    expect(withoutResultReport(reports, id(1))).toEqual([]);
  });

  it('reads stored reports leniently', () => {
    expect(
      readableResultReports([{ id: id(1), kind: 'answer', reason: 'Other' }, { id: 'bad' }, 3]),
    ).toEqual([{ id: id(1), kind: 'answer', reason: 'Other' }]);
    expect(readableResultReports({ not: 'a list' })).toEqual([]);
  });
});
