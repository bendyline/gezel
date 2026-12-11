import { ChatEventEnvelopeSchema, MlxRuntimeStatusSchema } from '@bendyline/gezel/schemas';
import { describe, expect, it } from 'vitest';
import {
  type SseParser,
  loadWireSchemas,
  resolveSchemaSource,
  wireSchema,
} from './lazy-schemas.js';

describe('loadWireSchemas', () => {
  it('loads the schemas once and shares the load', () => {
    expect(loadWireSchemas()).toBe(loadWireSchemas());
  });

  it('resolves every schema it names, so a rename in core cannot leave one undefined', async () => {
    const schemas = await loadWireSchemas();
    const entries = Object.entries(schemas);
    expect(entries.length).toBeGreaterThan(0);
    for (const [name, schema] of entries) {
      expect(typeof schema?.safeParse, name).toBe('function');
    }
  });
});

describe('wireSchema', () => {
  it("hands back core's own schema object", async () => {
    await expect(wireSchema((s) => s.ChatEventEnvelopeSchema)()).resolves.toBe(
      ChatEventEnvelopeSchema,
    );
    await expect(wireSchema((s) => s.MlxRuntimeStatusSchema)()).resolves.toBe(
      MlxRuntimeStatusSchema,
    );
  });
});

describe('resolveSchemaSource', () => {
  const parser: SseParser<string> = {
    safeParse: (json) =>
      typeof json === 'string'
        ? { success: true, data: json }
        : { success: false, error: { issues: [{ path: [], message: 'not a string' }] } },
  };

  it('returns a parser it is given as is', async () => {
    await expect(resolveSchemaSource(parser)).resolves.toBe(parser);
  });

  it('calls a loader and returns what it loads', async () => {
    let calls = 0;
    const loader = async () => {
      calls += 1;
      return parser;
    };
    await expect(resolveSchemaSource(loader)).resolves.toBe(parser);
    expect(calls).toBe(1);
  });
});
