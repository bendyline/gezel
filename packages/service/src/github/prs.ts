import type {
  GitHubPullComment,
  GitHubPullDetail,
  GitHubPullFile,
  GitHubPullSummary,
  ProjectDetail,
} from '@bendyline/gezel';
import { Octokit } from '@octokit/rest';
import { MissingPatError, NoGitHubLinkError } from '../git/manager.js';
import type { GitManager } from '../git/manager.js';
import { parseGitHubUrl } from './url.js';

/**
 * GitHub REST queries used by the UI to render the PR list/detail panels.
 * Authenticates with the same credential chain the GitManager uses for
 * clones — stored toolset PAT, GH_TOKEN/GITHUB_TOKEN env vars, or the
 * signed-in GitHub CLI — so a `gh auth login` user configures nothing.
 */

const REVIEW_PATCH_LIMIT = 8_000;
const REVIEW_FILE_PAGE_LIMIT = 100;
const REVIEW_DIFF_PAGE_LIMIT = 48_000;

export interface GitHubPullFilesPage {
  files: GitHubPullFile[];
  allFiles: number;
  totalFiles: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  nextOffset?: number;
  includesPatch: boolean;
}

export interface GitHubPullDiffPage {
  diff: string;
  path?: string;
  offset: number;
  returnedChars: number;
  totalChars: number;
  truncated: boolean;
  nextOffset?: number;
}

/** Comments of each kind read for one pull request; past it the oldest are kept. */
const MAX_COMMENTS_PER_KIND = 2_000;

/** Read pages until the iterator ends or `cap` items have arrived. */
async function collectPages<T>(pages: AsyncIterable<{ data: T[] }>, cap: number): Promise<T[]> {
  const out: T[] = [];
  for await (const page of pages) {
    out.push(...page.data);
    if (out.length >= cap) break;
  }
  return out.slice(0, cap);
}

/** Open pull requests one listing returns; a full page may not be all of them. */
export const OPEN_PULLS_LISTED = 50;

export class GitHubPrs {
  /** Each repository's last open-pull-request listing and the ETag it came with. */
  private readonly openPulls = new Map<string, { etag: string; pulls: GitHubPullSummary[] }>();

  constructor(
    private readonly manager: GitManager,
    private readonly opts: { fetch?: typeof fetch } = {},
  ) {}

  /**
   * The same service over another HTTP transport: the pull-request connector
   * passes its own, so tests and the provider simulator answer GitHub.
   */
  withFetch(fetchImpl: typeof fetch): GitHubPrs {
    return new GitHubPrs(this.manager, { fetch: fetchImpl });
  }

  private async client(): Promise<Octokit> {
    const token = await this.manager.getToken();
    if (!token) throw new MissingPatError();
    return new Octokit({
      auth: token,
      userAgent: 'gezel/0.0.0',
      ...(this.opts.fetch ? { request: { fetch: this.opts.fetch } } : {}),
    });
  }

  private repoOf(project: ProjectDetail): { owner: string; repo: string } {
    if (!project.github) throw new NoGitHubLinkError(project.id);
    const parsed = parseGitHubUrl(project.github.url);
    if (!parsed) throw new Error(`Could not parse GitHub URL: ${project.github.url}`);
    return { owner: parsed.owner, repo: parsed.repo };
  }

  /**
   * The open pull requests, most recently active first, at most
   * {@link OPEN_PULLS_LISTED}. Asked with the last listing's ETag: GitHub
   * answers an unchanged list with a 304 that costs nothing against the rate
   * limit, so a connection that checks every few minutes spends requests only
   * when something moved.
   */
  async listPullRequests(project: ProjectDetail): Promise<GitHubPullSummary[]> {
    const octo = await this.client();
    const { owner, repo } = this.repoOf(project);
    const key = `${owner}/${repo}`.toLowerCase();
    const last = this.openPulls.get(key);
    let res: Awaited<ReturnType<Octokit['pulls']['list']>>;
    try {
      res = await octo.pulls.list({
        owner,
        repo,
        state: 'open',
        sort: 'updated',
        direction: 'desc',
        per_page: OPEN_PULLS_LISTED,
        ...(last ? { headers: { 'if-none-match': last.etag } } : {}),
      });
    } catch (err) {
      if (last && (err as { status?: unknown }).status === 304) return [...last.pulls];
      throw err;
    }
    const pulls = res.data.map((p) => ({
      number: p.number,
      title: p.title,
      author: p.user?.login ?? '?',
      headRef: p.head.ref,
      headSha: p.head.sha,
      baseRef: p.base.ref,
      draft: Boolean(p.draft),
      updatedAt: p.updated_at,
      url: p.html_url,
      authorAssociation: p.author_association,
      fromFork: isFromFork(p),
    }));
    const etag = res.headers.etag;
    if (etag) this.openPulls.set(key, { etag, pulls });
    else this.openPulls.delete(key);
    return [...pulls];
  }

  async getPullRequest(project: ProjectDetail, num: number): Promise<GitHubPullDetail> {
    const octo = await this.client();
    const { owner, repo } = this.repoOf(project);
    const { data: p } = await octo.pulls.get({ owner, repo, pull_number: num });
    return {
      number: p.number,
      title: p.title,
      author: p.user?.login ?? '?',
      headRef: p.head.ref,
      headSha: p.head.sha,
      baseRef: p.base.ref,
      draft: Boolean(p.draft),
      updatedAt: p.updated_at,
      url: p.html_url,
      authorAssociation: p.author_association,
      fromFork: isFromFork(p),
      body: p.body ?? '',
      state: p.state,
      merged: Boolean(p.merged),
      mergeable: p.mergeable ?? null,
      additions: p.additions,
      deletions: p.deletions,
      changedFiles: p.changed_files,
    };
  }

  /**
   * `patchLimit` exists for the connector, which mirrors patches to disk
   * rather than into a tool result: a file the model will open must not be
   * silently clipped mid-hunk. Tool callers keep the default budget.
   */
  async listFiles(
    project: ProjectDetail,
    num: number,
    opts?: { patchLimit?: number; includePatch?: boolean },
  ): Promise<GitHubPullFile[]> {
    const octo = await this.client();
    const { owner, repo } = this.repoOf(project);
    const limit = opts?.patchLimit ?? REVIEW_PATCH_LIMIT;
    const res = await octo.paginate(octo.pulls.listFiles, {
      owner,
      repo,
      pull_number: num,
      per_page: 100,
    });
    const includePatch = opts?.includePatch !== false;
    return res.map((f) => {
      const patch = f.patch && includePatch ? truncateWithMeta(f.patch, limit) : null;
      return {
        filename: f.filename,
        status: f.status,
        additions: f.additions,
        deletions: f.deletions,
        changes: f.changes,
        ...(patch
          ? {
              patch: patch.text,
              patchChars: patch.totalChars,
              patchTruncated: patch.truncated,
            }
          : {}),
        ...(f.previous_filename ? { previousFilename: f.previous_filename } : {}),
      };
    });
  }

  /**
   * A bounded, explicitly paginated view for API/tool consumers. Metadata is
   * complete for the selected page before any optional patch bodies appear,
   * so a bridge cap can no longer erase the existence of later files.
   */
  async listFilesPage(
    project: ProjectDetail,
    num: number,
    opts: {
      offset?: number;
      limit?: number;
      paths?: readonly string[];
      includePatch?: boolean;
      patchLimit?: number;
    } = {},
  ): Promise<GitHubPullFilesPage> {
    const includePatch = opts.includePatch === true;
    const all = await this.listFiles(project, num, {
      includePatch,
      patchLimit: opts.patchLimit ?? REVIEW_PATCH_LIMIT,
    });
    const wanted = new Set((opts.paths ?? []).map((path) => path.trim()).filter(Boolean));
    const selected = wanted.size > 0 ? all.filter((file) => wanted.has(file.filename)) : all;
    const offset = clampInteger(opts.offset, 0, selected.length, 0);
    const limit = clampInteger(opts.limit, 1, 200, REVIEW_FILE_PAGE_LIMIT);
    const files = selected.slice(offset, offset + limit);
    const nextOffset = offset + files.length;
    const hasMore = nextOffset < selected.length;
    return {
      files,
      allFiles: all.length,
      totalFiles: selected.length,
      offset,
      limit,
      hasMore,
      ...(hasMore ? { nextOffset } : {}),
      includesPatch: includePatch,
    };
  }

  async listComments(project: ProjectDetail, num: number): Promise<GitHubPullComment[]> {
    const octo = await this.client();
    const { owner, repo } = this.repoOf(project);
    // Every page, up to a ceiling: a long review thread is exactly the one
    // whose later comments matter.
    const [issueComments, reviewComments] = await Promise.all([
      collectPages(
        octo.paginate.iterator(octo.issues.listComments, {
          owner,
          repo,
          issue_number: num,
          per_page: 100,
        }),
        MAX_COMMENTS_PER_KIND,
      ),
      collectPages(
        octo.paginate.iterator(octo.pulls.listReviewComments, {
          owner,
          repo,
          pull_number: num,
          per_page: 100,
        }),
        MAX_COMMENTS_PER_KIND,
      ),
    ]);
    const merged: GitHubPullComment[] = [
      ...issueComments.map((c) => ({
        id: c.id,
        author: c.user?.login ?? '?',
        body: c.body ?? '',
        createdAt: c.created_at,
        kind: 'issue' as const,
      })),
      ...reviewComments.map((c) => ({
        id: c.id,
        author: c.user?.login ?? '?',
        body: c.body ?? '',
        createdAt: c.created_at,
        kind: 'review' as const,
        ...(c.path ? { path: c.path } : {}),
      })),
    ];
    merged.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
    return merged;
  }

  /**
   * Fetch the unified diff for a PR via the `application/vnd.github.v3.diff`
   * Accept header. GitHub returns the entire diff as text — useful for
   * craftbooks that want to feed the diff body to the model rather than
   * iterate per-file. Truncated at a generous limit so a 50K-line PR
   * doesn't blow out the context.
   */
  async getPullRequestDiff(
    project: ProjectDetail,
    num: number,
    opts?: { limit?: number },
  ): Promise<string> {
    const octo = await this.client();
    const { owner, repo } = this.repoOf(project);
    const res = await octo.request('GET /repos/{owner}/{repo}/pulls/{pull_number}', {
      owner,
      repo,
      pull_number: num,
      headers: { accept: 'application/vnd.github.v3.diff' },
    });
    const body = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
    return truncate(body, opts?.limit ?? REVIEW_PATCH_LIMIT * 8);
  }

  /** Bounded diff page with machine-readable continuation metadata. */
  async getPullRequestDiffPage(
    project: ProjectDetail,
    num: number,
    opts: { offset?: number; limit?: number; path?: string } = {},
  ): Promise<GitHubPullDiffPage> {
    const full = await this.getPullRequestDiff(project, num, { limit: Number.POSITIVE_INFINITY });
    const path = opts.path?.trim();
    const selected = path ? filterUnifiedDiffByPath(full, path) : full;
    if (path && selected.length === 0) {
      throw new Error(`Changed path not found in pull request #${num}: ${path}`);
    }
    const page = sliceTextPage(selected, opts.offset, opts.limit);
    return { ...page, ...(path ? { path } : {}) };
  }

  /**
   * Post `body` as a top-level comment on pull request `num`, or replace the
   * one this account posted before that carries `marker`. A review posted
   * again after new commits then updates its comment instead of stacking a
   * second one under it. Only a comment by the signed-in account is ever
   * edited: when the account cannot be told (an app token GitHub will not
   * name), a new comment is posted.
   */
  async upsertMarkedComment(
    project: ProjectDetail,
    num: number,
    marker: string,
    body: string,
  ): Promise<{ id: number; url: string; updated: boolean }> {
    const octo = await this.client();
    const { owner, repo } = this.repoOf(project);
    const me = await octo.users
      .getAuthenticated()
      .then((res) => res.data.login)
      .catch(() => null);
    if (me) {
      const comments = await collectPages(
        octo.paginate.iterator(octo.issues.listComments, {
          owner,
          repo,
          issue_number: num,
          per_page: 100,
        }),
        MAX_COMMENTS_PER_KIND,
      );
      const previous = comments
        .filter((c) => c.user?.login === me && (c.body ?? '').includes(marker))
        .at(-1);
      if (previous) {
        const res = await octo.issues.updateComment({
          owner,
          repo,
          comment_id: previous.id,
          body,
        });
        return { id: res.data.id, url: res.data.html_url, updated: true };
      }
    }
    const res = await octo.issues.createComment({ owner, repo, issue_number: num, body });
    return { id: res.data.id, url: res.data.html_url, updated: false };
  }

  /**
   * Post `comments` on their lines of pull request `num` as one review, in
   * comment mode only: never an approval or a request for changes. A comment
   * whose `key` this account already posted on the pull request is left out,
   * so a review run again after new commits adds only what is new. Nothing
   * is posted when nothing is left.
   */
  async postCommentReview(
    project: ProjectDetail,
    num: number,
    args: {
      /** The commit the line numbers belong to. */
      commitId: string;
      body: string;
      comments: ReadonlyArray<{
        path: string;
        line: number;
        startLine?: number;
        body: string;
        /** Marks the comment as the same finding across reviews. */
        key: string;
      }>;
    },
  ): Promise<{ posted: number; skipped: number; url?: string }> {
    const octo = await this.client();
    const { owner, repo } = this.repoOf(project);
    const me = await octo.users
      .getAuthenticated()
      .then((res) => res.data.login)
      .catch(() => null);
    const seen = new Set<string>();
    if (me) {
      const existing = await collectPages(
        octo.paginate.iterator(octo.pulls.listReviewComments, {
          owner,
          repo,
          pull_number: num,
          per_page: 100,
        }),
        MAX_COMMENTS_PER_KIND,
      );
      for (const c of existing) {
        if (c.user?.login !== me) continue;
        for (const key of args.comments.map((x) => x.key)) {
          if ((c.body ?? '').includes(key)) seen.add(key);
        }
      }
    }
    const fresh = args.comments.filter((c) => !seen.has(c.key));
    if (fresh.length === 0) return { posted: 0, skipped: args.comments.length };
    const res = await octo.pulls.createReview({
      owner,
      repo,
      pull_number: num,
      commit_id: args.commitId,
      event: 'COMMENT',
      body: args.body,
      comments: fresh.map((c) => ({
        path: c.path,
        line: c.line,
        side: 'RIGHT' as const,
        ...(c.startLine !== undefined && c.startLine < c.line
          ? { start_line: c.startLine, start_side: 'RIGHT' as const }
          : {}),
        body: c.body,
      })),
    });
    return {
      posted: fresh.length,
      skipped: args.comments.length - fresh.length,
      url: res.data.html_url,
    };
  }

  /**
   * Post a top-level (issue-style) comment to a PR. Returns the new
   * comment id + URL so callers can link the user/model to it.
   */
  async createComment(
    project: ProjectDetail,
    num: number,
    body: string,
  ): Promise<{ id: number; url: string }> {
    const octo = await this.client();
    const { owner, repo } = this.repoOf(project);
    const res = await octo.issues.createComment({ owner, repo, issue_number: num, body });
    return { id: res.data.id, url: res.data.html_url };
  }

  /**
   * Open a new pull request against the project's GitHub repo. `head`
   * accepts either a branch name (assumed in the same repo) or
   * `owner:branch` for cross-fork PRs.
   */
  async createPullRequest(
    project: ProjectDetail,
    args: { title: string; body?: string; head: string; base: string; draft?: boolean },
  ): Promise<{ number: number; url: string }> {
    const octo = await this.client();
    const { owner, repo } = this.repoOf(project);
    const res = await octo.pulls.create({
      owner,
      repo,
      title: args.title,
      head: args.head,
      base: args.base,
      ...(args.body !== undefined ? { body: args.body } : {}),
      ...(args.draft !== undefined ? { draft: args.draft } : {}),
    });
    return { number: res.data.number, url: res.data.html_url };
  }

  /**
   * Recent CI workflow runs for a branch. Used by `/ship` craftbook to
   * wait for checks before merging.
   */
  async listWorkflowRuns(
    project: ProjectDetail,
    branch: string,
    limit = 10,
  ): Promise<
    Array<{
      id: number;
      name: string;
      status: string;
      conclusion: string | null;
      createdAt: string;
      url: string;
    }>
  > {
    const octo = await this.client();
    const { owner, repo } = this.repoOf(project);
    const res = await octo.actions.listWorkflowRunsForRepo({
      owner,
      repo,
      branch,
      per_page: Math.min(limit, 100),
    });
    return res.data.workflow_runs.map((r) => ({
      id: r.id,
      name: r.name ?? '?',
      status: r.status ?? 'unknown',
      conclusion: r.conclusion,
      createdAt: r.created_at,
      url: r.html_url,
    }));
  }

  /**
   * Combined check status for a ref (branch or sha). Returns the
   * highest-level pass/fail summary plus individual check details.
   */
  async getCheckStatus(
    project: ProjectDetail,
    ref: string,
  ): Promise<{
    state: 'success' | 'failure' | 'pending' | 'unknown';
    checks: Array<{ name: string; status: string; conclusion: string | null; url?: string }>;
  }> {
    const octo = await this.client();
    const { owner, repo } = this.repoOf(project);
    const runs = await octo.checks.listForRef({ owner, repo, ref, per_page: 100 });
    const checks = runs.data.check_runs.map((c) => ({
      name: c.name,
      status: c.status ?? 'unknown',
      conclusion: c.conclusion,
      ...(c.html_url ? { url: c.html_url } : {}),
    }));
    if (checks.length === 0) {
      return { state: 'unknown', checks };
    }
    const anyPending = checks.some((c) => c.status !== 'completed');
    if (anyPending) return { state: 'pending', checks };
    const anyFailure = checks.some(
      (c) =>
        c.conclusion === 'failure' ||
        c.conclusion === 'cancelled' ||
        c.conclusion === 'timed_out' ||
        c.conclusion === 'action_required',
    );
    return { state: anyFailure ? 'failure' : 'success', checks };
  }
}

/** The pull request's branch lives in a repository other than its base. */
function isFromFork(p: {
  head: { repo?: { full_name?: string } | null };
  base: { repo?: { full_name?: string } | null };
}): boolean | undefined {
  const head = p.head.repo?.full_name;
  const base = p.base.repo?.full_name;
  // A fork deleted since leaves no head repository; it was still a fork.
  if (!base) return undefined;
  return head === undefined ? true : head.toLowerCase() !== base.toLowerCase();
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max)}\n… (${s.length - max} more chars truncated)`;
}

function truncateWithMeta(
  text: string,
  max: number,
): { text: string; totalChars: number; truncated: boolean } {
  if (!Number.isFinite(max) || text.length <= max) {
    return { text, totalChars: text.length, truncated: false };
  }
  return {
    text: text.slice(0, Math.max(0, max)),
    totalChars: text.length,
    truncated: true,
  };
}

function clampInteger(
  value: number | undefined,
  min: number,
  max: number,
  fallback: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

/** Pure helper exported for the pagination regression tests. */
export function sliceTextPage(
  text: string,
  offsetInput?: number,
  limitInput?: number,
): Omit<GitHubPullDiffPage, 'path'> {
  const offset = clampInteger(offsetInput, 0, text.length, 0);
  const limit = clampInteger(limitInput, 1, 60_000, REVIEW_DIFF_PAGE_LIMIT);
  const diff = text.slice(offset, offset + limit);
  const nextOffset = offset + diff.length;
  const truncated = nextOffset < text.length;
  return {
    diff,
    offset,
    returnedChars: diff.length,
    totalChars: text.length,
    truncated,
    ...(truncated ? { nextOffset } : {}),
  };
}

/**
 * Select one file's complete segment from a raw unified diff. We key from the
 * `+++ b/<path>` header instead of trying to parse shell-quoted `diff --git`
 * paths, which keeps spaces and renames deterministic.
 */
export function filterUnifiedDiffByPath(diff: string, path: string): string {
  const normalized = path.replace(/^b\//, '');
  const starts = [...diff.matchAll(/^diff --git /gm)].map((match) => match.index ?? 0);
  if (starts.length === 0) return '';
  starts.push(diff.length);
  for (let index = 0; index < starts.length - 1; index++) {
    const segment = diff.slice(starts[index]!, starts[index + 1]!);
    const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`^\\+\\+\\+ b/${escaped}$`, 'm').test(segment)) return segment.trimEnd();
    // Deleted files use /dev/null on the new side; the old-side header is
    // still authoritative for the requested changed path.
    if (new RegExp(`^--- a/${escaped}$`, 'm').test(segment)) return segment.trimEnd();
  }
  return '';
}
