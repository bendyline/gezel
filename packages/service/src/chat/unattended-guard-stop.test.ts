import { describe, expect, it } from 'vitest';
import {
  UNATTENDED_CUT_OFF_NUDGE,
  UNATTENDED_CUT_OFF_RECOVERIES,
  UNATTENDED_GUARD_STOP_RECOVERIES,
  buildUnattendedCutOffWarning,
  buildUnattendedGuardStopNudge,
  buildUnattendedGuardStopWarning,
  guardStopOf,
} from './unattended-guard-stop.js';

describe('unattended guard stops', () => {
  it('tells the person what happened and that the run goes on, not to send again', () => {
    const warning = buildUnattendedGuardStopWarning(
      'The model got stuck repeating the same action without making progress, so the turn was stopped. Try sending your message again, or rephrase your request.',
      1,
    );
    expect(warning).toBe(
      `The model got stuck repeating the same action without making progress, so the turn was stopped. Gezel told the model why and let the run continue (1 of ${UNATTENDED_GUARD_STOP_RECOVERIES}).`,
    );
    expect(warning).not.toContain('Try sending');
  });

  it('keeps a file path in the first sentence whole', () => {
    expect(
      buildUnattendedGuardStopWarning(
        'The model kept gathering context without producing the expected file (`out/report.md`), so the turn was stopped. Try sending your message again.',
        2,
      ),
    ).toMatch(
      /^The model kept gathering context .*\(`out\/report\.md`\), so the turn was stopped\. Gezel told/,
    );
  });

  it('gives the model the reason one sentence per line, without the provider tag', () => {
    const nudge = buildUnattendedGuardStopNudge(
      '[llama.cpp] aborting — `write_file` was called 5 times. Stop re-writing. Validate it with `run_command`.',
    );
    expect(nudge.split('\n')).toEqual([
      'Continue working on the request. The runtime stopped your last step:',
      '`write_file` was called 5 times.',
      'Stop re-writing.',
      'Validate it with `run_command`.',
    ]);
  });

  it('reads a guard stop by its code', () => {
    const stop = Object.assign(new Error('for the model'), {
      code: 'turn-aborted',
      userMessage: 'for the person',
    });
    expect(guardStopOf(stop)).toEqual({ forModel: 'for the model', forPerson: 'for the person' });
    expect(guardStopOf(new Error('other'))).toBeNull();
  });

  it('asks a cut-off reply to go on, one sentence per line, naming no tool', () => {
    const lines = UNATTENDED_CUT_OFF_NUDGE.split('\n');
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(line).not.toContain('`');
    expect(buildUnattendedCutOffWarning(1)).toBe(
      `The model's reply was cut off at the length limit. Gezel asked it to go on (1 of ${UNATTENDED_CUT_OFF_RECOVERIES}).`,
    );
  });
});
