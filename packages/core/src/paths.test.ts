import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  MACHINE_SHARED_MARKER,
  activeMachineSharedHome,
  gezelDir,
  gezelHome,
  gezelPaths,
  knowledgeCatalogVersionDir,
  machineSharedHome,
  machineSharedMarkerFile,
  projectDir,
  projectPrivateDir,
  projectScriptFile,
  projectScriptRunFile,
  projectScriptRunsDir,
  projectScriptsDir,
  projectTaskDir,
  projectTaskFile,
  projectTaskNextIdFile,
  projectTaskNotesFile,
  projectTasksDir,
  readConfigRaw,
  resetMachineSharedHomeCache,
} from './paths.js';

describe('readConfigRaw', () => {
  let home: string;
  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'gezel-config-raw-'));
  });
  afterAll(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('is empty only when there is no config yet', async () => {
    expect(await readConfigRaw(home)).toEqual({});
    await writeFile(gezelPaths(home).config, '{"externalFolders":{"projects":"/elsewhere"}}');
    expect(await readConfigRaw(home)).toEqual({ externalFolders: { projects: '/elsewhere' } });
  });

  it('stops the boot on a config it cannot read, which may say where everything is', async () => {
    await writeFile(gezelPaths(home).config, '{"externalFolders":');
    await expect(readConfigRaw(home)).rejects.toThrow('config.json is not valid JSON');
    await rm(gezelPaths(home).config);
    await mkdir(gezelPaths(home).config);
    await expect(readConfigRaw(home)).rejects.toThrow('Unable to read');
  });
});

describe('gezelHome', () => {
  it('defaults to ~/.gezel', () => {
    const home = gezelHome({});
    expect(home).toBe(join(homedir(), '.gezel'));
  });

  it('respects GEZEL_HOME override', () => {
    const home = gezelHome({ GEZEL_HOME: '/tmp/lv-test' });
    expect(home).toBe('/tmp/lv-test');
  });
});

describe('machineSharedHome', () => {
  it('keeps shared product data separate from the broker home on every platform', () => {
    expect(machineSharedHome('win32', { ProgramData: 'D:\\MachineData' })).toBe(
      'D:\\MachineData\\Gezel\\shared',
    );
    expect(machineSharedHome('darwin', {})).toBe('/Users/Shared/Gezel');
    expect(machineSharedHome('linux', {})).toBe('/var/lib/gezel/shared');
  });

  it('honors the explicit operator/test override', () => {
    expect(machineSharedHome('darwin', { GEZEL_MACHINE_SHARED_HOME: '/tmp/shared-gezel' })).toBe(
      '/tmp/shared-gezel',
    );
    expect(
      machineSharedMarkerFile('darwin', { GEZEL_MACHINE_SHARED_HOME: '/tmp/shared-gezel' }),
    ).toBe('/tmp/shared-gezel/.gezel-machine-shared-v1.json');
  });
});

// Compose expected paths via `join` so the assertions match whichever
// separator the host filesystem uses ('/' on POSIX, '\\' on Windows). The
// production helpers go through `path.join`, so hand-rolling the slash
// style in the test would lock us to one platform — exactly the kind of
// thing this codebase is supposed to be portable across.
const ROOT = '/tmp/lv';
let isolatedSharedHome = '';

beforeAll(async () => {
  isolatedSharedHome = await mkdtemp(join(tmpdir(), 'gezel-paths-'));
  vi.stubEnv('GEZEL_MACHINE_SHARED_HOME', isolatedSharedHome);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(isolatedSharedHome, { recursive: true, force: true });
});

describe('gezelPaths', () => {
  it('builds the full directory structure from a root', () => {
    const p = gezelPaths(ROOT);
    expect(p.root).toBe(ROOT);
    expect(p.config).toBe(join(ROOT, 'config.json'));
    expect(p.gezels).toBe(join(ROOT, 'gezels'));
    expect(p.projects).toBe(join(ROOT, 'projects'));
    expect(p.runtime.pid).toBe(join(ROOT, 'runtime', 'pid'));
    expect(p.runtime.port).toBe(join(ROOT, 'runtime', 'port'));
    expect(p.runtime.token).toBe(join(ROOT, 'runtime', 'auth-token'));
    expect(p.runtime.cert).toBe(join(ROOT, 'runtime', 'cert.pem'));
    expect(p.runtime.fingerprint).toBe(join(ROOT, 'runtime', 'cert-fingerprint'));
    expect(p.logs).toBe(join(ROOT, 'logs'));
  });
});

describe('gezelDir', () => {
  it('returns gezels/<id> under the root', () => {
    expect(gezelDir(ROOT, 'researcher')).toBe(join(ROOT, 'gezels', 'researcher'));
  });
});

describe('projectDir', () => {
  it('returns projects/<id> under the root', () => {
    expect(projectDir(ROOT, 'default')).toBe(join(ROOT, 'projects', 'default'));
  });

  it.each(['../outside', '..\\outside', '/absolute'])(
    'rejects a traversal-shaped project id: %s',
    (id) => {
      expect(() => projectDir(ROOT, id)).toThrow(/project id/);
      expect(() => projectPrivateDir(ROOT, id)).toThrow(/project id/);
    },
  );
});

describe('knowledgeCatalogVersionDir', () => {
  it('keeps a valid immutable coordinate below the knowledge root', () => {
    expect(knowledgeCatalogVersionDir(ROOT, 'publisher', 'catalog', '1.0.0', 'a'.repeat(64))).toBe(
      join(ROOT, 'knowledge', 'catalogs', 'publisher', 'catalog', '1.0.0', 'a'.repeat(16)),
    );
  });

  it.each(['../../outside', '..\\..\\outside', 'nested/version'])(
    'rejects a traversal-shaped catalog version: %s',
    (version) => {
      expect(() =>
        knowledgeCatalogVersionDir(ROOT, 'publisher', 'catalog', version, 'a'.repeat(64)),
      ).toThrow();
    },
  );
});

describe('project task paths', () => {
  it('compose under projects/<id>/tasks', () => {
    expect(projectTasksDir(ROOT, 'default')).toBe(join(ROOT, 'projects', 'default', 'tasks'));
    expect(projectTaskNextIdFile(ROOT, 'default')).toBe(
      join(ROOT, 'projects', 'default', 'tasks', '.next-id'),
    );
    expect(projectTaskDir(ROOT, 'default', 7)).toBe(
      join(ROOT, 'projects', 'default', 'tasks', '7'),
    );
    expect(projectTaskFile(ROOT, 'default', 7)).toBe(
      join(ROOT, 'projects', 'default', 'tasks', '7', 'task.json'),
    );
    expect(projectTaskNotesFile(ROOT, 'default', 7)).toBe(
      join(ROOT, 'projects', 'default', 'tasks', '7', 'notes.jsonl'),
    );
  });
});

describe('project script paths', () => {
  it('compose under projects/<id>/scripts', () => {
    expect(projectScriptsDir(ROOT, 'default')).toBe(join(ROOT, 'projects', 'default', 'scripts'));
    expect(projectScriptFile(ROOT, 'default', 'fetch-rates')).toBe(
      join(ROOT, 'projects', 'default', 'scripts', 'fetch-rates.ts'),
    );
    expect(projectScriptRunsDir(ROOT, 'default')).toBe(
      join(ROOT, 'projects', 'default', 'scripts', 'runs'),
    );
    expect(projectScriptRunFile(ROOT, 'default', '2026-04-21', 'r1')).toBe(
      join(ROOT, 'projects', 'default', 'scripts', 'runs', '2026-04-21', 'r1.json'),
    );
  });
});

describe('activeMachineSharedHome', () => {
  it('mounts a marked shared root unless the home is kept apart from it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gezel-shared-'));
    try {
      await writeFile(join(root, MACHINE_SHARED_MARKER), '{}');
      expect(activeMachineSharedHome({ GEZEL_MACHINE_SHARED_HOME: root })).toBe(root);
      expect(
        activeMachineSharedHome({
          GEZEL_MACHINE_SHARED_HOME: root,
          GEZEL_DISABLE_MACHINE_SHARED: '1',
        }),
      ).toBeNull();
      expect(
        activeMachineSharedHome({
          GEZEL_MACHINE_SHARED_HOME: root,
          GEZEL_DISABLE_MACHINE_SHARED: '0',
        }),
      ).toBe(root);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reuses its answer for a few seconds outside tests', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gezel-shared-'));
    const vitest = process.env.VITEST;
    delete process.env.VITEST;
    resetMachineSharedHomeCache();
    try {
      const env = { GEZEL_MACHINE_SHARED_HOME: root };
      expect(activeMachineSharedHome(env)).toBeNull();
      await writeFile(join(root, MACHINE_SHARED_MARKER), '{}');
      expect(activeMachineSharedHome(env)).toBeNull();
      resetMachineSharedHomeCache();
      expect(activeMachineSharedHome(env)).toBe(root);
      // Another shared root is another answer, never the cached one.
      expect(activeMachineSharedHome({ GEZEL_MACHINE_SHARED_HOME: `${root}-other` })).toBeNull();
    } finally {
      process.env.VITEST = vitest;
      resetMachineSharedHomeCache();
      await rm(root, { recursive: true, force: true });
    }
  });
});
