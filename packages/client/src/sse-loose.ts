import type { ChatEventEnvelope } from '@bendyline/gezel/schemas';
import type { SseParser } from './lazy-schemas.js';

const ENVELOPE_IDS = ['sessionId', 'gezelId', 'projectId'] as const;

/**
 * A parser that checks an envelope's structure (its three ids and an event
 * whose `type` is one of `types`) instead of validating it against the full
 * schema. For a listener that wants a few event types and should not load
 * every wire schema to read them: Electron's main process
 * (docs/footprint.md). It reads only its own daemon, over the authenticated
 * loopback connection; the listener still treats each field it uses as
 * possibly missing. Events of other types are skipped quietly, so an older
 * daemon that ignores `?types=` costs a little parsing and nothing else.
 */
export function looseEnvelopeParser(types: ReadonlySet<string>): SseParser<ChatEventEnvelope> {
  const skipped = { success: false as const, error: { issues: [] } };
  return {
    safeParse(json: unknown) {
      if (!json || typeof json !== 'object') return invalid('envelope is not an object');
      const record = json as Record<string, unknown>;
      for (const key of ENVELOPE_IDS) {
        if (typeof record[key] !== 'string') return invalid(`${key} is not a string`, key);
      }
      const event = record.event;
      if (!event || typeof event !== 'object') return invalid('event is not an object', 'event');
      const type = (event as { type?: unknown }).type;
      if (typeof type !== 'string') return invalid('event.type is not a string', 'event');
      if (!types.has(type)) return skipped;
      return { success: true, data: json as ChatEventEnvelope };
    },
  };
}

function invalid(message: string, key?: string) {
  return { success: false as const, error: { issues: [{ path: key ? [key] : [], message }] } };
}
