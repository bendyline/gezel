import { readFileSync } from 'node:fs';

/**
 * shopkit: 26 small helpers for a shop's reports, used by two unattended
 * scenarios. `unattended-long-write` asks for the whole module from
 * `SPEC.md` (a write of several hundred lines, past the reply caps small
 * engines use); `unattended-many-fixes` seeds the same module with one bug in
 * each function, so the run is a long turn of reading, editing and re-running
 * (the kind that outgrows a small window). One check script grades both.
 *
 * The reference modules, spec and check are real files in `unattended-kit/`,
 * read as text: none of them is loaded as code here.
 */

export const KIT_MODULES = ['money', 'numbers', 'text', 'time', 'data', 'cards'] as const;
export type KitModule = (typeof KIT_MODULES)[number];

function fixture(name: string): string {
  return readFileSync(new URL(`./unattended-kit/${name}`, import.meta.url), 'utf8').replace(
    /\r\n/g,
    '\n',
  );
}

export const KIT_SPEC = fixture('SPEC.md');

/** The check as `unattended-long-write` seeds it: loads `src/kit.js`. */
export const KIT_CHECK = fixture('check.js');

export const KIT_SOURCES = Object.fromEntries(
  KIT_MODULES.map((name) => [name, fixture(`${name}.js`)]),
) as Record<KitModule, string>;

const CHECK_LOADER = "const kit = require('./src/kit.js');";

/** The same check as `unattended-many-fixes` seeds it: `test/run.js` over `lib/`. */
export const KIT_TEST_RUNNER = KIT_CHECK.replace(
  CHECK_LOADER,
  `const kit = Object.assign({}, ...[${KIT_MODULES.map((name) => `'${name}'`).join(', ')}].map((name) => require('../lib/' + name + '.js')));`,
);

/** A `src/kit.js` that gathers the reference modules beside it (gate tests only). */
export const KIT_REFERENCE_INDEX = `module.exports = Object.assign({}, ${KIT_MODULES.map((name) => `require('./${name}.js')`).join(', ')});\n`;

export interface KitBug {
  module: KitModule;
  /** The function the check names when this bug is in place. */
  fn: string;
  correct: string;
  buggy: string;
}

/**
 * One bug per function, of the kinds a bad merge leaves: an off-by-one, a
 * flipped comparison, a lost line, a narrowed pattern. Each `correct` text
 * occurs exactly once in its module (the gate test holds every entry to it).
 */
export const KIT_BUGS: readonly KitBug[] = [
  {
    module: 'money',
    fn: 'formatMoney',
    correct: 'if (i > 0 && (digits.length - i) % 3 === 0) out += separator;',
    buggy: 'if (i > 0 && i % 3 === 0) out += separator;',
  },
  {
    module: 'money',
    fn: 'parseMoney',
    correct: "Number(fraction.padEnd(2, '0'))",
    buggy: 'Number(fraction || 0)',
  },
  {
    module: 'money',
    fn: 'splitBill',
    correct: '(i < extra ? 1 : 0)',
    buggy: '(i <= extra ? 1 : 0)',
  },
  {
    module: 'numbers',
    fn: 'ordinal',
    correct: 'lastTwo >= 11 && lastTwo <= 13',
    buggy: 'lastTwo >= 11 && lastTwo < 13',
  },
  {
    module: 'numbers',
    fn: 'formatPercent',
    correct: '(ratio * 100).toFixed(digits)',
    buggy: 'Math.round(ratio * 100).toFixed(digits)',
  },
  {
    module: 'numbers',
    fn: 'formatBytes',
    correct: 'while (value >= 1024 && unit',
    buggy: 'while (value > 1024 && unit',
  },
  {
    module: 'numbers',
    fn: 'romanize',
    correct: 'n < 1 || n > 3999',
    buggy: 'n < 1 || n >= 3999',
  },
  {
    module: 'numbers',
    fn: 'unromanize',
    correct: 'total += value < next ? -value : value;',
    buggy: 'total += value <= next ? -value : value;',
  },
  {
    module: 'numbers',
    fn: 'formatRange',
    correct: 'if (j - i >= 2) {',
    buggy: 'if (j - i >= 1) {',
  },
  {
    module: 'numbers',
    fn: 'parseRange',
    correct: 'n <= Number(span[2]);',
    buggy: 'n < Number(span[2]);',
  },
  {
    module: 'text',
    fn: 'pluralize',
    correct: '/[^aeiou]y$/i',
    buggy: '/y$/i',
  },
  {
    module: 'text',
    fn: 'titleCase',
    correct: 'i > 0 && i < words.length - 1 && SMALL_WORDS.has(lower)',
    buggy: 'i > 0 && SMALL_WORDS.has(lower)',
  },
  {
    module: 'text',
    fn: 'truncate',
    correct: 'let cut = text.slice(0, max - 1);',
    buggy: 'let cut = text.slice(0, max);',
  },
  {
    module: 'text',
    fn: 'wrap',
    correct: 'line.length + 1 + word.length <= width',
    buggy: 'line.length + 1 + word.length < width',
  },
  {
    module: 'text',
    fn: 'initials',
    correct: String.raw`.split(/[\s-]+/)`,
    buggy: String.raw`.split(/\s+/)`,
  },
  {
    module: 'text',
    fn: 'wordCount',
    correct: String.raw`.filter((token) => /[\p{L}\p{N}]/u.test(token))`,
    buggy: '.filter(Boolean)',
  },
  {
    module: 'text',
    fn: 'levenshtein',
    correct: 'const cost = a[i - 1] === b[j - 1] ? 0 : 1;',
    buggy: 'const cost = a[i] === b[j] ? 0 : 1;',
  },
  {
    module: 'text',
    fn: 'closestMatch',
    correct: 'if (distance < bestDistance) {',
    buggy: 'if (distance <= bestDistance) {',
  },
  {
    module: 'time',
    fn: 'formatDuration',
    correct: "const pad = (n) => String(n).padStart(2, '0');",
    buggy: 'const pad = (n) => String(n);',
  },
  {
    module: 'time',
    fn: 'parseDuration',
    correct: String.raw`if (!/^(\d+[dhms])+$/.test(s))`,
    buggy: String.raw`if (!/(\d+[dhms])+/.test(s))`,
  },
  {
    module: 'time',
    fn: 'formatDate',
    correct: '/YYYY|MMMM|MMM|MM|M|DD|D/g',
    buggy: '/YYYY|M|MM|MMM|MMMM|D|DD/g',
  },
  {
    module: 'data',
    fn: 'csvLine',
    correct: String.raw`/[",\n\r]|^\s|\s$/`,
    buggy: '/[",]/',
  },
  {
    module: 'data',
    fn: 'parseCsvLine',
    correct: "field += '\"';\n        i += 1;",
    buggy: "field += '\"';",
  },
  {
    module: 'data',
    fn: 'table',
    correct: "cells.join('  ').trimEnd()",
    buggy: "cells.join(' ').trimEnd()",
  },
  {
    module: 'cards',
    fn: 'luhn',
    correct: 'if (i % 2 === 1) {',
    buggy: 'if (i % 2 === 0) {',
  },
  {
    module: 'cards',
    fn: 'maskCard',
    correct: String.raw`const visible = String(number).replace(/[\s-]/g, '');`,
    buggy: String.raw`const visible = String(number).replace(/\s/g, '');`,
  },
];

/** The reference modules with the given bugs put in. */
export function kitWithBugs(bugs: readonly KitBug[] = KIT_BUGS): Record<KitModule, string> {
  const sources = { ...KIT_SOURCES };
  for (const bug of bugs) {
    const source = sources[bug.module];
    if (source.split(bug.correct).length !== 2) {
      throw new Error(
        `shopkit bug for ${bug.fn}: its text is not in ${bug.module}.js exactly once`,
      );
    }
    sources[bug.module] = source.replace(bug.correct, () => bug.buggy);
  }
  return sources;
}

/** How many checks the run left failing, from the check's last line. */
export function kitFailureSummary(output: string): string {
  const line = output
    .trim()
    .split('\n')
    .reverse()
    .find((l) => /checks failed/.test(l));
  return line?.trim() ?? output.trim().split('\n')[0] ?? '';
}
