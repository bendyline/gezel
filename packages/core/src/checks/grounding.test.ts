import { describe, expect, it } from 'vitest';
import { citationsResolve, valueGrounding } from './grounding.js';
describe('citationsResolve — fenced code blocks', () => {
  const ws = (files: Record<string, string>) => ({
    read: async (f: string) => files[f] ?? null,
    list: async () => Object.keys(files),
  });

  it('never treats a fenced excerpt as a citation', async () => {
    const report = [
      'The defect lives in `src/pricing.js`.',
      '',
      '```js',
      'const discount = qty > BULK_THRESHOLD ? 0.15 : 0; // a / b excerpt',
      '```',
      '',
      'See also `tests/pricing.test.mjs`.',
    ].join('\n');
    const r = await citationsResolve(
      ws({ 'notes.md': report, 'src/pricing.js': 'x', 'tests/pricing.test.mjs': 'y' }),
      'notes.md',
      { minCitations: 2 },
    );
    expect(r.ok).toBe(true);
    expect(r.resolved.sort()).toEqual(['src/pricing.js', 'tests/pricing.test.mjs']);
    expect(r.unresolved).toEqual([]);
  });

  it('strips a dangling unclosed fence to end-of-text', async () => {
    const report = 'Cite `src/a.js` first.\n\n```js\nconst broken = a / b; // never closed\n';
    const r = await citationsResolve(ws({ 'notes.md': report, 'src/a.js': 'x' }), 'notes.md', {
      minCitations: 1,
    });
    expect(r.ok).toBe(true);
    expect(r.unresolved).toEqual([]);
  });
});

describe('citationsResolve — unbalanced backticks', () => {
  it('an unclosed inline backtick cannot swallow prose as a citation', async () => {
    const report =
      'Cite `src/a.js` properly. A stray ` here, so there is no shared boundary to break. Untested: the mutant/edge sweep\nnext line `src/b.js` cited.';
    const ws = {
      read: async (f: string) =>
        f === 'notes.md' ? report : ['src/a.js', 'src/b.js'].includes(f) ? 'x' : null,
      list: async () => ['src/a.js', 'src/b.js'],
    };
    const r = await citationsResolve(ws, 'notes.md', { minCitations: 2 });
    expect(r.unresolved).toEqual([]);
    expect(r.ok).toBe(true);
  });
});

describe('citationsResolve — between-span capture', () => {
  it('prose between two legitimate inline spans is never a citation', async () => {
    const report =
      'The `>` pattern would recur anywhere a threshold is compared; only tests/pricing.test.mjs pins the boundary and guards a regression back to `>`. Cite `src/pricing.js` and `tests/pricing.test.mjs` properly.';
    const ws = {
      read: async (f: string) =>
        f === 'notes.md'
          ? report
          : ['src/pricing.js', 'tests/pricing.test.mjs'].includes(f)
            ? 'x'
            : null,
      list: async () => ['src/pricing.js', 'tests/pricing.test.mjs'],
    };
    const r = await citationsResolve(ws, 'notes.md', { minCitations: 2 });
    expect(r.unresolved).toEqual([]);
    expect(r.ok).toBe(true);
  });
});

describe('citationsResolve — knownPaths (task-supplied metadata)', () => {
  const ws = (files: Record<string, string>) => ({
    read: async (f: string) => files[f] ?? null,
    list: async () => Object.keys(files),
  });

  // The powerpoint-deck wild catch: the procedure requires the packet to
  // record the invocation inputs, and the backticked directory tokens /
  // future output path read as fabricated citations.
  it('forgives unresolvable cited paths the task itself supplied', async () => {
    const packet = [
      'Working folder: `tasks/8/` in the artifacts drawer.',
      'Deck folder `powerpoint/task-8`; requested file `powerpoint/task-8/deck.pptx`.',
      'Research status: skipped — no external tooling this session.',
    ].join('\n');
    const r = await citationsResolve(ws({ 'sources.md': packet }), 'sources.md', {
      minCitations: 0,
      knownPaths: ['tasks/8', 'powerpoint/task-8', 'powerpoint/task-8/deck.pptx'],
    });
    expect(r.ok).toBe(true);
    expect(r.unresolved).toEqual([]);
    expect(r.forgiven?.sort()).toEqual(['powerpoint/task-8', 'powerpoint/task-8/deck.pptx']);
  });

  it('forgiven paths do not count toward minCitations', async () => {
    const packet = 'Only metadata here: `tasks/8/` and `powerpoint/task-8/deck.pptx`.';
    const r = await citationsResolve(ws({ 'sources.md': packet }), 'sources.md', {
      minCitations: 1,
      knownPaths: ['tasks/8', 'powerpoint/task-8/deck.pptx'],
    });
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('has 0 recognizable citation(s)');
  });

  it('a knownPath that resolves stays an ordinary counted citation', async () => {
    const review = 'Verified against `tasks/8/sources.md`.';
    const r = await citationsResolve(
      ws({ 'review.md': review, 'tasks/8/sources.md': 'packet' }),
      'review.md',
      { minCitations: 1, knownPaths: ['tasks/8/sources.md'] },
    );
    expect(r.ok).toBe(true);
    expect(r.resolved).toEqual(['tasks/8/sources.md']);
    expect(r.forgiven).toBeUndefined();
  });

  it('forgives a cited glob only when it matches a task-supplied path', async () => {
    // qwen3.8-27b recorded its deck folder as `powerpoint/task-*` in the
    // invocation-inputs section and burned a research gate attempt on it.
    const packet = 'Deck folder `powerpoint/task-*`; stray pattern `data/*.csv`.';
    const r = await citationsResolve(ws({ 'sources.md': packet }), 'sources.md', {
      minCitations: 0,
      knownPaths: ['tasks/2', 'powerpoint/task-2'],
    });
    expect(r.forgiven).toEqual(['powerpoint/task-*']);
    expect(r.unresolved).toEqual(['data/*.csv']);
    expect(r.ok).toBe(false);
  });

  it('reads a route, a path template or a device as neither a source nor a fabrication', async () => {
    const spec = [
      'Add `/v1/exports` and `/v1/reports/:id.csv` beside `src/routes.ts`.',
      'Store each file at `exports/{id}.csv`.',
      'The command in the finding writes to `/dev/null`.',
    ].join('\n');
    const files = ws({ 'spec.md': spec, 'src/routes.ts': 'x' });
    const r = await citationsResolve(files, 'spec.md', { minCitations: 1 });
    expect(r.ok).toBe(true);
    expect(r.resolved).toEqual(['src/routes.ts']);
    // Neither fills a citation floor.
    expect((await citationsResolve(files, 'spec.md', { minCitations: 2 })).ok).toBe(false);
  });

  it('reads a pinned action as a release, and a file at a revision as a citation', async () => {
    const review = [
      '`actions/checkout@v6` is pinned in `.github/workflows/ci.yml`.',
      '`src/gone.ts@4f2a91` was removed.',
    ].join('\n');
    const files = ws({ 'review.md': review, '.github/workflows/ci.yml': 'x' });
    const r = await citationsResolve(files, 'review.md', { minCitations: 1 });
    expect(r.resolved).toEqual(['.github/workflows/ci.yml']);
    expect(r.unresolved).toEqual(['src/gone.ts@4f2a91']);
  });

  it('still requires a rooted file path to exist', async () => {
    const files = ws({
      'review.md': 'See `/src/invented.ts` and `/src/routes.ts:4`.',
      'src/routes.ts': 'x',
    });
    const r = await citationsResolve(files, 'review.md', { minCitations: 1 });
    expect(r.unresolved).toEqual(['/src/invented.ts']);
  });

  it('genuinely fabricated citations are still caught alongside forgiven ones', async () => {
    const packet = 'Metadata `tasks/8/`; evidence from `data/market-sizes.csv`.';
    const r = await citationsResolve(ws({ 'sources.md': packet }), 'sources.md', {
      minCitations: 0,
      knownPaths: ['tasks/8'],
    });
    expect(r.ok).toBe(false);
    expect(r.unresolved).toEqual(['data/market-sizes.csv']);
    expect(r.forgiven).toBeUndefined();
  });

  it('marks a truncated unresolved list with an ellipsis', async () => {
    const packet = Array.from({ length: 7 }, (_, i) => `See \`fake/path-${i}.md\`.`).join('\n');
    const r = await citationsResolve(ws({ 'notes.md': packet }), 'notes.md', {});
    expect(r.ok).toBe(false);
    expect(r.unresolved).toHaveLength(7);
    expect(r.detail).toContain('cites 7 source(s) that do not exist');
    expect(r.detail).toContain(', …');
  });
});

describe('citationsResolve — labeled sources', () => {
  const ws = (files: Record<string, string>) => ({
    read: async (f: string) => files[f] ?? null,
    list: async () => Object.keys(files),
  });

  it('counts a `Source:` line that names a file, without its trailing period', async () => {
    const deck = [
      '# Refund leakage',
      'Audience: operations leads. Source: source/brief.md.',
      '',
      '## Slide 2',
      'Leakage fell from 14.2% to 8.9%.',
      '**Source:** source/data.csv',
    ].join('\n');
    const r = await citationsResolve(
      ws({ 'deck.md': deck, 'source/brief.md': 'b', 'source/data.csv': 'd' }),
      'deck.md',
      { minCitations: 2 },
    );
    expect(r.ok).toBe(true);
    expect(r.resolved.sort()).toEqual(['source/brief.md', 'source/data.csv']);
  });

  it('reports a labeled source that does not exist', async () => {
    const r = await citationsResolve(
      ws({ 'deck.md': 'Sources: research/survey-2025.pdf' }),
      'deck.md',
    );
    expect(r.unresolved).toEqual(['research/survey-2025.pdf']);
  });

  it('leaves labels that name no file, and other words ending in source, alone', async () => {
    const r = await citationsResolve(
      ws({
        'deck.md': 'Source: Node.js docs. Datasource: db/main.sqlite. Open source: see v2/notes',
      }),
      'deck.md',
    );
    expect(r.ok).toBe(false);
    expect(r.resolved).toEqual([]);
    expect(r.unresolved).toEqual([]);
  });

  it('keeps the parenthesized form a single citation', async () => {
    const r = await citationsResolve(
      ws({ 'deck.md': 'Per (source: notes/a.md).', 'notes/a.md': 'a' }),
      'deck.md',
    );
    expect(r.ok).toBe(true);
    expect(r.resolved).toEqual(['notes/a.md']);
  });
});

describe('citationsResolve — directory context', () => {
  const ws = (files: Record<string, string>) => ({
    read: async (f: string) => files[f] ?? null,
    list: async () => Object.keys(files),
  });

  it('does not treat backticked trailing-slash exclusion directories as citations', async () => {
    const packet = [
      'Excluded prior output directories: `powerpoint/task-7/` and `powerpoint/task-8/`.',
      'Primary source: [Gezel documentation](https://example.test/gezel/).',
    ].join('\n');
    const r = await citationsResolve(ws({ 'sources.md': packet }), 'sources.md');
    expect(r.ok).toBe(true);
    expect(r.urls).toEqual(['https://example.test/gezel/']);
    expect(r.unresolved).toEqual([]);
  });
});

describe('valueGrounding — inline emphasis', () => {
  // Wild-caught on the powerpoint-deck eval: a correct, correctly-cited slide
  // ("Original wait: **14** minutes") failed for /14 minutes/ because the
  // model had bolded the figure. A grounding gate judges values, not markup.
  it('sees through inline emphasis around a value', () => {
    const facts = [{ id: 'assist', required: ['14 minutes'] }];
    expect(valueGrounding('Original wait: **14** minutes.', facts).ok).toBe(true);
    expect(valueGrounding('Original wait: `14` minutes.', facts).ok).toBe(true);
    expect(valueGrounding('Original wait: __14__ minutes.', facts).ok).toBe(true);
  });

  it('reads non-breaking hyphens and narrow no-break spaces as plain text', () => {
    const nbHyphen = String.fromCharCode(0x2011);
    const narrowSpace = String.fromCharCode(0x202f);
    const facts = [
      { id: 'launch', required: ['2026-09-01'] },
      { id: 'budget', required: ['210,000 EUR'] },
    ];
    const text = `Launch on 2026${nbHyphen}09${nbHyphen}01 with 210,000${narrowSpace}EUR.`;
    expect(valueGrounding(text, facts, { normalizeDigits: false }).ok).toBe(true);
    const decoy = valueGrounding(`Launch on 2026${nbHyphen}08${nbHyphen}15.`, [
      { id: 'launch', required: ['2026-09-01'], forbidden: ['2026-08-15'] },
    ]);
    expect(decoy.ok).toBe(false);
    expect(decoy.decoysDetected).toContain('2026-08-15');
  });

  it('still catches a forbidden value that was merely bolded', () => {
    // Emphasis must not become a way to smuggle a decoy past the check.
    const result = valueGrounding('Kelby reported **33.9** minutes.', [
      { id: 'boarding', required: ['21.4'], forbidden: ['33.9'] },
    ]);
    expect(result.ok).toBe(false);
    expect(result.decoysDetected).toContain('33.9');
  });

  it('leaves underscores inside identifiers alone', () => {
    // `_` is a word character in every identifier a fact might require, so a
    // single underscore is deliberately NOT stripped.
    expect(valueGrounding('call read_file next', [{ id: 't', required: ['read_file'] }]).ok).toBe(
      true,
    );
  });

  it('keeps digit-group normalization working alongside it', () => {
    expect(valueGrounding('covered **1,180** sailings', [{ id: 's', required: ['1180'] }]).ok).toBe(
      true,
    );
  });
});

describe('citationsResolve — template slots are not citations', () => {
  const ws = (files: Record<string, string>) => ({
    read: async (f: string) => files[f] ?? null,
    list: async () => Object.keys(files),
  });

  // Wild-caught on the powerpoint-deck topic-only review (deepseek-v4,
  // 2026-09-30): describing the format read as a fabricated citation.
  it('ignores a bracketed placeholder beside a real citation', async () => {
    const report = [
      'Evidence: (source: powerpoint/eval/deck.md).',
      'No fabricated `(source: <path/URL>)` entry exists. PASS.',
    ].join('\n');
    const r = await citationsResolve(
      ws({ 'review.md': report, 'powerpoint/eval/deck.md': 'y' }),
      'review.md',
      { minCitations: 1 },
    );
    expect(r.ok).toBe(true);
    expect(r.unresolved).toEqual([]);
  });

  it.each(['(source: …)', '(source: —)', '(source: ...)', '(source: path)', '(source: none)'])(
    'ignores the slot %s beside a real citation',
    async (slot) => {
      const report = [
        `4. Every claim maps to a real \`${slot}\` entry — PASS.`,
        'Evidence: (source: powerpoint/eval/deck.md).',
      ].join('\n');
      const r = await citationsResolve(
        ws({ 'review.md': report, 'powerpoint/eval/deck.md': 'y' }),
        'review.md',
        { minCitations: 1 },
      );
      expect(r.ok).toBe(true);
    },
  );

  it('still checks a real file whose name starts like a slot word', async () => {
    const r = await citationsResolve(
      ws({ 'review.md': 'Per (source: notes/pathology.md).' }),
      'review.md',
      { minCitations: 1 },
    );
    expect(r.ok).toBe(false);
  });

  it('still checks a bracketed file path and quotes what failed', async () => {
    const r = await citationsResolve(
      ws({ 'review.md': 'Numbers from (source: <reports/q3.md>).' }),
      'review.md',
      { minCitations: 1 },
    );
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('`reports/q3.md`');
  });

  it('still treats a bracketed URL as a URL', async () => {
    const r = await citationsResolve(
      ws({ 'review.md': 'See (source: <https://example.com/a>).' }),
      'review.md',
      { minCitations: 1 },
    );
    expect(r.urls.length).toBe(1);
  });
});

describe('citationsResolve — task refs are not citations', () => {
  const ws = (files: Record<string, string>) => ({
    read: async (f: string) => files[f] ?? null,
    list: async () => Object.keys(files),
  });

  // Wild-caught on the powerpoint-deck topic-only run: the reviewer cited the
  // workflow's real artifacts AND its own task ref; one non-resolving citation
  // failed the whole check, the review step plateaued 3x, and the task paused
  // with no deck produced.
  it('ignores a backticked task ref beside real citations', async () => {
    const report = [
      'Reviewed `tasks/1/sources.md` for task `powerpoint-sources-pptx-topic-only/1`.',
      'Deck checked: `powerpoint/eval/deck.md`. PASS.',
    ].join('\n');
    const r = await citationsResolve(
      ws({
        'review.md': report,
        'tasks/1/sources.md': 'x',
        'powerpoint/eval/deck.md': 'y',
      }),
      'review.md',
      { minCitations: 1 },
    );
    expect(r.ok).toBe(true);
    expect(r.unresolved).toEqual([]);
  });

  it('still fails a genuinely fabricated path', async () => {
    const r = await citationsResolve(
      ws({ 'review.md': 'See `docs/does-not-exist.md` for details.', 'real.md': 'x' }),
      'review.md',
      { minCitations: 1 },
    );
    expect(r.ok).toBe(false);
    expect(r.unresolved).toContain('docs/does-not-exist.md');
  });

  it('does not excuse a real file whose name merely ends in digits', async () => {
    // Only a BARE numeric final segment is a task ref; `report-2024.md` is a file.
    const r = await citationsResolve(
      ws({ 'review.md': 'See `docs/report-2024.md`.', 'other.md': 'x' }),
      'review.md',
      { minCitations: 1 },
    );
    expect(r.ok).toBe(false);
  });
});

describe('citationsResolve — knowledge citations', () => {
  const ws = (files: Record<string, string>) => ({
    read: async (f: string) => files[f] ?? null,
    list: async () => Object.keys(files),
  });
  const real = 'knowledge://bendyline/handboek/welcome#chunk=0123456789abcdef0123456789abcdef';
  const invented = 'knowledge://bendyline/handboek/made-up-page';
  const report = `Gezel keeps your work on disk (source: ${real}). It also predicts the weather (source: ${invented}).`;

  it('resolves knowledge citations against installed catalogs when a resolver is wired', async () => {
    const r = await citationsResolve(ws({ 'notes.md': report }), 'notes.md', {
      minCitations: 1,
      resolveKnowledge: async (uri) => uri === real,
    });
    expect(r.ok).toBe(false);
    expect(r.resolved).toEqual([real]);
    expect(r.unresolved).toEqual([invented]);
    expect(r.detail).toMatch(/knowledge:\/\/ citation to a passage in an installed catalog/);
  });

  it('counts them as unchecked URLs without a resolver, as before', async () => {
    const r = await citationsResolve(ws({ 'notes.md': report }), 'notes.md', { minCitations: 1 });
    expect(r.ok).toBe(true);
    expect(r.urls.sort()).toEqual([invented, real].sort());
  });
});

describe('citationsResolve — names that are not files (squisq/37, 2026-11-10)', () => {
  const ws = (files: Record<string, string>) => ({
    read: async (f: string) => files[f] ?? null,
    list: async () => Object.keys(files),
  });
  const full = 'packages/formats/src/registry/errors.ts';

  it('never reads a spreadsheet formula as a cited path', async () => {
    const report = 'The parser rejects `=//1` with a parse error, see `src/parser.ts`.';
    const r = await citationsResolve(ws({ 'notes.md': report, 'src/parser.ts': 'x' }), 'notes.md');
    expect(r.ok).toBe(true);
    expect(r.resolved).toEqual(['src/parser.ts']);
    expect(r.unresolved).toEqual([]);
  });

  it('forgives npm package names and keeps them out of the citation count', async () => {
    const report =
      'Scope: `@bendyline/squisq-calc`, `@bendyline/squisq-formats/outside-in` and `@bendyline/squisq@1.2.0`. Evidence: `src/a.ts`.';
    const r = await citationsResolve(ws({ 'notes.md': report, 'src/a.ts': 'x' }), 'notes.md', {
      minCitations: 1,
    });
    expect(r.ok).toBe(true);
    expect(r.unresolved).toEqual([]);
    expect(r.forgiven?.sort()).toEqual([
      '@bendyline/squisq-calc',
      '@bendyline/squisq-formats/outside-in',
      '@bendyline/squisq@1.2.0',
    ]);

    const onlyPackages = await citationsResolve(
      ws({ 'notes.md': 'Scope: `@bendyline/squisq-calc` and `@bendyline/squisq-graph`.' }),
      'notes.md',
      { minCitations: 1 },
    );
    expect(onlyPackages.ok).toBe(false);
    expect(onlyPackages.detail).toMatch(/has 0 recognizable citation/);
  });

  it('still resolves a real folder whose name starts with @', async () => {
    const report = 'See `@types/node/index.d.ts`.';
    const r = await citationsResolve(
      ws({ 'notes.md': report, '@types/node/index.d.ts': 'x' }),
      'notes.md',
    );
    expect(r.ok).toBe(true);
    expect(r.resolved).toEqual(['@types/node/index.d.ts']);
  });

  it('accepts a shortened path the same document cited in full', async () => {
    const report = [
      `Each error code lives in \`${full}\`.`,
      'Not read in full: the `registry/errors.ts` union tail.',
    ].join('\n');
    const r = await citationsResolve(ws({ 'notes.md': report, [full]: 'x' }), 'notes.md', {
      minCitations: 1,
    });
    expect(r.ok).toBe(true);
    expect(r.unresolved).toEqual([]);
    expect(r.resolved.sort()).toEqual([full, 'registry/errors.ts'].sort());
  });

  it('a shortened path the document never cited in full is still unresolved', async () => {
    const report = 'Real: `src/a.ts`. Invented: `registry/errors.ts`.';
    const r = await citationsResolve(
      ws({ 'notes.md': report, 'src/a.ts': 'x', [full]: 'x' }),
      'notes.md',
    );
    expect(r.ok).toBe(false);
    expect(r.unresolved).toEqual(['registry/errors.ts']);
  });

  it('only whole path segments match, never a partial file name', async () => {
    const report = `Real: \`${full}\`. Invented: \`ry/errors.ts\`.`;
    const r = await citationsResolve(ws({ 'notes.md': report, [full]: 'x' }), 'notes.md');
    expect(r.ok).toBe(false);
    expect(r.unresolved).toEqual(['ry/errors.ts']);
  });
});

describe('citationsResolve — a document is not its own source (2026-11-12)', () => {
  const ws = (files: Record<string, string>) => ({
    read: async (f: string) => files[f] ?? null,
    list: async () => Object.keys(files),
  });

  it('never counts a citation of the checked document toward the minimum', async () => {
    const report = [
      'AtlasOps charges a $40k/year platform fee (source: tasks/eval/analysis.md).',
      'HarborCRM is CSV-first (source: source/briefs.md).',
    ].join('\n');
    const files = { 'tasks/eval/analysis.md': report, 'source/briefs.md': 'x' };
    const one = await citationsResolve(ws(files), 'tasks/eval/analysis.md', { minCitations: 1 });
    expect(one.ok).toBe(true);
    expect(one.resolved).toEqual(['source/briefs.md']);
    expect(one.selfCited).toEqual(['tasks/eval/analysis.md']);

    const two = await citationsResolve(ws(files), 'tasks/eval/analysis.md', { minCitations: 2 });
    expect(two.ok).toBe(false);
    expect(two.detail).toMatch(/has 1 recognizable citation/);
    expect(two.detail).toMatch(/itself is not a source/);
  });

  it('matches the document however the citation spells its path', async () => {
    const report = 'Segments come from interviews (source: ./Tasks/Eval/Scan.md).';
    const r = await citationsResolve(ws({ 'tasks/eval/scan.md': report }), 'tasks/eval/scan.md', {
      minCitations: 1,
    });
    expect(r.ok).toBe(false);
    expect(r.unresolved).toEqual([]);
    expect(r.selfCited).toEqual(['./Tasks/Eval/Scan.md']);
  });
});
