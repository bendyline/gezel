import { describe, expect, it } from 'vitest';
import { parseEventTypeFilter } from './event-type-filter.js';

describe('parseEventTypeFilter', () => {
  it('reads a comma-separated list of event types', () => {
    expect(parseEventTypeFilter('done, user_message,error')).toEqual(
      new Set(['done', 'user_message', 'error']),
    );
  });

  it('means no filter when nothing usable was given', () => {
    expect(parseEventTypeFilter(undefined)).toBeNull();
    expect(parseEventTypeFilter(null)).toBeNull();
    expect(parseEventTypeFilter('')).toBeNull();
    expect(parseEventTypeFilter(' , ,')).toBeNull();
    expect(parseEventTypeFilter('Done,<script>,1x')).toBeNull();
  });

  it('ignores malformed entries and caps the list', () => {
    expect(parseEventTypeFilter('done,DROP TABLE,error')).toEqual(new Set(['done', 'error']));
    const many = Array.from({ length: 100 }, (_, i) => `type_${i}`).join(',');
    expect(parseEventTypeFilter(many)?.size).toBe(64);
  });
});
