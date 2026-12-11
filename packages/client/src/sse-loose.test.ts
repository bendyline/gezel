import { describe, expect, it } from 'vitest';
import { looseEnvelopeParser } from './sse-loose.js';

const envelope = (event: unknown) => ({
  sessionId: 's-1',
  gezelId: 'g-1',
  projectId: 'default',
  event,
});

describe('looseEnvelopeParser', () => {
  const parser = looseEnvelopeParser(new Set(['question_asked', 'task_settled']));

  it('passes an envelope of a wanted type through unchanged', () => {
    const json = envelope({ type: 'task_settled', extra: { kept: true } });
    const result = parser.safeParse(json);
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toBe(json);
  });

  it('skips other event types with no issues, which sse.ts reads as a quiet skip', () => {
    const result = parser.safeParse(envelope({ type: 'message_delta' }));
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues).toEqual([]);
  });

  it('reports an envelope that is not an object', () => {
    for (const json of [null, undefined, 'text', 3]) {
      const result = parser.safeParse(json);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues).toEqual([{ path: [], message: 'envelope is not an object' }]);
      }
    }
  });

  it('names the first id that is missing or not a string', () => {
    const missing = parser.safeParse({ ...envelope({ type: 'task_settled' }), gezelId: undefined });
    expect(missing.success).toBe(false);
    if (!missing.success) {
      expect(missing.error.issues).toEqual([
        { path: ['gezelId'], message: 'gezelId is not a string' },
      ]);
    }

    const numeric = parser.safeParse({ ...envelope({ type: 'task_settled' }), projectId: 7 });
    expect(numeric.success).toBe(false);
    if (!numeric.success) expect(numeric.error.issues[0]?.path).toEqual(['projectId']);
  });

  it('reports an event that is not an object or has no string type', () => {
    const noEvent = parser.safeParse(envelope('task_settled'));
    expect(noEvent.success).toBe(false);
    if (!noEvent.success) {
      expect(noEvent.error.issues).toEqual([
        { path: ['event'], message: 'event is not an object' },
      ]);
    }

    const noType = parser.safeParse(envelope({ type: 42 }));
    expect(noType.success).toBe(false);
    if (!noType.success) {
      expect(noType.error.issues).toEqual([
        { path: ['event'], message: 'event.type is not a string' },
      ]);
    }
  });
});
