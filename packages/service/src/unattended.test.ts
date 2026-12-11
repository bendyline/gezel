import { describe, expect, it } from 'vitest';
import { UNATTENDED_SWITCHES, applyUnattendedProfile, isUnattendedDaemon } from './unattended.js';

describe('the unattended daemon profile', () => {
  it('does nothing unless GEZEL_UNATTENDED is on', () => {
    const env: NodeJS.ProcessEnv = {};
    expect(applyUnattendedProfile(env)).toEqual([]);
    expect(env).toEqual({});
    expect(isUnattendedDaemon({ GEZEL_UNATTENDED: '0' })).toBe(false);
    expect(isUnattendedDaemon({ GEZEL_UNATTENDED: 'true' })).toBe(true);
  });

  it('turns off memory reading, downloads and background indexing', () => {
    const env: NodeJS.ProcessEnv = { GEZEL_UNATTENDED: '1' };
    const set = applyUnattendedProfile(env);
    expect(set.sort()).toEqual(Object.keys(UNATTENDED_SWITCHES).sort());
    expect(env.GEZEL_SKIP_SYSTEM_BOOTSTRAP).toBe('1');
    expect(env.GEZEL_DISABLE_MEMORY_EXTRACTION).toBe('1');
    expect(env.GEZEL_DISABLE_EMBEDDINGS).toBe('1');
    expect(env.GEZEL_DISABLE_BACKGROUND_ENRICH).toBe('1');
  });

  it('leaves a switch the environment already set', () => {
    const env: NodeJS.ProcessEnv = { GEZEL_UNATTENDED: '1', GEZEL_DISABLE_EMBEDDINGS: '0' };
    expect(applyUnattendedProfile(env)).not.toContain('GEZEL_DISABLE_EMBEDDINGS');
    expect(env.GEZEL_DISABLE_EMBEDDINGS).toBe('0');
  });
});
