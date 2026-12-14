import { describe, expect, it } from 'vitest';
import {
  hostsServiceInProcess,
  needsDebugSignalRelaunch,
  relaunchArgs,
} from './debug-signal-relaunch.js';

const knowsFlag = new Set(['--disable-sigusr1']);

function windowsProcess(overrides: Partial<Parameters<typeof needsDebugSignalRelaunch>[0]> = {}) {
  return {
    platform: 'win32' as NodeJS.Platform,
    argv: ['C:\\node.exe', 'C:\\npm\\gezel.js', 'run', 'hello'],
    execArgv: [],
    env: {},
    allowedNodeEnvironmentFlags: knowsFlag,
    ...overrides,
  };
}

describe('hostsServiceInProcess', () => {
  it('is true for the commands that can host the service in this process', () => {
    expect(hostsServiceInProcess(['run', 'hello'])).toBe(true);
    expect(hostsServiceInProcess(['doctor'])).toBe(true);
    expect(hostsServiceInProcess(['native', 'status'])).toBe(true);
    expect(hostsServiceInProcess(['native', 'list'])).toBe(true);
  });

  it('reads past root options, including the ones that take a value', () => {
    expect(hostsServiceInProcess(['--home', 'D:\\homes\\run', '--standalone', 'run', 'x'])).toBe(
      true,
    );
    expect(hostsServiceInProcess(['--download', 'run', '-'])).toBe(true);
    expect(hostsServiceInProcess(['--project', '--home', 'h', 'doctor'])).toBe(true);
    // An optional value takes the next word, as commander does.
    expect(hostsServiceInProcess(['--project', 'run', 'status'])).toBe(false);
  });

  it('is false for everything else', () => {
    expect(hostsServiceInProcess([])).toBe(false);
    expect(hostsServiceInProcess(['--version'])).toBe(false);
    expect(hostsServiceInProcess(['status'])).toBe(false);
    expect(hostsServiceInProcess(['model', 'list'])).toBe(false);
    expect(hostsServiceInProcess(['native', 'install'])).toBe(false);
    expect(hostsServiceInProcess(['--', 'run'])).toBe(false);
  });
});

describe('needsDebugSignalRelaunch', () => {
  it('relaunches a Windows `gezel run` started without the flag', () => {
    expect(needsDebugSignalRelaunch(windowsProcess())).toBe(true);
  });

  it('leaves commands that never host the service alone: a second Node is not free', () => {
    expect(
      needsDebugSignalRelaunch(windowsProcess({ argv: ['node', 'gezel.js', '--version'] })),
    ).toBe(false);
  });

  it('leaves macOS and Linux alone: the service blocks SIGUSR1 there', () => {
    expect(needsDebugSignalRelaunch(windowsProcess({ platform: 'linux' }))).toBe(false);
    expect(needsDebugSignalRelaunch(windowsProcess({ platform: 'darwin' }))).toBe(false);
  });

  it('does nothing when the flag is already on the command line or in NODE_OPTIONS', () => {
    expect(needsDebugSignalRelaunch(windowsProcess({ execArgv: ['--disable-sigusr1'] }))).toBe(
      false,
    );
    expect(
      needsDebugSignalRelaunch(
        windowsProcess({ env: { NODE_OPTIONS: '--max-old-space-size=4096 --disable-sigusr1' } }),
      ),
    ).toBe(false);
  });

  it('never relaunches twice, and never under a deliberate debugger', () => {
    expect(
      needsDebugSignalRelaunch(windowsProcess({ env: { GEZEL_CLI_DEBUG_SIGNAL_RELAUNCH: '1' } })),
    ).toBe(false);
    expect(needsDebugSignalRelaunch(windowsProcess({ execArgv: ['--inspect=9230'] }))).toBe(false);
  });

  it('does nothing on a Node that does not know the flag', () => {
    expect(
      needsDebugSignalRelaunch(windowsProcess({ allowedNodeEnvironmentFlags: new Set() })),
    ).toBe(false);
  });
});

describe('relaunchArgs', () => {
  it('puts the flag first and keeps the script, its arguments and Node options', () => {
    expect(
      relaunchArgs({
        execArgv: ['--max-old-space-size=4096'],
        argv: ['C:\\node.exe', 'C:\\npm\\gezel.js', 'run', '-'],
      }),
    ).toEqual(['--disable-sigusr1', '--max-old-space-size=4096', 'C:\\npm\\gezel.js', 'run', '-']);
  });
});
