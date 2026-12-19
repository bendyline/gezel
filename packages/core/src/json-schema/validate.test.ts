import { describe, expect, it } from 'vitest';

import { describeExpected, formatJsonSchemaViolations, validateJsonSchema } from './validate.js';

describe('validateJsonSchema', () => {
  const toolSchema = {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['create', 'update', 'delete'] },
      id: { type: 'string', minLength: 1, maxLength: 80 },
      count: { type: 'integer', minimum: 0, maximum: 10 },
      tags: { type: 'array', items: { type: 'string' }, maxItems: 3 },
      nested: {
        type: 'object',
        properties: { flag: { type: 'boolean' } },
        required: ['flag'],
      },
    },
    required: ['action'],
  };

  it('accepts a conforming value', () => {
    expect(
      validateJsonSchema(
        { action: 'create', id: 'a1', count: 3, tags: ['x'], nested: { flag: true } },
        toolSchema,
      ),
    ).toEqual([]);
  });

  it('reports missing required properties at the parent path', () => {
    const violations = validateJsonSchema({}, toolSchema);
    expect(violations).toEqual([
      {
        path: '',
        message: `missing required property 'action' (one of "create", "update", "delete")`,
      },
    ]);
  });

  it('reports type mismatches with paths and stops descending on them', () => {
    const violations = validateJsonSchema({ action: 'create', count: 'three' }, toolSchema);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.path).toBe('/count');
    expect(violations[0]?.message).toContain('expected integer');
  });

  it('enforces enum, bounds, array items, and nested required', () => {
    const violations = validateJsonSchema(
      {
        action: 'destroy',
        count: 11,
        tags: ['a', 'b', 'c', 'd'],
        nested: {},
      },
      toolSchema,
    );
    const paths = violations.map((v) => v.path).sort();
    expect(paths).toEqual(['/action', '/count', '/nested', '/tags']);
  });

  it('validates items element-wise', () => {
    const violations = validateJsonSchema({ action: 'create', tags: ['ok', 5] }, toolSchema);
    expect(violations).toEqual([
      { path: '/tags/1', message: expect.stringContaining('expected string') },
    ]);
  });

  it('rejects unexpected properties only when additionalProperties is false', () => {
    expect(validateJsonSchema({ action: 'create', extra: 1 }, toolSchema)).toEqual([]);
    const strict = { ...toolSchema, additionalProperties: false };
    expect(validateJsonSchema({ action: 'create', extra: 1 }, strict)).toEqual([
      { path: '', message: "unexpected property 'extra'" },
    ]);
  });

  it('supports const, pattern, and type arrays', () => {
    expect(validateJsonSchema('abc', { type: ['string', 'null'], pattern: '^a' })).toEqual([]);
    expect(validateJsonSchema(null, { type: ['string', 'null'] })).toEqual([]);
    expect(validateJsonSchema('xbc', { pattern: '^a' })).toHaveLength(1);
    expect(validateJsonSchema(2, { const: 1 })).toHaveLength(1);
  });

  it('ignores unknown keywords and malformed schema fragments (permissive)', () => {
    expect(validateJsonSchema({ a: 1 }, { type: 'object', anyOf: [{ type: 'string' }] })).toEqual(
      [],
    );
    expect(validateJsonSchema('x', { pattern: '[' })).toEqual([]);
    expect(validateJsonSchema('anything', 42)).toEqual([]);
    expect(validateJsonSchema('anything', null)).toEqual([]);
  });

  it('treats boolean schemas per spec', () => {
    expect(validateJsonSchema('x', true)).toEqual([]);
    expect(validateJsonSchema('x', false)).toHaveLength(1);
  });

  it('does not recurse forever on self-referential schemas', () => {
    const cyclic: Record<string, unknown> = { type: 'object' };
    cyclic.properties = { self: cyclic };
    const nested: Record<string, unknown> = { self: {} };
    (nested.self as Record<string, unknown>).self = nested;
    expect(() => validateJsonSchema(nested, cyclic)).not.toThrow();
  });

  it('formats violations compactly', () => {
    const text = formatJsonSchemaViolations([
      { path: '/a', message: 'expected string, got number' },
      { path: '', message: "missing required property 'b'" },
    ]);
    expect(text).toBe("/a: expected string, got number; missing required property 'b'");
  });
});

describe('naming what a schema expected', () => {
  // The Qualla media review's shapes that Gemma 4 26B got wrong (2026-12-18).
  const unit = {
    type: 'object',
    required: ['people', 'confidence', 'tags'],
    properties: {
      people: {
        type: 'object',
        required: ['present', 'evidence'],
        properties: { present: { enum: ['yes', 'no', 'uncertain'] }, evidence: { type: 'string' } },
      },
      confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
      tags: { type: 'array', items: { type: 'string', minLength: 3 } },
      score: { type: 'integer', minimum: 1, maximum: 10 },
      earliestYear: { type: ['integer', 'null'] },
    },
  };

  it('says what shape a missing property takes', () => {
    expect(validateJsonSchema({ confidence: 'high', tags: [] }, unit)).toEqual([
      {
        path: '',
        message: "missing required property 'people' (an object with present, evidence)",
      },
    ]);
  });

  it('lists the choices when an enum field has the wrong type', () => {
    expect(
      validateJsonSchema(
        { people: { present: 'no', evidence: 'x' }, confidence: { level: 'high' }, tags: [] },
        unit,
      ),
    ).toEqual([
      {
        path: '/confidence',
        message: 'expected string (one of "low", "medium", "high"), got object',
      },
    ]);
  });

  it('describes each kind of schema in a few words', () => {
    expect(describeExpected(unit.properties.tags)).toBe('an array of strings');
    expect(describeExpected(unit.properties.score)).toBe('a whole number from 1 to 10');
    expect(describeExpected(unit.properties.earliestYear)).toBe('a whole number or null');
    expect(describeExpected({ type: 'array', items: unit.properties.people })).toBe(
      'an array of objects with present, evidence',
    );
    expect(describeExpected({ const: true })).toBe('exactly true');
    expect(describeExpected({ description: 'no constraint' })).toBeNull();
  });
});
