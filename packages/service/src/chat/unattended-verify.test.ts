import { describe, expect, it } from 'vitest';
import { UNATTENDED_VERIFY_NUDGE, shouldVerifyUnattendedSend } from './unattended-verify.js';

const base = {
  unattended: true,
  taskRef: undefined,
  cancelled: false,
  behaviorOn: true,
  alreadyVerified: false,
  toolCalls: [{ name: 'write_file', success: true }],
};

describe('the check before an unattended send ends', () => {
  it('asks once, after the send made or ran something', () => {
    expect(shouldVerifyUnattendedSend(base)).toBe(true);
    expect(
      shouldVerifyUnattendedSend({ ...base, toolCalls: [{ name: 'run_command', success: true }] }),
    ).toBe(true);
    expect(shouldVerifyUnattendedSend({ ...base, alreadyVerified: true })).toBe(false);
  });

  it('leaves alone a send that only read, or whose writes all failed', () => {
    expect(
      shouldVerifyUnattendedSend({
        ...base,
        toolCalls: [
          { name: 'read_file', success: true },
          { name: 'list_dir', success: true },
        ],
      }),
    ).toBe(false);
    expect(
      shouldVerifyUnattendedSend({ ...base, toolCalls: [{ name: 'write_file', success: false }] }),
    ).toBe(false);
  });

  it('never asks a watched session, a task step, a cancelled turn, or without the behavior', () => {
    expect(shouldVerifyUnattendedSend({ ...base, unattended: false })).toBe(false);
    expect(shouldVerifyUnattendedSend({ ...base, taskRef: 'p/3' })).toBe(false);
    expect(shouldVerifyUnattendedSend({ ...base, cancelled: true })).toBe(false);
    expect(shouldVerifyUnattendedSend({ ...base, behaviorOn: false })).toBe(false);
  });

  it('names no tool, so no roster can strip a line of it', () => {
    expect(UNATTENDED_VERIFY_NUDGE).not.toMatch(/`[a-z_]+`/);
    expect(UNATTENDED_VERIFY_NUDGE.split('\n').length).toBeGreaterThan(3);
  });
});
