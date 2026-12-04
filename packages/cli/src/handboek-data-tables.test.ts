import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SCORECARD_DATA_ATTRS } from '@bendyline/gezel';
import { markdownToDoc } from '@bendyline/squisq/doc';
import { parseMarkdown } from '@bendyline/squisq/markdown';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DATA_TABLE_ATTR,
  DATA_TABLE_FOLLOW_ATTR,
  DATA_TABLE_JS,
  DATA_TABLE_LOGIC_JS,
  type DataTablePayload,
  dataTableMounts,
  insertDataTables,
  scorecardRowFacets,
  selectColumns,
} from './handboek-data-tables.js';
import { pageScripts } from './handboek-export.js';
import { SCORECARD_FILTER_JS, SCORECARD_VIEW_EVENT } from './handboek-site-scorecard.js';

const CSV = [
  'started_at,model,pass_rate_pct,notes,run_id,platform,model_id,tier,suite,judge_score,decode_tok_s,prefill_tok_s,rate_quotable,successes,attributable_trials,judge_artifacts,engine',
  '2026-10-30,Gemma,50.0,"a, b",r2,win32,gemma4-12b-q4,medium,core,6.1,40.2,900,yes,11,22,9,llama-cpp',
  '2026-10-28,Qwen,76.9,</x>,r1,darwin,qwen3.8-27b-q4,medium,productivity,7.4,,,no,10,13,4,mlx',
  '',
].join('\n');

/** One round ran a model on two engines; another ran it on one. */
const ENGINES_CSV = [
  'model,run_id,platform,model_id,tier,suite,pass_rate_pct,judge_score,decode_tok_s,prefill_tok_s,rate_quotable,successes,attributable_trials,judge_artifacts,engine',
  'Qwen,r1,darwin,qwen3.8-27b-q4,medium,core,93.9,7.8,21.9,232,yes,31,33,17,llama-cpp',
  'Qwen,r1,darwin,qwen3.8-27b-q4,medium,core,93.9,7.8,68.4,232,yes,31,33,17,mlx',
  'Qwen,r2,darwin,qwen3.8-27b-q4,medium,core,90.9,7.0,20.0,200,yes,30,33,10,mlx',
  '',
].join('\n');

/** A scorecard file without what the comparison charts read. */
const BARE_CSV = [
  'model,run_id,platform,model_id,tier',
  'Gemma,r2,win32,gemma4-12b-q4,medium',
  '',
].join('\n');

const article = (params: string) =>
  `# Scores\n\n### Every result {[dataTable src=../assets/data/all.csv ${params}]}\n\nOne row per result. [Download every result as CSV](../assets/data/all.csv).\n\n## After\n\nMore prose.\n`;

interface CompareChart {
  key: string;
  only: string;
  series: number[];
  headers: string[];
  rows: string[][];
}

/** The shipped sorting, filtering, and chart rules, run as the page runs them. */
const logic = new Function(
  `${DATA_TABLE_LOGIC_JS}; return { parseFilter, cellMatches, rowMatches, sortRows, compareCharts };`,
)() as {
  parseFilter: (text: string) => { op: string; value: string; num: number | null } | null;
  cellMatches: (cell: string, filter: object) => boolean;
  rowMatches: (cells: string[], filters: (object | null)[]) => boolean;
  sortRows: (
    rows: { cells: string[]; index: number }[],
    col: number,
    dir: number,
  ) => { index: number }[];
  compareCharts: (
    entries: { round: string; values: string[] }[],
    suites: { id: string; label: string }[],
    rosters?: Record<string, string[]>,
    focus?: string,
  ) => {
    round: string;
    rounds: number;
    models: number;
    sideBySide: boolean;
    sets: string[];
    focus: string;
    charts: CompareChart[];
    withheld: number;
  } | null;
};

describe('selectColumns', () => {
  it('keeps the named columns in the order named and reports the rest', () => {
    const { data, missing } = selectColumns(
      { headers: ['a', 'b', 'c'], rows: [['1', '2', '3']], align: ['left', null, 'right'] },
      'c, a, nope',
    );
    expect(data).toEqual({ headers: ['c', 'a'], rows: [['3', '1']], align: ['right', 'left'] });
    expect(missing).toEqual(['nope']);
  });

  it('leaves the table alone without a column list', () => {
    const data = { headers: ['a'], rows: [['1']] };
    expect(selectColumns(data, undefined)).toEqual({ data, missing: [] });
  });
});

describe('scorecardRowFacets', () => {
  it('stamps each row the way the scorecard stamps its rounds', () => {
    expect(
      scorecardRowFacets({
        headers: ['run_id', 'platform', 'model_id', 'tier'],
        rows: [['r1', 'darwin', 'qwen3.8-27b-q4', 'medium']],
      }),
    ).toEqual([['r1', 'mac', 'qwen3.8-27b', 'medium']]);
  });

  it('needs every column it reads', () => {
    expect(scorecardRowFacets({ headers: ['run_id'], rows: [['r1']] })).toBeNull();
  });
});

describe('insertDataTables', () => {
  const mount = { src: '../assets/data/all.csv', title: 'Every result', html: '<div mount></div>' };

  it('mounts right after the paragraph that links the file', () => {
    const body =
      '<h3>Every result</h3>\n<p>Prose. <a href="../assets/data/all.csv">Download</a>.</p>\n<h2>After</h2>';
    expect(insertDataTables(body, [mount])).toBe(
      '<h3>Every result</h3>\n<p>Prose. <a href="../assets/data/all.csv">Download</a>.</p>\n<div mount></div>\n<h2>After</h2>',
    );
  });

  it('falls back to the heading when the link is gone', () => {
    expect(insertDataTables('<h3>Every result</h3>\n<p>Prose.</p>', [mount])).toBe(
      '<h3>Every result</h3>\n<div mount></div>\n<p>Prose.</p>',
    );
  });

  it('makes a following table one section: rows first, its download under them, no heading', () => {
    const body =
      '<p>Before.</p>\n<h3>Every result</h3>\n<p><a href="all.csv">Download</a></p>\n<h2>After</h2>';
    expect(insertDataTables(body, [{ ...mount, follow: 'scorecard' }])).toBe(
      `<p>Before.</p>\n<section class="hb-data-table-section" ${DATA_TABLE_FOLLOW_ATTR}="scorecard"><div mount></div>\n<div class="hb-data-table-foot"><p><a href="all.csv">Download</a></p></div></section>\n<h2>After</h2>`,
    );
  });

  it('leaves no empty foot when a following table has no link', () => {
    expect(
      insertDataTables('<h3>Every result</h3>\n<p>Prose.</p>', [{ ...mount, follow: 'scorecard' }]),
    ).toBe(
      `<section class="hb-data-table-section" ${DATA_TABLE_FOLLOW_ATTR}="scorecard"><div mount></div></section>\n<p>Prose.</p>`,
    );
  });
});

describe('dataTableMounts', () => {
  let contentDir: string;
  beforeAll(async () => {
    contentDir = await mkdtemp(join(tmpdir(), 'gezel-data-table-'));
    await mkdir(join(contentDir, 'assets', 'data'), { recursive: true });
    await writeFile(join(contentDir, 'assets', 'data', 'all.csv'), CSV);
    await writeFile(join(contentDir, 'assets', 'data', 'bare.csv'), BARE_CSV);
    await writeFile(join(contentDir, 'assets', 'data', 'engines.csv'), ENGINES_CSV);
  });
  afterAll(async () => {
    await rm(contentDir, { recursive: true, force: true });
  });

  const mountsFor = async (params: string) => {
    const warnings: string[] = [];
    const doc = markdownToDoc(parseMarkdown(article(params)), { articleId: 'scores' });
    const mounts = await dataTableMounts(doc, contentDir, (note) => warnings.push(note));
    return { mounts, warnings };
  };
  const payloadOf = (html: string): DataTablePayload =>
    JSON.parse(
      html.slice(html.indexOf('>', html.indexOf('<script')) + 1, html.indexOf('</script>')),
    );

  it('resolves the file into a doc that holds only the table', async () => {
    const { mounts, warnings } = await mountsFor('columns=model,pass_rate_pct,notes');
    expect(warnings).toEqual([]);
    expect(mounts).toHaveLength(1);
    const [mount] = mounts;
    expect(mount?.html).toContain(DATA_TABLE_ATTR);
    expect(mount?.follow).toBeUndefined();
    // A literal `</x>` from the data must not be able to close the script.
    expect(mount?.html).not.toContain('</x>');
    const { doc, facets } = payloadOf(mount?.html ?? '');
    expect(facets).toBeUndefined();
    expect(doc.startBlock).toBeUndefined();
    expect(doc.blocks).toHaveLength(1);
    const [table] = doc.blocks as unknown as {
      contents: unknown[];
      templateData: { headers: string[]; rows: string[][] };
    }[];
    expect(table?.contents).toEqual([]);
    expect(table?.templateData.headers).toEqual(['model', 'pass_rate_pct', 'notes']);
    expect(table?.templateData.rows).toEqual([
      ['Gemma', '50.0', 'a, b'],
      ['Qwen', '76.9', '</x>'],
    ]);
  });

  it('carries scorecard facets from columns the page does not show', async () => {
    const { mounts, warnings } = await mountsFor('follow=scorecard columns=model,pass_rate_pct');
    expect(warnings).toEqual([]);
    expect(mounts[0]?.follow).toBe('scorecard');
    expect(payloadOf(mounts[0]?.html ?? '').facets).toEqual([
      ['r2', 'windows', 'gemma4-12b', 'medium'],
      ['r1', 'mac', 'qwen3.8-27b', 'medium'],
    ]);
  });

  it('carries what the comparison charts draw, keeping counts out of the pass rates', async () => {
    const { mounts } = await mountsFor('follow=scorecard columns=model');
    const compare = payloadOf(mounts[0]?.html ?? '').compare;
    // Qwen's row ran under three times: its 76.9 is a count, never a rate,
    // and its passes and attempts stay out of any total.
    expect(compare?.rows).toEqual([
      ['Gemma', 'core', '50.0', '6.1', '40.2', '900', 'yes', '11', '22', '9'],
      ['Qwen', 'productivity', '', '7.4', '', '', 'no', '', '', '4'],
    ]);
    expect(compare?.suites.map((suite) => [suite.id, suite.label])).toEqual([
      ['core', 'General capability'],
      ['productivity', 'Office and knowledge work'],
    ]);
    expect(compare?.palette.light).toHaveLength(6);
    expect(compare?.palette.dark).toHaveLength(6);
    expect(compare?.theme.typography.bodyFont).toEqual({
      custom: { name: 'Hanken Grotesk', fallback: 'sans-serif' },
    });
  });

  it('draws no comparison where the file lacks its columns, and says so', async () => {
    const doc = markdownToDoc(
      parseMarkdown(
        '## Bare {[dataTable src=../assets/data/bare.csv follow=scorecard]}\n\n[csv](../assets/data/bare.csv)\n',
      ),
      { articleId: 'bare' },
    );
    const notes: string[] = [];
    const [mount] = await dataTableMounts(doc, contentDir, (note) => notes.push(note));
    expect(payloadOf(mount?.html ?? '').compare).toBeUndefined();
    expect(notes).toEqual([
      'data table ../assets/data/bare.csv: no model comparison charts without model, suite, pass_rate_pct, judge_score, decode_tok_s, prefill_tok_s, rate_quotable, successes, attributable_trials, judge_artifacts',
    ]);
  });

  it('names a model by its engine where one round ran it on two', async () => {
    const doc = markdownToDoc(
      parseMarkdown(
        '## Engines {[dataTable src=../assets/data/engines.csv follow=scorecard]}\n\n[csv](../assets/data/engines.csv)\n',
      ),
      { articleId: 'engines' },
    );
    const [mount] = await dataTableMounts(doc, contentDir);
    expect(payloadOf(mount?.html ?? '').compare?.rows.map((row) => row[0])).toEqual([
      'Qwen / llama-cpp',
      'Qwen / mlx',
      'Qwen',
    ]);
  });

  it('carries each row’s group, from a column the page need not show', async () => {
    const { mounts, warnings } = await mountsFor('group=run_id columns=model');
    expect(warnings).toEqual([]);
    expect(payloadOf(mounts[0]?.html ?? '').groups).toEqual(['r2', 'r1']);
  });

  it('says so when the file, a column, or a follow target is missing', async () => {
    expect((await mountsFor('columns=model,score')).warnings).toEqual([
      'data table ../assets/data/all.csv: no column named score',
    ]);
    expect((await mountsFor('group=round')).warnings).toEqual([
      'data table ../assets/data/all.csv: no column named round',
    ]);
    expect((await mountsFor('follow=leaderboard')).warnings).toEqual([
      'data table ../assets/data/all.csv: nothing to follow called "leaderboard"',
    ]);
    const doc = markdownToDoc(
      parseMarkdown(
        '## Gone {[dataTable src=../assets/data/gone.csv]}\n\n[csv](../assets/data/gone.csv)\n',
      ),
      { articleId: 'gone' },
    );
    const notes: string[] = [];
    expect(await dataTableMounts(doc, contentDir, (note) => notes.push(note))).toEqual([]);
    expect(notes).toEqual(['data table "Gone": no published file at ../assets/data/gone.csv']);
  });
});

describe('column filters', () => {
  const matches = (cell: string, filter: string) => {
    const parsed = logic.parseFilter(filter);
    return parsed ? logic.cellMatches(cell, parsed) : true;
  };

  it('matches bare text anywhere, ignoring case', () => {
    expect(matches('Gemma 4 (12B, Q4)', 'gemma')).toBe(true);
    expect(matches('Qwen 3.8', 'gemma')).toBe(false);
    expect(logic.parseFilter('   ')).toBeNull();
  });

  it('compares numbers as numbers', () => {
    expect(matches('76.9', '>50')).toBe(true);
    expect(matches('9.5', '>50')).toBe(false);
    expect(matches('50.0', '>= 50')).toBe(true);
    expect(matches('50.0', '=50')).toBe(true);
    expect(matches('', '<10')).toBe(false);
  });

  it('speaks the rest of squisq’s filter grammar', () => {
    expect(matches('engine-log median', '^~engine')).toBe(true);
    expect(matches('engine-log median', '$~median')).toBe(true);
    expect(matches('probe mean', '!~engine')).toBe(true);
    expect(matches('suite', '!=subset')).toBe(true);
    expect(matches('', '=')).toBe(true);
    expect(matches('7.40', '=')).toBe(false);
    expect(matches('7.40', '!=')).toBe(true);
  });

  it('keeps a row only when every column filter agrees', () => {
    const filters = [logic.parseFilter('qwen'), null, logic.parseFilter('>70')];
    expect(logic.rowMatches(['Qwen', 'core', '76.9'], filters)).toBe(true);
    expect(logic.rowMatches(['Qwen', 'core', '40.0'], filters)).toBe(false);
  });
});

describe('column sorting', () => {
  const rows = ['9.5', '', '76.9', '50.0', '100.0'].map((value, index) => ({
    cells: [value],
    index,
  }));
  const order = (dir: number) => logic.sortRows(rows, 0, dir).map((row) => row.index);

  it('sorts numbers by value with empty cells last, either way', () => {
    expect(order(1)).toEqual([0, 3, 2, 4, 1]);
    expect(order(-1)).toEqual([4, 2, 3, 0, 1]);
  });

  it('sorts text naturally and keeps ties in their original order', () => {
    const text = ['core', 'Core', 'developer', 'complex-work'].map((value, index) => ({
      cells: [value],
      index,
    }));
    expect(logic.sortRows(text, 0, 1).map((row) => row.index)).toEqual([3, 0, 1, 2]);
  });
});

describe('model comparison charts', () => {
  const suites = [
    { id: 'core', label: 'General capability' },
    { id: 'productivity', label: 'Office and knowledge work' },
    { id: 'developer', label: 'Engineering work' },
  ];
  // model, task set, pass rate, judge, output speed, prefill speed, quotable
  const entry = (round: string, ...values: string[]) => ({ round, values });
  const chart = (result: ReturnType<typeof logic.compareCharts>, key: string) =>
    result?.charts.find((c) => c.key === key);

  it('charts the newest round in view that measured two models, never a mix', () => {
    const result = logic.compareCharts(
      [
        entry('solo', 'Gemma', 'core', '90.0', '7.0', '50', '800', 'yes'),
        entry('pair', 'Gemma', 'core', '80.0', '6.5', '45', '700', 'yes'),
        entry('pair', 'Qwen', 'core', '70.0', '6.0', '30', '600', 'yes'),
        entry('older', 'Mistral', 'core', '99.0', '9.0', '99', '999', 'yes'),
        entry('older', 'Qwen', 'core', '10.0', '1.0', '10', '100', 'yes'),
      ],
      suites,
    );
    expect(result).toMatchObject({ round: 'pair', rounds: 3, models: 2, sideBySide: true });
    expect(result?.charts.map((c) => c.key)).toEqual(['pass', 'judge', 'decode', 'prefill']);
    expect(chart(result, 'pass')).toMatchObject({
      only: '',
      series: [0, 1],
      headers: ['Task set', 'Gemma', 'Qwen'],
      rows: [['General capability', '80.0', '70.0']],
    });
  });

  it('puts the task sets down the side and the models side by side, gaps as gaps', () => {
    const result = logic.compareCharts(
      [
        entry('r', 'Gemma', 'productivity', '90.0', '', '', '', 'yes'),
        entry('r', 'Gemma', 'core', '80.0', '', '', '', 'yes'),
        entry('r', 'Qwen', 'core', '70.0', '', '', '', 'yes'),
      ],
      suites,
    );
    // Print order, and a set name too long for the label column breaks.
    expect(chart(result, 'pass')?.rows).toEqual([
      ['General capability', '80.0', '70.0'],
      ['Office and\nknowledge work', '90.0', ''],
    ]);
    // No judge or speed numbers at all: those charts are left out.
    expect(result?.charts.map((c) => c.key)).toEqual(['pass']);
    // A taller chart sets larger text, so fewer characters fit a line.
    const six = ['A', 'B', 'C', 'D', 'E', 'F'].flatMap((model) =>
      suites.map((set) => entry('r', model, set.id, '50.0', '', '', '', 'yes')),
    );
    expect(chart(logic.compareCharts(six, suites), 'pass')?.rows.map((row) => row[0])).toEqual([
      'General\ncapability',
      'Office and\nknowledge work',
      'Engineering work',
    ]);
    // A real zero is drawn (squisq labels a thousandth "0"); a gap stays a gap.
    const zero = logic.compareCharts(
      [
        entry('r', 'Gemma', 'core', '0.0', '', '', '', 'yes'),
        entry('r', 'Qwen', 'core', '70.0', '', '', '', 'yes'),
      ],
      suites,
    );
    expect(chart(zero, 'pass')?.rows[0]).toEqual(['General capability', '0.001', '70.0']);
  });

  it('keeps a model its color from the whole round while filters drop others', () => {
    const rosters = { r: ['Gemma', 'Mistral', 'Qwen'] };
    const result = logic.compareCharts(
      [
        entry('r', 'Gemma', 'core', '80.0', '', '', '', 'yes'),
        entry('r', 'Qwen', 'core', '70.0', '', '', '', 'yes'),
      ],
      suites,
      rosters,
    );
    expect(chart(result, 'pass')?.series).toEqual([0, 2]);
    // A round with more models than colors colors what is in view, in order.
    const big = { r: ['A', 'B', 'C', 'D', 'E', 'F', 'Gemma', 'Qwen'] };
    expect(
      chart(
        logic.compareCharts(
          [
            entry('r', 'Gemma', 'core', '80.0', '', '', '', 'yes'),
            entry('r', 'Qwen', 'core', '70.0', '', '', '', 'yes'),
          ],
          suites,
          big,
        ),
        'pass',
      )?.series,
    ).toEqual([0, 1]);
  });

  it('leaves out a model with no number and a chart left with one model', () => {
    const result = logic.compareCharts(
      [
        entry('r', 'Gemma', 'core', '', '6.5', '45', '', 'no'),
        entry('r', 'Qwen', 'core', '70.0', '6.0', '', '', 'yes'),
        entry('r', 'Mistral', 'core', '60.0', '', '', '', 'yes'),
      ],
      suites,
      { r: ['Gemma', 'Mistral', 'Qwen'] },
    );
    expect(result?.withheld).toBe(1);
    expect(chart(result, 'pass')).toMatchObject({
      series: [2, 1],
      headers: ['Task set', 'Qwen', 'Mistral'],
    });
    expect(chart(result, 'decode')).toBeUndefined();
    expect(chart(result, 'judge')?.rows).toEqual([['General capability', '6.5', '6.0']]);
  });

  it('names each model in the legend by what sets it apart', () => {
    const legend = (...models: string[]) =>
      chart(
        logic.compareCharts(
          models.map((model) => entry('r', model, 'core', '50.0', '', '', '', 'yes')),
          suites,
        ),
        'pass',
      )?.headers.slice(1);
    expect(
      legend('Inkling 2 Mini (26B, NVFP4) / DSpark', 'Qwen 3.8 (27B, Q4)', 'Gemma 4 / MTP'),
    ).toEqual(['Inkling 2 Mini · 26B · NVFP4 · DSpark', 'Qwen 3.8 · 27B · Q4', 'Gemma 4 · MTP']);
    // Every bar is Q4, so the label leaves it to the table.
    expect(legend('Gemma 4 (12B, Q4)', 'Gemma 4 (E2B, Q4)')).toEqual([
      'Gemma 4 · 12B',
      'Gemma 4 · E2B',
    ]);
  });

  it('runs models down the side past the colors, one task set when one is picked', () => {
    const many = Array.from({ length: 7 }, (_, i) =>
      suites.map((set) =>
        set.id === 'core'
          ? entry('big', `Model ${i}`, set.id, '', '', '', '', 'no', '', '', '')
          : entry('big', `Model ${i}`, set.id, '50.0', '', '', '', 'yes', '5', '10', ''),
      ),
    ).flat();
    // Every task set together comes first, and is where the view starts.
    const first = logic.compareCharts(many, suites);
    expect(first).toMatchObject({
      sideBySide: false,
      focus: 'all',
      sets: ['all', 'core', 'productivity', 'developer'],
    });
    // One short set keeps each model's whole pass total out; counted by model.
    expect(first?.withheld).toBe(7);
    expect(chart(first, 'pass')).toBeUndefined();
    expect(chart(first, 'judge')).toBeUndefined();
    const picked = logic.compareCharts(many, suites, undefined, 'developer');
    expect(picked?.focus).toBe('developer');
    expect(picked?.withheld).toBe(0);
    expect(chart(picked, 'pass')).toMatchObject({
      only: 'developer',
      series: [0],
      headers: ['Model', 'Engineering work'],
    });
    expect(chart(picked, 'pass')?.rows).toHaveLength(7);
    // A long name breaks onto a second line down the side.
    const named = logic.compareCharts(
      [
        ...many,
        entry('big', 'Nemotron 3.5 Bolt (E4B, Q4)', 'developer', '40.0', '', '', '', 'yes'),
      ],
      suites,
      undefined,
      'developer',
    );
    expect(chart(named, 'pass')?.rows.at(-1)?.[0]).toBe('Nemotron 3.5 Bolt\nE4B · Q4');
  });

  it('totals each model over every task set when all are charted together', () => {
    // pass | judge | output | prefill | quotable | passes | attempts | pieces
    const cells = (model: string, set: string, values: string) =>
      entry('big', model, set, ...values.split('|'));
    const many = Array.from({ length: 7 }, (_, i) => [
      cells(`Model ${i}`, 'core', '50.0|6.0|40|800|yes|11|22|9'),
      cells(`Model ${i}`, 'productivity', '75.0|8.0|20|400|yes|30|40|27'),
    ]).flat();
    // Model 1 ran a set too few times to quote; Model 2 had nothing judged in one.
    many[3] = cells('Model 1', 'productivity', '|8.0|20|400|no|||27');
    many[5] = cells('Model 2', 'productivity', '75.0||20|400|yes|30|40|0');
    // Model 6 never ran the second set, so no total of its covers less work.
    const result = logic.compareCharts(many.slice(0, -1), suites);
    expect(result).toMatchObject({
      focus: 'all',
      sets: ['all', 'core', 'productivity'],
      withheld: 1,
    });
    const pass = chart(result, 'pass');
    expect(pass).toMatchObject({ only: 'all', series: [0], headers: ['Model', 'All task sets'] });
    // Passes over attempts, summed: 41 of 62, not the mean of 50 and 75.
    expect(pass?.rows).toEqual([
      ['Model 0', '66.1'],
      ['Model 2', '66.1'],
      ['Model 3', '66.1'],
      ['Model 4', '66.1'],
      ['Model 5', '66.1'],
    ]);
    // Scores weighted by the pieces judged in each set: 7.5, not 7.0.
    expect(chart(result, 'judge')?.rows.slice(0, 3)).toEqual([
      ['Model 0', '7.50'],
      ['Model 1', '7.50'],
      ['Model 2', '6.00'],
    ]);
    expect(chart(result, 'decode')?.rows[0]).toEqual(['Model 0', '30.0']);
    expect(chart(result, 'prefill')?.rows[0]).toEqual(['Model 0', '600.0']);
    // A round that ran one task set has nothing to total.
    const single = logic.compareCharts(
      many.filter((item) => item.values[1] === 'core'),
      suites,
      undefined,
      'all',
    );
    expect(single).toMatchObject({ focus: 'core', sets: ['core'] });
  });

  it('draws nothing while no round in view compares two models', () => {
    expect(
      logic.compareCharts(
        [
          entry('a', 'Gemma', 'core', '80.0', '', '', '', 'yes'),
          entry('a', 'Gemma', 'productivity', '70.0', '', '', '', 'yes'),
          entry('b', 'Qwen', 'core', '60.0', '', '', '', 'yes'),
        ],
        suites,
      ),
    ).toBeNull();
    expect(logic.compareCharts([], suites)).toBeNull();
  });
});

describe('page scripts', () => {
  it('load the player before the mount script', () => {
    expect(pageScripts(`<div class="hb-data-table" ${DATA_TABLE_ATTR}></div>`)).toEqual([
      'squisq-player.js',
      'data-table.js',
    ]);
  });

  it('are valid JavaScript with nothing left to interpolate', () => {
    for (const script of [DATA_TABLE_JS, SCORECARD_FILTER_JS]) {
      expect(script).not.toContain('${');
      expect(() => new Function(script)).not.toThrow();
    }
  });

  it('agree on the scorecard view they share', () => {
    expect(SCORECARD_FILTER_JS).toContain(`"${SCORECARD_VIEW_EVENT}"`);
    expect(DATA_TABLE_JS).toContain(`"${SCORECARD_VIEW_EVENT}"`);
    expect(DATA_TABLE_JS).toContain(`"${SCORECARD_DATA_ATTRS.root}"`);
    expect(DATA_TABLE_JS).toContain(`"${SCORECARD_DATA_ATTRS.controls}"`);
    expect(DATA_TABLE_JS).toContain(`"${SCORECARD_DATA_ATTRS.round}"`);
    expect(SCORECARD_FILTER_JS).toContain(`"${SCORECARD_DATA_ATTRS.runs}"`);
  });
});
