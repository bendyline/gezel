import { describe, expect, it } from 'vitest';
import type { GateCheck } from '../schemas/gate.js';
import {
  type GateWorkspaceReader,
  evaluateDeclarativeCheck,
  gateCheckLabel,
  isSharedGateCheck,
  locateMissingGateFiles,
} from './gate-checks.js';

function reader(
  files: Record<string, string>,
  artifacts: Record<string, string> = {},
): GateWorkspaceReader {
  return {
    read: async (file) => files[file] ?? null,
    list: async () => Object.keys(files),
    readArtifact: async (file) => artifacts[file] ?? null,
    listArtifacts: async () => Object.keys(artifacts),
  };
}

const ws = reader(
  {
    'index.html':
      '<!doctype html><html><head><style>body{margin:0}</style></head><body><script>console.log(1)</script></body></html>',
    'data.csv': 'name,age\nAda,36\nBob,41\n',
    'config.json': '{"mode":"prod","items":[1,2]}',
    'notes.md': 'Some notes\n',
    'a.png': 'x',
  },
  { 'report.md': '# Report\n\nA real report with content.\n' },
);

describe('evaluateDeclarativeCheck', () => {
  it.each<[GateCheck, boolean]>([
    [{ kind: 'minBytes', file: 'notes.md', bytes: 5 }, true],
    [{ kind: 'minBytes', file: 'missing.md', bytes: 1 }, false],
    [{ kind: 'totalMinBytes', files: ['notes.md', 'data.csv'], bytes: 10 }, true],
    [{ kind: 'fileCount', ext: ['png'], min: 1 }, true],
    [{ kind: 'fileCount', ext: ['jpg'], min: 1 }, false],
    [{ kind: 'cssMinBytes', bytes: 5, file: 'index.html' }, true],
    [{ kind: 'sniff', file: 'notes.md', sniff: 'nonempty' }, true],
    [{ kind: 'sniff', file: 'config.json', sniff: 'json-valid' }, true],
    [{ kind: 'jsonPathEquals', file: 'config.json', path: 'mode', value: 'prod' }, true],
    [{ kind: 'jsonPathEquals', file: 'config.json', path: 'mode', value: 'dev' }, false],
    [{ kind: 'csvShape', file: 'data.csv', requiredColumns: ['name', 'age'], minRows: 2 }, true],
    [{ kind: 'csvShape', file: 'data.csv', requiredColumns: ['name', 'city'] }, false],
  ])('%j -> %s', async (check, ok) => {
    const outcome = await evaluateDeclarativeCheck(check as never, ws);
    expect(outcome.ok).toBe(ok);
    expect(outcome.detail.length).toBeGreaterThan(0);
  });

  it('reads the artifacts drawer when a check is flagged, and fails closed without one', async () => {
    const flagged = {
      kind: 'minBytes',
      file: 'report.md',
      bytes: 5,
      artifact: true,
    } as GateCheck as never;
    expect((await evaluateDeclarativeCheck(flagged, ws)).ok).toBe(true);
    const plain: GateWorkspaceReader = { read: async () => 'x', list: async () => [] };
    // Without a drawer the flagged file is unreadable, so the check cannot pass.
    expect((await evaluateDeclarativeCheck(flagged, plain)).ok).toBe(false);
  });

  it('names the gap when a sniff fails and the file when one is missing', async () => {
    const failed = await evaluateDeclarativeCheck(
      { kind: 'sniff', file: 'notes.md', sniff: 'json-valid' } as never,
      ws,
    );
    expect(failed.ok).toBe(false);
    expect(failed.detail).toMatch(/^notes\.md failed the json-valid check: /);
    const missing = await evaluateDeclarativeCheck(
      { kind: 'sniff', file: 'nope.md', sniff: 'nonempty' } as never,
      ws,
    );
    expect(missing.detail).toBe('nope.md not found (needed for the nonempty check)');
  });

  // The review's draft targeted Instagram, shipped no Instagram variant, and
  // its size-only gate passed.
  it('requires a file for every value a deliverable lists', async () => {
    const check = {
      kind: 'listedFiles',
      file: 'posts/_drafting/post.md',
      key: 'platforms',
      pathTemplate: 'posts/_drafting/variants/{value}.md',
    } as GateCheck as never;
    const post = (platforms: string) =>
      `---\nstatus: in-review\n${platforms}\ntitle: Pumpkin loaf\n---\n\nBase copy.\n`;
    const variants = {
      'posts/_drafting/variants/bluesky.md': 'Bluesky copy',
      'posts/_drafting/variants/instagram.md': 'Instagram copy',
    };

    const inline = reader({
      'posts/_drafting/post.md': post('platforms: [Bluesky, Instagram]'),
      ...variants,
    });
    expect((await evaluateDeclarativeCheck(check, inline)).ok).toBe(true);

    const block = reader({
      'posts/_drafting/post.md': post('platforms:\n  - bluesky\n  - instagram\n  - LinkedIn'),
      ...variants,
    });
    const missing = await evaluateDeclarativeCheck(check, block);
    expect(missing.ok).toBe(false);
    expect(missing.detail).toContain('posts/_drafting/variants/linkedin.md');
    expect(missing.evidence).toEqual({ missing: ['posts/_drafting/variants/linkedin.md'] });

    const unlisted = reader({ 'posts/_drafting/post.md': post('title2: none'), ...variants });
    expect((await evaluateDeclarativeCheck(check, unlisted)).ok).toBe(false);
  });

  // A quote said $297 for items adding up to $197, and nothing checked it.
  it('fails a deliverable whose figures do not hold up', async () => {
    const check = { kind: 'figures', file: 'quote.md', artifact: true } as GateCheck as never;
    const quote = (total: string) =>
      `## Option 2\n\n- Fruit platter: $85\n- Coffee: $45\n- Pastries: $42\n- Delivery: $25\n\n**Subtotal: ${total}**\n`;

    const wrong = await evaluateDeclarativeCheck(check, reader({}, { 'quote.md': quote('$297') }));
    expect(wrong.ok).toBe(false);
    expect(wrong.detail).toContain('says $297.00, but the items above it add up to $197.00');

    const right = await evaluateDeclarativeCheck(check, reader({}, { 'quote.md': quote('$197') }));
    expect(right.ok).toBe(true);
    expect(isSharedGateCheck(check)).toBe(true);
  });

  it('labels a check by its configuration, never its observed values', () => {
    expect(gateCheckLabel({ kind: 'minBytes', file: 'a.md', bytes: 9 } as GateCheck)).toBe(
      'minBytes a.md',
    );
    expect(gateCheckLabel({ kind: 'sniff', file: 'a.md', sniff: 'nonempty' } as GateCheck)).toBe(
      'sniff a.md nonempty',
    );
    expect(isSharedGateCheck({ kind: 'contains', file: 'a', pattern: 'x' } as GateCheck)).toBe(
      false,
    );
  });
});

describe('jsonSchema checks', () => {
  const schema = {
    type: 'object',
    required: ['units'],
    properties: {
      units: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          required: ['people', 'confidence'],
          properties: {
            people: {
              type: 'object',
              required: ['present', 'evidence'],
              properties: {
                present: { enum: ['yes', 'no', 'uncertain'] },
                evidence: { type: 'string', minLength: 3 },
              },
            },
            confidence: { enum: ['low', 'medium', 'high'] },
          },
        },
      },
    },
  };
  const check = (file: string) =>
    ({ kind: 'jsonSchema', file, schema, artifact: true }) as GateCheck as never;

  it('passes a document of the declared shape', async () => {
    const good = reader(
      {},
      {
        'out.json': JSON.stringify({
          units: [
            {
              people: { present: 'yes', evidence: 'Two walkers on the deck.' },
              confidence: 'high',
            },
          ],
        }),
      },
    );
    const outcome = await evaluateDeclarativeCheck(check('out.json'), good);
    expect(outcome).toMatchObject({ ok: true, detail: 'out.json matches its JSON schema' });
  });

  it('names every offending path and what it expected', async () => {
    // What Gemma 4 26B wrote for the Qualla media review (2026-12-18).
    const bad = reader(
      {},
      {
        'out.json': JSON.stringify({
          units: [{ people: { present: 'no', evidence: [] }, confidence: { high: 1, low: 0 } }],
        }),
      },
    );
    const outcome = await evaluateDeclarativeCheck(check('out.json'), bad);
    expect(outcome.ok).toBe(false);
    expect(outcome.detail).toContain('/units/0/people/evidence: expected string, got array');
    expect(outcome.detail).toContain(
      '/units/0/confidence: expected one of "low", "medium", "high"',
    );
    expect(outcome.evidence).toEqual({ violations: 2 });
  });

  it('says when the file is missing or is not JSON', async () => {
    const files = reader({}, { 'out.json': '{"units": [' });
    expect((await evaluateDeclarativeCheck(check('missing.json'), files)).detail).toBe(
      'missing.json not found (needed for the JSON schema check)',
    );
    const broken = await evaluateDeclarativeCheck(check('out.json'), files);
    expect(broken.ok).toBe(false);
    expect(broken.detail).toMatch(/^out\.json is not valid JSON: /);
  });

  it('summarizes beyond eight violations and labels by file', async () => {
    const many = reader(
      {},
      {
        'out.json': JSON.stringify({
          units: Array.from({ length: 10 }, () => ({ people: {}, confidence: 'x' })),
        }),
      },
    );
    const outcome = await evaluateDeclarativeCheck(check('out.json'), many);
    expect(outcome.detail).toMatch(/; and \d+ more$/);
    expect(isSharedGateCheck(check('out.json'))).toBe(true);
    expect(gateCheckLabel(check('out.json'))).toBe('jsonSchema out.json');
  });
});

describe('locateMissingGateFiles', () => {
  const handover: GateCheck[] = [
    { kind: 'minBytes', file: 'handover.md', artifact: true, bytes: 40 },
    { kind: 'sniff', file: 'handover.md', artifact: true, sniff: 'nonempty' },
  ];

  // The iPhone case: the model saved the deliverable one folder down and was
  // told only "handover.md not found".
  it('names where the check looked and the copy saved somewhere else', async () => {
    const lines = await locateMissingGateFiles(
      handover,
      reader({}, { '1/handover.md': '# Repair Handover' }),
    );
    expect(lines).toEqual([
      'The checks read `handover.md` at exactly that path in the artifacts drawer; it was saved as `1/handover.md` instead. Save it at `handover.md` in the artifacts drawer.',
    ]);
  });

  it('names the other drawer when the file was saved there', async () => {
    expect(
      await locateMissingGateFiles(
        handover,
        reader({ 'handover.md': '# Repair Handover' }, { '2/handover.md': 'x' }),
      ),
    ).toEqual([
      'The checks read `handover.md` at exactly that path in the artifacts drawer; it was saved as `2/handover.md` and `handover.md` in the project workspace instead. Save it at `handover.md` in the artifacts drawer.',
    ]);
  });

  // squisq/38, 2026-11-09: the factual-writing check refused the write, and
  // the gate blamed the model for the files earlier nightly runs left.
  it("never calls another task's file this task's misplaced copy", async () => {
    const earlierRuns = reader(
      {},
      {
        'tasks/13/scope.md': '# Scope',
        'tasks/34/audit.md': '# Audit',
        'tasks/38/audit.md': '# Audit',
        'tasks/38/drafts/scope.md': '# Scope',
      },
    );
    const scope: GateCheck[] = [
      { kind: 'minBytes', file: 'tasks/38/scope.md', artifact: true, bytes: 120 },
    ];
    expect(await locateMissingGateFiles(scope, earlierRuns)).toEqual([
      'The checks read `tasks/38/scope.md` at exactly that path in the artifacts drawer; it was saved as `tasks/38/drafts/scope.md` instead. Save it at `tasks/38/scope.md` in the artifacts drawer.',
    ]);
    // A deliverable at the drawer root: only the judged task's own folder is a misplacement.
    const root: GateCheck[] = [{ kind: 'minBytes', file: 'audit.md', artifact: true, bytes: 1 }];
    expect(await locateMissingGateFiles(root, earlierRuns, { taskDir: 'tasks/38' })).toEqual([
      'The checks read `audit.md` at exactly that path in the artifacts drawer; it was saved as `tasks/38/audit.md` instead. Save it at `audit.md` in the artifacts drawer.',
    ]);
    expect(await locateMissingGateFiles(root, earlierRuns)).toEqual([
      'The checks read `audit.md` at exactly that path in the artifacts drawer, and nothing is saved there yet.',
    ]);
  });

  // Qualla media review, 2026-12-19: every photo has an `output.json` of its
  // own, and a step that had saved nothing was shown three from another run.
  it("never calls a sibling folder's file a misplaced copy", async () => {
    const output: GateCheck[] = [
      { kind: 'minBytes', file: 'review/run-2/item-2/output.json', artifact: true, bytes: 1 },
    ];
    const others = {
      'review/run-1/item-2/output.json': '{}',
      'review/run-2/item-1/output.json': '{}',
      'calibration/sample-1/output.json': '{}',
    };
    expect(await locateMissingGateFiles(output, reader({}, others))).toEqual([
      'The checks read `review/run-2/item-2/output.json` at exactly that path in the artifacts drawer, and nothing is saved there yet.',
    ]);
    for (const copy of [
      'output.json',
      'review/run-2/output.json',
      'item-2/output.json',
      'review/run-2/item-2/drafts/output.json',
      'artifacts/review/run-2/item-2/output.json',
      'tasks/38/output.json',
    ]) {
      const lines = await locateMissingGateFiles(output, reader({}, { ...others, [copy]: '{}' }), {
        taskDir: 'tasks/38',
      });
      expect(lines[0]).toContain(`it was saved as \`${copy}\` instead`);
    }
  });

  it('says nothing is there yet when no copy exists, and names the tree it read', async () => {
    expect(
      await locateMissingGateFiles(
        [{ kind: 'minBytes', file: 'out/result.json', bytes: 1 }],
        reader({}),
      ),
    ).toEqual([
      'The checks read `out/result.json` at exactly that path in the project workspace, and nothing is saved there yet.',
    ]);
  });

  it('stays quiet about files that exist', async () => {
    expect(await locateMissingGateFiles(handover, reader({}, { 'handover.md': 'x' }))).toEqual([]);
  });
});
