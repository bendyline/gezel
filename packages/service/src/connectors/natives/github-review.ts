/**
 * GitHub pull request reviews: the connection that posts a finished review
 * to its pull request. Write-only; it mirrors nothing (the pull requests
 * connection does that), so `github-pulls` stays read-only and keeps syncing
 * at every security level.
 *
 * What is posted is a finished task's report, published by the runtime
 * (task-publish.ts), never text a model hands over at the last moment. It is
 * one plain comment per pull request, replaced when the pull request is
 * reviewed again, and never an approval or a request for changes: a merge
 * decision stays with people.
 *
 * Posting holds for the person's approval by default. The connection's owner
 * may let reviews post without asking (`postWithoutApproval`), for a computer
 * set aside to review pull requests. Pull requests from forks by people
 * without write access still hold even then, unless the owner also turns on
 * `postOnOutsidePullRequests`: whoever opens one controls its title, its
 * description and its code, which is everything the review reads. Both
 * switches are person-only.
 *
 * Expected setup: the computer signs in to GitHub (the `gh` CLI, or a token
 * in Settings) as an account made for reviewing, so what it posts is not
 * posted as the person.
 */

import { createHash } from 'node:crypto';
import { type GitHubPullDetail, type ProjectDetail, findEgressIndicators } from '@bendyline/gezel';
import {
  type PrReviewFinding,
  type PrReviewSuggestion,
  parsePatchRecord,
  parsePrReviewFindings,
  parsePrReviewSuggestions,
  withoutPlacedSuggestions,
} from '@bendyline/gezel/checks';
import type { GitHubPrs } from '../../github/prs.js';
import { looksLikeSecret } from '../../security/secret-shapes.js';
import { registerConsentEnforcer, registerRuntimeOnlyScope } from '../consent.js';
import { registerNativeAdapter } from '../registry.js';
import { registerConnectorTaskPublisher } from '../task-publish.js';
import {
  type AdapterDeps,
  type ChangeBatch,
  type ConnectorAdapter,
  type ConnectorBindingRef,
  type NormalizedRecord,
  RecordGoneError,
} from '../types.js';

export const GITHUB_REVIEW_TYPE = 'github-review';
/** The one action the connection declares, and its consent scope. */
export const REVIEW_POST_ACTION = 'post';
export const REVIEW_POST_SCOPE = 'github-review';

/** Marks Gezel's review comment, so a later review replaces it. */
export const REVIEW_COMMENT_MARKER = '<!-- gezel:pull-request-review -->';

/** GitHub refuses a comment past 65,536 characters; leave room for the footer. */
const MAX_REPORT_CHARS = 60_000;

/** Standing in the repository that means write access, per GitHub. */
const INSIDERS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

export interface GitHubReviewConfig {
  postWithoutApproval: boolean;
  postOnOutsidePullRequests: boolean;
}

export function parseGitHubReviewConfig(raw: unknown): GitHubReviewConfig {
  const cfg = (raw ?? {}) as Partial<Record<keyof GitHubReviewConfig, unknown>>;
  return {
    postWithoutApproval: cfg.postWithoutApproval === true,
    postOnOutsidePullRequests: cfg.postOnOutsidePullRequests === true,
  };
}

/**
 * A pull request from a fork by someone without write access. What GitHub
 * did not say counts as outside: holding for approval is the safe mistake.
 */
export function isOutsidePullRequest(
  pull: Pick<GitHubPullDetail, 'fromFork' | 'authorAssociation'>,
): boolean {
  if (pull.fromFork === false) return false;
  return !INSIDERS.has((pull.authorAssociation ?? '').toUpperCase());
}

/** One finding posted on the lines it cites. */
export interface ReviewLineComment {
  path: string;
  /** Last new-file line the comment covers. */
  line: number;
  /** First line, for a suggestion that replaces several. */
  startLine?: number;
  body: string;
  /** `<!-- gezel:finding:… -->`: the same finding across reviews. */
  key: string;
}

export interface ReviewPostInput {
  number: number;
  /** The summary comment, replaced in place on every review. */
  body: string;
  /** Findings placed on their lines, as one comment-only review. */
  inline?: { commitId: string; body: string; comments: ReviewLineComment[] };
}

const MAX_COMMENT_CHARS = 65_000;
/** A review with more than this many line comments buries the ones that matter. */
export const MAX_LINE_COMMENTS = 25;
const COMMIT_SHA = /^[0-9a-f]{40,64}$/;
const FINDING_KEY_RE = /^<!-- gezel:finding:[0-9a-f]{12} -->$/;

function parseLineComments(raw: unknown): ReviewLineComment[] | string {
  if (!Array.isArray(raw)) return 'the line comments must be a list';
  if (raw.length > MAX_LINE_COMMENTS) return 'the review has too many line comments';
  const out: ReviewLineComment[] = [];
  for (const item of raw) {
    const c = (item ?? {}) as Partial<Record<keyof ReviewLineComment, unknown>>;
    const ok =
      typeof c.path === 'string' &&
      c.path.trim() !== '' &&
      typeof c.line === 'number' &&
      Number.isSafeInteger(c.line) &&
      c.line > 0 &&
      (c.startLine === undefined ||
        (typeof c.startLine === 'number' &&
          Number.isSafeInteger(c.startLine) &&
          c.startLine > 0 &&
          c.startLine <= c.line)) &&
      typeof c.body === 'string' &&
      c.body.trim() !== '' &&
      c.body.length <= MAX_COMMENT_CHARS &&
      typeof c.key === 'string' &&
      FINDING_KEY_RE.test(c.key) &&
      c.body.includes(c.key);
    if (!ok) return 'a line comment names no file, line or text';
    out.push({
      path: c.path as string,
      line: c.line as number,
      ...(c.startLine !== undefined ? { startLine: c.startLine as number } : {}),
      body: c.body as string,
      key: c.key as string,
    });
  }
  return out;
}

function parsePostInput(input: unknown): ReviewPostInput | string {
  const o = (input ?? {}) as { number?: unknown; body?: unknown; inline?: unknown };
  if (typeof o.number !== 'number' || !Number.isSafeInteger(o.number) || o.number <= 0) {
    return 'the draft names no pull request number';
  }
  if (typeof o.body !== 'string' || o.body.trim() === '') return 'the draft has no review text';
  if (o.body.length > MAX_COMMENT_CHARS) return 'the review is longer than GitHub accepts';
  if (o.inline === undefined) return { number: o.number, body: o.body };
  const inline = (o.inline ?? {}) as { commitId?: unknown; body?: unknown; comments?: unknown };
  if (typeof inline.commitId !== 'string' || !COMMIT_SHA.test(inline.commitId)) {
    return 'the line comments name no commit';
  }
  if (typeof inline.body !== 'string' || inline.body.length > MAX_COMMENT_CHARS) {
    return 'the line comments have no review text';
  }
  const comments = parseLineComments(inline.comments);
  if (typeof comments === 'string') return comments;
  return {
    number: o.number,
    body: o.body,
    inline: { commitId: inline.commitId, body: inline.body, comments },
  };
}

/** Every text a post would put on GitHub. */
function postedTexts(input: ReviewPostInput): string[] {
  return [
    input.body,
    ...(input.inline ? [input.inline.body, ...input.inline.comments.map((c) => c.body)] : []),
  ];
}

const SEVERITY_ORDER: Record<string, number> = { critical: 0, major: 1, minor: 2, nit: 3 };

/** The key that marks one finding's comment, the same across reviews. */
export function findingKey(path: string, finding: string): string {
  const normalized = finding.toLowerCase().replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim();
  const hash = createHash('sha256').update(`${path}\n${normalized}`).digest('hex').slice(0, 12);
  return `<!-- gezel:finding:${hash} -->`;
}

/** One finding's comment on its line, with its suggestion when it has one. */
export function renderLineComment(
  finding: PrReviewFinding,
  key: string,
  suggestion?: PrReviewSuggestion,
): string {
  const label = [
    finding.severity ? `**${finding.severity[0]!.toUpperCase()}${finding.severity.slice(1)}**` : '',
    finding.source ?? '',
  ]
    .filter(Boolean)
    .join(' · ');
  return [
    key,
    ...(label ? [label, ''] : []),
    finding.finding,
    ...(finding.recommendation ? ['', finding.recommendation] : []),
    ...(suggestion ? ['', '```suggestion', suggestion.code, '```'] : []),
  ].join('\n');
}

/**
 * Which findings go on their lines, and how. GitHub refuses a whole review
 * whose comment names a line outside the pull request's diff, so a finding is
 * placed only where every line it covers is one the diff shows; the rest stay
 * in the summary, which carries every finding anyway. A suggestion that does
 * not fit leaves its finding on its own line, without it.
 */
export function placeFindings(input: {
  findings: readonly PrReviewFinding[];
  suggestions: readonly PrReviewSuggestion[];
  /** New-file lines each changed path's diff shows. */
  commentable: ReadonlyMap<string, ReadonlySet<number>>;
}): { comments: ReviewLineComment[]; placedSuggestions: Set<number> } {
  const comments: ReviewLineComment[] = [];
  const placedSuggestions = new Set<number>();
  const ordered = [...input.findings].sort(
    (a, b) =>
      (SEVERITY_ORDER[a.severity ?? ''] ?? 4) - (SEVERITY_ORDER[b.severity ?? ''] ?? 4) ||
      a.number - b.number,
  );
  const shows = (path: string, from: number, to: number) => {
    const lines = input.commentable.get(path);
    if (!lines) return false;
    for (let n = from; n <= to; n++) if (!lines.has(n)) return false;
    return true;
  };
  for (const finding of ordered) {
    if (comments.length >= MAX_LINE_COMMENTS) break;
    const key = findingKey(finding.path, finding.finding);
    const suggestion = input.suggestions.find(
      (s) => s.number === finding.number && s.path === finding.path,
    );
    if (suggestion && shows(finding.path, suggestion.startLine, suggestion.line)) {
      comments.push({
        path: finding.path,
        line: suggestion.line,
        ...(suggestion.startLine < suggestion.line ? { startLine: suggestion.startLine } : {}),
        body: renderLineComment(finding, key, suggestion),
        key,
      });
      placedSuggestions.add(finding.number);
    } else if (finding.line !== undefined && shows(finding.path, finding.line, finding.line)) {
      comments.push({
        path: finding.path,
        line: finding.line,
        body: renderLineComment(finding, key),
        key,
      });
    }
  }
  return { comments, placedSuggestions };
}

/** The new-file lines a file's patch shows, which are the lines GitHub takes comments on. */
export function commentableLines(patch: string | undefined): Set<number> {
  if (!patch) return new Set();
  return parsePatchRecord(`\`\`\`diff\n${patch}\n\`\`\``)?.newLines ?? new Set();
}

/** The comment a review posts: its report, marked, with a short footer. */
export function renderReviewComment(input: {
  report: string;
  reviewedSha?: string;
  headSha?: string;
  /** Findings also posted on their lines. */
  onLines?: number;
}): string {
  let report = input.report.trim();
  if (report.length > MAX_REPORT_CHARS) {
    report = `${report.slice(0, MAX_REPORT_CHARS).trimEnd()}\n\n_(The rest of the review is on the computer that wrote it.)_`;
  }
  const at = input.reviewedSha ? ` at \`${input.reviewedSha.slice(0, 7)}\`` : '';
  const moved =
    input.reviewedSha && input.headSha && input.headSha !== input.reviewedSha
      ? ' The pull request has newer commits than this review read.'
      : '';
  const onLines = input.onLines
    ? ` ${input.onLines === 1 ? 'One finding is' : `${input.onLines} findings are`} also commented on ${input.onLines === 1 ? 'its line' : 'their lines'}.`
    : '';
  return [
    REVIEW_COMMENT_MARKER,
    report,
    '',
    '---',
    `<sub>Reviewed with Gezel${at}.${moved}${onLines} Replaced in place when the pull request is reviewed again.</sub>`,
  ].join('\n');
}

/** Marks the comment-only review that carries the line comments. */
export const REVIEW_LINES_MARKER = '<!-- gezel:pull-request-review:lines -->';

/** What the connection needs from the rest of the daemon. */
export interface GitHubReviewRuntime {
  prs: Pick<
    GitHubPrs,
    'getPullRequest' | 'upsertMarkedComment' | 'listFiles' | 'postCommentReview'
  > & {
    withFetch?(fetchImpl: typeof fetch): GitHubReviewRuntime['prs'];
  };
  project(projectId: string): Promise<ProjectDetail>;
}

export class GitHubReviewAdapter implements ConnectorAdapter {
  readonly typeId = GITHUB_REVIEW_TYPE;
  private project?: ProjectDetail;

  constructor(
    private readonly deps: AdapterDeps,
    private readonly runtime: GitHubReviewRuntime,
  ) {}

  async ensureAuth(): Promise<void> {
    const projectId = this.deps.projectId;
    if (!projectId) throw new Error('GitHub reviews need a project binding.');
    this.project = await this.runtime.project(projectId);
    if (!this.project.github?.url) {
      throw new Error(
        'This project is not linked to a GitHub repository. Link it in Project → GitHub first.',
      );
    }
  }

  /** Posts only; the pull requests connection mirrors them. */
  async listScopes(): Promise<string[]> {
    return [];
  }

  async listChangesSince(): Promise<ChangeBatch<string>> {
    return { records: [], cursor: '' };
  }

  async fetchRecord(): Promise<NormalizedRecord> {
    throw new RecordGoneError('GitHub reviews keep no records.');
  }

  /**
   * Post (or replace) the summary comment, then the line comments as one
   * comment-only review. The repository is always the project's own link,
   * never something the draft names. The summary is what the review is: when
   * GitHub refuses the line comments, it stands, and the result says why.
   */
  async runAction(action: string, input: unknown): Promise<unknown> {
    if (action !== REVIEW_POST_ACTION) throw new Error(`GitHub reviews cannot ${action}`);
    if (!this.project) throw new Error('GitHub reviews have not been initialized.');
    const parsed = parsePostInput(input);
    if (typeof parsed === 'string') throw new Error(parsed);
    const posted = await this.runtime.prs.upsertMarkedComment(
      this.project,
      parsed.number,
      REVIEW_COMMENT_MARKER,
      parsed.body,
    );
    if (!parsed.inline || parsed.inline.comments.length === 0) {
      return { url: posted.url, updated: posted.updated };
    }
    try {
      const lines = await this.runtime.prs.postCommentReview(this.project, parsed.number, {
        commitId: parsed.inline.commitId,
        body: parsed.inline.body,
        comments: parsed.inline.comments,
      });
      return {
        url: posted.url,
        updated: posted.updated,
        lines,
        ...(lines.posted === 0
          ? { note: 'Its line comments were already on the pull request.' }
          : {}),
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return {
        url: posted.url,
        updated: posted.updated,
        note: `GitHub did not take its line comments (${reason.slice(0, 200)}); every finding is in the summary.`,
      };
    }
  }

  async close(): Promise<void> {
    this.project = undefined;
  }
}

/** Register the connection, its consent check and what a finished review publishes. */
export function registerGitHubReviewAdapters(runtime: GitHubReviewRuntime): void {
  registerNativeAdapter(
    GITHUB_REVIEW_TYPE,
    async (_binding: ConnectorBindingRef, deps) =>
      new GitHubReviewAdapter(
        deps,
        deps.fetch && runtime.prs.withFetch
          ? { ...runtime, prs: runtime.prs.withFetch(deps.fetch) }
          : runtime,
      ),
    { personOnlyKeys: ['postWithoutApproval', 'postOnOutsidePullRequests'] },
  );

  // Only the runtime drafts a review, and only it or the person commits one:
  // a gezel that could draft or edit-and-commit would post its own text.
  registerRuntimeOnlyScope(REVIEW_POST_SCOPE);
  // Every commit, the person's own click included, posts only a review-shaped
  // draft with nothing in it that should not leave the computer.
  registerConsentEnforcer(REVIEW_POST_SCOPE, (ctx) => {
    const parsed = parsePostInput(ctx.input);
    if (typeof parsed === 'string') return { ok: false, reason: parsed };
    const texts = postedTexts(parsed);
    if (texts.some(looksLikeSecret)) {
      return {
        ok: false,
        reason: 'the review contains what looks like a credential or private key',
      };
    }
    const indicators = texts.flatMap((text) => findEgressIndicators(text));
    if (indicators.length > 0) {
      const named = [...new Set(indicators.map((i) => i.match))].slice(0, 3).join(', ');
      return {
        ok: false,
        reason: `the review names an address Gezel never posts (${named})`,
      };
    }
    return { ok: true, input: parsed };
  });

  registerConnectorTaskPublisher(GITHUB_REVIEW_TYPE, async ({ project, binding, task, file }) => {
    const number = Number(task.craftbookParams?.number ?? task.checkout?.number);
    if (!Number.isSafeInteger(number) || number <= 0) {
      return { skip: 'the task names no pull request' };
    }
    const pull = await runtime.prs.getPullRequest(project, number);
    const config = parseGitHubReviewConfig(binding.config);
    const outside = isOutsidePullRequest(pull);
    const reviewedSha = task.checkout?.number === number ? task.checkout.headSha : undefined;
    const subject = `the review of pull request #${number}`;
    // Line comments only for the commit the review read: its line numbers
    // belong to that diff. A pull request that moved on gets the summary.
    let inline: ReviewPostInput['inline'];
    let report = file.text;
    if (reviewedSha && pull.headSha === reviewedSha) {
      const files = await runtime.prs.listFiles(project, number, {
        patchLimit: Number.POSITIVE_INFINITY,
      });
      const placed = placeFindings({
        findings: parsePrReviewFindings(file.text),
        suggestions: parsePrReviewSuggestions(file.text),
        commentable: new Map(files.map((f) => [f.filename, commentableLines(f.patch)])),
      });
      if (placed.comments.length > 0) {
        inline = {
          commitId: reviewedSha,
          body: `${REVIEW_LINES_MARKER}\nComments from Gezel's review of \`${reviewedSha.slice(0, 7)}\`. The summary is in the conversation.`,
          comments: placed.comments,
        };
        report = withoutPlacedSuggestions(file.text, placed.placedSuggestions);
      }
    }
    return {
      input: {
        number,
        body: renderReviewComment({
          report,
          ...(reviewedSha ? { reviewedSha } : {}),
          ...(pull.headSha ? { headSha: pull.headSha } : {}),
          ...(inline ? { onLines: inline.comments.length } : {}),
        }),
        ...(inline ? { inline } : {}),
      },
      subject,
      describeResult: (result) => {
        const note = (result as { note?: unknown } | null)?.note;
        return typeof note === 'string' ? note : undefined;
      },
      standingApproval:
        config.postWithoutApproval && (!outside || config.postOnOutsidePullRequests),
      ...(config.postWithoutApproval && outside && !config.postOnOutsidePullRequests
        ? { heldBecause: 'it comes from a fork by someone without write access' }
        : {}),
    };
  });
}
