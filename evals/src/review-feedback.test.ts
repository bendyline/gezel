import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GezelClient } from '@bendyline/gezel-client/node';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_REPAIR_POLICY,
  harnessCoaches,
  withDefaultRepairPolicy,
  withRepairPolicy,
} from './repair-policy.ts';
import {
  formatReviewMissingDeliverable,
  formatReviewNote,
  formatReviewRecovery,
  pageErrorObservations,
  reviewObservations,
} from './review-feedback.ts';
import { reviewMissingDeliverable } from './runner.ts';
import { postRuntimeFeedback } from './runtime-feedback.ts';
import { postMissingDeliverableFeedback, postSniffFeedback } from './sniff-feedback.ts';
import type { SniffResult } from './success-check.ts';
import { judgedArtifactText } from './trial-llm-judge.ts';
import type { EvalContext, EvalScenario } from './types.ts';

// The answer key a review note must never carry: the grader's signal names,
// its failure text, and the fix it knows.
const GRADER_SNIFF: SniffResult = {
  ok: false,
  signals: ['coverage-120-of-120', 'request-changes'],
  score: 5,
  missingRequiredSignals: ['no-false-missing-api'],
  failReason: 'remove the false missing-API claim; assuredApi is defined in src/api/assured-api.ts',
};

function makeClient(sessions: Array<{ id: string; gezelId: string; projectId?: string }> = []) {
  return {
    messageGezel: vi.fn().mockResolvedValue({ accepted: true }),
    sendChatMessage: vi.fn().mockResolvedValue({ accepted: true }),
    sendToChatSession: vi.fn().mockResolvedValue({ accepted: true }),
    listChatSessions: vi.fn().mockResolvedValue({
      sessions: sessions.map((s) => ({ ...s, lastActivityAt: '2027-01-01T10:00:00Z' })),
    }),
    listGezels: vi.fn().mockResolvedValue({ gezels: [] }),
    listInflightTurns: vi.fn().mockResolvedValue({ inflight: [] }),
    listWorkspaceWrites: vi.fn().mockResolvedValue({ entries: [] }),
    ensureGezel: vi.fn().mockResolvedValue({ gezelId: 'recruit', role: 'Developer' }),
  };
}

function reviewCtx(client: ReturnType<typeof makeClient>, logs: string[] = []): EvalContext {
  return {
    client: client as unknown as GezelClient,
    meesterId: 'meester-1',
    repairPolicy: 'review',
    log: (line) => logs.push(line),
    logChanged: () => {},
  };
}

describe('repair policy defaults', () => {
  const bare = { id: 'schema-migration', description: 'x' } as unknown as EvalScenario;

  it('gives a scenario with no policy the review policy', () => {
    expect(DEFAULT_REPAIR_POLICY).toBe('review');
    expect(withDefaultRepairPolicy(bare).repairPolicy).toBe('review');
  });

  it("keeps a scenario's own policy and an explicit run override", () => {
    const runtime = { ...bare, repairPolicy: 'runtime' } as EvalScenario;
    expect(withDefaultRepairPolicy(runtime)).toBe(runtime);
    expect(withDefaultRepairPolicy(withRepairPolicy(bare, 'harness')).repairPolicy).toBe('harness');
  });

  it('lets only harness (or a context built without a policy) coach', () => {
    expect(harnessCoaches('harness')).toBe(true);
    expect(harnessCoaches(undefined)).toBe(true);
    expect(harnessCoaches('review')).toBe(false);
    expect(harnessCoaches('runtime')).toBe(false);
  });
});

describe('review observations', () => {
  it('has nothing to say about a failure only the grader can see', () => {
    expect(reviewObservations('pr-review.md', GRADER_SNIFF)).toEqual([]);
  });

  it('reports a parse error, which any editor shows', () => {
    const sniff: SniffResult = {
      ok: false,
      signals: [],
      score: 1,
      failReason: 'inline <script> does not parse: Unexpected token } at line 40',
    };
    expect(reviewObservations('index.html', sniff)).toEqual([sniff.failReason]);
  });

  it('prefers what the scenario declares as observable', () => {
    const sniff: SniffResult = {
      ...GRADER_SNIFF,
      observations: ['`npx tsc --noEmit` reports: src/a.ts(3,1): error TS2304'],
    };
    expect(reviewObservations('src/a.ts', sniff)).toEqual(sniff.observations);
  });

  it('keeps only what a browser reports from a page check', () => {
    expect(pageErrorObservations([])).toEqual([]);
    expect(pageErrorObservations(['ReferenceError: board is not defined'])[0]).toContain(
      'ReferenceError: board is not defined',
    );
  });
});

describe('review note wording', () => {
  it('names the file and the problem, and nothing the grader knows', () => {
    const note = formatReviewNote('index.html', ['it throws a TypeError when opened']);
    expect(note).toContain('`index.html`');
    expect(note).toContain('TypeError');
    expect(note).not.toMatch(/scenario check|signal|eval|score|grader|checker/i);
  });

  it('asks for a missing file without coaching the tools', () => {
    const note = formatReviewMissingDeliverable('out/report.md', { nearMissPath: 'report.md' });
    expect(note).toContain("I don't see `out/report.md`");
    expect(note).toContain('`report.md`');
    expect(note).not.toMatch(/write_file|scenario check|eval/i);
  });

  it('asks to resume after a stopped turn without the check score', () => {
    const note = formatReviewRecovery({ lastTurnError: 'engine restarted', filePath: 'a.md' });
    expect(note).toContain('engine restarted');
    expect(note).not.toMatch(/score|check|failure:/i);
  });

  it('names a missing requested file only when the check reports it absent', () => {
    expect(reviewMissingDeliverable(null)).toBeNull();
    expect(
      reviewMissingDeliverable({ key: 'k', bytes: 900, repairFilePath: 'out/report.md' }),
    ).toBeNull();
    expect(
      reviewMissingDeliverable({
        key: 'k',
        bytes: 900,
        deliverableMissing: true,
        repairFilePath: 'out/report.md',
      }),
    ).toEqual({ path: 'out/report.md', surface: 'workspace' });
  });
});

describe('feedback under the review policy', () => {
  it('holds a failure only the grader can see instead of sending its verdict', async () => {
    const client = makeClient([{ id: 's1', gezelId: 'rina' }]);
    const logs: string[] = [];
    const result = await postSniffFeedback(reviewCtx(client, logs), 'pr-review.md', GRADER_SNIFF);
    expect(result.status).toBe('held');
    expect(client.messageGezel).not.toHaveBeenCalled();
    expect(logs.join('\n')).toContain('review policy');
  });

  it('sends a plain note for an observable problem, with no file-turn intent', async () => {
    const client = makeClient([{ id: 's1', gezelId: 'rina' }]);
    const sniff: SniffResult = {
      ok: false,
      signals: ['grid'],
      score: 2,
      missingRequiredSignals: ['js-parses', 'win-detect'],
      failReason: 'inline <script> does not parse: Unexpected end of input',
    };
    const result = await postSniffFeedback(reviewCtx(client), 'index.html', sniff);
    expect(result.status).toBe('sent');
    const body = client.messageGezel.mock.calls[0]![1];
    expect(body.text).toContain('Unexpected end of input');
    expect(body.text).not.toMatch(/win-detect|js-parses|grid|scenario check|Signals/);
    expect(body.fileTurnIntent).toBeUndefined();
  });

  it('does not repeat an identical list because the check moved to another file', async () => {
    const client = makeClient([{ id: 's1', gezelId: 'riley' }]);
    const ctx = reviewCtx(client);
    const sniff: SniffResult = {
      ok: false,
      signals: [],
      score: 3,
      failReason: 'grader text',
      observations: ['`MIGRATION.md` does not exist yet'],
    };
    await postSniffFeedback(ctx, 'src/handlers.ts', sniff, { sourceText: 'a' });
    const second = await postSniffFeedback(ctx, 'tests/migrate.test.ts', sniff, {
      sourceText: 'b',
    });
    expect(client.messageGezel).toHaveBeenCalledTimes(1);
    expect(second.status).toBe('deduped');
  });

  it('never recruits a Developer for a missing file', async () => {
    const client = makeClient([{ id: 's1', gezelId: 'jules', projectId: 'office' }]);
    await postMissingDeliverableFeedback(reviewCtx(client), 'report.md', {
      minPolls: 1,
      projectId: 'office',
    });
    expect(client.ensureGezel).not.toHaveBeenCalled();
    const sent = [...client.messageGezel.mock.calls, ...client.sendChatMessage.mock.calls];
    expect(sent).toHaveLength(1);
    const text = String(sent[0]![1].text ?? sent[0]![1].message);
    expect(text).toContain("I don't see `report.md`");
    expect(text).not.toMatch(/scenario check|write_file/);
  });

  it('keeps page assertions private and passes on browser errors', async () => {
    const client = makeClient([{ id: 's1', gezelId: 'bo' }]);
    const report = {
      ran: true,
      passed: [],
      failed: [{ name: 'click-marks-a-cell', why: 'clicking cell 0 left it empty' }],
      pageErrors: [],
    };
    await postRuntimeFeedback(reviewCtx(client), 'index.html', report, '<html></html>');
    expect(client.messageGezel).not.toHaveBeenCalled();

    await postRuntimeFeedback(
      reviewCtx(client),
      'index.html',
      { ...report, pageErrors: ['TypeError: cells is undefined'] },
      '<html>2</html>',
    );
    expect(client.messageGezel).toHaveBeenCalledTimes(1);
    const text = client.messageGezel.mock.calls[0]![1].text as string;
    expect(text).toContain('TypeError: cells is undefined');
    expect(text).not.toContain('click-marks-a-cell');
  });
});

describe('judged artifact companions', () => {
  let root: string | undefined;
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('shows the judge the outputs a summary report describes', async () => {
    root = await mkdtemp(join(tmpdir(), 'gezel-judge-'));
    const project = join(root, 'workspace', 'office');
    await mkdir(join(project, 'invoices'), { recursive: true });
    await writeFile(join(project, 'report.md'), '# Run summary');
    await writeFile(join(project, 'invoices', '2026-042.html'), '<h1>Invoice 2026-042</h1>');
    await writeFile(join(project, 'invoices', 'notes.txt'), 'scratch');

    const text = judgedArtifactText(root, join(project, 'report.md'), [
      { dir: 'invoices', ext: ['html'] },
    ]);
    expect(text).toContain('# Run summary');
    expect(text).toContain('Also produced: invoices/2026-042.html');
    expect(text).toContain('Invoice 2026-042');
    expect(text).not.toContain('scratch');
  });
});
