import { describe, expect, it } from 'vitest';
import {
  applyAutostartRuntimeArguments,
  applyAutostartSharedAssets,
  isAutostartLaunch,
} from './runtime-args.js';

describe('isAutostartLaunch', () => {
  it('recognizes the LaunchAgent / systemd marker and the Windows task argument', () => {
    expect(isAutostartLaunch([], { GEZEL_AUTOSTART: '1' })).toBe(true);
    expect(isAutostartLaunch(['--gezel-autostart-home=C:\\Users\\Test\\.gezel'], {})).toBe(true);
  });

  it('treats an ordinary launch as not autostarted', () => {
    expect(isAutostartLaunch([], {})).toBe(false);
    expect(isAutostartLaunch([], { GEZEL_AUTOSTART: '0' })).toBe(false);
  });
});

describe('applyAutostartRuntimeArguments', () => {
  it('restores the pinned home supplied by Windows Task Scheduler', () => {
    const env: NodeJS.ProcessEnv = {};
    applyAutostartRuntimeArguments(['--gezel-autostart-home=C:\\Users\\Test User\\.gezel'], env);
    expect(env.GEZEL_HOME).toBe('C:\\Users\\Test User\\.gezel');
  });

  it('leaves ordinary foreground launches unchanged', () => {
    const env: NodeJS.ProcessEnv = { GEZEL_HOME: '/existing' };
    applyAutostartRuntimeArguments([], env);
    expect(env.GEZEL_HOME).toBe('/existing');
  });

  it('rejects missing and duplicate home values', () => {
    expect(() => applyAutostartRuntimeArguments(['--gezel-autostart-home='], {})).toThrow(
      /invalid/i,
    );
    expect(() =>
      applyAutostartRuntimeArguments(
        ['--gezel-autostart-home=C:\\one', '--gezel-autostart-home=C:\\two'],
        {},
      ),
    ).toThrow(/duplicate/i);
  });
});

describe('applyAutostartSharedAssets', () => {
  const machineAssets = () => '/Library/Application Support/Gezel/assets';

  it('gives an autostarted daemon the machine asset store the app would have', () => {
    const launchAgent: NodeJS.ProcessEnv = { GEZEL_AUTOSTART: '1' };
    applyAutostartSharedAssets([], launchAgent, machineAssets);
    expect(launchAgent.GEZEL_SHARED_ASSETS_DIR).toBe('/Library/Application Support/Gezel/assets');

    const logonTask: NodeJS.ProcessEnv = {};
    applyAutostartSharedAssets(
      ['--gezel-autostart-home=C:\\Users\\Test\\.gezel'],
      logonTask,
      () => 'C:\\ProgramData\\Gezel\\assets',
    );
    expect(logonTask.GEZEL_SHARED_ASSETS_DIR).toBe('C:\\ProgramData\\Gezel\\assets');
  });

  it('keeps a value already set, an opt-out, and every other launch as they are', () => {
    const preset: NodeJS.ProcessEnv = {
      GEZEL_AUTOSTART: '1',
      GEZEL_SHARED_ASSETS_DIR: '/operator',
    };
    applyAutostartSharedAssets([], preset, machineAssets);
    expect(preset.GEZEL_SHARED_ASSETS_DIR).toBe('/operator');

    const optedOut: NodeJS.ProcessEnv = { GEZEL_AUTOSTART: '1', GEZEL_DISABLE_MACHINE_SHARED: '1' };
    applyAutostartSharedAssets([], optedOut, machineAssets);
    expect(optedOut.GEZEL_SHARED_ASSETS_DIR).toBeUndefined();

    const foreground: NodeJS.ProcessEnv = {};
    applyAutostartSharedAssets([], foreground, machineAssets);
    expect(foreground.GEZEL_SHARED_ASSETS_DIR).toBeUndefined();

    const noMachineStore: NodeJS.ProcessEnv = { GEZEL_AUTOSTART: '1' };
    applyAutostartSharedAssets([], noMachineStore, () => null);
    expect(noMachineStore.GEZEL_SHARED_ASSETS_DIR).toBeUndefined();
  });
});
