/**
 * GitHub Pull Requests connector. One scope per pull request (`pr-<n>`),
 * mirroring the PR into files a gezel can simply read: an overview record,
 * one record per changed file carrying that file's patch, and the complete
 * unified diff as an attachment.
 *
 * Why a connector and not the live `github_pr_*` tools: a review step that
 * has to fetch its own subject mid-turn needs those tools to survive every
 * layer of surface narrowing, and when they don't the step has no way to
 * comply (the Pull Request Review stall). Materializing first makes the
 * review a file-reading job, which every roster can do — including small
 * local models on a writes-off project.
 *
 * Per the connector standard the sync is runtime-initiated (task launch,
 * the ambient loop, or the Sync now button). There is deliberately no
 * model-callable fetch.
 */

import type {
  GitHubPullComment,
  GitHubPullDetail,
  GitHubPullFile,
  GitHubPullSummary,
  RepoLookoutSnapshot,
} from '@bendyline/gezel';
import { createLogger, prioritizePullsForCurrentBranch } from '@bendyline/gezel';
import type { ProjectDetail } from '@bendyline/gezel';
import { PATCH_LINE_LEGEND, generatedFileKind, numberUnifiedPatch } from '@bendyline/gezel/checks';
import { type GitHubPrs, OPEN_PULLS_LISTED, filterUnifiedDiffByPath } from '../../github/prs.js';
import { parseGitHubUrl } from '../../github/url.js';
import { registerNativeAdapter } from '../registry.js';
import { assertConnectorTaskSync, registerConnectorTaskPrep } from '../task-prep.js';
import type {
  AdapterDeps,
  ChangeBatch,
  ConnectorAdapter,
  ConnectorBindingRef,
  ListChangesOptions,
  NormalizedRecord,
  RecordRef,
} from '../types.js';
import { sha8, slug } from '../writer.js';

const log = createLogger('connectors');

/** Pull requests whose diff GitHub refused as too large, by `<project>#<number>`. */
const diffRefused = new Set<string>();

/** Newest-N open pull requests the ambient pass mirrors when unconfigured. */
const DEFAULT_MAX_PULLS = 20;
/** GitHub caps one PR at 3,000 changed files; overview adds one record. */
const TASK_PR_RECORD_LIMIT = 3_001;
/** Bump when persisted corpus metadata must be refreshed for unchanged PRs. */
const CURSOR_SCHEMA = 'v4';
/** A child reviewer should have one small, finishable unit of work. */
export const REVIEW_MAX_FILES_PER_BATCH = 8;
/** Patch text, rather than file count alone, bounds local-model context growth. */
export const REVIEW_TARGET_PATCH_CHARS = 24_000;

export interface PullReviewBatch {
  start: number;
  end: number;
  paths: string[];
  patchChars: number;
  /** Lockfiles and the like: the runtime summarizes these, no reviewer reads them. */
  generated?: true;
}

/**
 * Hand-written files first, generated ones last, each group in listing order.
 * A batch is a run of consecutive files, so a notices file listed between two
 * source files would otherwise split one reviewer's batch into three.
 */
export function orderPullReviewFiles<T extends { filename: string }>(files: readonly T[]): T[] {
  return [
    ...files.filter((file) => generatedFileKind(file.filename) === null),
    ...files.filter((file) => generatedFileKind(file.filename) !== null),
  ];
}

export function partitionPullReviewFiles(files: readonly GitHubPullFile[]): PullReviewBatch[] {
  const batches: PullReviewBatch[] = [];
  let paths: string[] = [];
  let patchChars = 0;
  let start = 1;
  let generated = false;
  const flush = () => {
    if (paths.length === 0) return;
    batches.push({
      start,
      end: start + paths.length - 1,
      paths,
      patchChars,
      ...(generated ? { generated: true as const } : {}),
    });
    start += paths.length;
    paths = [];
    patchChars = 0;
  };
  for (const file of files) {
    // A missing patch still needs one review record; count its metadata so
    // binary/no-patch changes do not accumulate into an unbounded batch.
    const chars = Math.max(file.patch?.length ?? 0, file.filename.length + 256);
    const fileGenerated = generatedFileKind(file.filename) !== null;
    if (
      paths.length > 0 &&
      (fileGenerated !== generated ||
        paths.length >= REVIEW_MAX_FILES_PER_BATCH ||
        // Patch text bounds what a reviewer must hold; nobody holds a generated batch.
        (!generated && patchChars + chars > REVIEW_TARGET_PATCH_CHARS))
    ) {
      flush();
    }
    generated = fileGenerated;
    paths.push(file.filename);
    patchChars += chars;
  }
  flush();
  return batches;
}

function pullFileRecordId(num: number, filename: string): string {
  return `pr-${num}-file-${filename}`;
}

/** A scope name is the durable handle a task launch uses to target one PR. */
export function pullScope(num: number): string {
  return `pr-${num}`;
}

/** Inverse of {@link pullScope}; null when the scope isn't a PR scope. */
export function pullNumberFromScope(scope: string): number | null {
  const m = /^pr-(\d+)$/.exec(scope.trim());
  if (!m) return null;
  const num = Number(m[1]);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

interface GitHubPullsConfig {
  maxPulls: number;
  includeComments: boolean;
}

/**
 * The two collaborators the adapter needs, injected so tests drive it with
 * fixtures instead of the network.
 */
export interface GitHubPullsRuntime {
  prs: Pick<GitHubPrs, 'listPullRequests' | 'getPullRequest' | 'listFiles' | 'listComments'> & {
    getPullRequestDiff(
      project: ProjectDetail,
      num: number,
      opts?: { limit?: number },
    ): Promise<string>;
    /** The same service over another transport (tests, the provider simulator). */
    withFetch?(fetchImpl: typeof fetch): GitHubPullsRuntime['prs'];
  };
  project(projectId: string): Promise<ProjectDetail>;
  /**
   * The branch HEAD actually points at in the checkout. Required rather
   * than optional: `project.github.branch` is the *configured* tracking
   * branch and is unset on most links, so a runtime that forgot to supply
   * this silently reduced "the PR for the branch I'm on" to "no branch at
   * all" — the launch failed on every project that had never pinned one.
   */
  currentBranch(project: ProjectDetail): Promise<string | undefined>;
  /**
   * Told, once a pass is over, which pull requests it found open. The
   * lookout engine compares that with what each lookout has acted on. The
   * adapter still takes no instruction from anyone: this only reports.
   */
  observed?(snapshot: RepoLookoutSnapshot): void;
  /**
   * Check out a pull request's head for a task to read in place of its
   * workspace (git/pull-checkouts.ts). Asked only for a craftbook whose
   * connector need says `checkout: true`.
   */
  checkout?(
    project: ProjectDetail,
    args: { ownerNum: number; number: number; headSha?: string },
  ): Promise<{ headSha: string }>;
}

/** What one `pr-<n>` scope resolves to; assembled once per scope per pass. */
interface PullBundle {
  detail: GitHubPullDetail;
  files: GitHubPullFile[];
  comments: GitHubPullComment[];
  diff: string;
}

export class GitHubPullsAdapter implements ConnectorAdapter {
  readonly typeId = 'github-pulls';
  /** Each pull request is listed whole: a file that left it leaves the corpus. */
  readonly scopesAreMirrors = true;
  private config?: GitHubPullsConfig;
  private project?: ProjectDetail;
  private readonly bundles = new Map<number, PullBundle>();
  private readonly details = new Map<number, Promise<GitHubPullDetail>>();
  /** This pass's listing of the open pull requests, newest activity first. */
  private listed?: GitHubPullSummary[];

  constructor(
    private readonly binding: ConnectorBindingRef,
    private readonly deps: AdapterDeps,
    private readonly runtime: GitHubPullsRuntime,
  ) {}

  async ensureAuth(): Promise<void> {
    this.config = parseConfig(this.binding.config);
    const projectId = this.deps.projectId;
    if (!projectId) throw new Error('GitHub Pulls connector requires a project binding.');
    // The repo comes from the project's GitHub link rather than binding
    // config: this connector only ever mirrors the repo the project is
    // already working in, and duplicating the coordinates invites drift.
    this.project = await this.runtime.project(projectId);
    if (!this.project.github?.url) {
      throw new Error(
        'This project is not linked to a GitHub repository. Link it in Project → GitHub, then sync again.',
      );
    }
  }

  async listScopes(): Promise<string[]> {
    const { project, config } = this.ready();
    const open = await this.runtime.prs.listPullRequests(project);
    this.listed = open;
    return open.slice(0, config.maxPulls).map((p) => pullScope(p.number));
  }

  async listChangesSince(
    scope: string,
    cursor: unknown,
    opts?: ListChangesOptions,
  ): Promise<ChangeBatch<string>> {
    const { project } = this.ready();
    const num = pullNumberFromScope(scope);
    if (num === null) return { records: [], cursor: '' };

    // `updatedAt` is the change signal for a PR: a new commit, a force-push
    // or a new comment moves it. The pass's listing already carries it, so a
    // pull request that has not moved since its cursor costs no request of
    // its own. A cursor still paging (`#offset`) is not finished and goes on.
    const summary = this.listed?.find((p) => p.number === num);
    if (summary && typeof cursor === 'string') {
      const unchanged = `${CURSOR_SCHEMA}:${summary.updatedAt}:${summary.headRef}:`;
      if (cursor.startsWith(unchanged) && /^\d*$/.test(cursor.slice(unchanged.length))) {
        return { records: [], cursor };
      }
    }
    // Otherwise the detail call decides, so a changed PR costs that one
    // request before its files, comments or diff are loaded.
    const detail = await this.loadDetail(project, num);
    const signature = `${CURSOR_SCHEMA}:${detail.updatedAt}:${detail.headRef}:${detail.changedFiles ?? ''}`;
    const prior = typeof cursor === 'string' ? cursor : '';
    if (prior === signature) return { records: [], cursor: signature };
    const bundle = await this.loadBundle(project, num);
    // A PR larger than one batch pages: `<signature>#<offset>` while the
    // listing is in progress. A new commit changes the signature and starts
    // the listing over.
    const hashAt = prior.lastIndexOf('#');
    const offset =
      hashAt > 0 && prior.slice(0, hashAt) === signature
        ? Math.max(0, Number(prior.slice(hashAt + 1)) || 0)
        : 0;

    const all: RecordRef[] = [
      {
        id: `pr-${num}`,
        ordinalKey: 0,
        ts: bundle.detail.updatedAt,
        raw: { kind: 'overview', num },
      },
      ...bundle.files.map((file, index) => ({
        id: pullFileRecordId(num, file.filename),
        // Files sort after the overview and hold their listing order, so a
        // reviewer walking the corpus reads the summary first.
        ordinalKey: -(index + 1),
        ts: bundle.detail.updatedAt,
        raw: { kind: 'file' as const, num, filename: file.filename },
      })),
    ];
    const limit = Math.max(1, opts?.limit ?? all.length);
    const records = all.slice(offset, offset + limit);
    const end = offset + records.length;
    // Each listing is the whole pull request, so a file that left it (a
    // force-push, a rename) leaves the corpus once the listing completes.
    if (end < all.length) {
      return {
        records,
        cursor: `${signature}#${end}`,
        partial: true,
        fullListing: { first: offset === 0, last: false },
      };
    }
    return offset === 0
      ? { records, cursor: signature, enumeratedAll: true }
      : { records, cursor: signature, fullListing: { first: false, last: true } };
  }

  async fetchRecord(scope: string, ref: RecordRef): Promise<NormalizedRecord> {
    const { project } = this.ready();
    const raw = (ref.raw ?? {}) as { kind?: string; num?: number; filename?: string };
    const num = raw.num ?? pullNumberFromScope(scope);
    if (num === null || num === undefined) throw new Error(`not a pull-request scope: ${scope}`);
    const bundle = await this.loadBundle(project, num);

    if (raw.kind === 'file') {
      const file = bundle.files.find((f) => f.filename === raw.filename);
      if (!file) throw new Error(`pull request #${num} no longer changes ${raw.filename}`);
      return this.fileRecord(num, file);
    }
    return this.overviewRecord(num, bundle);
  }

  async close(): Promise<void> {
    this.bundles.clear();
    this.details.clear();
    const listed = this.listed;
    this.listed = undefined;
    if (listed) this.reportOpenPulls(listed);
  }

  /**
   * Hand the pass's listing to whoever watches the repository. Sent as the
   * pass ends, so a mirrored pull request is on disk before a lookout points
   * a gezel at it; a pass that failed part-way still listed truthfully.
   */
  private reportOpenPulls(listed: GitHubPullSummary[]): void {
    const { project, config } = this;
    const projectId = this.deps.projectId;
    if (!this.runtime.observed || !project || !config || !projectId) return;
    const repo = project.github?.url ? parseGitHubUrl(project.github.url) : null;
    const corpusDir = project.connectors?.find((b) => b.id === this.binding.id)?.corpusDir;
    try {
      this.runtime.observed({
        projectId,
        bindingId: this.binding.id,
        at: new Date().toISOString(),
        repoLabel: repo ? `${repo.owner}/${repo.repo}` : 'the repository',
        pulls: listed.flatMap((p) =>
          p.headSha
            ? [{ number: p.number, headSha: p.headSha, draft: p.draft, title: p.title }]
            : [],
        ),
        complete: listed.length < OPEN_PULLS_LISTED,
        corpusDir: corpusScopeRoot(corpusDir),
        mirrored: listed.slice(0, config.maxPulls).map((p) => p.number),
      });
    } catch (err) {
      log.warn(`github-pulls: could not report the open pull requests: ${err}`);
    }
  }

  private ready(): { project: ProjectDetail; config: GitHubPullsConfig } {
    if (!this.project || !this.config) {
      throw new Error('GitHub Pulls connector has not been initialized.');
    }
    return { project: this.project, config: this.config };
  }

  /** The detail call, once per pull request per pass. */
  private loadDetail(project: ProjectDetail, num: number): Promise<GitHubPullDetail> {
    let detail = this.details.get(num);
    if (!detail) {
      detail = this.runtime.prs.getPullRequest(project, num);
      this.details.set(num, detail);
      detail.catch(() => this.details.delete(num));
    }
    return detail;
  }

  private async loadBundle(project: ProjectDetail, num: number): Promise<PullBundle> {
    const cached = this.bundles.get(num);
    if (cached) return cached;
    const { config } = this.ready();
    const [detail, files, comments, diff] = await Promise.all([
      this.loadDetail(project, num),
      // Unlimited patches: these land in files the model opens, so a clip
      // mid-hunk would read as the change simply not being there.
      this.runtime.prs.listFiles(project, num, { patchLimit: Number.POSITIVE_INFINITY }),
      config.includeComments
        ? this.runtime.prs.listComments(project, num)
        : Promise.resolve([] as GitHubPullComment[]),
      diffRefused.has(`${project.id}#${num}`)
        ? Promise.resolve('')
        : this.runtime.prs
            .getPullRequestDiff(project, num, { limit: Number.POSITIVE_INFINITY })
            .catch((err) => {
              // A missing diff degrades the corpus (per-file patches survive);
              // it should not fail the whole scope. GitHub refuses a diff past
              // its file limit every time, and every sync pass asked again and
              // warned again: 10-23 identical warnings an hour (2026-10-09).
              // Ask once per pull request per run.
              if (/exceeded the maximum number of files/i.test(String(err))) {
                diffRefused.add(`${project.id}#${num}`);
              }
              log.warn(`github-pulls: could not fetch the unified diff for #${num}: ${err}`);
              return '';
            }),
    ]);
    // GitHub's list-files endpoint may itself clip or omit `patch` for a
    // large file. Prefer the exact segment from the full diff whenever it is
    // available so the durable per-file record is not just a second copy of
    // that API limitation.
    const completeFiles = orderPullReviewFiles(
      diff
        ? files.map((file) => {
            const patch = filterUnifiedDiffByPath(diff, file.filename);
            return patch
              ? {
                  ...file,
                  patch,
                  patchChars: patch.length,
                  patchTruncated: false,
                }
              : file;
          })
        : files,
    );
    const bundle: PullBundle = { detail, files: completeFiles, comments, diff };
    this.bundles.set(num, bundle);
    return bundle;
  }

  private overviewRecord(num: number, bundle: PullBundle): NormalizedRecord {
    const { detail, files, comments, diff } = bundle;
    const batches = partitionPullReviewFiles(files).map((batch, index) => {
      return {
        number: index + 1,
        // Fanout name-collision guard. A declarative fanout lands each
        // item's fields as `{{key}}` in the child recipe, and launch
        // params interpolate FIRST — so a craftbook launched with
        // `number` = the PR number can never address the batch's
        // `number`, and `{{number}}` silently resolves to the PR
        // everywhere the child meant its own batch. `number` stays for
        // existing readers; `batchNumber` is what a fanout addresses.
        batchNumber: index + 1,
        start: batch.start,
        end: batch.end,
        paths: batch.paths,
        patchChars: batch.patchChars,
        ...(batch.generated ? { generated: true as const } : {}),
      };
    });
    const manifest = {
      schemaVersion: 1,
      pullRequest: num,
      totalFiles: files.length,
      batchSize: REVIEW_MAX_FILES_PER_BATCH,
      batchTargetPatchChars: REVIEW_TARGET_PATCH_CHARS,
      batches,
      files: files.map((file, index) => {
        const generated = generatedFileKind(file.filename);
        return {
          ordinal: index + 1,
          path: file.filename,
          ...(generated ? { generated } : {}),
          // Stable join key into files/_flags.json. The writer owns the actual
          // ordinal-prefixed filename and preserves it across refreshes/reorders;
          // the sidecar therefore remains the authoritative path lookup.
          recordHash: sha8(pullFileRecordId(num, file.filename)),
          status: file.status,
          additions: file.additions,
          deletions: file.deletions,
          changes: file.changes,
          ...(file.previousFilename ? { previousPath: file.previousFilename } : {}),
        };
      }),
    };
    const body = [
      `# PR #${num}: ${detail.title}`,
      '',
      `${detail.author} wants to merge \`${detail.headRef}\` into \`${detail.baseRef}\`.`,
      `${detail.changedFiles} file(s) changed, +${detail.additions} / -${detail.deletions}.`,
      '',
      '## Description',
      '',
      detail.body.trim() || '_No description provided._',
      '',
      '## Changed files',
      '',
      ...files.map((f) => `- \`${f.filename}\` (${f.status}, +${f.additions} / -${f.deletions})`),
      '',
      '## Review batches',
      '',
      ...batches.map(
        (batch) =>
          `- Batch ${batch.number}: files ${batch.start}–${batch.end} (${batch.paths.length} path${batch.paths.length === 1 ? '' : 's'}${batch.generated ? ', generated files the runtime summarizes' : ''})`,
      ),
      '',
      `The machine-readable manifest is attached as \`pr-${num}-files.json\`. Review every batch and record every exact path in the coverage ledger; the completion gate compares that ledger with the per-file corpus records.`,
    ];
    if (comments.length > 0) {
      body.push('', '## Comments', '');
      for (const c of comments) {
        const where = c.path ? ` on \`${c.path}\`` : '';
        body.push(`### ${c.author}${where} — ${c.createdAt}`, '', c.body.trim(), '');
      }
    }

    return {
      recordId: `pr-${num}`,
      dirSegments: [],
      fileStem: slug(`pr-${num}-overview`, 96),
      frontmatter: {
        direction: 'inbound',
        title: detail.title,
        pull: String(num),
        author: detail.author,
        state: detail.merged ? 'merged' : detail.state,
        draft: String(detail.draft),
        headRef: detail.headRef,
        baseRef: detail.baseRef,
        changedFiles: String(detail.changedFiles),
        additions: String(detail.additions),
        deletions: String(detail.deletions),
        commentCount: String(comments.length),
        updatedAt: detail.updatedAt,
        url: detail.url,
      },
      bodyMarkdown: body.join('\n'),
      scanOrigin: 'github-pulls',
      quarantineNamespace: 'github-pulls',
      quarantineLabel: `GitHub pull request #${num}`,
      attachments: [
        ...(diff
          ? [
              {
                filename: `pr-${num}.diff`,
                content: new TextEncoder().encode(diff),
                size: Buffer.byteLength(diff, 'utf8'),
              },
            ]
          : []),
        {
          filename: `pr-${num}-files.json`,
          content: new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`),
        },
      ],
    };
  }

  private fileRecord(num: number, file: GitHubPullFile): NormalizedRecord {
    const numbered = file.patch ? numberUnifiedPatch(file.patch) : undefined;
    const generated = generatedFileKind(file.filename);
    const body = [
      `# \`${file.filename}\``,
      '',
      `Status: ${file.status} (+${file.additions} / -${file.deletions}).`,
      ...(file.previousFilename ? [`Renamed from \`${file.previousFilename}\`.`] : []),
      '',
      ...(numbered !== undefined
        ? [
            // A deleted file has no new-file lines, so nothing was numbered.
            ...(numbered !== file.patch ? [PATCH_LINE_LEGEND, ''] : []),
            '```diff',
            numbered,
            '```',
          ]
        : ['_No patch available (binary file, or the change is too large for the API)._']),
    ];
    return {
      recordId: pullFileRecordId(num, file.filename),
      dirSegments: ['files'],
      fileStem: slug(file.filename, 96),
      frontmatter: {
        direction: 'inbound',
        title: file.filename,
        pull: String(num),
        path: file.filename,
        status: file.status,
        additions: String(file.additions),
        deletions: String(file.deletions),
        ...(generated ? { generated } : {}),
      },
      bodyMarkdown: body.join('\n'),
      scanOrigin: 'github-pulls',
      quarantineNamespace: 'github-pulls',
      quarantineLabel: `Changed file "${file.filename}" in pull request #${num}`,
    };
  }
}

function parseConfig(raw: unknown): GitHubPullsConfig {
  const cfg = (raw ?? {}) as { maxPulls?: unknown; includeComments?: unknown };
  const maxPulls =
    typeof cfg.maxPulls === 'number' && Number.isSafeInteger(cfg.maxPulls) && cfg.maxPulls > 0
      ? cfg.maxPulls
      : DEFAULT_MAX_PULLS;
  return {
    maxPulls,
    includeComments: cfg.includeComments !== false,
  };
}

/**
 * Resolve which pull request a task launch is about: an explicit `number`
 * param wins, otherwise the open PR for the checked-out branch. Exported
 * for the launch-prep test — the selection rule is the part users notice
 * when it is wrong.
 */
export async function resolveLaunchPullNumber(
  runtime: Pick<GitHubPullsRuntime, 'prs' | 'currentBranch'>,
  project: ProjectDetail,
  params: Record<string, string>,
): Promise<number> {
  const explicit = Number((params.number ?? '').trim());
  if (Number.isSafeInteger(explicit) && explicit > 0) return explicit;

  const open = await runtime.prs.listPullRequests(project);
  // Live HEAD first, the link's pinned branch only as a fallback: the
  // craftbook promises "the PR for the branch you are on", and that is the
  // checkout's answer, not project.json's.
  const branch = (await runtime.currentBranch(project)) ?? project.github?.branch;
  const { pulls, matchingCount } = prioritizePullsForCurrentBranch(open, branch);
  if (matchingCount > 0 && pulls[0]) return pulls[0].number;
  throw new Error(
    branch
      ? `No open pull request for branch "${branch}". Pass an explicit PR number to review one from another branch.`
      : 'No pull request selected and the project checkout has no branch. Pass an explicit PR number.',
  );
}

/**
 * The artifact-relative folder a binding's pull requests are mirrored under.
 * `corpusDir` already carries the `data/` prefix (resolveCorpusDir).
 *
 * Model-facing artifact paths are always relative to the artifact root. The
 * MCP layer still strips a legacy `artifacts/` prefix for persisted tasks,
 * but emitting that storage-label prefix here taught models to use the
 * workspace reader on a path that looked like an ordinary directory.
 */
function corpusScopeRoot(corpusDir: string | undefined): string {
  const dir = corpusDir ?? 'data/github-pulls';
  return dir.startsWith('data/') ? dir : `data/${dir}`;
}

/** Register the GitHub Pulls native adapter and its launch-time prep. */
export function registerGitHubPullsAdapters(runtime: GitHubPullsRuntime): void {
  registerNativeAdapter('github-pulls', async (binding, deps) =>
    Promise.resolve(
      new GitHubPullsAdapter(
        binding,
        deps,
        // An injected transport (tests, the provider simulator) reaches
        // Octokit too, like every other native adapter's.
        deps.fetch && runtime.prs.withFetch
          ? { ...runtime, prs: runtime.prs.withFetch(deps.fetch) }
          : runtime,
      ),
    ),
  );
  registerConnectorTaskPrep('github-pulls', async (ctx) => {
    const num = await resolveLaunchPullNumber(runtime, ctx.project, ctx.params);
    const scope = pullScope(num);
    const result = await ctx.sync(ctx.binding.id, {
      scopes: [scope],
      backfillLimit: TASK_PR_RECORD_LIMIT,
    });
    assertConnectorTaskSync(result, `PR #${num}`);
    // `corpusScope` is the path the craftbook's step prompts and gate
    // checks interpolate, so a recipe never hard-codes the corpus name.
    const corpusScope = `${corpusScopeRoot(ctx.binding.corpusDir)}/${scope}`;
    const summary = `PR #${num} → \`${corpusScope}/\` (${result.written} record(s) written)`;
    if (!ctx.need.checkout) return { params: { number: String(num), corpusScope }, summary };

    // The book verifies in the code itself, so it gets the pull request's
    // head rather than the person's checkout. A launch that cannot check it
    // out fails here, typed: a review reading the wrong tree would cite
    // lines that are not in the pull request.
    if (!runtime.checkout || ctx.taskNum === undefined) {
      throw new Error(`PR #${num} could not be checked out on this computer.`);
    }
    const detail = await runtime.prs.getPullRequest(ctx.project, num);
    const { headSha } = await runtime.checkout(ctx.project, {
      ownerNum: ctx.taskNum,
      number: num,
      ...(detail.headSha ? { headSha: detail.headSha } : {}),
    });
    return {
      params: { number: String(num), corpusScope },
      summary: `${summary}; checked out at \`${headSha.slice(0, 12)}\` for workspace reads`,
      checkout: { kind: 'pull-request', number: num, headSha, ownerNum: ctx.taskNum },
    };
  });
}
