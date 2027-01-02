import { describe, expect, it } from 'vitest';
import {
  craftbookFromDoc,
  docFromCraftbook,
  parseCraftbookDoc,
  serializeCraftbookDoc,
} from './craftbook-doc.js';
import type { CraftbookDoc } from './schemas/index.js';
import {
  CraftbookDocSchema,
  formatCraftbookDocErrors,
  sniffCraftbookDocFormat,
} from './schemas/index.js';

const SCRIPT_SOURCE = `import { gezel, defineScript } from '@bendyline/gezel-sdk';
export const meta = defineScript({
  name: 'checkPrices',
  description: 'gate: the prices file has plausible rows.',
  kind: 'gate',
});
gezel.output({ decision: 'approve' });`;

const FULL_DOC: CraftbookDoc = {
  id: 'scrape-prices',
  name: 'Scrape prices',
  description: 'Scrape competitor prices and produce a report.\n\nRuns unattended.',
  basedOn: { name: 'Upstream recipe', url: 'https://example.com/upstream-recipe' },
  entryStepId: 'fetch',
  triggers: ['scrape prices', 'price check'],
  command: 'scrape-prices',
  runModes: { scheduled: 'recommended', nightShift: 'supported' },
  recommends: [{ kind: 'external-services', reason: 'fetches live competitor pages' }],
  connectors: [
    {
      typeId: 'competitor-prices',
      reason: 'Mirror the source data before fetching prices.',
    },
  ],
  steps: [
    {
      id: 'fetch',
      name: 'Fetch data',
      prompt: 'Pull the raw price data.\n\nUse the seeded credentials.',
      capabilityFloor: 'small',
      consumes: [{ file: 'inputs/catalog.csv' }],
      deliverable: { path: 'prices.csv', kind: 'data-file', minBytes: 200 },
      next: 'report',
    },
    {
      id: 'report',
      name: 'Write report',
      prompt: 'Summarize prices.csv into report.md.',
      gate: {
        at: 'completion',
        scripts: [{ name: 'checkPrices', scope: 'craftbook' }],
        onReject: 'report',
      },
      terminal: true,
    },
  ],
  scripts: { checkPrices: SCRIPT_SOURCE },
};

const HOOKED_DOC: CraftbookDoc = {
  ...FULL_DOC,
  id: 'scrape-prices-guarded',
  hooks: [
    {
      phase: 'PreToolUse',
      matcher: '^(delete_path|write_file)$',
      script: { name: 'checkPrices', scope: 'craftbook' },
      label: 'destructive-write check',
    },
    { phase: 'PostToolUse', matcher: '.*', decision: 'allow' },
  ],
};

describe('craftbook-doc codecs — round trip', () => {
  it('requires basedOn links to use http or https', () => {
    const parsed = CraftbookDocSchema.safeParse({
      ...FULL_DOC,
      basedOn: { name: 'Unsafe upstream', url: 'javascript:alert(1)' },
    });
    expect(parsed.success).toBe(false);
  });

  for (const format of ['json', 'markdown'] as const) {
    it(`${format}: parse(serialize(doc)) deep-equals doc`, () => {
      const text = serializeCraftbookDoc(FULL_DOC, format);
      expect(sniffCraftbookDocFormat(text)).toBe(format);
      const back = parseCraftbookDoc(text, format);
      expect(back.ok).toBe(true);
      if (back.ok) expect(back.doc).toEqual(FULL_DOC);
    });

    it(`${format}: hooks ride the round trip`, () => {
      const text = serializeCraftbookDoc(HOOKED_DOC, format);
      const back = parseCraftbookDoc(text, format);
      expect(back.ok).toBe(true);
      if (back.ok) expect(back.doc.hooks).toEqual(HOOKED_DOC.hooks);
    });
  }

  it('markdown: a script source containing ``` fences survives (longer outer fence)', () => {
    const doc: CraftbookDoc = {
      ...FULL_DOC,
      scripts: {
        checkPrices: `${SCRIPT_SOURCE}\n// example:\n// \`\`\`ts\n// nested fence\n// \`\`\``,
      },
    };
    const text = serializeCraftbookDoc(doc, 'markdown');
    const back = parseCraftbookDoc(text, 'markdown');
    expect(back.ok).toBe(true);
    if (back.ok) expect(back.doc.scripts).toEqual(doc.scripts);
  });

  it('markdown: prompt prose with a fenced code example does not break section splitting', () => {
    const doc: CraftbookDoc = {
      name: 'Fence test',
      steps: [
        {
          id: 'a',
          name: 'A',
          prompt: 'Example output:\n\n~~~\n## Step: not a real heading\n~~~\n\nDo it like that.',
          next: 'b',
        },
        { id: 'b', name: 'B', terminal: true },
      ],
    };
    const text = serializeCraftbookDoc(doc, 'markdown');
    const back = parseCraftbookDoc(text, 'markdown');
    expect(back.ok).toBe(true);
    if (back.ok) {
      expect(back.doc.steps).toHaveLength(2);
      expect(back.doc.steps[0]!.prompt).toContain('not a real heading');
    }
  });
});

describe('parseCraftbookDoc — repair-grade errors', () => {
  it('bad JSON names the parse failure and the escape-newlines fix', () => {
    const res = parseCraftbookDoc('{ "name": "x", ', 'json');
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors[0]!.where).toBe('document');
      expect(res.errors[0]!.fix).toContain('truncated');
    }
  });

  it('a bad enum value lists the legal values with a closest match', () => {
    const res = parseCraftbookDoc(
      JSON.stringify({
        name: 'X',
        steps: [{ name: 'Build', deliverable: { path: 'x.html', kind: 'html-pge' } }],
      }),
      'json',
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      const msg = formatCraftbookDocErrors(res.errors);
      expect(msg).toContain('steps[0]');
      expect(msg).toContain('html-page');
      expect(msg).toContain('closest match');
    }
  });

  // gemma4-12b's gate, verbatim in shape: a check of kind "script" holding
  // Python. It used to come back as "gate: Invalid input" (2026-10-31).
  const gatedDoc = (check: Record<string, unknown>) =>
    JSON.stringify({
      name: 'Inventory health',
      steps: [
        {
          id: 'build',
          name: 'Build',
          prompt: 'Write the report.',
          next: 'verify',
          gate: { at: 'completion', checks: [check], onReject: 'build', maxAttempts: 3 },
        },
        { id: 'verify', name: 'Verify', prompt: 'Check it.', terminal: true },
      ],
    });

  it('a gate check carrying code says where custom checks live', () => {
    const res = parseCraftbookDoc(
      gatedDoc({ kind: 'script', script: 'import json\ndef check(path): ...' }),
      'json',
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      const msg = formatCraftbookDocErrors(res.errors);
      expect(msg).not.toContain('Invalid input');
      expect(msg).toContain('steps[0] (id "build") → gate.checks.0.kind');
      expect(msg).toContain('a gate check cannot hold code');
      expect(msg).toContain('"scope": "craftbook"');
      expect(msg).toContain('TypeScript script');
      expect(msg).toContain('markdown: a `## Script: checkReport` section');
    }
  });

  it('an unknown gate check kind names the legal kinds', () => {
    const res = parseCraftbookDoc(
      gatedDoc({ kind: 'minByte', file: 'out/r.json', bytes: 10 }),
      'json',
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      const msg = formatCraftbookDocErrors(res.errors);
      expect(msg).toContain('"minByte" is not a legal kind.');
      expect(msg).toContain('closest match: "minBytes"');
    }
  });

  it('a markdown book that puts scripts in its frontmatter hears where they go', () => {
    // gemma4-12b followed the JSON-only advice into a markdown book (2026-10-31).
    const res = parseCraftbookDoc(
      '---\nname: X\nscripts:\n  checkReport: "x"\n---\n\n## Step: Build\n\ndo it\n',
      'markdown',
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      const msg = formatCraftbookDocErrors(res.errors);
      expect(msg).toContain('unknown key "scripts"');
      expect(msg).toContain('`## Script: <name>` heading');
    }
  });

  it('markdown with an unknown section heading points at the heading', () => {
    const res = parseCraftbookDoc('---\nname: X\n---\n\n## Stap: Build\n\ndo it\n', 'markdown');
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.where.includes('Stap: Build'))).toBe(true);
      expect(res.errors.some((e) => e.fix?.includes('## Step:'))).toBe(true);
    }
  });
});

// A model wrote `"fanout": {…}` on the book and its steps (2026-12-08); the
// schema stripped it, craftbook_write reported success, and the fan-out was
// gone. Authoring refuses keys nothing reads; reads of stored books still
// strip them.
describe('parseCraftbookDoc — unknown keys on the authoring path', () => {
  const authoring = { rejectUnknownKeys: true } as const;
  const withKeys = (extra: { doc?: object; step?: object; spawnStep?: object }) =>
    JSON.stringify({
      ...FULL_DOC,
      ...extra.doc,
      steps: [{ ...FULL_DOC.steps[0], ...extra.step }, FULL_DOC.steps[1]],
      ...(extra.spawnStep
        ? {
            spawn: {
              overFile: 'items.json',
              steps: [{ id: 'item', name: 'Item', terminal: true, ...extra.spawnStep }],
            },
          }
        : {}),
    });

  it('refuses an unknown document key and names it, with the real fan-out shape', () => {
    const res = parseCraftbookDoc(
      withKeys({ doc: { fanout: { over: 'items.json' } } }),
      'json',
      authoring,
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]?.where).toBe('document');
    expect(res.errors[0]?.message).toBe('unknown field(s): fanout.');
    expect(res.errors[0]?.fix).toContain('top-level `spawn` block');
  });

  it('points a spawn-shaped misspelling at the spawn block instead of telling the author to remove it', () => {
    const res = parseCraftbookDoc(
      withKeys({ doc: { spawnsSteps: [{ id: 'item', name: 'Item' }] } }),
      'json',
      authoring,
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors[0]?.message).toBe('unknown field(s): spawnsSteps.');
    expect(res.errors[0]?.fix).toContain('top-level `spawn` block');
    expect(res.errors[0]?.fix).not.toContain('remove');
  });

  it('refuses an unknown step key, naming the step, and suggests a near spelling', () => {
    const res = parseCraftbookDoc(
      withKeys({ step: { fanout: true, advanceWhn: { file: 'prices.csv' } } }),
      'json',
      authoring,
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    const message = formatCraftbookDocErrors(res.errors);
    expect(message).toContain('steps[0] (id "fetch"): unknown field(s): fanout, advanceWhn.');
    expect(message).toContain('`"spawnFanout": true`');
    expect(message).toContain('"advanceWhn": did you mean "advanceWhen"?');
  });

  it('refuses an unknown key on a spawn step', () => {
    const res = parseCraftbookDoc(
      withKeys({ step: { spawnFanout: true }, spawnStep: { deliverable: { path: 'x.md' } } }),
      'json',
      authoring,
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.map((e) => e.where)).toEqual(['spawn.steps[0] (id "item")']);
    expect(res.errors[0]?.fix).toContain('`advanceWhen` and `gate` directly');
  });

  it('reports unknown keys beside the schema errors of a broken document', () => {
    const res = parseCraftbookDoc(
      JSON.stringify({ name: 'X', stepz: [{ name: 'Build' }] }),
      'json',
      authoring,
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    const message = formatCraftbookDocErrors(res.errors);
    expect(message).toContain('steps: expected array, got undefined.');
    expect(message).toContain('"stepz": did you mean "steps"?');
  });

  it('catches unknown step keys in a markdown book too', () => {
    const res = parseCraftbookDoc(
      '---\nname: X\n---\n\n## Step: Build\n\n```yaml\nfanout: true\nterminal: true\n```\n\ndo it\n',
      'markdown',
      authoring,
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors[0]?.message).toBe('unknown field(s): fanout.');
  });

  it('accepts a valid book, and the keys the runtime stamps on a stored or task copy', () => {
    expect(parseCraftbookDoc(JSON.stringify(FULL_DOC), 'json', authoring).ok).toBe(true);
    const stamped = parseCraftbookDoc(
      withKeys({
        doc: { createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' },
        step: {
          createdAt: '2026-12-01T00:00:00.000Z',
          evidenceSince: '2026-12-01T00:00:00.000Z',
          gateAttempts: 2,
          workMs: 1200,
        },
      }),
      'json',
      authoring,
    );
    expect(stamped.ok, stamped.ok ? '' : formatCraftbookDocErrors(stamped.errors)).toBe(true);
    if (stamped.ok) expect(stamped.doc.steps[0]).not.toHaveProperty('gateAttempts');
  });

  it('leaves reads of stored books stripping unknown keys, as before', () => {
    const text = withKeys({ doc: { fanout: {} }, step: { fanout: true } });
    const strictRead = parseCraftbookDoc(text, 'json');
    expect(strictRead.ok).toBe(true);
    if (strictRead.ok) expect(strictRead.doc).not.toHaveProperty('fanout');
    expect(parseCraftbookDoc(text, 'json', { tolerant: true }).ok).toBe(true);
  });
});

describe('craftbookFromDoc', () => {
  it('refuses a gate pattern JavaScript cannot run, and accepts an inline flag', () => {
    const book = (pattern: string): CraftbookDoc => ({
      name: 'Review',
      steps: [
        {
          id: 'review',
          name: 'Review',
          prompt: 'Write out/report.md with a PASS or FAIL verdict.',
          gate: {
            at: 'completion',
            checks: [{ kind: 'contains', file: 'out/report.md', pattern }],
          },
          terminal: true,
        },
      ],
    });
    const now = { now: '2026-11-29T00:00:00.000Z' };
    expect(craftbookFromDoc(book('(?i)PASS'), now).ok).toBe(true);
    const refused = craftbookFromDoc(book('(?x)PASS'), now);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      const message = formatCraftbookDocErrors(refused.errors);
      expect(message).toContain('step "review" gate');
      expect(message).toContain('/(?x)PASS/');
      expect(message).toContain('flags go in `flags`');
    }
  });

  it('rejects a runtime-owned advance file as the model output', () => {
    const result = craftbookFromDoc(
      {
        name: 'Runtime-owned scope',
        steps: [
          {
            id: 'scope',
            name: 'Scope',
            prompt: 'Write a task note, then advance.',
            onEnter: {
              name: 'publishCorpusBatches',
              scope: 'standard',
              inputs: { outFile: 'tasks/7/pr-review/batches.json' },
            },
            advanceWhen: {
              file: 'tasks/7/pr-review/batches.json',
              artifact: true,
            },
            toolPolicy: { outputMedium: 'artifact' },
            terminal: true,
          },
        ],
      },
      { now: '2026-09-10T00:00:00.000Z' },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(formatCraftbookDocErrors(result.errors)).toContain('runtime-owned');
      expect(formatCraftbookDocErrors(result.errors)).toContain('toolPolicy.outputMedium');
    }
  });

  it('rejects wrong-family and prefixed artifact read examples', () => {
    const result = craftbookFromDoc(
      {
        name: 'Mixed drawers',
        steps: [
          {
            id: 'inspect',
            name: 'Inspect',
            consumes: [{ file: 'artifacts/data/report.md', artifact: true }],
            prompt:
              'Call `read_file({"path":"artifacts/data/report.md"})`, then `read_artifact({"path":"artifacts/data/other.md"})`.',
            terminal: true,
          },
        ],
      },
      { now: '2026-09-10T00:00:00.000Z' },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      const message = formatCraftbookDocErrors(result.errors);
      expect(message).toContain('relative to the artifact root');
      expect(message).toContain('`read_file` is called with an artifact-prefixed path');
      expect(message).toContain('`read_artifact` examples');
    }
  });

  it('expands deliverables, defaults the entry step, and validates refs', () => {
    const res = craftbookFromDoc(
      {
        name: 'Simple',
        steps: [
          { name: 'Build', deliverable: { path: 'index.html' } },
          { name: 'Done', terminal: true },
        ],
      },
      { now: '2026-01-01T00:00:00.000Z' },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.craftbook.entryStepId).toBe('build');
      expect(res.craftbook.steps[0]!.gate).toMatchObject({ at: 'completion', onReject: 'build' });
    }
  });

  // A Meester-authored book gave "Owner Review" to a gezel role, and a model
  // approved its own crew's work.
  it('hands approval steps to the owner unless the author named someone', () => {
    const res = craftbookFromDoc(
      {
        name: 'Weekly posts',
        steps: [
          { name: 'Draft posts', suggestedRole: 'writer', next: 'owner-review' },
          { id: 'owner-review', name: 'Owner Review', suggestedRole: 'omroeper', next: 'check' },
          { name: 'Check', suggestedRole: 'reviewer', next: 'approve' },
          // Catalog steps where a gezel approves: pull-request-review, deploy-checklist.
          { id: 'approve', name: 'Approve', suggestedRole: 'reviewer', next: 'report' },
          { id: 'report', name: 'Sign off go/no-go', suggestedRole: 'reviewer', next: 'final' },
          {
            id: 'final',
            name: 'Final approval',
            suggestedRole: 'omroeper',
            next: 'approve-and-publish',
          },
          {
            name: 'Approve and publish',
            assignee: { kind: 'gezel', gezelId: 'publisher' },
            terminal: true,
          },
        ],
      },
      { now: '2026-01-01T00:00:00.000Z' },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const byId = new Map(res.craftbook.steps.map((s) => [s.id, s]));
    expect(byId.get('owner-review')?.assignee).toEqual({ kind: 'user' });
    expect(byId.get('final')?.assignee).toEqual({ kind: 'user' });
    expect(byId.get('draft-posts')?.assignee).toBeUndefined();
    // A plain review or approval stays with its reviewer.
    expect(byId.get('check')?.assignee).toBeUndefined();
    expect(byId.get('approve')?.assignee).toBeUndefined();
    expect(byId.get('report')?.assignee).toBeUndefined();
    // An explicit assignee always wins.
    expect(byId.get('approve-and-publish')?.assignee).toEqual({
      kind: 'gezel',
      gezelId: 'publisher',
    });
  });

  it('keeps runWhen through a write and checks it names a real asking step', () => {
    const doc = (answerOf: string) => ({
      name: 'Post',
      steps: [
        { name: 'Review', next: 'queue' },
        {
          name: 'Queue',
          runWhen: { answerOf, choiceAnyOf: ['Approve and queue'] },
          terminal: true,
        },
      ],
    });
    const ok = craftbookFromDoc(doc('review'), { now: '2026-01-01T00:00:00.000Z' });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.craftbook.steps[1]!.runWhen).toEqual({
        answerOf: 'review',
        choiceAnyOf: ['Approve and queue'],
      });
      const md = serializeCraftbookDoc(docFromCraftbook(ok.craftbook), 'markdown');
      const reparsed = parseCraftbookDoc(md, 'markdown');
      expect(reparsed.ok && reparsed.doc.steps[1]!.runWhen?.answerOf).toBe('review');
    }
    const bad = craftbookFromDoc(doc('reveiw'), { now: '2026-01-01T00:00:00.000Z' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(formatCraftbookDocErrors(bad.errors)).toContain('runWhen.answerOf');
  });

  it('a dangling next gets valid ids + a did-you-mean fix', () => {
    const res = craftbookFromDoc(
      {
        name: 'Broken',
        steps: [
          { id: 'build', name: 'Build', next: 'reviw' },
          { id: 'review', name: 'Review', terminal: true },
        ],
      },
      { now: '2026-01-01T00:00:00.000Z' },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      const msg = formatCraftbookDocErrors(res.errors);
      expect(msg).toContain('did you mean "review"');
      expect(msg).toContain('valid step ids: build, review');
    }
  });

  it('carries hooks onto the runtime craftbook and validates their script refs', () => {
    const ok = craftbookFromDoc(HOOKED_DOC, { now: '2026-01-01T00:00:00.000Z' });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.craftbook.hooks).toEqual(HOOKED_DOC.hooks);

    const broken = craftbookFromDoc(
      {
        ...HOOKED_DOC,
        hooks: [
          {
            phase: 'PreToolUse',
            matcher: '.*',
            script: { name: 'checkPrizes', scope: 'craftbook' },
            label: 'typo hook',
          },
        ],
      },
      { now: '2026-01-01T00:00:00.000Z' },
    );
    expect(broken.ok).toBe(false);
    if (!broken.ok) {
      const msg = formatCraftbookDocErrors(broken.errors);
      expect(msg).toContain('hooks[0] ("typo hook")');
      expect(msg).toContain('did you mean "checkPrices"');
    }
  });

  it('a craftbook-scope ref missing from the scripts map is rejected', () => {
    const res = craftbookFromDoc(
      {
        name: 'Missing script',
        steps: [
          {
            id: 'build',
            name: 'Build',
            gate: { at: 'completion', scripts: [{ name: 'nope', scope: 'craftbook' }] },
            terminal: true,
          },
        ],
        scripts: { other: 'export const meta = { name: "other", description: "unused here" };' },
      },
      { now: '2026-01-01T00:00:00.000Z' },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(formatCraftbookDocErrors(res.errors)).toContain('"nope"');
  });

  it('gives an exact repair when an artifact input lacks read_artifact', () => {
    const res = craftbookFromDoc(
      {
        name: 'Artifact handoff',
        steps: [
          {
            id: 'audit',
            name: 'Audit',
            prompt: 'Use security/review-scope.md and write the findings.',
            consumes: [{ file: 'security/review-scope.md', artifact: true }],
            terminal: true,
          },
        ],
      },
      { now: '2026-08-13T00:00:00.000Z' },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      const message = formatCraftbookDocErrors(res.errors);
      expect(message).toContain('steps (id "audit") → prompt');
      expect(message).toContain('read_artifact({ path: "security/review-scope.md" })');
      expect(message).toContain('artifact paths are not workspace paths');
    }
  });

  // A gate script ref only NAMES a script. `GateScriptRefSchema` is a plain
  // z.object, so a body written onto the ref was stripped without a word and
  // the ref degraded to the default `project` scope naming a file nobody
  // installed. On the inaugural `craftbook-author-gate-script` run the model
  // wrote its 2.2 KB check as `gate.scripts: [{ name, source }]`, was told
  // "Created craftbook ... 1 of 3 steps are gated", and every subsequent
  // advance came back `[gate_infrastructure_error] ... ENOENT ...
  // /projects/inventory-health-check/scripts/verifyInventoryReport.ts` — a
  // path the model could not create. The gate could only ever fail.
  it('refuses a script reference that carries its body inline', () => {
    const res = parseCraftbookDoc(
      JSON.stringify({
        name: 'Inventory Health Check',
        entryStepId: 'build',
        steps: [
          {
            id: 'build',
            name: 'Build',
            prompt: 'Write out/inventory-report.json.',
            gate: {
              at: 'completion',
              checks: [{ kind: 'minBytes', file: 'out/inventory-report.json', bytes: 50 }],
              scripts: [
                {
                  name: 'verifyInventoryReport',
                  source: 'gezel.output({ decision: "approve" });',
                },
              ],
            },
          },
        ],
      }),
      'json',
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    const message = formatCraftbookDocErrors(res.errors);
    expect(message).toContain('steps (id "build") → gate.scripts');
    expect(message).toContain('carries its body inline as `source`');
    // The repair has to name the shape that works, not just the problem.
    expect(message).toContain('scripts');
    expect(message).toContain('"scope": "craftbook"');
  });

  // `refineCraftbook` only ever walked `cb.steps`, so a `spawn.steps` child
  // template — the graph every shard is snapshotted from — was accepted with
  // a dangling `next`, a bogus `spawn.entryStepId`, or a craftbook-scope
  // script ref naming nothing. `completeStepInternal` trusts
  // `completedStep.next`, so a dangling one wrote the shard with an
  // activeStepId matching no step: no handoff, no gate, no auto-advance, and
  // `maybeDriveStuckStep` returning at its `if (!step)` guard. Silently and
  // permanently wedged, with the host's collect barrier never lifting.
  it('rejects a dangling edge inside the spawn (per-item) template', () => {
    const parsed = parseCraftbookDoc(
      JSON.stringify({
        name: 'Batch review',
        entryStepId: 'plan',
        steps: [{ id: 'plan', name: 'Plan', prompt: 'Split the work.', spawnFanout: true }],
        spawn: {
          overFile: 'batches.json',
          entryStepId: 'NO-SUCH-STEP',
          steps: [{ id: 'work', name: 'Work', prompt: 'Review one batch.', next: 'ALSO-MISSING' }],
        },
      }),
      'json',
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const res = craftbookFromDoc(parsed.doc, { now: '2026-08-30T00:00:00.000Z' });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    const message = formatCraftbookDocErrors(res.errors);
    expect(message).toContain('spawn.steps');
    expect(message).toContain('"ALSO-MISSING" missing from steps');
    expect(message).toContain('entryStepId "NO-SUCH-STEP" not in steps');
    expect(message).toContain('valid spawn step ids: work');
  });

  // Seven bundled book versions (every `pull-request-review` line plus
  // `nightly-fix-sweep`) carry a terminal shard step that also declares
  // `advanceWhen` — inert at runtime, but a hard error under the parent-book
  // graph rules. Enforcing the full validator on `spawn.steps` would have
  // rejected shipped content for no benefit.
  it('accepts a spawn template whose terminal step carries advanceWhen', () => {
    const parsed = parseCraftbookDoc(
      JSON.stringify({
        name: 'Batch review',
        entryStepId: 'plan',
        steps: [{ id: 'plan', name: 'Plan', prompt: 'Split the work.', spawnFanout: true }],
        spawn: {
          overFile: 'batches.json',
          steps: [
            {
              id: 'review-batch',
              name: 'Review batch',
              prompt: 'Review one batch.',
              terminal: true,
              advanceWhen: { file: 'out/batch.md', minBytes: 1, sniff: 'nonempty' },
            },
          ],
        },
      }),
      'json',
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(craftbookFromDoc(parsed.doc, { now: '2026-08-30T00:00:00.000Z' }).ok).toBe(true);
  });

  it('docFromCraftbook(book) is accepted back unchanged (read→write loop)', () => {
    const first = craftbookFromDoc(FULL_DOC, { now: '2026-01-01T00:00:00.000Z' });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const doc = docFromCraftbook(first.craftbook);
    for (const format of ['json', 'markdown'] as const) {
      const reparsed = parseCraftbookDoc(serializeCraftbookDoc(doc, format), format);
      expect(reparsed.ok).toBe(true);
      if (!reparsed.ok) continue;
      const second = craftbookFromDoc(reparsed.doc, {
        now: '2026-01-02T00:00:00.000Z',
        createdAt: first.craftbook.createdAt,
      });
      expect(second.ok).toBe(true);
      if (second.ok) {
        expect({ ...second.craftbook, updatedAt: '' }).toEqual({
          ...first.craftbook,
          updatedAt: '',
        });
      }
    }
  });
});
