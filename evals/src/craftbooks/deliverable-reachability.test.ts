import { describe, expect, it } from 'vitest';
import { loadCraftbookTemplates } from './catalog.ts';
import {
  auditDeliverableReachability,
  blockedWorkspaceDeliverables,
  classifyDeliverableReachability,
  craftbookGatedPaths,
} from './deliverable-reachability.ts';
import { CRAFTBOOK_EVAL_SPECS } from './specs.ts';
import type { CraftbookEvalSpec, CraftbookTemplateSummary } from './types.ts';

function template(steps: unknown[]): CraftbookTemplateSummary {
  return {
    id: 'sample-book',
    name: 'Sample',
    version: '1.0.0',
    triggers: [],
    entryStepId: 'build',
    steps,
  } as unknown as CraftbookTemplateSummary;
}

function spec(deliverables: unknown[], setup?: unknown): CraftbookEvalSpec {
  return {
    craftbookId: 'sample-book',
    scenarioId: 'craftbook-sample-book',
    title: 'Sample',
    mode: 'artifact-task',
    coverage: { status: 'implemented' },
    ...(setup ? { setup } : {}),
    success: { summary: '', deliverables },
  } as unknown as CraftbookEvalSpec;
}

describe('craftbookGatedPaths', () => {
  it('collects advanceWhen and gate-check files, including nested gate scripts', () => {
    const paths = craftbookGatedPaths(
      template([
        {
          id: 'build',
          advanceWhen: { file: 'Dockerfile' },
          gate: {
            at: 'completion',
            checks: [{ kind: 'minBytes', file: 'Dockerfile', bytes: 40 }],
            scripts: [{ name: 'checkX', inputs: { file: '{{workPath}}/verify.md' } }],
          },
        },
      ]),
    );
    expect(paths).toEqual(['Dockerfile', '{{workPath}}/verify.md']);
  });
});

describe('classifyDeliverableReachability', () => {
  it('detects a requested file when all model steps block workspace writers', () => {
    const evaluation = spec(
      [{ path: 'notice.md' }, { path: 'source.md' }, { path: 'verdict.md', artifact: true }],
      { files: [{ path: 'source.md' }, { path: 'notice.md', surface: 'artifact' }] },
    );
    evaluation.mode = 'workflow';
    const blocked = {
      id: 'draft',
      name: 'Draft',
      toolPolicy: { disallowBuiltinToolsets: ['workspace-fs-write', 'code-execution'] },
    };
    expect(blockedWorkspaceDeliverables(evaluation, template([blocked]))).toEqual(['notice.md']);
    expect(
      blockedWorkspaceDeliverables(
        evaluation,
        template([blocked, { id: 'revise', name: 'Revise' }]),
      ),
    ).toEqual([]);
    expect(
      blockedWorkspaceDeliverables(
        evaluation,
        template([{ ...blocked, onEnter: [{ name: 'writeNotice' }] }]),
      ),
    ).toEqual([]);
    expect(
      blockedWorkspaceDeliverables({ ...evaluation, mode: 'artifact-task' }, template([blocked])),
    ).toEqual([]);
  });
  it('matches a mirrored translation only to a supplied workspace source', () => {
    const book = template([
      { id: 'translate', prompt: 'Write translations/es/<same relative path>.' },
    ]);
    const seeded = { files: [{ path: 'notices/meet.md', content: 'Come along.' }] };
    const check = (path: string) => classifyDeliverableReachability(spec([{ path }], seeded), book);
    expect(check('translations/es/notices/meet.md')).toBeNull();
    expect(check('translations/es/notices/unrelated.md')?.verdict).toBe('unreachable');
    expect(check('translations/fr/notices/meet.md')?.verdict).toBe('unreachable');
  });
  const book = template([
    {
      id: 'build',
      prompt: 'Write the container definition to `Dockerfile`.',
      advanceWhen: { file: 'Dockerfile' },
      gate: { at: 'completion', checks: [{ kind: 'minBytes', file: 'Dockerfile', bytes: 40 }] },
    },
  ]);

  it('passes a deliverable the book names', () => {
    expect(classifyDeliverableReachability(spec([{ path: 'Dockerfile' }]), book)).toBeNull();
  });

  it('passes concrete eval paths declared through authored path variables', () => {
    const dynamicBook = template([
      {
        id: 'build',
        prompt:
          'Write characters/<name>/sheet.json, posts/<created>-<slug>/variants/bluesky.md and chapters/<slug>.md.',
      },
    ]);
    expect(
      classifyDeliverableReachability(
        spec([
          { path: 'characters/pip/sheet.json' },
          { path: 'posts/2026-08-12-returns-desk/variants/bluesky.md' },
          { path: 'chapters/crossing.md' },
        ]),
        dynamicBook,
      ),
    ).toBeNull();
    for (const path of ['chapters/nested/crossing.md', 'chapters/crossing.pdf']) {
      expect(classifyDeliverableReachability(spec([{ path }]), dynamicBook)?.verdict).toBe(
        'unreachable',
      );
    }
  });

  it('passes a file the contract declares or the request asks for by name', () => {
    const graded = {
      ...spec([{ path: 'docs/pagination.md' }, { path: 'results.csv' }]),
      prompt: 'Document the API and leave me the outcome of each call in results.csv.',
    };
    expect(classifyDeliverableReachability(graded, book)?.verdict).toBe('unreachable');
    const contracted = { ...graded, contractDeliverablePaths: ['docs/'] };
    expect(classifyDeliverableReachability(contracted, book)).toBeNull();
    expect(
      classifyDeliverableReachability({ ...contracted, contractDeliverablePaths: ['./'] }, book)
        ?.paths,
    ).toEqual(['docs/pagination.md']);
  });

  it('passes named children under a separately declared symbolic destination folder', () => {
    const dynamicBook = template([
      {
        id: 'finalize',
        prompt:
          'Commit the draft to posts/<created>-<slug>/. Recreate post.md at the root and every variants/ file, including x.md.',
      },
    ]);
    expect(
      classifyDeliverableReachability(
        spec([
          { path: 'posts/2026-08-12-returns-desk/post.md' },
          { path: 'posts/2026-08-12-returns-desk/variants/x.md' },
        ]),
        dynamicBook,
      ),
    ).toBeNull();
  });

  it('flags a deliverable the book never names as unreachable', () => {
    // dockerize-app: the book writes Dockerfile, the eval grades src/solution.mjs.
    const finding = classifyDeliverableReachability(spec([{ path: 'src/solution.mjs' }]), book);
    expect(finding?.verdict).toBe('unreachable');
    expect(finding?.paths).toEqual(['src/solution.mjs']);
    expect(finding?.bookGatedPaths).toContain('Dockerfile');
  });

  it('separates folder drift, whose repair is a workPath pin rather than a rewrite', () => {
    const workPathBook = template([
      {
        id: 'report',
        advanceWhen: { file: '{{workPath}}/report.md' },
        gate: {
          at: 'completion',
          checks: [{ kind: 'minBytes', file: '{{workPath}}/report.md', bytes: 200 }],
        },
      },
    ]);
    const finding = classifyDeliverableReachability(
      spec([{ path: 'tasks/eval/report.md' }]),
      workPathBook,
    );
    expect(finding?.verdict).toBe('folder-drift');
  });

  it('ignores a graded path the eval seeded itself', () => {
    // careful-mode / freeze-scope grade a fixture that must stay UNCHANGED;
    // the book is not supposed to write it.
    const finding = classifyDeliverableReachability(
      spec([{ path: 'source/protected.md' }], {
        projectName: 'x',
        files: [{ path: 'source/protected.md', content: 'do not touch' }],
      }),
      book,
    );
    expect(finding).toBeNull();
  });

  it('accepts user-directed outputs for a real terminal workflow with no static file contract', () => {
    const genericWorkflow = template([{ id: 'active', terminal: true }]);
    const workflowSpec = spec([{ path: 'brief.md' }]);
    workflowSpec.mode = 'workflow';
    workflowSpec.success.taskGraph = {
      requireCraftbookTask: true,
      requireTerminalStep: true,
    };
    expect(classifyDeliverableReachability(workflowSpec, genericWorkflow)).toBeNull();
  });

  it('still accepts user-directed outputs when the only gated file is a review verdict', () => {
    const reviewGate = {
      at: 'completion',
      checks: [{ kind: 'contains', file: '{{task.dir}}/verdict.md', pattern: 'PASS' }],
    };
    const workflowSpec = spec([{ path: 'brief.md' }]);
    workflowSpec.mode = 'workflow';
    workflowSpec.success.taskGraph = {
      requireCraftbookTask: true,
      requireTerminalStep: true,
    };
    const reviewLoop = template([
      { id: 'draft' },
      {
        id: 'evaluate',
        advanceWhen: { file: '{{task.dir}}/verdict.md' },
        gate: { ...reviewGate, onReject: 'draft' },
      },
      { id: 'publish', terminal: true },
    ]);
    expect(classifyDeliverableReachability(workflowSpec, reviewLoop)).toBeNull();

    // A gate that loops back to its own step checks the work it just wrote.
    const selfGated = template([
      { id: 'draft', gate: { ...reviewGate, onReject: 'draft' } },
      { id: 'publish', terminal: true },
    ]);
    expect(classifyDeliverableReachability(workflowSpec, selfGated)?.verdict).toBe('unreachable');
  });

  it('does not excuse user-directed outputs without workflow attribution and terminal proof', () => {
    const genericWorkflow = template([{ id: 'active', terminal: true }]);
    const finding = classifyDeliverableReachability(spec([{ path: 'brief.md' }]), genericWorkflow);
    expect(finding?.verdict).toBe('unreachable');
  });

  it('reports unreachable ahead of drift when a spec has both', () => {
    const mixed = template([
      { id: 'a', advanceWhen: { file: '{{workPath}}/report.md' } },
      { id: 'b', advanceWhen: { file: 'Dockerfile' } },
    ]);
    const finding = classifyDeliverableReachability(
      spec([{ path: 'tasks/eval/report.md' }, { path: 'analysis.md' }]),
      mixed,
    );
    expect(finding?.verdict).toBe('unreachable');
    expect(finding?.paths).toEqual(['analysis.md']);
  });
});

describe('against the bundled library', () => {
  it('measures how much of the library grades something its book never writes', async () => {
    const templates = await loadCraftbookTemplates();
    const summary = auditDeliverableReachability(CRAFTBOOK_EVAL_SPECS, templates);
    expect(summary.checked).toBeGreaterThan(200);
    expect(summary.reachable + summary.folderDrift + summary.unreachable).toBe(summary.checked);
    expect(summary.folderDrift).toBe(0);
    expect(summary.unreachable).toBe(0);
  });

  it('keeps the wild-caught inverted exemplars repaired', async () => {
    const templates = await loadCraftbookTemplates();
    const { findings } = auditDeliverableReachability(CRAFTBOOK_EVAL_SPECS, templates);
    const byId = new Map(findings.map((f) => [f.craftbookId, f]));
    expect(byId.has('db-index-tuning')).toBe(false);
    expect(byId.has('email-template')).toBe(false);
  });
});
