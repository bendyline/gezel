import { describe, expect, it } from 'vitest';
import { commandFailureHint, commandResultIsError } from './command-result.js';

describe('commandResultIsError', () => {
  it('marks a failed command as an MCP error', () => {
    expect(commandResultIsError({ ok: false })).toBe(true);
  });

  it('marks a timed-out command as an MCP error', () => {
    expect(commandResultIsError({ ok: false })).toBe(true);
  });

  it('does not turn a pending approval into an execution error', () => {
    expect(commandResultIsError({ ok: false, approvalPending: true })).toBe(false);
  });

  it('does not mark a successful command as an error', () => {
    expect(commandResultIsError({ ok: true })).toBe(false);
  });
});

describe('commandFailureHint', () => {
  const stderr =
    'Error [ERR_UNKNOWN_BUILTIN_MODULE]: No such built-in module: node:sqlite\n    at ModuleLoader.builtinStrategy';

  it('says SQLite is switched off when the sandbox hides it', () => {
    expect(commandFailureHint({ ok: false, stderr })).toContain('switched off');
  });

  it('adds nothing to other failures or to a script that succeeded', () => {
    expect(commandFailureHint({ ok: false, stderr: 'TypeError: x is not a function' })).toBeNull();
    expect(commandFailureHint({ ok: true, stderr })).toBeNull();
  });
});
