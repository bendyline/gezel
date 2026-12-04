import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import {
  SCORECARD_DATA_ATTRS,
  type ScorecardDevice,
  scorecardHardwareKey,
  scorecardModelFamilyId,
} from '@bendyline/gezel';
import { SCORECARD_SUITE_IDS, SCORECARD_SUITE_LABELS } from '@bendyline/gezel/eval';
import { defaultDataReaders } from '@bendyline/squisq-formats/data';
import { isDataFilePath, resolveDataReferences } from '@bendyline/squisq/doc';
import type { Block, Doc } from '@bendyline/squisq/schemas';
import { THEMES, type Theme } from '@bendyline/squisq/schemas';
import { MemoryContentContainer } from '@bendyline/squisq/storage';
import { SCORECARD_TABLE_EVENT, SCORECARD_VIEW_EVENT } from './handboek-site-scorecard.js';

/**
 * Sidecar data tables on the static Handboek site.
 *
 * An article references a data file the way any squisq document does — a
 * heading annotation plus a plain link, which is all the app, the plain
 * renderer, and a reader without scripts ever see:
 *
 *   ### Every result {[dataTable src=../assets/scorecards/all-results.csv previewRows=5000]}
 *
 *   [Download every result as CSV](../assets/scorecards/all-results.csv)
 *
 * On the site the export resolves the file at build time, and the page draws
 * it with the squisq player — the bundle the watch pages already run — in
 * static mode, so it needs no CSV parser and shows the same bytes as the
 * download. The player's table is static by design; once it is drawn,
 * `data-table.js` takes a copy it owns (React would otherwise reconcile its
 * sorted rows back on the next render), unmounts the player, and adds
 * sorting and per-column filters.
 *
 * Three annotation parameters are Handboek extensions rather than squisq
 * ones (squisq keeps unknown parameters on the annotation and ignores them):
 *
 * - `columns=a,b,c` — the download keeps every column; the page shows the
 *   ones named, in that order.
 * - `group=column` — consecutive rows sharing that column's value sit under
 *   one heading row while the table is in the file's own order; sorting by a
 *   column interleaves them, so the headings step aside until it is undone.
 *   The column need not be one the page shows.
 * - `follow=scorecard` — the section moves under the model scorecard's
 *   pickers and narrows with them, so the table always shows the rounds,
 *   hardware, model, and class the reader picked; pickers, table, and charts
 *   form one dashboard a key can maximize to the window. Needs `run_id`,
 *   `platform`, `model_id`, and `tier` among the file's columns. When the
 *   file also has the columns in `COMPARE_COLUMNS`, squisq bar charts under
 *   the table compare the models of one round in view, whenever it holds
 *   two or more.
 */

export const DATA_TABLE_SCRIPT = 'data-table.js';
export const DATA_TABLE_ATTR = 'data-hb-data-table';
/** On the section that wraps a table following the scorecard's pickers. */
export const DATA_TABLE_FOLLOW_ATTR = 'data-hb-data-table-follow';

export interface DataTableMount {
  src: string;
  title: string;
  /** `scorecard` when the section should sit under the scorecard pickers. */
  follow?: string;
  html: string;
}

interface TableData {
  headers?: string[];
  rows?: string[][];
  align?: ('left' | 'center' | 'right' | null)[];
}

/** What a mount's JSON carries to the page. */
export interface DataTablePayload {
  /** A doc holding only the table, for the player to draw. */
  doc: Doc;
  /** Per row: round id, hardware key, model family, tier. */
  facets?: string[][];
  /** Per row: the value of the `group` column. */
  groups?: string[];
  /** What the model comparison charts draw from, on a scorecard table. */
  compare?: ScorecardCompare;
}

/** The comparison charts' data, fixed at build time; the page picks the rows. */
export interface ScorecardCompare {
  /**
   * Per row: model, task set id, pass rate, judge score, output speed,
   * prefill speed, `yes`/`no` for whether the pass rate may be quoted, the
   * passes and the attempts behind it, and the pieces the judge scored. The
   * pass rate and its counts are blank where the rate may not be quoted:
   * under three runs it is a count.
   */
  rows: string[][];
  /** Every task set in print order: the chart's categories. */
  suites: CompareSuite[];
  /** One color per model, by slot, in each color scheme. */
  palette: { light: readonly string[]; dark: readonly string[] };
  /** The squisq theme the charts draw with; the page supplies its colors. */
  theme: Theme;
}

export interface CompareSuite {
  id: string;
  label: string;
}

/** The file's columns the comparison charts read. */
export const COMPARE_COLUMNS = [
  'model',
  'suite',
  'pass_rate_pct',
  'judge_score',
  'decode_tok_s',
  'prefill_tok_s',
  'rate_quotable',
  'successes',
  'attributable_trials',
  'judge_artifacts',
] as const;

type CompareColumn = (typeof COMPARE_COLUMNS)[number];

/**
 * The models' colors, by slot. Every pair, not only neighbors, clears the
 * color-vision checks in both schemes, against the light reading surface
 * (#f3eddf) and the dark one (#1a1b1e): a reader matches bars to the legend
 * across the whole chart, and a filter that drops a model puts the two on
 * either side of it together. No seventh color clears them, so a view with
 * more models lists them down the side instead (see compareCharts).
 */
const COMPARE_PALETTE = {
  light: ['#2f67b3', '#cf6a22', '#4fa070', '#8e3a7e', '#796006', '#8f84dd'],
  dark: ['#5b93dd', '#e47f36', '#57b07e', '#b8649f', '#7f6612', '#6754be'],
} as const;

/**
 * Squisq's warm Gezellig theme in the site's faces. Its colors are left to
 * the page, which reads them from the stylesheet so the charts follow the
 * host's palette and its dark scheme.
 */
const GEZELLIG: Theme = THEMES.gezellig as Theme;
// Spread, not squisq's createTheme: its deep merge would keep the base
// font's `stackId` beside `custom`, and the stack would win.
const COMPARE_THEME: Theme = {
  ...GEZELLIG,
  id: 'handboek-compare',
  name: 'Handboek comparison',
  typography: {
    ...GEZELLIG.typography,
    bodyFont: { custom: { name: 'Hanken Grotesk', fallback: 'sans-serif' } },
    titleFont: { custom: { name: 'PT Serif', fallback: 'serif' } },
  },
};

/** Each row's comparison values; null when the file lacks a column they need. */
export function scorecardCompareRows(data: TableData): string[][] | null {
  const headers = data.headers ?? [];
  const index = Object.fromEntries(
    COMPARE_COLUMNS.map((name) => [name, headers.indexOf(name)]),
  ) as Record<CompareColumn, number>;
  if (!data.rows || Object.values(index).some((at) => at < 0)) return null;
  const cell = (row: string[], name: CompareColumn): string => row[index[name]] ?? '';
  // A round that ran one model on two engines lists it once per engine, and
  // a chart keyed on the name alone drew only the first: the engine names
  // each of them.
  const round = headers.indexOf('run_id');
  const engine = headers.indexOf('engine');
  const runOf = (row: string[]): string => JSON.stringify([row[round] ?? '', cell(row, 'model')]);
  const engines = new Map<string, Set<string>>();
  if (engine >= 0) {
    for (const row of data.rows) {
      const seen = engines.get(runOf(row)) ?? new Set<string>();
      seen.add(row[engine] ?? '');
      engines.set(runOf(row), seen);
    }
  }
  return data.rows.map((row) => {
    const quotes = cell(row, 'rate_quotable').trim().toLowerCase() === 'yes';
    const model = cell(row, 'model');
    const twice = (engines.get(runOf(row))?.size ?? 0) > 1;
    return [
      twice ? `${model} / ${row[engine] ?? ''}` : model,
      cell(row, 'suite'),
      quotes ? cell(row, 'pass_rate_pct') : '',
      cell(row, 'judge_score'),
      cell(row, 'decode_tok_s'),
      cell(row, 'prefill_tok_s'),
      quotes ? 'yes' : 'no',
      quotes ? cell(row, 'successes') : '',
      quotes ? cell(row, 'attributable_trials') : '',
      cell(row, 'judge_artifacts'),
    ];
  });
}

/** The published task sets the file has rows for, in print order. */
function compareSuites(rows: readonly string[][]): CompareSuite[] {
  const seen = new Set(rows.map((row) => row[1]));
  return SCORECARD_SUITE_IDS.filter((id) => seen.has(id)).map((id) => ({
    id,
    label: SCORECARD_SUITE_LABELS[id],
  }));
}

function annotationParams(block: Block): Record<string, string> | undefined {
  const heading = (
    block as { sourceHeading?: { templateAnnotation?: { params?: Record<string, string> } } }
  ).sourceHeading;
  return heading?.templateAnnotation?.params;
}

function dataTableBlocks(blocks: readonly Block[] | undefined, found: Block[] = []): Block[] {
  for (const block of blocks ?? []) {
    const src = annotationParams(block)?.src;
    if (block.template === 'dataTable' && src && isDataFilePath(src)) found.push(block);
    dataTableBlocks(block.children, found);
  }
  return found;
}

/**
 * The same rule `rewriteSiteLinks` applies to the link beside it: leading
 * `./` and `../` fall away and the rest names a file under the content
 * root's `assets/`. Anything else is not a file this export publishes.
 */
function assetFile(contentDir: string, src: string): string | null {
  const candidate = src.replace(/^(\.\.?\/)+/, '');
  if (!candidate.startsWith('assets/')) return null;
  const root = resolve(contentDir, 'assets');
  const file = resolve(contentDir, candidate);
  return file.startsWith(root + sep) ? file : null;
}

/** Keep the named columns, in the order named; report names the file lacks. */
export function selectColumns(
  data: TableData,
  columns: string | undefined,
): { data: TableData; missing: string[] } {
  if (!columns || !data.headers || !data.rows) return { data, missing: [] };
  const headers = data.headers;
  const wanted = columns
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const missing = wanted.filter((name) => !headers.includes(name));
  const picks = wanted
    .filter((name) => headers.includes(name))
    .map((name) => headers.indexOf(name));
  return {
    data: {
      ...data,
      headers: picks.map((i) => headers[i] ?? ''),
      rows: data.rows.map((row) => picks.map((i) => row[i] ?? '')),
      ...(data.align ? { align: picks.map((i) => data.align?.[i] ?? null) } : {}),
    },
    missing,
  };
}

/**
 * Each row's scorecard picker values — round, hardware, model family, tier —
 * computed with the same helpers that stamp the round cards, so a picker
 * narrows the table exactly as it narrows the cards. Null when the file lacks
 * a column they come from.
 */
export function scorecardRowFacets(data: TableData): string[][] | null {
  const headers = data.headers ?? [];
  const round = headers.indexOf('run_id');
  const platform = headers.indexOf('platform');
  const model = headers.indexOf('model_id');
  const tier = headers.indexOf('tier');
  if (!data.rows || [round, platform, model, tier].some((index) => index < 0)) return null;
  return data.rows.map((row) => [
    row[round] ?? '',
    // The hardware key reads only the platform.
    scorecardHardwareKey({ platform: row[platform] ?? '' } as ScorecardDevice),
    scorecardModelFamilyId(row[model] ?? ''),
    row[tier] ?? '',
  ]);
}

/** JSON inside a `<script>` element may not contain a literal `</script`. */
const scriptJson = (value: unknown): string => JSON.stringify(value).replace(/</g, '\\u003c');

/**
 * One mount per data table in the article. Each carries a doc holding only
 * its table: no start block (the player would make it a cover hero) and no
 * body prose (the article already renders both, in place).
 */
export async function dataTableMounts(
  doc: Doc,
  contentDir: string,
  warn: (message: string) => void = () => {},
): Promise<DataTableMount[]> {
  const mounts: DataTableMount[] = [];
  const { startBlock: _cover, ...frame } = doc;
  for (const block of dataTableBlocks(doc.blocks)) {
    const params = annotationParams(block) ?? {};
    const src = params.src ?? '';
    const file = assetFile(contentDir, src);
    const bytes = file ? await readFile(file).catch(() => null) : null;
    if (!bytes) {
      warn(`data table "${block.title ?? block.id}": no published file at ${src}`);
      continue;
    }
    const container = new MemoryContentContainer();
    await container.writeFile(src, bytes);
    const { doc: resolved, diagnostics } = await resolveDataReferences(
      { ...frame, blocks: [{ ...block, contents: [] }] } as Doc,
      container,
      { readers: defaultDataReaders() },
    );
    for (const issue of diagnostics) warn(`data table ${src}: ${issue.message}`);
    const table = resolved.blocks[0];
    const data = table?.templateData as TableData | undefined;
    if (!table || !data?.rows) continue;

    let facets: string[][] | undefined;
    let compare: ScorecardCompare | undefined;
    if (params.follow === 'scorecard') {
      facets = scorecardRowFacets(data) ?? undefined;
      if (!facets) {
        warn(`data table ${src}: follow=scorecard needs run_id, platform, model_id, and tier`);
      }
      const rows = facets ? scorecardCompareRows(data) : null;
      if (rows) {
        compare = {
          rows,
          suites: compareSuites(rows),
          palette: COMPARE_PALETTE,
          theme: COMPARE_THEME,
        };
      } else if (facets) {
        warn(`data table ${src}: no model comparison charts without ${COMPARE_COLUMNS.join(', ')}`);
      }
    } else if (params.follow) {
      warn(`data table ${src}: nothing to follow called "${params.follow}"`);
    }
    const groupAt = params.group ? (data.headers ?? []).indexOf(params.group) : -1;
    const groups = groupAt >= 0 ? data.rows.map((row) => row[groupAt] ?? '') : undefined;
    if (params.group && !groups) warn(`data table ${src}: no column named ${params.group}`);
    const { data: shown, missing } = selectColumns(data, params.columns);
    if (missing.length > 0) warn(`data table ${src}: no column named ${missing.join(', ')}`);

    const payload: DataTablePayload = {
      doc: { ...resolved, blocks: [{ ...table, templateData: { ...data, ...shown } }] },
      ...(facets ? { facets } : {}),
      ...(groups ? { groups } : {}),
      ...(compare ? { compare } : {}),
    };
    mounts.push({
      src,
      title: block.title ?? '',
      ...(facets ? { follow: 'scorecard' } : {}),
      html: `<div class="hb-data-table" ${DATA_TABLE_ATTR}><script type="application/json">${scriptJson(payload)}</script></div>`,
    });
  }
  return mounts;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Place each mount right after the paragraph that links its file — the link
 * stays as the download — or after its heading when the link is missing.
 *
 * A following table becomes one section the page script moves under the
 * pickers: the table first, then whatever sat between its heading and the
 * mount (the download link), so nothing stands between the pickers and the
 * rows they narrow. The heading itself is dropped; the pickers above say
 * what the table holds, and the app, which has no pickers, keeps it.
 */
export function insertDataTables(body: string, mounts: readonly DataTableMount[]): string {
  let html = body;
  for (const mount of mounts) {
    const file = escapeRegExp(mount.src.split('/').pop() ?? mount.src);
    const link = new RegExp(`<p>(?:(?!</p>)[\\s\\S])*?href="[^"]*${file}"[\\s\\S]*?</p>`).exec(
      html,
    );
    const heading = new RegExp(`<h[23][^>]*>${escapeRegExp(escapeHtml(mount.title))}</h[23]>`).exec(
      html,
    );
    const anchor = link ?? heading;
    const at = anchor ? anchor.index + anchor[0].length : html.length;
    if (mount.follow && heading && heading.index < at) {
      const notes = html.slice(heading.index + heading[0].length, at).trim();
      const foot = notes ? `\n<div class="hb-data-table-foot">${notes}</div>` : '';
      html = `${html.slice(0, heading.index)}<section class="hb-data-table-section" ${DATA_TABLE_FOLLOW_ATTR}="${mount.follow}">${mount.html}${foot}</section>${html.slice(at)}`;
    } else {
      html = `${html.slice(0, at)}\n${mount.html}${html.slice(at)}`;
    }
  }
  return html;
}

/**
 * The sorting and filtering rules, kept apart from the DOM so the tests can
 * run exactly what ships. Filters use squisq's table view grammar
 * (`@bendyline/squisq/table`): bare text matches anywhere; `=` `!=` `~` `!~`
 * `^~` `$~` match text, case-insensitively; `>` `<` `>=` `<=` compare
 * numbers; `=` or `!=` with nothing after them match empty or filled cells.
 * Sorting compares numbers as numbers and keeps empty cells last.
 */
export const DATA_TABLE_LOGIC_JS = `
  var OPERATOR = /^(>=|<=|!=|!~|\\^~|\\$~|>|<|=|~)\\s*([\\s\\S]*)$/;

  function numeric(text) {
    var value = String(text).trim();
    return /^-?(?:\\d+\\.?\\d*|\\.\\d+)$/.test(value) ? parseFloat(value) : null;
  }

  function parseFilter(text) {
    var raw = String(text || '').trim();
    if (!raw) return null;
    var match = OPERATOR.exec(raw);
    var value = (match ? match[2] : raw).trim();
    return { op: match ? match[1] : '~', value: value.toLowerCase(), num: numeric(value) };
  }

  function cellMatches(cell, filter) {
    var text = String(cell).trim().toLowerCase();
    var num = numeric(text);
    var value = filter.value;
    var both = num !== null && filter.num !== null;
    switch (filter.op) {
      case '>': return both && num > filter.num;
      case '<': return both && num < filter.num;
      case '>=': return both && num >= filter.num;
      case '<=': return both && num <= filter.num;
      case '=': return value === '' ? text === '' : both ? num === filter.num : text === value;
      case '!=': return value === '' ? text !== '' : !(both ? num === filter.num : text === value);
      case '!~': return text.indexOf(value) === -1;
      case '^~': return text.slice(0, value.length) === value;
      case '$~': return value === '' || text.slice(-value.length) === value;
      default: return text.indexOf(value) !== -1;
    }
  }

  function rowMatches(cells, filters) {
    for (var i = 0; i < filters.length; i++) {
      if (filters[i] && !cellMatches(cells[i] === undefined ? '' : cells[i], filters[i])) return false;
    }
    return true;
  }

  /* rows: [{ cells, index }]; dir: 1 ascending, -1 descending. */
  function sortRows(rows, col, dir) {
    return rows.slice().sort(function (a, b) {
      var x = String(a.cells[col] === undefined ? '' : a.cells[col]).trim();
      var y = String(b.cells[col] === undefined ? '' : b.cells[col]).trim();
      if (x === '' || y === '') {
        return x === y ? a.index - b.index : x === '' ? 1 : -1;
      }
      var nx = numeric(x);
      var ny = numeric(y);
      var order = nx !== null && ny !== null
        ? nx - ny
        : x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' });
      return dir * order || a.index - b.index;
    });
  }

  /*
   * The model comparison charts. A chart holds one round's numbers, never a
   * merge of rounds (a build or task-set change between rounds moves scores
   * with no model changing), so it reads the first round in view, newest in
   * the file's order, that measured two or more models.
   *
   * Side by side, the task sets run down the chart and each holds one bar
   * per model, in that model's color. There are only as many colors as can
   * be told apart (COMPARE_COLORS); a view with more models lists them down
   * the side instead, for every task set at once (COMPARE_ALL, where a view
   * starts) or for one the reader picks.
   *
   * entries: [{ round, values }] for the rows in view, in the file's order,
   * values laid out as ScorecardCompare rows. suites: ScorecardCompare
   * suites. rosters: { round: [every model it measured, in the file's
   * order] }, so a model keeps its color while filters come and go. focus:
   * the task set to chart when models run down the side, or COMPARE_ALL.
   * Each chart keeps the models and task sets it has a number for, and is
   * left out unless two models remain. Every bar is a cell of the table,
   * except under COMPARE_ALL, where compareTotal combines a model's cells.
   */
  var COMPARE_COLORS = 6;
  var COMPARE_ALL = 'all';
  var COMPARE_ALL_LABEL = 'All task sets';

  /* at: the value's place in a row; across: its caption under COMPARE_ALL. */
  var COMPARE_METRICS = [
    { key: 'pass', at: 2, title: 'Tasks passed', caption: 'percent of attempts', across: 'percent of attempts in every task set', unit: '%' },
    { key: 'judge', at: 3, title: 'Quality', caption: 'AI reviewer, out of 10', across: 'AI reviewer, out of 10, over every piece judged', unit: '' },
    { key: 'decode', at: 4, title: 'Output speed', caption: 'tokens per second', across: 'tokens per second, mean of the task sets', unit: '' },
    { key: 'prefill', at: 5, title: 'Prefill speed', caption: 'tokens per second', across: 'tokens per second, mean of the task sets', unit: '' }
  ];

  function compareCharts(entries, suites, rosters, focus) {
    var rounds = [];
    var byRound = {};
    for (var i = 0; i < entries.length; i++) {
      var id = entries[i].round;
      if (!Object.prototype.hasOwnProperty.call(byRound, id)) {
        byRound[id] = [];
        rounds.push(id);
      }
      byRound[id].push(entries[i].values);
    }
    for (var r = 0; r < rounds.length; r++) {
      var rows = byRound[rounds[r]];
      var models = [];
      for (var m = 0; m < rows.length; m++) {
        if (models.indexOf(rows[m][0]) === -1) models.push(rows[m][0]);
      }
      if (models.length < 2) continue;
      var present = [];
      var sets = [];
      for (var s = 0; s < suites.length; s++) {
        for (var p = 0; p < rows.length; p++) {
          if (rows[p][1] === suites[s].id) {
            present.push(suites[s]);
            sets.push(suites[s].id);
            break;
          }
        }
      }
      var sideBySide = models.length <= COMPARE_COLORS;
      var choices = sets.length > 1 ? [COMPARE_ALL].concat(sets) : sets;
      var chosen = sideBySide ? '' : choices.indexOf(focus) !== -1 ? focus : choices[0];
      // The model's place in the whole round, while the round has a color
      // for each of them; past that, its place in view.
      var roster = (rosters && rosters[rounds[r]]) || models;
      var slots = models.map(function (model, index) {
        return roster.length <= COMPARE_COLORS && roster.indexOf(model) !== -1
          ? roster.indexOf(model)
          : index;
      });
      var charts = [];
      for (var k = 0; k < COMPARE_METRICS.length; k++) {
        var metric = COMPARE_METRICS[k];
        var chart = sideBySide
          ? compareSideBySide(metric, rows, models, slots, present)
          : chosen === COMPARE_ALL
            ? compareAcross(metric, rows, models, present)
            : compareDownTheSide(metric, rows, models, present[sets.indexOf(chosen)]);
        if (chart) charts.push(chart);
      }
      // Results whose pass count stays out of the chart; under COMPARE_ALL,
      // the models, since one short set keeps a model's whole total out.
      var withheld = 0;
      var held = [];
      for (var w = 0; w < rows.length; w++) {
        if (rows[w][6] !== 'no') continue;
        if (chosen !== COMPARE_ALL) {
          if (!chosen || rows[w][1] === chosen) withheld++;
        } else if (held.indexOf(rows[w][0]) === -1) {
          held.push(rows[w][0]);
          withheld++;
        }
      }
      return {
        round: rounds[r],
        rounds: rounds.length,
        models: models.length,
        sideBySide: sideBySide,
        sets: sideBySide ? sets : choices,
        focus: chosen,
        charts: charts,
        withheld: withheld
      };
    }
    return null;
  }

  /*
   * Bar labels. squisq gives labels under a quarter of the chart's width and
   * does not wrap them, so a full name ("Inkling 2 Mini (26B, NVFP4) /
   * DSpark") ran under the bars. A label keeps the model's name and the
   * details that tell it apart from the other bars, dropping what every bar
   * shares (the table above keeps the full names), on one line when it fits
   * and on two otherwise.
   */
  /*
   * A chart's height for its width: taller with more bars, within a band
   * that keeps the text readable (squisq sizes it by the canvas diagonal,
   * so a flat canvas shrinks it and a tall one swells it).
   */
  function compareRatio(bars) {
    return Math.min(1.4, Math.max(0.85, 0.55 + bars * 0.035));
  }

  /* The characters that fit squisq's label column at that shape: it takes
     under a quarter of the width, in text that grows with the diagonal. */
  function compareLabelChars(ratio) {
    return Math.floor(27 / Math.sqrt(1 + ratio * ratio));
  }

  /* "Name (size, quantization) / engine" as { name, details }. */
  function compareParts(model) {
    var text = String(model);
    var details = [];
    var open = text.indexOf(' (');
    var close = open > 0 ? text.indexOf(')', open) : -1;
    if (close > open) {
      var inner = text.slice(open + 2, close).split(',');
      for (var i = 0; i < inner.length; i++) if (inner[i].trim()) details.push(inner[i].trim());
      var rest = text.slice(close + 1).trim();
      if (rest.indexOf('/ ') === 0) rest = rest.slice(2).trim();
      if (rest) details.push(rest);
      return { name: text.slice(0, open), details: details };
    }
    var slash = text.indexOf(' / ');
    if (slash > 0) return { name: text.slice(0, slash), details: [text.slice(slash + 3).trim()] };
    return { name: text, details: details };
  }

  /* limit: characters per line down the side; 0 for the legend, which has
     the width to keep a label whole. */
  function compareLabels(models, limit) {
    var parts = [];
    for (var i = 0; i < models.length; i++) parts.push(compareParts(models[i]));
    var shared = parts.length > 1 ? parts[0].details.filter(function (detail) {
      for (var j = 1; j < parts.length; j++) if (parts[j].details.indexOf(detail) === -1) return false;
      return true;
    }) : [];
    return parts.map(function (part) {
      var own = part.details.filter(function (detail) {
        return shared.indexOf(detail) === -1;
      }).join(' \\u00b7 ');
      if (!own) return part.name;
      var one = part.name + ' \\u00b7 ' + own;
      return !limit || one.length <= limit ? one : part.name + '\\n' + own;
    });
  }

  /* A task set down the side, broken at its middle space when it runs long. */
  function compareSetLabel(label, limit) {
    var text = String(label);
    if (text.length <= limit) return text;
    var best = -1;
    for (var i = 0; i < text.length; i++) {
      if (text.charAt(i) === ' ' && (best < 0 || Math.abs(i - text.length / 2) < Math.abs(best - text.length / 2))) best = i;
    }
    return best < 0 ? text : text.slice(0, best) + '\\n' + text.slice(best + 1);
  }

  /* squisq draws neither bar nor label for a zero, which reads as no
     number at all; a thousandth draws a hairline that it labels "0". */
  function compareBar(value) {
    return value !== '' && numeric(value) === 0 ? '0.001' : value;
  }

  function compareValue(rows, model, suite, at) {
    for (var i = 0; i < rows.length; i++) {
      if (rows[i][0] === model && rows[i][1] === suite) {
        return numeric(rows[i][at]) === null ? '' : String(rows[i][at]).trim();
      }
    }
    return '';
  }

  function compareHas(rows, model, sets, at) {
    for (var s = 0; s < sets.length; s++) {
      if (compareValue(rows, model, sets[s].id, at) !== '') return true;
    }
    return false;
  }

  /*
   * One group per task set, one bar per model. series: the color slot of
   * each value column, so a model is the same color in every chart.
   */
  function compareSideBySide(metric, rows, models, slots, sets) {
    var kept = [];
    var series = [];
    for (var m = 0; m < models.length; m++) {
      if (compareHas(rows, models[m], sets, metric.at)) {
        kept.push(models[m]);
        series.push(slots[m]);
      }
    }
    if (kept.length < 2) return null;
    var body = [];
    for (var s = 0; s < sets.length; s++) {
      var row = [sets[s].label];
      var any = false;
      for (var k = 0; k < kept.length; k++) {
        var value = compareValue(rows, kept[k], sets[s].id, metric.at);
        if (value !== '') any = true;
        row.push(compareBar(value));
      }
      if (any) body.push(row);
    }
    var ratio = compareRatio(body.length * kept.length);
    for (var b = 0; b < body.length; b++) {
      body[b][0] = compareSetLabel(body[b][0], compareLabelChars(ratio));
    }
    return {
      key: metric.key,
      title: metric.title,
      caption: metric.caption,
      unit: metric.unit,
      only: '',
      ratio: ratio,
      series: series,
      headers: ['Task set'].concat(compareLabels(kept, 0)),
      rows: body
    };
  }

  /*
   * A model's figure over every task set in view, or '' without one: passes
   * over attempts summed across the sets, the reviewer's scores weighted by
   * the pieces each set had judged, and the speeds' mean over the sets. A
   * model missing a set has no total, so no bar covers less work than its
   * neighbors; nor does a pass rate with a set run too few times to quote.
   */
  function compareTotal(metric, rows, model, sets) {
    var passes = 0;
    var attempts = 0;
    var sum = 0;
    var weight = 0;
    for (var s = 0; s < sets.length; s++) {
      var row = null;
      for (var i = 0; i < rows.length && !row; i++) {
        if (rows[i][0] === model && rows[i][1] === sets[s].id) row = rows[i];
      }
      if (!row) return '';
      if (metric.key === 'pass') {
        var won = numeric(row[7]);
        var tried = numeric(row[8]);
        if (row[6] !== 'yes' || won === null || tried === null) return '';
        passes += won;
        attempts += tried;
        continue;
      }
      var value = numeric(row[metric.at]);
      if (value === null) continue;
      var pieces = metric.key === 'judge' ? numeric(row[9]) : 1;
      if (pieces === null || pieces <= 0) pieces = 1;
      sum += value * pieces;
      weight += pieces;
    }
    if (metric.key === 'pass') return attempts > 0 ? (passes * 100 / attempts).toFixed(1) : '';
    if (weight === 0) return '';
    return (sum / weight).toFixed(metric.key === 'judge' ? 2 : 1);
  }

  /* One bar per model, for one task set, when there are too many to color. */
  function compareDownTheSide(metric, rows, models, set) {
    return compareColumn(metric, models, function (model) {
      return compareValue(rows, model, set.id, metric.at);
    }, set.id, set.label, metric.caption);
  }

  /* One bar per model for every task set in view together. */
  function compareAcross(metric, rows, models, sets) {
    return compareColumn(metric, models, function (model) {
      return compareTotal(metric, rows, model, sets);
    }, COMPARE_ALL, COMPARE_ALL_LABEL, metric.across);
  }

  function compareColumn(metric, models, valueOf, only, label, caption) {
    var kept = [];
    var values = [];
    for (var m = 0; m < models.length; m++) {
      var value = valueOf(models[m]);
      if (value === '') continue;
      kept.push(models[m]);
      values.push(compareBar(value));
    }
    if (kept.length < 2) return null;
    var ratio = compareRatio(kept.length);
    var labels = compareLabels(kept, compareLabelChars(ratio));
    var body = [];
    for (var b = 0; b < kept.length; b++) body.push([labels[b], values[b]]);
    return {
      key: metric.key,
      title: metric.title,
      caption: caption,
      unit: metric.unit,
      only: only,
      ratio: ratio,
      series: [0],
      headers: ['Model', label],
      rows: body
    };
  }
`;

/**
 * `<out>/assets/data-table.js`, linked after the player bundle on pages that
 * carry a data table. Plain ES5-flavored JavaScript, served with no build
 * step. Without it the page still has its heading, prose, and download link.
 */
export const DATA_TABLE_JS = `(function () {
  'use strict';

  var ATTR = ${JSON.stringify(DATA_TABLE_ATTR)};
  var FOLLOW = ${JSON.stringify(DATA_TABLE_FOLLOW_ATTR)};
  var SCORECARD_ROOT = ${JSON.stringify(SCORECARD_DATA_ATTRS.root)};
  var SCORECARD_CONTROLS = ${JSON.stringify(SCORECARD_DATA_ATTRS.controls)};
  var SCORECARD_ROUND = ${JSON.stringify(SCORECARD_DATA_ATTRS.round)};
  var SCORECARD_ROUND_LABEL = ${JSON.stringify(SCORECARD_DATA_ATTRS.roundLabel)};
  var VIEW_EVENT = ${JSON.stringify(SCORECARD_VIEW_EVENT)};
  var TABLE_EVENT = ${JSON.stringify(SCORECARD_TABLE_EVENT)};
  var HINT = 'Type to match text anywhere. Start with > < >= or <= to compare numbers, = or != for an exact value (alone: empty cells), !~ to leave a word out.';
  var BOARD_MAX = 'hb-board-max';
  var ICON_MAXIMIZE = '<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M3 8V3h5M12 3h5v5M17 12v5h-5M8 17H3v-5"/></svg>';
  var ICON_RESTORE = '<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M8 3v5H3M12 3v5h5M17 12h-5v5M3 12h5v5"/></svg>';
${DATA_TABLE_LOGIC_JS}
  /*
   * A following table's section moves under its scorecard's pickers, and the
   * two become one dashboard, with a key that gives it the whole window.
   */
  function place(host) {
    var section = host.closest ? host.closest('[' + FOLLOW + ']') : null;
    var root = section ? document.querySelector('[' + SCORECARD_ROOT + ']') : null;
    var controls = root ? root.querySelector('[' + SCORECARD_CONTROLS + ']') : null;
    if (!controls) return null;
    var board = document.createElement('div');
    board.className = 'hb-board';
    controls.parentNode.insertBefore(board, controls);
    board.appendChild(maximizer(board));
    board.appendChild(controls);
    board.appendChild(section);
    return root;
  }

  function maximizer(board) {
    var tools = document.createElement('div');
    tools.className = 'hb-board-tools';
    var key = document.createElement('button');
    key.type = 'button';
    key.className = 'hb-board-toggle';
    tools.appendChild(key);

    function open() {
      return board.classList.contains(BOARD_MAX);
    }
    function set(on) {
      board.classList.toggle(BOARD_MAX, on);
      // The page behind stays where it was and does not scroll under the board.
      document.documentElement.classList.toggle('hb-board-open', on);
      var label = on ? 'Restore' : 'Maximize';
      key.setAttribute('aria-label', label);
      key.title = on ? label + ' (Esc)' : label;
      if (on) key.setAttribute('aria-keyshortcuts', 'Escape');
      else key.removeAttribute('aria-keyshortcuts');
      key.innerHTML = on ? ICON_RESTORE : ICON_MAXIMIZE;
    }

    key.addEventListener('click', function () {
      set(!open());
    });
    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape' || !open()) return;
      // Escape first empties a column filter that has text in it.
      var target = event.target;
      if (target && target.tagName === 'INPUT' && target.value) return;
      set(false);
      key.focus();
    });
    set(false);
    return tools;
  }

  function whenTable(stage, done) {
    var found = stage.querySelector('table');
    if (found) return done(found);
    var finished = false;
    function finish(table) {
      if (finished) return;
      finished = true;
      observer.disconnect();
      done(table);
    }
    var observer = new MutationObserver(function () {
      var table = stage.querySelector('table');
      if (table) finish(table);
    });
    observer.observe(stage, { childList: true, subtree: true });
    setTimeout(function () {
      finish(stage.querySelector('table'));
    }, 10000);
  }

  function setup(host) {
    var json = host.querySelector('script[type="application/json"]');
    if (!json || host.getAttribute(ATTR + '-ready') || typeof SquisqPlayer === 'undefined') return;
    host.setAttribute(ATTR + '-ready', '1');
    var payload = JSON.parse(json.textContent);
    var root = place(host);
    var stage = document.createElement('div');
    stage.className = 'hb-data-table-stage';
    host.appendChild(stage);
    SquisqPlayer.mount(stage, payload.doc, {
      mode: 'static',
      autoPlay: false,
      showCodeCopyButton: false
    });
    whenTable(stage, function (table) {
      if (!table) {
        // Never drawn in time: let whatever the player shows stand.
        stage.className = '';
        return;
      }
      var owned = table.cloneNode(true);
      SquisqPlayer.unmount(stage);
      host.removeChild(stage);
      enhance(host, owned, payload, root);
    });
  }

  function enhance(host, table, payload, root) {
    var body = table.tBodies[0];
    var heads = table.tHead ? table.tHead.rows[0].cells : [];
    var facets = payload.facets || null;
    var groups = payload.groups || null;
    var compare = payload.compare || null;
    var rows = [];
    for (var r = 0; body && r < body.rows.length; r++) {
      var tr = body.rows[r];
      var cells = [];
      for (var c = 0; c < tr.cells.length; c++) cells.push(tr.cells[c].textContent);
      rows.push({
        el: tr,
        cells: cells,
        index: r,
        facets: facets ? facets[r] : null,
        group: groups ? groups[r] : null,
        values: compare ? compare.rows[r] : null
      });
    }
    var headings = {};
    var state = { col: -1, dir: 1, filters: [], view: root ? root.hbScorecardView || null : null };

    var bar = document.createElement('div');
    bar.className = 'hb-data-table-bar';
    var status = document.createElement('p');
    status.className = 'hb-data-table-status';
    status.setAttribute('role', 'status');
    var clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'hb-data-table-clear';
    clear.textContent = 'Clear column filters';
    bar.appendChild(status);
    bar.appendChild(clear);
    var scroll = document.createElement('div');
    scroll.className = 'hb-data-table-scroll';
    scroll.appendChild(table);
    host.appendChild(bar);
    host.appendChild(scroll);

    var charts = compare ? comparison(host, compare, payload.doc, root, facets) : null;

    var inputs = [];
    for (var h = 0; h < heads.length; h++) header(h, heads[h]);

    function header(col, th) {
      var name = th.textContent;
      th.textContent = '';
      var sort = document.createElement('button');
      sort.type = 'button';
      sort.className = 'hb-data-table-sort';
      sort.textContent = name;
      sort.title = 'Sort by ' + name;
      var input = document.createElement('input');
      input.type = 'search';
      input.className = 'hb-data-table-filter';
      input.placeholder = 'Filter';
      input.title = HINT;
      input.setAttribute('aria-label', 'Filter ' + name);
      input.setAttribute('autocomplete', 'off');
      input.spellcheck = false;
      th.appendChild(sort);
      th.appendChild(input);
      inputs.push(input);
      sort.addEventListener('click', function () {
        if (state.col !== col) {
          state.col = col;
          state.dir = 1;
        } else if (state.dir === 1) {
          state.dir = -1;
        } else {
          state.col = -1;
        }
        render();
      });
      input.addEventListener('input', function () {
        state.filters[col] = parseFilter(input.value);
        render();
      });
    }

    clear.addEventListener('click', function () {
      for (var i = 0; i < inputs.length; i++) inputs[i].value = '';
      state.filters = [];
      render();
    });
    if (root) {
      root.addEventListener(VIEW_EVENT, function (event) {
        state.view = event.detail;
        render();
      });
    }

    function inView(row) {
      var view = state.view;
      var f = row.facets;
      if (!view || !f) return true;
      return (
        view.rounds.indexOf(f[0]) !== -1 &&
        (!view.hardware || f[1] === view.hardware) &&
        (!view.model || f[2] === view.model) &&
        (!view.modelClass || f[3] === view.modelClass)
      );
    }

    /* One heading row per group, made the first time the group shows. */
    function heading(group) {
      if (!headings[group]) {
        var tr = document.createElement('tr');
        tr.className = 'hb-data-table-group';
        var th = document.createElement('th');
        th.scope = 'rowgroup';
        th.colSpan = heads.length || 1;
        var label = document.createElement('span');
        label.className = 'hb-data-table-group-label';
        th.appendChild(label);
        tr.appendChild(th);
        headings[group] = { el: tr, label: label };
      }
      return headings[group];
    }

    function render() {
      var order = state.col < 0 ? rows : sortRows(rows, state.col, state.dir);
      var grouped = !!groups && state.col < 0;
      var counts = {};
      var picked = 0;
      var shown = 0;
      for (var i = 0; i < order.length; i++) {
        var row = order[i];
        row.keep = inView(row);
        if (row.keep) picked++;
        row.keep = row.keep && rowMatches(row.cells, state.filters);
        if (row.keep) {
          shown++;
          counts[row.group] = (counts[row.group] || 0) + 1;
        }
      }
      for (var key in headings) {
        if (headings[key].el.parentNode) body.removeChild(headings[key].el);
      }
      var current = null;
      for (var j = 0; j < order.length; j++) {
        var next = order[j];
        if (grouped && next.keep && next.group !== current) {
          current = next.group;
          var head = heading(current);
          head.label.textContent = current + ' \\u00b7 ' + counts[current] +
            (counts[current] === 1 ? ' result' : ' results');
          body.appendChild(head.el);
        }
        next.el.hidden = !next.keep;
        body.appendChild(next.el);
      }
      for (var h = 0; h < heads.length; h++) {
        if (h === state.col) heads[h].setAttribute('aria-sort', state.dir === 1 ? 'ascending' : 'descending');
        else heads[h].removeAttribute('aria-sort');
      }
      var filtering = false;
      for (var f = 0; f < state.filters.length; f++) if (state.filters[f]) filtering = true;
      clear.hidden = !filtering;
      status.textContent = shown === 0
        ? 'No results match these filters.'
        : 'Showing ' + shown + ' of ' + picked + (picked === 1 ? ' result' : ' results') +
          (picked < rows.length ? ' in the rounds picked above (' + rows.length + ' in all).' : '.');
      if (charts) charts.draw(rows);

      // Tell the scorecard which rounds the visible rows belong to, so its
      // round list names exactly the rounds behind what is on screen.
      if (root) {
        var seen = {};
        var reached = [];
        for (var v = 0; v < rows.length; v++) {
          var round = rows[v].facets ? rows[v].facets[0] : rows[v].group;
          if (rows[v].keep && round && !seen[round]) {
            seen[round] = true;
            reached.push(round);
          }
        }
        root.dispatchEvent(new CustomEvent(TABLE_EVENT, {
          detail: { rounds: reached, filtering: filtering }
        }));
      }
    }

    render();
  }

  /*
   * Bar charts under the table comparing the models of one round in view,
   * one chart per measure, drawn by the squisq player: the task sets down
   * the side, a bar per model in each. Dashboard mode sizes each chart's
   * canvas to its box, and squisq scales chart text with the canvas
   * diagonal, so a box that grows taller with its bars keeps the labels
   * legible at the article's width. Surfaces and ink come from the page's
   * own stylesheet, so the charts follow its palette and its dark scheme.
   */
  function comparison(host, compare, frame, root, facets) {
    var box = document.createElement('div');
    box.className = 'hb-compare';
    box.hidden = true;
    host.appendChild(box);
    var mounted = [];
    var drawn = '';
    var latest = [];
    // The task set the reader picked while models run down the side; until
    // they pick one, all of them together.
    var focus = '';
    // Every model each round measured, in the file's order: a model's color.
    var rosters = {};
    for (var r = 0; facets && r < compare.rows.length; r++) {
      var round = facets[r] ? facets[r][0] : '';
      var list = rosters[round] || (rosters[round] = []);
      if (list.indexOf(compare.rows[r][0]) === -1) list.push(compare.rows[r][0]);
    }
    var darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    if (darkQuery && darkQuery.addEventListener) {
      darkQuery.addEventListener('change', function () {
        drawn = '';
        draw(latest);
      });
    }

    function setLabel(id) {
      if (id === COMPARE_ALL) return COMPARE_ALL_LABEL;
      for (var i = 0; i < compare.suites.length; i++) {
        if (compare.suites[i].id === id) return compare.suites[i].label;
      }
      return id;
    }

    function roundTitle(id) {
      var nodes = root ? root.querySelectorAll('[' + SCORECARD_ROUND + ']') : [];
      for (var i = 0; i < nodes.length; i++) {
        if (nodes[i].getAttribute(SCORECARD_ROUND) !== id) continue;
        var link = nodes[i].querySelector('a');
        return (link && link.textContent.trim()) || nodes[i].getAttribute(SCORECARD_ROUND_LABEL) || id;
      }
      return id;
    }

    function theme(series, dark) {
      var css = window.getComputedStyle(host);
      function token(name, fallback) {
        var value = css.getPropertyValue(name).trim();
        return value || fallback;
      }
      var panel = token('--hb-panel', dark ? '#1c1d20' : '#f3eddf');
      var ink = token('--hb-ink-warm', dark ? '#ececec' : '#2a2520');
      var muted = token('--hb-ink-muted', dark ? '#999999' : '#5a4f42');
      var palette = dark ? compare.palette.dark : compare.palette.light;
      // squisq colors series by the order of these keys, first key first.
      var schemes = {};
      for (var i = 0; i < series.length; i++) {
        schemes['series-' + i] = { bg: panel, text: ink, accent: palette[series[i]] || ink };
      }
      var colors = {};
      for (var key in compare.theme.colors) colors[key] = compare.theme.colors[key];
      colors.background = panel;
      colors.backgroundLight = panel;
      colors.text = ink;
      colors.textMuted = muted;
      colors.primary = palette[series[0]] || ink;
      colors.highlight = colors.primary;
      var out = {};
      for (var field in compare.theme) out[field] = compare.theme[field];
      out.colors = colors;
      out.colorSchemes = schemes;
      return out;
    }

    function clear() {
      for (var i = 0; i < mounted.length; i++) SquisqPlayer.unmount(mounted[i]);
      mounted = [];
      box.textContent = '';
    }

    function line(className, text) {
      var p = document.createElement('p');
      p.className = className;
      p.textContent = text;
      box.appendChild(p);
      return p;
    }

    /* Which task set to chart while the models run down the side. */
    function picker(result) {
      var wrap = document.createElement('label');
      wrap.className = 'hb-compare-field';
      var caption = document.createElement('span');
      caption.className = 'hb-scorecard-field-label';
      caption.textContent = 'Task set';
      var select = document.createElement('select');
      select.className = 'hb-scorecard-select';
      for (var i = 0; i < result.sets.length; i++) {
        select.appendChild(new Option(setLabel(result.sets[i]), result.sets[i]));
      }
      select.value = result.focus;
      select.addEventListener('change', function () {
        focus = select.value;
        drawn = '';
        draw(latest);
      });
      wrap.appendChild(caption);
      wrap.appendChild(select);
      return wrap;
    }

    function figure(chart, dark) {
      var fig = document.createElement('figure');
      fig.className = 'hb-compare-chart';
      var caption = document.createElement('figcaption');
      caption.className = 'hb-compare-title';
      // One column of bars draws no legend, so the caption names what it holds.
      var only = chart.only ? setLabel(chart.only) : '';
      caption.textContent = chart.title + (only ? ' \\u00b7 ' + only : '');
      var unit = document.createElement('span');
      unit.className = 'hb-compare-unit';
      unit.textContent = chart.caption;
      caption.appendChild(unit);
      var canvas = document.createElement('div');
      canvas.className = 'hb-compare-canvas';
      canvas.setAttribute('role', 'img');
      canvas.setAttribute(
        'aria-label',
        (chart.only === COMPARE_ALL
          ? chart.title + ' across all task sets, one bar per model'
          : only
            ? chart.title + ' in ' + only + ', one bar per model'
            : chart.title + ' in each task set, one bar per model') +
          '; the table above has every value.'
      );
      canvas.style.aspectRatio = '1 / ' + chart.ratio.toFixed(3);
      fig.appendChild(caption);
      fig.appendChild(canvas);
      box.appendChild(fig);
      var doc = {};
      for (var field in frame) doc[field] = frame[field];
      doc.blocks = [{
        id: 'compare-' + chart.key,
        template: 'barChart',
        startTime: 0,
        duration: 1,
        audioSegment: 0,
        templateData: {
          headers: chart.headers,
          rows: chart.rows,
          labelColumn: chart.headers[0],
          valueColumns: chart.headers.slice(1),
          showValues: true,
          showLegend: chart.series.length > 1,
          unit: chart.unit
        }
      }];
      SquisqPlayer.mount(canvas, doc, {
        mode: 'dashboard',
        autoPlay: false,
        globalKeyboardShortcuts: false,
        theme: theme(chart.series, dark),
        dashboard: { layout: 'auto', title: false, style: 'basic' }
      });
      mounted.push(canvas);
    }

    function draw(rows) {
      latest = rows;
      var entries = [];
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        if (row.keep && row.values) {
          entries.push({ round: row.facets ? row.facets[0] : row.group, values: row.values });
        }
      }
      var result = compareCharts(entries, compare.suites, rosters, focus);
      var dark = !!(darkQuery && darkQuery.matches);
      var key = JSON.stringify(result) + (dark ? ' dark' : '');
      // A filter keystroke that leaves the same rows in view redraws nothing.
      if (key === drawn) return;
      drawn = key;
      clear();
      box.hidden = !result || result.charts.length === 0;
      if (box.hidden) return;
      var head = document.createElement('div');
      head.className = 'hb-compare-head';
      box.appendChild(head);
      var lead = line(
        'hb-compare-lead',
        'Comparing ' + result.models + ' models from ' + roundTitle(result.round) + '.' +
          (result.rounds > 1
            ? ' A chart holds one round, so these are the newest in view; pick another under Test round to chart it.'
            : '') +
          (result.sideBySide
            ? ''
            : ' Colors can tell ' + COMPARE_COLORS + ' models apart, so these run down the side' +
              (result.sets.length > 1 ? ', all task sets together or one at a time' : '') +
              '; narrow Model class or Model above to see them side by side.')
      );
      head.appendChild(lead);
      if (!result.sideBySide && result.sets.length > 1) head.appendChild(picker(result));
      for (var c = 0; c < result.charts.length; c++) figure(result.charts[c], dark);
      var held = result.withheld;
      if (held > 0) {
        line(
          'hb-compare-note',
          (result.focus === COMPARE_ALL
            ? held + (held === 1 ? ' model' : ' models') + ' had jobs run fewer than three times, so '
            : held + (held === 1 ? ' result' : ' results') + ' ran fewer than three times, so ') +
            (held === 1 ? 'its pass count stays' : 'their pass counts stay') +
            ' in the table and out of the chart.'
        );
      }
    }

    return { draw: draw };
  }

  function start() {
    var hosts = document.querySelectorAll('[' + ATTR + ']');
    for (var i = 0; i < hosts.length; i++) setup(hosts[i]);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
`;
