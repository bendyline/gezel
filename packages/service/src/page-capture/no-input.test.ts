import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The capture browser never sends input to a page: no pointer, no keys, no
 * form filling, no synthetic events. That is what makes "visit a page" a read.
 * This test fails the build if any of those APIs appears in any file of
 * page-capture/ (comments are ignored). Acting on a page lives in page-act/,
 * under its own rules below (ADR 0037).
 */
const FILES = readdirSync(new URL('.', import.meta.url)).filter(
  (name) => name.endsWith('.ts') && !name.endsWith('.test.ts'),
);
const FORBIDDEN = [
  /\.click\s*\(/,
  /\.dblclick\s*\(/,
  /\.fill\s*\(/,
  /\.type\s*\(/,
  /\.press\s*\(/,
  /\.tap\s*\(/,
  /\.check\s*\(/,
  /\.uncheck\s*\(/,
  /\.hover\s*\(/,
  /\.selectOption\s*\(/,
  /\.setInputFiles\s*\(/,
  /\.dispatchEvent\s*\(/,
  /\.submit\s*\(/,
  /\.focus\s*\(/,
  /\bkeyboard\b/,
  /\bmouse\b/,
  /\btouchscreen\b/,
  /Input\.dispatch/,
];

/**
 * The acting worker drives a page, but only through its fixed commands: it
 * runs no script a model could have written, plants or answers nothing on the
 * page's behalf, and attaches no files.
 */
const ACT_WORKER_FORBIDDEN = [
  /\.evaluate\s*\(/,
  /\.evaluateHandle\s*\(/,
  /addInitScript/,
  /exposeFunction/,
  /exposeBinding/,
  /\.fulfill\s*\(/,
  /\.setInputFiles\s*\(/,
  /\.addCookies\s*\(/,
  /\.cookies\s*\(/,
  /Runtime\.evaluate/,
];

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

describe('page capture sends no input', () => {
  it('scans the capture worker and everything beside it', () => {
    expect(FILES).toEqual(expect.arrayContaining(['capture-worker.ts', 'extract-page.ts']));
  });
  for (const file of FILES) {
    it(`${file} uses no pointer, key or form API`, () => {
      const source = stripComments(readFileSync(new URL(`./${file}`, import.meta.url), 'utf8'));
      for (const pattern of FORBIDDEN)
        expect(source, `${file} matches ${pattern}`).not.toMatch(pattern);
    });
  }
});

describe('the acting worker drives a page only through its commands', () => {
  it('runs no page script, sets no cookies and attaches no files', () => {
    const source = stripComments(
      readFileSync(new URL('../page-act/act-worker.ts', import.meta.url), 'utf8'),
    );
    for (const pattern of ACT_WORKER_FORBIDDEN)
      expect(source, `act-worker.ts matches ${pattern}`).not.toMatch(pattern);
  });
});
