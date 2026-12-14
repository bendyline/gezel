import { describe, expect, it } from 'vitest';
import { staleModelWarning } from './stale-model-warning.js';

const base = {
  updateAvailable: true,
  sharedCopy: false,
  name: 'Qwen 3.8 (27B, Q4)',
  catalogId: 'qwen3.8-27b-q4',
  section: 'llamaCpp' as const,
};

describe('staleModelWarning', () => {
  it('names the model for people and carries its id for clients', () => {
    expect(staleModelWarning(base)).toEqual({
      type: 'warning',
      message:
        'A newer version of Qwen 3.8 (27B, Q4) is available. You can download it in Settings.',
      action: { kind: 'settings', section: 'llamaCpp', modelId: 'qwen3.8-27b-q4' },
    });
  });

  it('says nothing about a copy another Gezel home shares, or one that is current', () => {
    expect(staleModelWarning({ ...base, sharedCopy: true })).toBeNull();
    expect(staleModelWarning({ ...base, updateAvailable: false })).toBeNull();
  });
});
