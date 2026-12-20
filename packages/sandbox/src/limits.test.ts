import { describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS, LIMIT_CEILINGS, resolveLimits } from './limits.js';

describe('resolveLimits', () => {
  it('gives the defaults when none are asked for', () => {
    expect(resolveLimits(undefined)).toEqual({ ok: true, limits: DEFAULT_LIMITS });
  });

  it('takes a limit up to its ceiling', () => {
    const result = resolveLimits({ wallMs: LIMIT_CEILINGS.wallMs, memoryBytes: 1024 });
    expect(result).toEqual({
      ok: true,
      limits: { ...DEFAULT_LIMITS, wallMs: LIMIT_CEILINGS.wallMs, memoryBytes: 1024 },
    });
  });

  it.each([
    [{ wallMs: LIMIT_CEILINGS.wallMs + 1 }],
    [{ cpuMs: 0 }],
    [{ stdoutBytes: -1 }],
    [{ writeBytes: 1.5 }],
    [{ memoryBytes: Number.NaN }],
    [{ disk: 1 } as never],
  ])('refuses %j', (limits) => {
    expect(resolveLimits(limits).ok).toBe(false);
  });
});
