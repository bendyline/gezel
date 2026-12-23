import { computedText } from '@bendyline/gezel';
import { describe, expect, it } from 'vitest';
import { calculationEvidence } from './calculation-evidence.js';

function result(output: string, filesRead: string[] = []): string {
  return computedText('calculate', { ok: true, output, filesRead, notes: [] });
}

describe('calculationEvidence', () => {
  it('counts a total worked out from a project file', () => {
    const text = result('48200', ['data/oct.csv']);
    const code = "readCsv('data/oct.csv').reduce((sum, row) => sum + row.amount, 0)";
    expect(calculationEvidence({ code }, text, [])).toBe(text);
  });

  it('counts a sum of numbers the session was already shown', () => {
    const text = result('9300');
    const known = ['Paris sold 5,200 and Lyon sold 4100.'];
    expect(calculationEvidence({ code: '[5200,4100].reduce((a, b) => a + b)' }, text, known)).toBe(
      text,
    );
    expect(calculationEvidence({ code: "Number('5,200'.replace(',', ''))" }, text, known)).toBe(
      text,
    );
  });

  it('does not count a sum of numbers the model typed in itself', () => {
    expect(calculationEvidence({ code: '5200 + 4100' }, result('9300'), [])).toBeNull();
    expect(calculationEvidence({ code: "console.log('48,200')" }, result('48,200'), [])).toBeNull();
  });

  it('lets a rate, a row limit or a unit conversion into a sum of known numbers', () => {
    const known = ['The invoice is 4200.'];
    for (const code of ['4200 * 0.21', '4200 / 365', 'Math.round(4200 * 1000) / 1000']) {
      expect(calculationEvidence({ code }, result('882'), known), code).toBe(result('882'));
    }
  });

  it('takes a typed number out of a result that also read a file', () => {
    const code = "console.log('Target 60,000'); readCsv('oct.csv').length";
    const counts = calculationEvidence({ code }, result('Target 60,000\n412', ['oct.csv']), []);
    expect(counts).toContain('412');
    expect(counts).not.toContain('60,000');
  });

  it('does not count rows typed into a query', () => {
    const text = result('total\n9300', ['db/schema.sql']);
    const sql = 'INSERT INTO sales VALUES (5200), (4100); SELECT sum(amount) AS total FROM sales';
    expect(calculationEvidence({ sql }, text, [])).toBeNull();
    expect(calculationEvidence({ sql: 'SELECT sum(amount) FROM sales' }, text, [])).toBe(text);
  });
});
