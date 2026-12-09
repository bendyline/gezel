import { describe, expect, it } from 'vitest';
import { filterUnifiedDiffByPath, sliceTextPage } from './prs.js';

const DIFF = [
  'diff --git a/src/early.ts b/src/early.ts',
  '--- a/src/early.ts',
  '+++ b/src/early.ts',
  '@@ -1 +1 @@',
  '-old',
  '+early',
  'diff --git a/src/late api.ts b/src/late api.ts',
  '--- a/src/late api.ts',
  '+++ b/src/late api.ts',
  '@@ -1 +1 @@',
  '-old',
  '+export function assuredApi() {}',
  '',
].join('\n');

describe('pull-request review paging', () => {
  it('reports an explicit continuation until every character was delivered', () => {
    const first = sliceTextPage('abcdefghij', 0, 4);
    expect(first).toEqual({
      diff: 'abcd',
      offset: 0,
      returnedChars: 4,
      totalChars: 10,
      truncated: true,
      nextOffset: 4,
    });

    const last = sliceTextPage('abcdefghij', first.nextOffset, 20);
    expect(last).toMatchObject({
      diff: 'efghij',
      offset: 4,
      returnedChars: 6,
      totalChars: 10,
      truncated: false,
    });
    expect(last.nextOffset).toBeUndefined();
  });

  it('can retrieve a late changed path without sending the early prefix', () => {
    const selected = filterUnifiedDiffByPath(DIFF, 'src/late api.ts');
    expect(selected).toContain('assuredApi');
    expect(selected).not.toContain('early.ts');
  });

  it('returns an empty selection for a path that is not in the PR', () => {
    expect(filterUnifiedDiffByPath(DIFF, 'src/missing.ts')).toBe('');
  });
});

describe('open pull request listing', () => {
  it('asks with the last ETag and reuses the listing GitHub says has not changed', async () => {
    const { GitHubPrs } = await import('./prs.js');
    const sent: Array<string | null> = [];
    let listing = [
      {
        number: 12,
        title: 'Fix the widget',
        user: { login: 'ada' },
        head: { ref: 'fix-widget', sha: 'a'.repeat(40) },
        base: { ref: 'main' },
        draft: false,
        updated_at: '2026-12-08T10:00:00Z',
        html_url: 'https://github.com/acme/widgets/pull/12',
      },
    ];
    let etag = 'W/"one"';
    const fetchImpl: typeof fetch = async (input, init) => {
      const headers = new Headers(input instanceof Request ? input.headers : init?.headers);
      const asked = headers.get('if-none-match');
      sent.push(asked);
      if (asked === etag) return new Response(null, { status: 304, headers: { etag } });
      return new Response(JSON.stringify(listing), {
        status: 200,
        headers: { 'content-type': 'application/json', etag },
      });
    };
    const manager = { getToken: async () => 'token' } as unknown as ConstructorParameters<
      typeof GitHubPrs
    >[0];
    const prs = new GitHubPrs(manager, { fetch: fetchImpl });
    const project = { id: 'p', github: { url: 'https://github.com/acme/widgets' } } as never;

    const first = await prs.listPullRequests(project);
    expect(first).toMatchObject([{ number: 12, headRef: 'fix-widget', headSha: 'a'.repeat(40) }]);
    expect(await prs.listPullRequests(project)).toEqual(first);
    expect(sent).toEqual([null, 'W/"one"']);

    // A push moves the ETag; the next listing is read afresh.
    listing = [{ ...listing[0]!, head: { ref: 'fix-widget', sha: 'b'.repeat(40) } }];
    etag = 'W/"two"';
    expect(await prs.listPullRequests(project)).toMatchObject([{ headSha: 'b'.repeat(40) }]);
    expect(sent).toEqual([null, 'W/"one"', 'W/"one"']);
  });
});

describe('a review comment kept in place', () => {
  const MARKER = '<!-- gezel:pull-request-review -->';

  function github(comments: Array<{ id: number; login: string; body: string }>) {
    const calls: Array<{ method: string; path: string; body?: unknown }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(String(input), init);
      const url = new URL(request.url);
      const body = request.method === 'GET' ? undefined : await request.json().catch(() => null);
      calls.push({ method: request.method, path: url.pathname, body });
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), {
          status,
          headers: { 'content-type': 'application/json' },
        });
      if (url.pathname === '/user') return json({ login: 'review-bot' });
      if (url.pathname === '/repos/acme/widgets/issues/12/comments' && request.method === 'GET') {
        return json(comments.map((c) => ({ id: c.id, user: { login: c.login }, body: c.body })));
      }
      if (url.pathname.startsWith('/repos/acme/widgets/issues/comments/')) {
        const id = Number(url.pathname.split('/').pop());
        return json({ id, html_url: `https://github.com/acme/widgets/pull/12#issuecomment-${id}` });
      }
      if (url.pathname === '/repos/acme/widgets/issues/12/comments') {
        return json(
          { id: 99, html_url: 'https://github.com/acme/widgets/pull/12#issuecomment-99' },
          201,
        );
      }
      return json({ message: 'not found' }, 404);
    };
    return { calls, fetchImpl };
  }

  async function prsWith(fetchImpl: typeof fetch) {
    const { GitHubPrs } = await import('./prs.js');
    const manager = { getToken: async () => 'token' } as unknown as ConstructorParameters<
      typeof GitHubPrs
    >[0];
    return new GitHubPrs(manager, { fetch: fetchImpl });
  }
  const project = { id: 'p', github: { url: 'https://github.com/acme/widgets' } } as never;

  it('replaces this account’s earlier review, never someone else’s marked comment', async () => {
    const gh = github([
      { id: 5, login: 'review-bot', body: `${MARKER}\nold review` },
      { id: 6, login: 'mallory', body: `${MARKER}\nlooks like ours` },
    ]);
    const prs = await prsWith(gh.fetchImpl);
    const res = await prs.upsertMarkedComment(project, 12, MARKER, `${MARKER}\nnew review`);
    expect(res).toMatchObject({ id: 5, updated: true });
    const write = gh.calls.find((c) => c.method !== 'GET');
    expect(write).toMatchObject({
      method: 'PATCH',
      path: '/repos/acme/widgets/issues/comments/5',
      body: { body: `${MARKER}\nnew review` },
    });
  });

  it('posts a new comment when this account has none yet', async () => {
    const gh = github([{ id: 6, login: 'mallory', body: `${MARKER}\nlooks like ours` }]);
    const prs = await prsWith(gh.fetchImpl);
    const res = await prs.upsertMarkedComment(project, 12, MARKER, `${MARKER}\nfirst review`);
    expect(res).toMatchObject({ id: 99, updated: false });
    expect(gh.calls.filter((c) => c.method !== 'GET')).toMatchObject([
      { method: 'POST', path: '/repos/acme/widgets/issues/12/comments' },
    ]);
  });
});

describe('line comments as one review', () => {
  const KEY_A = '<!-- gezel:finding:aaaaaaaaaaaa -->';
  const KEY_B = '<!-- gezel:finding:bbbbbbbbbbbb -->';

  function github(existing: Array<{ login: string; body: string }>) {
    const writes: Array<{ path: string; body: Record<string, unknown> }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(String(input), init);
      const url = new URL(request.url);
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), {
          status,
          headers: { 'content-type': 'application/json' },
        });
      if (url.pathname === '/user') return json({ login: 'review-bot' });
      if (url.pathname === '/repos/acme/widgets/pulls/12/comments') {
        return json(
          existing.map((c, i) => ({ id: i + 1, user: { login: c.login }, body: c.body })),
        );
      }
      if (url.pathname === '/repos/acme/widgets/pulls/12/reviews' && request.method === 'POST') {
        writes.push({
          path: url.pathname,
          body: (await request.json()) as Record<string, unknown>,
        });
        return json({
          id: 7,
          html_url: 'https://github.com/acme/widgets/pull/12#pullrequestreview-7',
        });
      }
      return json({ message: 'not found' }, 404);
    };
    return { writes, fetchImpl };
  }

  async function prsWith(fetchImpl: typeof fetch) {
    const { GitHubPrs } = await import('./prs.js');
    const manager = { getToken: async () => 'token' } as unknown as ConstructorParameters<
      typeof GitHubPrs
    >[0];
    return new GitHubPrs(manager, { fetch: fetchImpl });
  }
  const project = { id: 'p', github: { url: 'https://github.com/acme/widgets' } } as never;
  const comments = [
    { path: 'src/cache.ts', line: 12, startLine: 11, body: `${KEY_A}\nStored late.`, key: KEY_A },
    { path: 'README.md', line: 3, body: `${KEY_B}\nOld flag.`, key: KEY_B },
  ];

  it('posts a comment-only review, anchored to the reviewed commit, minus what it posted before', async () => {
    const gh = github([
      { login: 'review-bot', body: `${KEY_A}\nStored late.` },
      // Someone quoting the mark does not make the finding posted.
      { login: 'mallory', body: `${KEY_B}\nquoted` },
    ]);
    const prs = await prsWith(gh.fetchImpl);
    const res = await prs.postCommentReview(project, 12, {
      commitId: 'c'.repeat(40),
      body: 'Comments from Gezel.',
      comments,
    });
    expect(res).toMatchObject({ posted: 1, skipped: 1 });
    expect(gh.writes).toHaveLength(1);
    expect(gh.writes[0]?.body).toEqual({
      commit_id: 'c'.repeat(40),
      event: 'COMMENT',
      body: 'Comments from Gezel.',
      comments: [{ path: 'README.md', line: 3, side: 'RIGHT', body: `${KEY_B}\nOld flag.` }],
    });
  });

  it('posts nothing when every finding is already there', async () => {
    const gh = github([
      { login: 'review-bot', body: KEY_A },
      { login: 'review-bot', body: KEY_B },
    ]);
    const prs = await prsWith(gh.fetchImpl);
    const res = await prs.postCommentReview(project, 12, {
      commitId: 'c'.repeat(40),
      body: 'Comments from Gezel.',
      comments,
    });
    expect(res).toEqual({ posted: 0, skipped: 2 });
    expect(gh.writes).toEqual([]);
  });

  it('covers a range with start_line', async () => {
    const gh = github([]);
    const prs = await prsWith(gh.fetchImpl);
    await prs.postCommentReview(project, 12, {
      commitId: 'c'.repeat(40),
      body: 'Comments from Gezel.',
      comments: [comments[0]!],
    });
    expect((gh.writes[0]?.body.comments as unknown[])[0]).toEqual({
      path: 'src/cache.ts',
      line: 12,
      side: 'RIGHT',
      start_line: 11,
      start_side: 'RIGHT',
      body: `${KEY_A}\nStored late.`,
    });
  });
});

describe('pull-request comments', () => {
  /** GitHub pages lists with `per_page` and a `Link: <…>; rel="next"` header. */
  function pagedComments(counts: { issue: number; review: number }): typeof fetch {
    return async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const review = url.pathname.endsWith('/pulls/7/comments');
      const total = review ? counts.review : counts.issue;
      const perPage = Number(url.searchParams.get('per_page') ?? 30);
      const page = Number(url.searchParams.get('page') ?? 1);
      const start = (page - 1) * perPage;
      const items = Array.from(
        { length: Math.max(0, Math.min(perPage, total - start)) },
        (_, i) => ({
          id: (review ? 100_000 : 0) + start + i,
          user: { login: 'ada' },
          body: `${review ? 'review' : 'issue'} comment ${start + i}`,
          created_at: new Date(Date.UTC(2026, 8, 1, 0, 0, start + i)).toISOString(),
          ...(review ? { path: 'src/a.ts' } : {}),
        }),
      );
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (start + perPage < total) {
        const next = new URL(url);
        next.searchParams.set('page', String(page + 1));
        headers.link = `<${next.href}>; rel="next"`;
      }
      return new Response(JSON.stringify(items), { status: 200, headers });
    };
  }

  it('reads every page of both kinds, not only the first hundred', async () => {
    const { GitHubPrs } = await import('./prs.js');
    const manager = { getToken: async () => 'token' } as unknown as ConstructorParameters<
      typeof GitHubPrs
    >[0];
    const prs = new GitHubPrs(manager, { fetch: pagedComments({ issue: 230, review: 120 }) });
    const project = { id: 'p', github: { url: 'https://github.com/acme/widgets' } } as never;
    const comments = await prs.listComments(project, 7);
    expect(comments.filter((c) => c.kind === 'issue')).toHaveLength(230);
    expect(comments.filter((c) => c.kind === 'review')).toHaveLength(120);
  });
});
