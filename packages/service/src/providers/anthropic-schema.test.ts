import { describe, expect, it } from 'vitest';
import { anthropicOutputSchema, anthropicStructuredOutput } from './anthropic-schema.js';

describe('anthropicOutputSchema', () => {
  it('keeps what Claude enforces and tells it the rest', () => {
    const schema = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: {
        verdict: { type: 'string', enum: ['real', 'handled'], description: 'What it is.' },
        concerns: {
          type: 'array',
          maxItems: 10,
          items: {
            type: 'object',
            properties: { line: { type: 'integer', minimum: 1 } },
            required: ['line'],
            additionalProperties: false,
          },
        },
        when: { type: 'string', format: 'date-time' },
        either: { oneOf: [{ type: 'string', maxLength: 5 }, { type: 'null' }] },
      },
      required: ['verdict', 'concerns'],
    };
    const before = structuredClone(schema);
    expect(anthropicOutputSchema(schema)).toEqual({
      type: 'object',
      properties: {
        verdict: { type: 'string', enum: ['real', 'handled'], description: 'What it is.' },
        concerns: {
          type: 'array',
          description: '{maxItems: 10}',
          items: {
            type: 'object',
            properties: { line: { type: 'integer', description: '{minimum: 1}' } },
            required: ['line'],
            additionalProperties: false,
          },
        },
        when: { type: 'string', format: 'date-time' },
        either: { anyOf: [{ type: 'string', description: '{maxLength: 5}' }, { type: 'null' }] },
      },
      required: ['verdict', 'concerns'],
      additionalProperties: false,
    });
    expect(schema).toEqual(before);
  });

  it.each([
    ['a map', { type: 'object', additionalProperties: { type: 'string' } }],
    ['an object without listed keys', { type: 'object' }],
    ['a map inside a list', { type: 'array', items: { type: 'object' } }],
    ['something that is no schema', 'string'],
  ])('refuses %s, which Claude would answer with {}', (_what, schema) => {
    expect(anthropicOutputSchema(schema)).toBeNull();
  });

  it.each([
    ['claude-opus-5-6', true],
    ['claude-sonnet-5', true],
    ['claude-fable-5-2', true],
    ['claude-haiku-4-5-20251001', true],
    ['claude-opus-4-5-20251101', true],
    ['claude-sonnet-4-6', true],
    ['claude-sonnet-4-5', false],
    ['claude-3-5-sonnet-20241022', false],
    ['claude-opus-6', false],
  ])('%s holds a reply to a schema: %s', (model, supported) => {
    expect(anthropicStructuredOutput(model)).toBe(supported);
  });
});
