import { describe, expect, it } from 'vitest';
import { fitsOpenAIStrictMode } from './openai-strict-schema.js';

const object = (properties: Record<string, unknown>, extra: object = {}) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
  ...extra,
});

describe('fitsOpenAIStrictMode', () => {
  it('takes a closed object whose properties are all required', () => {
    const line = { type: 'integer', minimum: 1, maximum: 9 };
    const nested = object({ kind: { type: 'string', enum: ['a', 'b'] }, line });
    expect(
      fitsOpenAIStrictMode(object({ list: { type: 'array', maxItems: 10, items: nested } })),
    ).toBe(true);
  });

  it.each([
    ['no object at the root', { type: 'array', items: { type: 'string' } }],
    ['an optional property', object({ a: { type: 'string' } }, { required: [] })],
    ['an open object', object({ a: { type: 'string' } }, { additionalProperties: true })],
    ['an open object inside', object({ a: { type: 'object', properties: {} } })],
    ['a keyword strict mode refuses', object({ a: { type: 'string', default: 'x' } })],
    ['oneOf', object({ a: { oneOf: [{ type: 'string' }] } })],
    ['a format it does not know', object({ a: { type: 'string', format: 'uri' } })],
    ['no schema at all', null],
  ])('leaves out %s', (_what, schema) => {
    expect(fitsOpenAIStrictMode(schema)).toBe(false);
  });
});
