import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type ConnectorTypeManifest,
  type GezelConfig,
  type GitHubPullDetail,
  SECURITY_PRESETS,
  type Task,
} from '@bendyline/gezel';
import type { SecretStore } from '@bendyline/gezel-inference/internal/secrets/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../../fs/store.js';
import { ConnectorActionManager } from '../actions.js';
import { enforceConsent } from '../consent.js';
import { clearConnectorTaskPublishers, runConnectorTaskPublish } from '../task-publish.js';
import {
  MAX_LINE_COMMENTS,
  REVIEW_COMMENT_MARKER,
  type ReviewLineComment,
  commentableLines,
  findingKey,
  isOutsidePullRequest,
  placeFindings,
  registerGitHubReviewAdapters,
  renderReviewComment,
} from './github-review.js';

const REPO = 'https://github.com/acme/widgets';
const REPORT = [
  '# Pull Request Review — PR #12: Faster widgets',
  '',
  '## Summary',
  'Changes the cache. No findings.',
  '',
  '## Verdict',
  'Verdict: approve',
].join('\n');

/** A report with findings, one of them carrying a suggestion. */
const REPORT_WITH_FINDINGS = [
  '# Pull Request Review — PR #12: Faster widgets',
  '',
  '## Summary',
  'Changes the cache.',
  '',
  '## Findings',
  '| # | Severity | Source | File | Line | Finding | Recommendation |',
  '|---|----------|--------|------|------|---------|----------------|',
  '| 1 | major | B1-1 | `src/cache.ts` | 12 | When `get` misses, the value is never stored. | Store it after the fetch. |',
  '| 2 | minor | B1-2 | `src/cache.ts` | 40 | The timeout is read twice. | Read it once. |',
  '| 3 | nit | B1-3 | `README.md` | 3 | The example names the old flag. | Rename it. |',
  '',
  '## Verdict',
  'Verdict: request-changes',
  'One major finding.',
  '',
  '## Suggested changes',
  '',
  '### Finding 1 — `src/cache.ts:11-12`',
  '',
  '```suggestion',
  '  const value = await fetch(key);',
  '  cache.set(key, value);',
  '```',
].join('\n');

/** The pull request's diff: cache.ts shows lines 10-14, README.md shows 1-4. */
const DIFF_FILES = [
  {
    filename: 'src/cache.ts',
    status: 'modified',
    additions: 2,
    deletions: 1,
    changes: 3,
    patch: [
      '@@ -10,4 +10,5 @@ export async function get(key) {',
      '   const hit = cache.get(key);',
      '-  return hit ?? fetch(key);',
      '+  if (hit) return hit;',
      '+  const value = await fetch(key);',
      '   return value;',
      ' }',
    ].join('\n'),
  },
  {
    filename: 'README.md',
    status: 'modified',
    additions: 1,
    deletions: 1,
    changes: 2,
    patch: ['@@ -1,4 +1,4 @@', ' # Widgets', ' ', '-Use --old.', '+Use --new.', ' Done.'].join(
      '\n',
    ),
  },
];

const MANIFEST = {
  schemaVersion: 1,
  kind: 'connector-type',
  id: 'github-review',
  name: 'GitHub pull request reviews',
  description: 'Posts finished reviews.',
  tags: [],
  maintainer: { name: 'Gezel' },
  version: '1.0.0',
  releasedAt: '2026-12-08T00:00:00Z',
  driver: 'native',
  source: { adapterId: 'github-review' },
  normalize: { kind: 'native' },
  actions: [{ name: 'post', consentScope: 'github-review' }],
  availableVersions: ['1.0.0'],
} as unknown as ConnectorTypeManifest;

describe('the review comment', () => {
  it('carries the marker, the report and where it was read', () => {
    const body = renderReviewComment({
      report: REPORT,
      reviewedSha: 'a'.repeat(40),
      headSha: 'b'.repeat(40),
    });
    expect(body.startsWith(REVIEW_COMMENT_MARKER)).toBe(true);
    expect(body).toContain('Verdict: approve');
    expect(body).toContain('Reviewed with Gezel at `aaaaaaa`.');
    expect(body).toContain('newer commits than this review read');
    expect(renderReviewComment({ report: REPORT })).not.toContain('newer commits');
  });

  it('stays under what GitHub accepts', () => {
    const body = renderReviewComment({ report: 'x'.repeat(80_000) });
    expect(body.length).toBeLessThan(65_000);
    expect(body).toContain('The rest of the review is on the computer that wrote it.');
  });
});

describe('placing findings on their lines', () => {
  const commentable = new Map(DIFF_FILES.map((f) => [f.filename, commentableLines(f.patch)]));

  it('knows which lines the diff shows, removed lines excluded', () => {
    expect([...commentableLines(DIFF_FILES[0]!.patch)]).toEqual([10, 11, 12, 13, 14]);
    expect(commentableLines(undefined).size).toBe(0);
  });

  it('places what the diff shows, most severe first, with the suggestion on its range', async () => {
    const { parsePrReviewFindings, parsePrReviewSuggestions } = await import(
      '@bendyline/gezel/checks'
    );
    const { comments, placedSuggestions } = placeFindings({
      findings: parsePrReviewFindings(REPORT_WITH_FINDINGS),
      suggestions: parsePrReviewSuggestions(REPORT_WITH_FINDINGS),
      commentable,
    });
    // Finding 2 cites line 40, which the diff does not show: summary only.
    expect(comments.map((c) => [c.path, c.startLine, c.line])).toEqual([
      ['src/cache.ts', 11, 12],
      ['README.md', undefined, 3],
    ]);
    expect(placedSuggestions).toEqual(new Set([1]));
    const first = comments[0]!;
    expect(first.body.startsWith(first.key)).toBe(true);
    expect(first.body).toContain('**Major** · B1-1');
    expect(first.body).toContain('```suggestion\n  const value = await fetch(key);');
    expect(first.key).toBe(
      findingKey('src/cache.ts', 'When `get` misses, the value is never stored.'),
    );
  });

  it('keeps a finding on its own line when its suggestion reaches past the diff', () => {
    const { comments, placedSuggestions } = placeFindings({
      findings: [{ number: 1, path: 'src/cache.ts', line: 12, finding: 'Stored late.' }],
      suggestions: [{ number: 1, path: 'src/cache.ts', startLine: 12, line: 16, code: 'x' }],
      commentable,
    });
    expect(comments.map((c) => [c.startLine, c.line])).toEqual([[undefined, 12]]);
    expect(comments[0]?.body).not.toContain('```suggestion');
    expect(placedSuggestions.size).toBe(0);
  });

  it('stops at a readable number of comments', () => {
    const many = Array.from({ length: MAX_LINE_COMMENTS + 5 }, (_, i) => ({
      number: i + 1,
      path: 'src/cache.ts',
      line: 12,
      finding: `Finding ${i + 1}.`,
    }));
    expect(placeFindings({ findings: many, suggestions: [], commentable }).comments).toHaveLength(
      MAX_LINE_COMMENTS,
    );
  });
});

describe('outside pull requests', () => {
  it('are forks by people without write access, and anything GitHub left unsaid', () => {
    expect(isOutsidePullRequest({ fromFork: true, authorAssociation: 'CONTRIBUTOR' })).toBe(true);
    expect(
      isOutsidePullRequest({ fromFork: true, authorAssociation: 'FIRST_TIME_CONTRIBUTOR' }),
    ).toBe(true);
    expect(isOutsidePullRequest({ fromFork: true, authorAssociation: 'COLLABORATOR' })).toBe(false);
    expect(isOutsidePullRequest({ fromFork: false, authorAssociation: 'NONE' })).toBe(false);
    expect(isOutsidePullRequest({})).toBe(true);
  });
});

describe('publishing a finished review', () => {
  let home: string;
  let store: Store;
  let projectId: string;
  let posted: Array<{ num: number; marker: string; body: string }>;
  let reviews: Array<{ num: number; commitId: string; comments: ReviewLineComment[] }>;
  let refuseLines: string | null;
  let pull: Partial<GitHubPullDetail>;
  let config: Partial<GezelConfig>;
  let notes: string[];
  let cards: string[];
  let actions: ConnectorActionManager;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'gezel-review-publish-'));
    store = new Store({ home });
    await store.ensureLayout();
    projectId = (await store.createProject({ name: 'Widgets', github: { url: REPO } })).id;
    posted = [];
    reviews = [];
    refuseLines = null;
    notes = [];
    cards = [];
    config = {};
    pull = { number: 12, headSha: 'a'.repeat(40), fromFork: false, authorAssociation: 'MEMBER' };
    clearConnectorTaskPublishers();
    registerGitHubReviewAdapters({
      project: async (id) => (await store.getProject(id))!,
      prs: {
        getPullRequest: async () => pull as GitHubPullDetail,
        upsertMarkedComment: async (_project, num, marker, body) => {
          posted.push({ num, marker, body });
          return {
            id: 1,
            url: 'https://github.com/acme/widgets/pull/12#issuecomment-1',
            updated: false,
          };
        },
        listFiles: async () => DIFF_FILES as never,
        postCommentReview: async (_project, num, args) => {
          if (refuseLines) throw new Error(refuseLines);
          reviews.push({ num, commitId: args.commitId, comments: [...args.comments] });
          return { posted: args.comments.length, skipped: 0 };
        },
      },
    });
    actions = new ConnectorActionManager({
      store: Object.assign(Object.create(store), {
        readConfig: async () => ({ ...(await store.readConfig()), ...config }),
      }) as Store,
      secrets: {} as SecretStore,
      catalog: { get: async () => ({ manifest: MANIFEST }) } as never,
    });
    await store.writeProjectArtifact(projectId, 'tasks/7/pr-review.md', REPORT);
  });

  afterEach(async () => {
    clearConnectorTaskPublishers();
    await rm(home, { recursive: true, force: true });
  });

  async function bindReviews(settings: Record<string, unknown> = {}): Promise<void> {
    await store.updateProject(projectId, {
      connectors: [
        {
          id: 'reviews-1',
          type: 'github-review',
          displayName: 'Pull request reviews',
          config: settings,
        },
      ],
    });
  }

  const task = (): Task =>
    ({
      ref: `${projectId}/7`,
      num: 7,
      projectId,
      artifactDir: 'tasks/7',
      craftbookParams: { number: '12', workPath: 'tasks/7' },
      checkout: { kind: 'pull-request', number: 12, headSha: 'a'.repeat(40), ownerNum: 7 },
      craftbook: {
        connectors: [
          { typeId: 'github-pulls', checkout: true },
          {
            typeId: 'github-review',
            optional: true,
            publish: { action: 'post', file: '{{workPath}}/pr-review.md' },
          },
        ],
      },
    }) as unknown as Task;

  const publish = () =>
    runConnectorTaskPublish(
      {
        store: Object.assign(Object.create(store), {
          readConfig: async () => ({ ...(await store.readConfig()), ...config }),
        }) as Store,
        actions,
        note: async (_t, text) => void notes.push(text),
        fileCard: async (_p, draftId) => void cards.push(draftId),
      },
      task(),
    );

  it('holds for approval by default, with a card, and posts nothing', async () => {
    await bindReviews();
    const [outcome] = await publish();
    expect(outcome).toMatchObject({ status: 'held', subject: 'the review of pull request #12' });
    expect(posted).toEqual([]);
    expect(cards).toHaveLength(1);
    expect(notes[0]).toContain('waits for your approval');
    const { pending } = await actions.list((await store.getProject(projectId))!);
    expect(pending).toMatchObject([{ status: 'queued', action: 'post', bindingId: 'reviews-1' }]);
    expect(String((pending[0]?.input as { body: string }).body)).toContain('Verdict: approve');

    // The person's Approve posts exactly what was held.
    const approved = await actions.commit(
      (await store.getProject(projectId))!,
      pending[0]!.draftId,
      {
        attended: true,
      },
    );
    expect(approved.status).toBe('committed');
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ num: 12, marker: REVIEW_COMMENT_MARKER });
  });

  it('lets no gezel draft a review post, or commit one that is waiting', async () => {
    await bindReviews();
    const project = (await store.getProject(projectId))!;
    await expect(
      actions.draft(
        project,
        { bindingId: 'reviews-1', action: 'post', input: { number: 12, body: 'LGTM, ship it' } },
        { agentInitiated: true },
      ),
    ).rejects.toThrow(/a gezel cannot draft one/);

    // A held review, perhaps edited in the outbox, still waits for the person.
    const [held] = await publish();
    expect(held).toMatchObject({ status: 'held' });
    const draftId = (held as { draftId: string }).draftId;
    await expect(
      actions.commit(project, draftId, { agentInitiated: true, attended: true }),
    ).rejects.toThrow(/only you approve/);
    expect(posted).toEqual([]);
  });

  it('posts without asking when the owner allowed it', async () => {
    await bindReviews({ postWithoutApproval: true });
    const [outcome] = await publish();
    expect(outcome).toMatchObject({ status: 'committed' });
    expect(posted).toHaveLength(1);
    expect(posted[0]?.body).toContain('Reviewed with Gezel at `aaaaaaa`.');
    expect(notes).toEqual(['Published the review of pull request #12 to Pull request reviews.']);
    expect(cards).toEqual([]);
  });

  it('puts findings on their lines as one comment-only review, with the summary beside it', async () => {
    await store.writeProjectArtifact(projectId, 'tasks/7/pr-review.md', REPORT_WITH_FINDINGS);
    await bindReviews({ postWithoutApproval: true });
    const [outcome] = await publish();
    expect(outcome).toMatchObject({ status: 'committed' });
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ num: 12, commitId: 'a'.repeat(40) });
    expect(reviews[0]?.comments.map((c) => [c.path, c.line])).toEqual([
      ['src/cache.ts', 12],
      ['README.md', 3],
    ]);
    const summary = posted[0]!.body;
    expect(summary).toContain('2 findings are also commented on their lines.');
    // The placed suggestion lives on its lines; every finding stays in the summary.
    expect(summary).not.toContain('## Suggested changes');
    expect(summary).toContain('The timeout is read twice.');
  });

  it('keeps to the summary when the pull request moved on after the review', async () => {
    await store.writeProjectArtifact(projectId, 'tasks/7/pr-review.md', REPORT_WITH_FINDINGS);
    pull = { ...pull, headSha: 'c'.repeat(40) };
    await bindReviews({ postWithoutApproval: true });
    await publish();
    expect(reviews).toEqual([]);
    expect(posted[0]?.body).toContain('## Suggested changes');
    expect(posted[0]?.body).toContain('newer commits than this review read');
  });

  it('keeps the summary posted when GitHub refuses the line comments, and says so', async () => {
    await store.writeProjectArtifact(projectId, 'tasks/7/pr-review.md', REPORT_WITH_FINDINGS);
    refuseLines = 'Unprocessable Entity: Line could not be resolved';
    await bindReviews({ postWithoutApproval: true });
    const [outcome] = await publish();
    expect(outcome).toMatchObject({ status: 'committed' });
    expect(posted).toHaveLength(1);
    expect(notes[0]).toContain('GitHub did not take its line comments');
    expect(notes[0]).toContain('every finding is in the summary');
  });

  it('still holds a fork by someone without write access, unless that is allowed too', async () => {
    pull = { ...pull, fromFork: true, authorAssociation: 'CONTRIBUTOR' };
    await bindReviews({ postWithoutApproval: true });
    const [held] = await publish();
    expect(held).toMatchObject({ status: 'held' });
    expect(notes[0]).toContain('it comes from a fork by someone without write access');
    expect(posted).toEqual([]);

    await bindReviews({ postWithoutApproval: true, postOnOutsidePullRequests: true });
    const [sent] = await publish();
    expect(sent).toMatchObject({ status: 'committed' });
    expect(posted).toHaveLength(1);
  });

  it('holds when the security level keeps gezels from posting', async () => {
    config = {
      securityPolicy: { level: 'super-lockdown', ...SECURITY_PRESETS['super-lockdown'] },
    } as Partial<GezelConfig>;
    await bindReviews({ postWithoutApproval: true });
    const [outcome] = await publish();
    expect(outcome).toMatchObject({ status: 'held' });
    expect(notes[0]).toContain('the security level keeps gezels from posting on their own');
    expect(posted).toEqual([]);
  });

  it('does nothing without the connection, and says so when the report is missing', async () => {
    expect(await publish()).toEqual([]);
    expect(notes).toEqual([]);

    await bindReviews({ postWithoutApproval: true });
    await rm(join(store.projectArtifactsDir(projectId), 'tasks', '7', 'pr-review.md'));
    const [outcome] = await publish();
    expect(outcome).toMatchObject({ status: 'failed' });
    expect(notes[0]).toContain('the task left nothing at tasks/7/pr-review.md to publish');
    expect(posted).toEqual([]);
  });

  it('refuses a review that would carry a secret or a data-drop address, whoever approves', async () => {
    await bindReviews();
    const project = (await store.getProject(projectId))!;
    const binding = project.connectors![0]!;
    const secret = await enforceConsent('github-review', {
      project,
      binding,
      action: 'post',
      data: {},
      input: { number: 12, body: `token ghp_${'a'.repeat(36)}` },
    });
    expect(secret).toMatchObject({ ok: false });
    const metadata = await enforceConsent('github-review', {
      project,
      binding,
      action: 'post',
      data: {},
      input: { number: 12, body: 'see http://169.254.169.254/latest/meta-data' },
    });
    expect(metadata).toMatchObject({ ok: false });
    const fine = await enforceConsent('github-review', {
      project,
      binding,
      action: 'post',
      data: {},
      input: { number: 12, body: REPORT },
    });
    expect(fine).toMatchObject({ ok: true });
    expect(
      await enforceConsent('github-review', {
        project,
        binding,
        action: 'post',
        data: {},
        input: {},
      }),
    ).toMatchObject({ ok: false, reason: 'the draft names no pull request number' });

    // A line comment is posted text too.
    const key = findingKey('src/cache.ts', 'leak');
    const inline = (body: string) => ({
      number: 12,
      body: REPORT,
      inline: {
        commitId: 'a'.repeat(40),
        body: 'Comments.',
        comments: [{ path: 'src/cache.ts', line: 12, body: `${key}\n${body}`, key }],
      },
    });
    const judge = (input: unknown) =>
      enforceConsent('github-review', { project, binding, action: 'post', data: {}, input });
    expect(await judge(inline(`token ghp_${'b'.repeat(36)}`))).toMatchObject({ ok: false });
    expect(await judge(inline('Stored late.'))).toMatchObject({ ok: true });
    // A line comment without its finding's mark is not one the runtime wrote.
    const unmarked = inline('Stored late.');
    unmarked.inline.comments[0]!.body = 'Stored late.';
    expect(await judge(unmarked)).toMatchObject({ ok: false });
  });
});
