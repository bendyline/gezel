import { describe, expect, it } from 'vitest';
import { readableReportDrafts, redactReport, reportIssue } from './result-report.js';
import { PortableStore } from './runtime/store.js';
import { portableFixture } from './runtime/test-files.js';
import { RESULT_REPORT_DRAFT_LIMIT, ResultReportSchema } from './schemas/result-report.js';

describe('result reports', () => {
  const draft = {
    id: crypto.randomUUID(),
    kind: 'answer',
    reason: 'Privacy',
    excerpt: 'A private note for Mia',
  } as const;
  it('only puts fixed options in the public issue link', () => {
    const issue = reportIssue(draft);
    const url = new URL(issue.url);
    expect(url.origin + url.pathname).toBe('https://github.com/bendyline/gezel/issues/new');
    expect(url.searchParams.get('body')).toBe(issue.body);
    expect(url.searchParams.get('title')).toBe(issue.title);
    expect(reportIssue({ ...draft, excerpt: 'different', id: crypto.randomUUID() })).toEqual(issue);
    expect(ResultReportSchema.safeParse({ ...draft, credentials: 'secret' }).success).toBe(false);
    expect(ResultReportSchema.safeParse({ ...draft, reason: 'Mia' }).success).toBe(false);
    expect(redactReport('ask me@example.org token=xyz')).toBe('ask [email] [secret]');
  });
  it('keeps a draft through a restart and deletes it on request', async () => {
    const { store, options } = portableFixture();
    await store.ensureLayout();
    await store.saveResultReportDrafts([draft]);
    expect(await new PortableStore(options).resultReportDrafts()).toEqual([draft]);
    await store.saveResultReportDrafts([]);
    expect(await store.resultReportDrafts()).toEqual([]);
  });
  it('never lets a damaged or overfull file block saving and deleting', async () => {
    const many = Array.from({ length: RESULT_REPORT_DRAFT_LIMIT + 5 }, () => ({
      ...draft,
      id: crypto.randomUUID(),
    }));
    const kept = readableReportDrafts([{ id: 'not-a-uuid' }, ...many]);
    expect(kept).toEqual(many.slice(-RESULT_REPORT_DRAFT_LIMIT));
    expect(readableReportDrafts({ drafts: many })).toEqual([]);

    const { store, files } = portableFixture();
    await store.ensureLayout();
    await files.write('result-report-drafts.json', new TextEncoder().encode('{not json'));
    expect(await store.resultReportDrafts()).toEqual([]);
    await store.saveResultReportDrafts([draft]);
    expect(await store.resultReportDrafts()).toEqual([draft]);
  });
});
