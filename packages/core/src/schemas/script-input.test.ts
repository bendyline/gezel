import { describe, expect, it } from 'vitest';
import { ScriptInputError, validateScriptInput } from './script-input.js';
import type { ScriptMeta } from './script.js';

function meta(inputs: NonNullable<ScriptMeta['inputs']>): ScriptMeta {
  return { name: 's', description: 'ten chars.', inputs };
}

describe('validateScriptInput', () => {
  it('applies defaults when the field is omitted', () => {
    const out = validateScriptInput(
      meta({ x: { type: 'string', description: 'x', default: 'hi' } }),
      {},
    );
    expect(out).toEqual({ x: 'hi' });
  });

  it('throws when a required field is missing', () => {
    expect(() =>
      validateScriptInput(
        meta({ base: { type: 'string', description: 'base', required: true } }),
        {},
      ),
    ).toThrow(ScriptInputError);
  });

  it('rejects unknown input keys', () => {
    expect(() =>
      validateScriptInput(meta({ x: { type: 'string', description: 'x' } }), { y: 'nope' }),
    ).toThrow(/unknown input/);
  });

  it('names the declared inputs when it rejects an unknown one', () => {
    expect(() =>
      validateScriptInput(
        meta({
          path: { type: 'string', description: 'path', required: true },
          strict: { type: 'boolean', description: 'strict' },
        }),
        { reportPath: 'out/report.json' },
      ),
    ).toThrow(
      'unknown input "reportPath"; this script takes: path (string, required), strict (boolean)',
    );
    expect(() => validateScriptInput(meta({}), { reportPath: 'x' })).toThrow(
      /this script takes no inputs/,
    );
  });

  it('validates string pattern', () => {
    const valid = validateScriptInput(
      meta({
        base: { type: 'string', description: 'base', required: true, pattern: '^[A-Z]{3}$' },
      }),
      { base: 'USD' },
    );
    expect(valid.base).toBe('USD');
    expect(() =>
      validateScriptInput(
        meta({
          base: { type: 'string', description: 'base', required: true, pattern: '^[A-Z]{3}$' },
        }),
        { base: 'usd' },
      ),
    ).toThrow(/does not match pattern/);
  });

  it('validates number bounds and integer flag', () => {
    const validator = meta({
      n: { type: 'number', description: 'n', required: true, min: 0, max: 10, integer: true },
    });
    expect(validateScriptInput(validator, { n: 5 })).toEqual({ n: 5 });
    expect(() => validateScriptInput(validator, { n: 5.5 })).toThrow(/integer/);
    expect(() => validateScriptInput(validator, { n: -1 })).toThrow(/>= 0/);
    expect(() => validateScriptInput(validator, { n: 11 })).toThrow(/<= 10/);
  });

  it('restricts choices to declared options', () => {
    const validator = meta({
      src: {
        type: 'choice',
        description: 'src',
        required: true,
        options: [{ value: 'a' }, { value: 'b' }],
      },
    });
    expect(validateScriptInput(validator, { src: 'a' })).toEqual({ src: 'a' });
    expect(() => validateScriptInput(validator, { src: 'c' })).toThrow(/one of/);
  });

  it('accepts json inputs as-is', () => {
    const validator = meta({
      cfg: { type: 'json', description: 'cfg', required: true },
    });
    const out = validateScriptInput(validator, { cfg: { rules: [1, 2, 3] } });
    expect(out.cfg).toEqual({ rules: [1, 2, 3] });
  });

  it('returns empty object when no inputs are declared', () => {
    const out = validateScriptInput({ name: 's', description: 'ten chars.' }, undefined);
    expect(out).toEqual({});
  });
});

// A step script ref's `"{{lowStockThreshold}}"` reaches the gate as "20":
// interpolation renders every launch param as text.
describe('validateScriptInput — interpolated craftbook params', () => {
  const typed = meta({
    lowStockThreshold: { type: 'number', description: 'threshold', integer: true, min: 0 },
    ratio: { type: 'number', description: 'ratio' },
    strict: { type: 'boolean', description: 'strict' },
    label: { type: 'string', description: 'label' },
  });

  it('reads the text of a number or boolean param as its value', () => {
    expect(
      validateScriptInput(
        typed,
        { lowStockThreshold: '20', ratio: '-0.25', strict: 'false', label: '42' },
        { interpolated: true },
      ),
    ).toEqual({ lowStockThreshold: 20, ratio: -0.25, strict: false, label: '42' });
  });

  it('still refuses text that is not one number or boolean, and the bounds still apply', () => {
    const run = (raw: Record<string, unknown>) =>
      validateScriptInput(typed, raw, { interpolated: true });
    expect(() => run({ lowStockThreshold: '20 units' })).toThrow(
      '"lowStockThreshold" must be a finite number, got string',
    );
    expect(() => run({ lowStockThreshold: '' })).toThrow(/must be a finite number/);
    expect(() => run({ lowStockThreshold: '2.5' })).toThrow('must be an integer');
    expect(() => run({ lowStockThreshold: '-1' })).toThrow('must be >= 0');
    expect(() => run({ strict: 'yes' })).toThrow('"strict" must be boolean, got string');
    expect(() => run({ strict: 'True' })).toThrow(/must be boolean/);
  });

  it('leaves values that did not come through interpolation alone', () => {
    expect(() => validateScriptInput(typed, { lowStockThreshold: '20' })).toThrow(
      '"lowStockThreshold" must be a finite number, got string',
    );
    expect(() => validateScriptInput(typed, { strict: 'true' })).toThrow(/must be boolean/);
  });
});
