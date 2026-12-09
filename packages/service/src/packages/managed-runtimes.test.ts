import { delimiter, dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  adoptPackagedPnpm,
  childNodeCommand,
  discoverManagedScriptRuntimes,
  ensureBundledNodeOnPath,
} from './managed-runtimes.js';

describe('discoverManagedScriptRuntimes', () => {
  it('restores both managed paths when Task Scheduler launched the bundled Node', () => {
    const env: NodeJS.ProcessEnv = {};
    discoverManagedScriptRuntimes('C:\\Users\\Tester\\.gezel', {
      platform: 'win32',
      execPath: 'C:\\Users\\Tester\\.gezel\\bin\\node.exe',
      env,
      exists: () => true,
    });
    expect(env.GEZEL_NODE_PATH).toBe('C:\\Users\\Tester\\.gezel\\bin\\node.exe');
    expect(env.GEZEL_PNPM_PATH).toBe('C:\\Users\\Tester\\.gezel\\bin\\pnpm-runtime\\bin\\pnpm.mjs');
  });

  it('does not trust a different Node executable or overwrite explicit runtime paths', () => {
    const env: NodeJS.ProcessEnv = {
      GEZEL_NODE_PATH: '/explicit/node',
      GEZEL_PNPM_PATH: '/explicit/pnpm',
    };
    discoverManagedScriptRuntimes('/home/tester/.gezel', {
      platform: 'linux',
      execPath: '/usr/bin/node',
      env,
      exists: () => true,
    });
    expect(env.GEZEL_NODE_PATH).toBe('/explicit/node');
    expect(env.GEZEL_PNPM_PATH).toBe('/explicit/pnpm');
  });
});

describe('ensureBundledNodeOnPath', () => {
  it('prepends the bundled Node directory once', () => {
    const nodePath = join('managed', 'bin', process.platform === 'win32' ? 'node.exe' : 'node');
    const nodeDir = dirname(nodePath);
    const env: NodeJS.ProcessEnv = {
      GEZEL_NODE_PATH: nodePath,
      PATH: join('system', 'bin'),
    };

    ensureBundledNodeOnPath({ env, exists: () => true });
    expect(env.PATH).toBe(`${nodeDir}${delimiter}${join('system', 'bin')}`);

    ensureBundledNodeOnPath({ env, exists: () => true });
    expect(env.PATH).toBe(`${nodeDir}${delimiter}${join('system', 'bin')}`);
  });

  it('leaves PATH alone when the configured Node does not exist', () => {
    const env: NodeJS.ProcessEnv = {
      GEZEL_NODE_PATH: join('missing', 'bin', 'node'),
      PATH: join('system', 'bin'),
    };
    ensureBundledNodeOnPath({ env, exists: () => false });
    expect(env.PATH).toBe(join('system', 'bin'));
  });
});

describe('adoptPackagedPnpm', () => {
  const packageJson = join('/lib', 'node_modules', 'pnpm', 'package.json');
  const entry = join('/lib', 'node_modules', 'pnpm', 'bin', 'pnpm.mjs');

  it("adopts the CLI's pinned pnpm when no launcher chose one", () => {
    // npm installs of the CLI have no supervisor to set GEZEL_PNPM_PATH; the
    // toolset install then needed pnpm on PATH and failed silently without it.
    const env: NodeJS.ProcessEnv = {};
    const adopted = adoptPackagedPnpm({
      env,
      resolvePackageJson: () => packageJson,
      readVersion: () => '11.28.9',
      exists: (path) => path === entry,
    });
    expect(adopted).toBe(entry);
    expect(env.GEZEL_PNPM_PATH).toBe(entry);
  });

  it("never replaces a launcher's pnpm", () => {
    const env: NodeJS.ProcessEnv = { GEZEL_PNPM_PATH: '/app/pnpm-runtime/bin/pnpm.mjs' };
    adoptPackagedPnpm({
      env,
      resolvePackageJson: () => packageJson,
      readVersion: () => '11.28.9',
      exists: () => true,
    });
    expect(env.GEZEL_PNPM_PATH).toBe('/app/pnpm-runtime/bin/pnpm.mjs');
  });

  it('leaves the PATH fallback alone without a usable package', () => {
    for (const deps of [
      { resolvePackageJson: () => undefined, readVersion: () => '11.28.9', exists: () => true },
      // Older pnpm releases reject the flags the managed trees pass.
      { resolvePackageJson: () => packageJson, readVersion: () => '9.15.0', exists: () => true },
      { resolvePackageJson: () => packageJson, readVersion: () => '11.28.9', exists: () => false },
    ]) {
      const env: NodeJS.ProcessEnv = {};
      expect(adoptPackagedPnpm({ env, ...deps })).toBeUndefined();
      expect(env.GEZEL_PNPM_PATH).toBeUndefined();
    }
  });
});

describe('childNodeCommand', () => {
  it('uses the runtime a launcher pinned', () => {
    expect(
      childNodeCommand({
        env: { GEZEL_NODE_PATH: '/home/a/.gezel/bin/node' },
        execPath: '/usr/bin/node',
        exists: () => true,
      }),
    ).toBe('/home/a/.gezel/bin/node');
  });

  it("uses the daemon's own Node when nothing is pinned, so no PATH lookup is needed", () => {
    expect(
      childNodeCommand({ env: {}, execPath: '/opt/gezel/node/bin/node', isElectron: false }),
    ).toBe('/opt/gezel/node/bin/node');
  });

  it('passes over a pinned runtime that is not there', () => {
    expect(
      childNodeCommand({
        env: { GEZEL_NODE_PATH: '/gone/node' },
        execPath: '/usr/bin/node',
        isElectron: false,
        exists: () => false,
      }),
    ).toBe('/usr/bin/node');
  });

  it('falls back to node on PATH inside Electron, whose binary is the app', () => {
    expect(
      childNodeCommand({ env: {}, execPath: '/Applications/Gezel.app/Gezel', isElectron: true }),
    ).toBe('node');
  });
});
