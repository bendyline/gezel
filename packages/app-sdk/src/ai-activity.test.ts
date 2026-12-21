import { describe, expect, it, vi } from 'vitest';
import { readAiActivity } from './ai-activity.js';

const measured = vi.hoisted(() => vi.fn());
vi.mock('@bendyline/gezel-inference/internal/system/idle-memory', () => ({
  readUnhostedMemory: measured,
}));

const memory = { kind: 'vram', aiBytes: 0, approximate: false, otherBytes: 9, totalBytes: 24 };

describe('readAiActivity', () => {
  it('asks the host that runs, and measures nothing itself', async () => {
    const activity = { models: [], memory: null };
    const app = { activity: vi.fn(async () => activity) };
    await expect(readAiActivity(app)).resolves.toBe(activity);
    app.activity.mockResolvedValue(null as never);
    await expect(readAiActivity(app)).resolves.toBeNull();
    expect(measured).not.toHaveBeenCalled();
  });

  it('says what others use while there is no host', async () => {
    measured.mockResolvedValue(memory);
    await expect(readAiActivity(null)).resolves.toEqual({ models: [], memory });
  });

  it('is only without memory when that cannot be measured', async () => {
    measured.mockRejectedValue(new Error('no such tool'));
    await expect(readAiActivity(undefined)).resolves.toEqual({ models: [], memory: null });
  });
});
